import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import {
  REPLAY_FPS_OPTIONS,
  REPLAY_RESOLUTION_OPTIONS,
  buildReplayExportPreset,
  type AircraftAudioProfile,
  type AircraftId,
  type DroneProfile,
  type ReplayExportFps,
  type ReplayExportPreset,
  type ReplayExportResolution,
  type ReplayExportStage,
} from './types';
import type { ReplayExplosionEvent } from './ReplayManager';
import type { AudioEngine, OfflineReplayAudioSample } from './AudioEngine';

export interface OfflineMp4ExportParams {
  canvas: HTMLCanvasElement;
  preset: ReplayExportPreset;
  videoConfig?: VideoEncoderConfig;
  durationSec: number;
  droneProfile: DroneProfile;
  audioProfile?: AircraftAudioProfile;
  aircraftId?: AircraftId;
  explosions: ReplayExplosionEvent[];
  gunshots?: Array<{ time: number; caliber: '20mm' | '30mm' }>;
  missileLaunches?: Array<{ time: number; weaponId?: 'hellfire' | 'maverick' }>;
  audioEngine: AudioEngine;
  sampleAudioTimeline: (stepSec: number) => OfflineReplayAudioSample[];
  renderFrameAt: (
    timeSec: number,
    dt: number,
    frameExplosions: ReplayExplosionEvent[]
  ) => HTMLCanvasElement | void;
  onProgress: (progress01: number, etaSec?: number | null) => void;
  onStageChange?: (stage: ReplayExportStage, label: string) => void;
  isCancelled: () => boolean;
}

export interface ResolvedMp4Preset {
  preset: ReplayExportPreset;
  videoConfig: VideoEncoderConfig;
  fallbackNotice?: string;
}

export function isWebCodecsMp4Supported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined'
  );
}

const H264_LEVELS: ReadonlyArray<{ hex: string; maxFs: number; maxMbps: number }> = [
  { hex: '1e', maxFs: 1620, maxMbps: 40_500 }, // L3.0
  { hex: '1f', maxFs: 3600, maxMbps: 108_000 }, // L3.1
  { hex: '28', maxFs: 8192, maxMbps: 245_760 }, // L4.0
  { hex: '2a', maxFs: 8704, maxMbps: 522_240 }, // L4.2
  { hex: '32', maxFs: 22080, maxMbps: 589_824 }, // L5.0
  { hex: '33', maxFs: 36864, maxMbps: 983_040 }, // L5.1
  { hex: '34', maxFs: 36864, maxMbps: 2_073_600 }, // L5.2
  { hex: '3c', maxFs: 139264, maxMbps: 4_177_920 }, // L6.0
  { hex: '3d', maxFs: 139264, maxMbps: 8_355_840 }, // L6.1
  { hex: '3e', maxFs: 139264, maxMbps: 16_711_680 }, // L6.2
];

const H264_PROFILES = ['6400', '4d00', '42e0', '4200'] as const;

interface PickedH264Config {
  config: VideoEncoderConfig;
  usedSoftwareFallback: boolean;
}

function yieldToBrowserFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      typeof requestAnimationFrame === 'function'
    ) {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

async function pickSupportedH264Config(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<PickedH264Config | null> {
  // Ensure even dimensions for H.264
  const w = width & ~1;
  const h = height & ~1;
  const mbFs = Math.ceil(w / 16) * Math.ceil(h / 16);
  const mbPerSec = mbFs * fps;

  const validLevels = H264_LEVELS.filter(
    (l) => mbFs <= l.maxFs && mbPerSec <= l.maxMbps
  ).map((l) => l.hex);

  const orderedLevels =
    validLevels.length > 0
      ? validLevels
      : [...H264_LEVELS].reverse().slice(0, 4).map((l) => l.hex);

  // Pass 1: Prefer hardware-accelerated H.264 encoding
  for (const level of orderedLevels) {
    for (const profile of H264_PROFILES) {
      const cfg: VideoEncoderConfig = {
        codec: `avc1.${profile}${level}`,
        width: w,
        height: h,
        bitrate,
        framerate: fps,
        latencyMode: 'quality',
        hardwareAcceleration: 'prefer-hardware',
      };
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res.supported) {
          return { config: cfg, usedSoftwareFallback: false };
        }
      } catch {
        // Try next H.264 profile/level
      }
    }
  }

  // Pass 2: Fallback to browser default / software H.264 encoding
  const fallbackModes: HardwareAcceleration[] = ['no-preference', 'prefer-software'];
  for (const hwMode of fallbackModes) {
    for (const level of orderedLevels) {
      for (const profile of H264_PROFILES) {
        const cfg: VideoEncoderConfig = {
          codec: `avc1.${profile}${level}`,
          width: w,
          height: h,
          bitrate,
          framerate: fps,
          latencyMode: 'quality',
          hardwareAcceleration: hwMode,
        };
        try {
          const res = await VideoEncoder.isConfigSupported(cfg);
          if (res.supported) {
            return { config: cfg, usedSoftwareFallback: true };
          }
        } catch {
          // Try next H.264 profile/level
        }
      }
    }
  }
  return null;
}

