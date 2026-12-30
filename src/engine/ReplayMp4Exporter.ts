import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { AircraftAudioProfile, AircraftId, DroneProfile, ReplayExportPreset } from './types';
import type { ReplayExplosionEvent } from './ReplayManager';
import type { AudioEngine, OfflineReplayAudioSample } from './AudioEngine';

export interface OfflineMp4ExportParams {
  canvas: HTMLCanvasElement;
  preset: ReplayExportPreset;
  durationSec: number;
  droneProfile: DroneProfile;
  audioProfile?: AircraftAudioProfile;
  aircraftId?: AircraftId;
  explosions: ReplayExplosionEvent[];
  gunshots?: Array<{ time: number; caliber: '20mm' | '30mm' }>;
  missileLaunches?: Array<{ time: number; weaponId?: 'hellfire' | 'maverick' }>;
  audioEngine: AudioEngine;
  sampleAudioTimeline: (stepSec: number) => OfflineReplayAudioSample[];
  renderFrameAt: (timeSec: number, dt: number, frameExplosions: ReplayExplosionEvent[]) => void;
  onProgress: (progress01: number) => void;
  isCancelled: () => boolean;
}

export function isWebCodecsMp4Supported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined'
  );
}

async function pickSupportedH264Config(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  // Ensure even dimensions for H.264
  const w = width & ~1;
  const h = height & ~1;
  const candidates = ['avc1.640028', 'avc1.420028', 'avc1.42001f', 'avc1.42E01E'];

  for (const codec of candidates) {
    const cfg: VideoEncoderConfig = {
      codec,
      width: w,
      height: h,
      bitrate,
      framerate: fps,
      latencyMode: 'quality',
    };
    try {
      const res = await VideoEncoder.isConfigSupported(cfg);
      if (res.supported) {
        return cfg;
      }
    } catch {
      // Try next H.264 profile/level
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
    isCancelled,
  } = params;

  const videoConfig = await pickSupportedH264Config(
    preset.width,
    preset.height,
    preset.fps,
    preset.videoBitsPerSecond
  );
  if (!videoConfig) {
    throw new Error('H.264 VideoEncoder desteklenmiyor.');
  }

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

      // Render exact frame at fixed timestep (advancing explosion visuals cleanly!)
      renderFrameAt(t, fixedDt, stepExplosions);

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
      const vf = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      videoEncoder.encode(vf, { keyFrame: i % fps === 0 });
      vf.close();

      if (i % 3 === 0 || i === totalFrames - 1) {
        onProgress(Math.min(0.95, ((i + 1) / totalFrames) * (hasAudio ? 0.92 : 0.98)));
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    // Encode offline-rendered AAC audio track if supported
    if (audioEncoder && renderedAudio && !isCancelled()) {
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

        if ((offset / chunkFrames) % 24 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      await audioEncoder.flush();
      audioEncoder.close();
    }

    await videoEncoder.flush();
    videoEncoder.close();

    if (encoderError) throw encoderError;
    if (isCancelled()) return null;

    muxer.finalize();
    onProgress(1);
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