export async function resolveSupportedMp4Preset(
  requestedResolution: ReplayExportResolution,
  requestedFps: ReplayExportFps,
  maxTextureSize?: number
): Promise<ResolvedMp4Preset | null> {
  if (!isWebCodecsMp4Supported()) return null;

  const reqOpt =
    REPLAY_RESOLUTION_OPTIONS.find((r) => r.id === requestedResolution) ??
    REPLAY_RESOLUTION_OPTIONS[3];

  const allowedResolutions = maxTextureSize
    ? REPLAY_RESOLUTION_OPTIONS.filter(
        (r) => r.width <= maxTextureSize && r.height <= maxTextureSize
      )
    : [...REPLAY_RESOLUTION_OPTIONS];

  const pool =
    allowedResolutions.length > 0
      ? allowedResolutions
      : [REPLAY_RESOLUTION_OPTIONS[0]];

  const candidates: Array<{ res: ReplayExportResolution; fps: ReplayExportFps }> = [];
  const seen = new Set<string>();
  const pushCandidate = (res: ReplayExportResolution, fps: ReplayExportFps) => {
    const key = `${res}@${fps}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ res, fps });
  };

  // 1. Requested resolution with descending FPS <= requestedFps
  const descFps = [...REPLAY_FPS_OPTIONS].sort((a, b) => b - a);
  if (pool.some((r) => r.id === requestedResolution)) {
    for (const fps of descFps) {
      if (fps <= requestedFps) {
        pushCandidate(requestedResolution, fps);
      }
    }
  }

  // 2. Lower resolutions in descending order with min(requestedFps, 60) then 30
  const lowerResolutions = [...pool]
    .filter((r) => r.width < reqOpt.width)
    .sort((a, b) => b.width - a.width);

  for (const r of lowerResolutions) {
    const cappedFps: ReplayExportFps = requestedFps > 60 ? 60 : requestedFps;
    pushCandidate(r.id, cappedFps);
    if (cappedFps > 30) {
      pushCandidate(r.id, 30);
    }
  }

  for (const cand of candidates) {
    const preset = buildReplayExportPreset(cand.res, cand.fps);
    const picked = await pickSupportedH264Config(
      preset.width,
      preset.height,
      preset.fps,
      preset.videoBitsPerSecond
    );
    if (picked) {
      const actualOpt =
        REPLAY_RESOLUTION_OPTIONS.find((r) => r.id === cand.res) ?? reqOpt;
      const isFallback =
        cand.res !== requestedResolution || cand.fps !== requestedFps;
      const noticeParts: string[] = [];
      if (isFallback) {
        noticeParts.push(
          `Donanım sınırı: ${reqOpt.label} ${requestedFps} FPS yerine ${actualOpt.label} ${cand.fps} FPS kullanılıyor`
        );
      }
      if (picked.usedSoftwareFallback) {
        noticeParts.push('CPU kodlama (yavaş olabilir)');
      }
      const fallbackNotice =
        noticeParts.length > 0 ? noticeParts.join(' · ') : undefined;
      return { preset, videoConfig: picked.config, fallbackNotice };
    }
  }

  return null;
}

async function pickSupportedAacConfig(): Promise<AudioEncoderConfig | null> {
  if (
    typeof AudioEncoder === 'undefined' ||
    typeof AudioData === 'undefined' ||
    typeof OfflineAudioContext === 'undefined'
  ) {
    return null;
  }

  const cfg: AudioEncoderConfig = {
    codec: 'mp4a.40.2',
    sampleRate: 48000,
    numberOfChannels: 2,
    bitrate: 128_000,
  };

  try {
    const res = await AudioEncoder.isConfigSupported(cfg);
    return res.supported ? cfg : null;
  } catch {
    return null;
  }
}

export async function exportReplayMp4Offline(
  params: OfflineMp4ExportParams
): Promise<Blob | null> {
  const {
    canvas,
    preset,
    videoConfig: providedVideoConfig,
    durationSec,
    droneProfile,
    audioProfile,
    aircraftId,
    explosions,
    gunshots,
    missileLaunches,
    audioEngine,
    sampleAudioTimeline,
    renderFrameAt,
    onProgress,
    onStageChange,
    isCancelled,
  } = params;

  const videoConfig =
    providedVideoConfig ??
    (
      await pickSupportedH264Config(
        preset.width,
        preset.height,
        preset.fps,
        preset.videoBitsPerSecond
      )
    )?.config;
  if (!videoConfig) {
    throw new Error('H.264 VideoEncoder desteklenmiyor.');
  }

  onStageChange?.('preparing', 'Ses ve sahne hazırlanıyor');
  onProgress(0.01, null);

  const audioConfig = await pickSupportedAacConfig();
  let renderedAudio: AudioBuffer | null = null;

  if (audioConfig && !isCancelled()) {
    try {
      const audioSamples = sampleAudioTimeline(0.05);
      renderedAudio = await audioEngine.renderReplayAudioOffline({
        durationSec,
        sampleRate: audioConfig.sampleRate,
        droneProfile,
        audioProfile,
        aircraftId,
        samples: audioSamples,
        explosions,
        gunshots,
        missileLaunches,
      });
    } catch {
      renderedAudio = null;
    }
  }

  const hasAudio = Boolean(audioConfig && renderedAudio);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width: videoConfig.width,
      height: videoConfig.height,
      frameRate: preset.fps,
    },
    ...(hasAudio && audioConfig
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: audioConfig.numberOfChannels,
            sampleRate: audioConfig.sampleRate,
          },
        }
      : {}),
    fastStart: 'in-memory',
  });

  let encoderError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });
  videoEncoder.configure(videoConfig);

  let audioEncoder: AudioEncoder | null = null;
  if (hasAudio && audioConfig) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        muxer.addAudioChunk(chunk, meta);
      },
      error: () => {
        // Non-fatal: continue producing video cleanly even if audio encoder fails
      },
    });
    audioEncoder.configure(audioConfig);
  }

  const fps = preset.fps;
  const fixedDt = 1 / fps;
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);

  let prevTime = -0.0001;
  let lastYieldMs = performance.now();
  let framesSinceYield = 0;
  let lastReportedPct = -1;

  onStageChange?.('rendering_frames', 'Kareler işleniyor');
  onProgress(0.03, null);

  const renderStartMs = performance.now();
  let lastRateSampleMs = renderStartMs;
  let lastRateSampleFrame = 0;
  let emaSecPerFrame = 0;
  let currentEtaSec: number | null = null;
  let lastEtaEmitMs = renderStartMs;

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (isCancelled()) {
        videoEncoder.close();
        audioEncoder?.close();
        return null;
      }
      if (encoderError) throw encoderError;

      const t = Math.min(durationSec, i * fixedDt);
      const stepExplosions: ReplayExplosionEvent[] = [];
      for (const ev of explosions) {
        if (ev.time > prevTime && ev.time <= t) {
          stepExplosions.push(ev);
        }
      }
      prevTime = t;

      // Render exact frame at fixed timestep (return WebGL canvas directly when no HUD copy needed)
      const sourceCanvas = renderFrameAt(t, fixedDt, stepExplosions) || canvas;

      // Backpressure guard so GPU/encoder queue never balloons in RAM
      while (videoEncoder.encodeQueueSize > 8 && !isCancelled() && !encoderError) {
        await new Promise((r) => setTimeout(r, 4));
      }
      if (isCancelled()) {
        videoEncoder.close();
        audioEncoder?.close();
        return null;
      }

      const timestampUs = Math.round((i * 1_000_000) / fps);
      const vf = new VideoFrame(sourceCanvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      videoEncoder.encode(vf, { keyFrame: i % fps === 0 });
      vf.close();

      framesSinceYield++;
      const nowMs = performance.now();
      if (framesSinceYield >= 5 || nowMs - lastYieldMs >= 14 || i === totalFrames - 1) {
        const doneFrames = i + 1;
        const remainingFrames = Math.max(0, totalFrames - doneFrames);
        const elapsedSec = (nowMs - renderStartMs) / 1000;

        if (nowMs - lastRateSampleMs >= 220 && doneFrames > lastRateSampleFrame) {
          const winSec = (nowMs - lastRateSampleMs) / 1000;
          const winFrames = doneFrames - lastRateSampleFrame;
          const instSecPerFrame = winSec / winFrames;
          emaSecPerFrame =
            emaSecPerFrame <= 0
              ? elapsedSec / doneFrames
              : emaSecPerFrame * 0.72 + instSecPerFrame * 0.28;
          lastRateSampleMs = nowMs;
          lastRateSampleFrame = doneFrames;
        }

        let etaChanged = false;
        if (remainingFrames === 0) {
          if (currentEtaSec !== 0.4) {
            currentEtaSec = 0.4;
            etaChanged = true;
          }
        } else if (elapsedSec >= 0.9 && doneFrames >= 6) {
          if (currentEtaSec === null || nowMs - lastEtaEmitMs >= 500) {
            const spf =
              emaSecPerFrame > 0 ? emaSecPerFrame : elapsedSec / doneFrames;
            const rawEta = remainingFrames * spf + (hasAudio ? 0.35 : 0.1);
            const nextEta = rawEta < 1 ? 0.5 : Math.round(rawEta);
            if (nextEta !== currentEtaSec) {
              currentEtaSec = nextEta;
              etaChanged = true;
            }
            lastEtaEmitMs = nowMs;
          }
        }

        const maxFramePct = hasAudio ? 0.88 : 0.96;
        const pct = Math.min(
          maxFramePct,
          0.03 + (doneFrames / totalFrames) * (maxFramePct - 0.03)
        );
        const intPct = Math.round(pct * 100);
        if (intPct !== lastReportedPct || etaChanged || i === totalFrames - 1) {
          lastReportedPct = intPct;
          onProgress(pct, currentEtaSec);
        }
        await yieldToBrowserFrame();
        framesSinceYield = 0;
        lastYieldMs = performance.now();
      }
    }

    // Encode offline-rendered AAC audio track if supported
    if (audioEncoder && renderedAudio && !isCancelled()) {
      onStageChange?.('encoding_audio', 'Ses birleştiriliyor');
      onProgress(0.89, 0.4);
      const numChannels = renderedAudio.numberOfChannels;
      const sampleRate = renderedAudio.sampleRate;
      const totalSamples = renderedAudio.length;
      const chunkFrames = 1024;
      const ch0 = renderedAudio.getChannelData(0);
      const ch1 = numChannels > 1 ? renderedAudio.getChannelData(1) : ch0;

      for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
        if (isCancelled()) {
          videoEncoder.close();
          audioEncoder.close();
          return null;
        }
        const frames = Math.min(chunkFrames, totalSamples - offset);
        // Planar float32 layout: [ch0 samples..., ch1 samples...]
        const planar = new Float32Array(frames * 2);
        planar.set(ch0.subarray(offset, offset + frames), 0);
        planar.set(ch1.subarray(offset, offset + frames), frames);

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: frames,
          numberOfChannels: 2,
          timestamp: Math.round((offset * 1_000_000) / sampleRate),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();

        const nowMs = performance.now();
        if (nowMs - lastYieldMs >= 14) {
          const audioRatio = Math.min(1, (offset + frames) / Math.max(1, totalSamples));
          const pct = 0.89 + audioRatio * 0.07;
          const intPct = Math.round(pct * 100);
          if (intPct !== lastReportedPct) {
            lastReportedPct = intPct;
            onProgress(pct, 0.4);
          }
          await yieldToBrowserFrame();
          lastYieldMs = performance.now();
        }
      }
      await audioEncoder.flush();
      audioEncoder.close();
    }

    onStageChange?.('finalizing', 'Dosya hazırlanıyor');
    onProgress(0.98, 0.3);
    await videoEncoder.flush();
    videoEncoder.close();

    if (encoderError) throw encoderError;
    if (isCancelled()) return null;

    muxer.finalize();
    onStageChange?.('done', 'Dosya indirildi');
    onProgress(1, 0);
    return new Blob([target.buffer], { type: 'video/mp4' });
  } catch (err) {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // Ignore close error
    }
    try {
      if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // Ignore close error
    }
    throw err;
  }
}
