import type { AircraftAudioProfile, AircraftId, DroneProfile, GameSettings } from './types';

export interface AudioUpdateParams {
  throttle: number;          // 0..1
  angularLoad: number;       // 0..1+ (normalized angular rate magnitude)
  speedKmh: number;
  motorsArmed: boolean;
  staticIntensity: number;   // 0..1
  propwashIntensity: number; // 0..1
  droneProfile: DroneProfile;
  audioProfile?: AircraftAudioProfile;
  aircraftId?: AircraftId;
  afterburner?: number;      // 0..1
  active: boolean;           // true when playing or crashed (false in menu/paused)
  dt: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export interface OfflineReplayAudioSample {
  timeSec: number;
  throttle: number;
  speedKmh: number;
  motorsArmed: boolean;
  afterburner?: number;
}

export type WeaponSoundType =
  | 'gun_20mm'             // M61 Vulcan 20mm rotary cannon shot
  | 'gun_30mm'             // GAU-8 Avenger 30mm heavy cannon shot
  | 'missile_launch_light' // AGM-114 Hellfire / light tactical missile launch
  | 'missile_launch_heavy' // AGM-65 Maverick / heavy rail missile launch
  | 'bomb_release'         // Mk-82 / GBU-12 / GBU-31 / SIHA pylon ejector release clunk
  | 'flare_pop'            // Countermeasure IR flare pyrotechnic pop + sizzle
  | 'impact_cannon'        // 20mm / 30mm HEI shell surface/armor impact
  | 'explosion_bomb'       // Mk-82 / GBU-12 / SIHA large bomb deep sub-bass + echoing tail
  | 'explosion_jdam'       // GBU-31 JDAM 2000lb / heavy thermobaric colossal blast
  | 'explosion_missile'    // Hellfire / Maverick warhead sharp metallic shatter + tight sub-bass
  | 'explosion_kamikaze'   // Switchblade 600 / crash metallic shatter + sudden blast
  | 'airframe_impact'      // Non-lethal physical collision thud/scrape
  | 'target_lock';         // Tactical avionics radar/IR target lock-on tone

interface WeaponVoiceConfig {
  baseGain: number;
  maxVoices: number;
  minIntervalSec: number;
  priority: number;
}

const WEAPON_VOICE_CONFIG: Record<WeaponSoundType, WeaponVoiceConfig> = {
  gun_20mm: { baseGain: 0.46, maxVoices: 10, minIntervalSec: 0.016, priority: 2 },
  gun_30mm: { baseGain: 0.62, maxVoices: 10, minIntervalSec: 0.016, priority: 2 },
  missile_launch_light: { baseGain: 0.68, maxVoices: 4, minIntervalSec: 0.035, priority: 3 },
  missile_launch_heavy: { baseGain: 0.76, maxVoices: 4, minIntervalSec: 0.035, priority: 3 },
  bomb_release: { baseGain: 0.44, maxVoices: 3, minIntervalSec: 0.040, priority: 1 },
  flare_pop: { baseGain: 0.54, maxVoices: 8, minIntervalSec: 0.024, priority: 2 },
  impact_cannon: { baseGain: 0.36, maxVoices: 6, minIntervalSec: 0.032, priority: 1 },
  explosion_missile: { baseGain: 0.90, maxVoices: 4, minIntervalSec: 0.028, priority: 4 },
  explosion_bomb: { baseGain: 1.02, maxVoices: 4, minIntervalSec: 0.032, priority: 5 },
  explosion_jdam: { baseGain: 1.15, maxVoices: 4, minIntervalSec: 0.030, priority: 6 },
  explosion_kamikaze: { baseGain: 0.96, maxVoices: 3, minIntervalSec: 0.035, priority: 5 },
  airframe_impact: { baseGain: 0.58, maxVoices: 4, minIntervalSec: 0.035, priority: 2 },
  target_lock: { baseGain: 0.42, maxVoices: 2, minIntervalSec: 0.060, priority: 2 },
};

const MAX_TOTAL_WEAPON_VOICES = 32;

const WEAPON_SOUND_ORDER: readonly WeaponSoundType[] = [
  'gun_20mm',
  'gun_30mm',
  'missile_launch_light',
  'missile_launch_heavy',
  'bomb_release',
  'flare_pop',
  'impact_cannon',
  'explosion_missile',
  'explosion_bomb',
  'explosion_jdam',
  'explosion_kamikaze',
  'airframe_impact',
  'target_lock',
];

const SPEED_OF_SOUND_MS = 343;
const MAX_AUDIO_DELAY_SEC = 4.5;
const NEAR_DIRECT_DIST_M = 25;

function ensureBufferSampleRate(buf: AudioBuffer, targetCtx: BaseAudioContext): AudioBuffer {
  if (buf.sampleRate === targetCtx.sampleRate) {
    return buf;
  }
  const ratio = targetCtx.sampleRate / buf.sampleRate;
  const newLen = Math.max(1, Math.round(buf.length * ratio));
  const out = targetCtx.createBuffer(buf.numberOfChannels, newLen, targetCtx.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c);
    const dst = out.getChannelData(c);
    for (let i = 0; i < newLen; i++) {
      const srcIdx = i / ratio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(src.length - 1, i0 + 1);
      const frac = srcIdx - i0;
      dst[i] = src[i0] + (src[i1] - src[i0]) * frac;
    }
  }
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSoftClipCurve(drive = 2.4, len = 512): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(len * 4));
  const norm = Math.tanh(drive);
  for (let i = 0; i < len; i++) {
    const x = (i * 2) / (len - 1) - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}

function finalizeBakedBuffer(
  buf: AudioBuffer,
  targetPeak = 0.92,
  fadeOutSec = 0.014
): void {
  const ch = buf.getChannelData(0);
  const len = ch.length;
  if (len === 0) return;

  // Remove DC offset
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += ch[i];
  }
  const dc = sum / len;
  for (let i = 0; i < len; i++) {
    ch[i] -= dc;
  }

  // Smooth cosine fade-out to avoid end-of-buffer clicks
  const fadeSamples = Math.min(len, Math.floor(fadeOutSec * buf.sampleRate));
  if (fadeSamples > 0) {
    const start = len - fadeSamples;
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      const gain = 0.5 * (1 + Math.cos(Math.PI * t));
      ch[start + i] *= gain;
    }
  }

  // Normalize peak and clamp
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(ch[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.005) {
    const scale = targetPeak / peak;
    for (let i = 0; i < len; i++) {
      ch[i] = clamp(ch[i] * scale, -1, 1);
    }
  }
}

interface ActiveWeaponVoice {
  type: WeaponSoundType;
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  startTime: number;
  priority: number;
  release: () => void;
}

export interface OfflineReplayAudioParams {
  durationSec: number;
  sampleRate: number;
  droneProfile: DroneProfile;
  audioProfile?: AircraftAudioProfile;
  aircraftId?: AircraftId;
  samples: OfflineReplayAudioSample[];
  explosions: Array<{ time: number; scale: number; soundType?: WeaponSoundType }>;
  gunshots?: Array<{ time: number; caliber: '20mm' | '30mm' }>;
  missileLaunches?: Array<{ time: number; weaponId?: 'hellfire' | 'maverick' }>;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private mediaStreamDest: MediaStreamAudioDestinationNode | null = null;
  private masterGain: GainNode | null = null;
  private softClipCurve: Float32Array<ArrayBuffer> | null = null;

  // --- Bus 1: Quadcopter / Kamikaze Pusher ---
  private quadBus: GainNode | null = null;
  private motorBus: GainNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscHarmonic: OscillatorNode | null = null;
  private oscDetune: OscillatorNode | null = null;
  private motorFilter: BiquadFilterNode | null = null;

  private propNoiseSource: AudioBufferSourceNode | null = null;
  private propNoiseFilter: BiquadFilterNode | null = null;
  private propNoiseGain: GainNode | null = null;

  // --- Bus 2: Turboprop (MQ-9 Reaper) ---
  private turbopropBus: GainNode | null = null;
  private tpBladeOsc: OscillatorNode | null = null;
  private tpBladeFilter: BiquadFilterNode | null = null;
  private tpTurbineOsc: OscillatorNode | null = null;
  private tpTurbineGain: GainNode | null = null;
  private tpAirSource: AudioBufferSourceNode | null = null;
  private tpAirFilter: BiquadFilterNode | null = null;
  private tpAirGain: GainNode | null = null;

  // --- Bus 3: Jet Turbine & Afterburner (F-16C, F-22A, A-10C) ---
  private jetBus: GainNode | null = null;
  private jetCoreOsc: OscillatorNode | null = null;
  private jetCoreGain: GainNode | null = null;
  private jetFanOsc: OscillatorNode | null = null;
  private jetFanGain: GainNode | null = null;
  private jetExhaustSource: AudioBufferSourceNode | null = null;
  private jetExhaustFilter: BiquadFilterNode | null = null;
  private jetExhaustGain: GainNode | null = null;
  private jetAbSource: AudioBufferSourceNode | null = null;
  private jetAbFilter: BiquadFilterNode | null = null;
  private jetAbDrive: WaveShaperNode | null = null;
  private jetAbGain: GainNode | null = null;

  // Analog FPV static/crackle layer
  private staticNoiseSource: AudioBufferSourceNode | null = null;
  private staticFilter: BiquadFilterNode | null = null;
  private staticGain: GainNode | null = null;

  // High-speed wind rush + airflow shear layer
  private windNoiseSource: AudioBufferSourceNode | null = null;
  private windBandpass: BiquadFilterNode | null = null;
  private windLowpass: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windShearFilter: BiquadFilterNode | null = null;
  private windShearGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private brownNoiseBuffer: AudioBuffer | null = null;

  private masterVolume = 0.7;
  private motorVolume = 0.85;
  private impactStaticVolume = 0.85;

  private activeProfile: AircraftAudioProfile = 'quad';
  private activeAircraftId: AircraftId = 'drone';

  private spinLevel = 0; // smooth 0..1 quad motor RPM factor
  private jetSpool = 0; // smooth 0..1 jet turbine spool
  private turbopropSpool = 0; // smooth 0..1 turboprop spool
  private propwashPhase = 0;
  private initialized = false;
  private disposed = false;

  // Pre-baked weapon & explosion sound cache + valley reverb IR + polyphony limiter
  private weaponBuffers: Map<WeaponSoundType, AudioBuffer> = new Map();
  private valleyIrBuffer: AudioBuffer | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbReturnGain: GainNode | null = null;
  private spatialWarmedUp = false;
  private warmedContext: AudioContext | null = null;
  private warmUpInFlight: Promise<void> | null = null;
  private listenerX = 0;
  private listenerY = 0;
  private listenerZ = 0;
  private prebakePromise: Promise<void> | null = null;
  private prebakeReady = false;

  private activeVoices: ActiveWeaponVoice[] = [];
  private activeVoicesByType: Map<WeaponSoundType, number> = new Map();
  private lastTriggerTimeByType: Map<WeaponSoundType, number> = new Map();

  constructor(initialSettings: Pick<GameSettings, 'masterVolume' | 'motorVolume' | 'impactStaticVolume'>) {
    this.masterVolume = clamp(initialSettings.masterVolume, 0, 1);
    this.motorVolume = clamp(initialSettings.motorVolume, 0, 1);
    this.impactStaticVolume = clamp(initialSettings.impactStaticVolume, 0, 1);
  }

  public updateSettings(settings: Pick<GameSettings, 'masterVolume' | 'motorVolume' | 'impactStaticVolume'>): void {
    this.masterVolume = clamp(settings.masterVolume, 0, 1);
    this.motorVolume = clamp(settings.motorVolume, 0, 1);
    this.impactStaticVolume = clamp(settings.impactStaticVolume, 0, 1);
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = clamp(volume, 0, 1);
  }

  public isWeaponCacheReady(): boolean {
    return this.prebakeReady;
  }

  public prebakeWeaponSounds(): Promise<void> {
    if (this.disposed || this.prebakeReady) {
      return Promise.resolve();
    }
    if (this.prebakePromise) {
      return this.prebakePromise;
    }

    if (typeof window === 'undefined') {
      return Promise.resolve();
    }
    const OfflineCtx =
      window.OfflineAudioContext ||
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
        .webkitOfflineAudioContext;
    if (!OfflineCtx) {
      return Promise.resolve();
    }

    const sr = this.ctx?.sampleRate ?? 48000;
    this.prebakePromise = this.runPrebake(OfflineCtx, sr)
      .catch(() => {
        // Never crash gameplay if offline synthesis fails in a restricted browser
      })
      .finally(() => {
        if (!this.prebakeReady) {
          this.prebakePromise = null;
        }
      });
    return this.prebakePromise;
  }

  private async runPrebake(
    OfflineCtx: typeof OfflineAudioContext,
    sr: number
  ): Promise<void> {
    const rng = mulberry32(0x5f3759df);
    const noiseLen = sr * 3;
    const whiteData = new Float32Array(noiseLen);
    const brownData = new Float32Array(noiseLen);
    let lastOut = 0;
    for (let i = 0; i < noiseLen; i++) {
      const w = rng() * 2 - 1;
      whiteData[i] = w;
      lastOut = (lastOut + 0.045 * w) / 1.045;
      brownData[i] = clamp(lastOut * 3.8 + w * 0.14, -1, 1);
    }

    const softClipCurve = createSoftClipCurve(2.4, 512);
    const hardClipCurve = createSoftClipCurve(3.4, 512);

    const makeNoiseBuf = (
      offline: OfflineAudioContext,
      srcArray: Float32Array,
      durationSec: number,
      offsetSec = 0
    ): AudioBuffer => {
      const frameCount = Math.max(1, Math.ceil(durationSec * sr));
      const buf = offline.createBuffer(1, frameCount, sr);
      const dst = buf.getChannelData(0);
      const startIdx = Math.floor(offsetSec * sr) % srcArray.length;
      for (let i = 0; i < frameCount; i++) {
        dst[i] = srcArray[(startIdx + i) % srcArray.length];
      }
      return buf;
    };

    const renderRecipe = async (type: WeaponSoundType): Promise<AudioBuffer> => {
      switch (type) {
        case 'gun_20mm': {
          const dur = 0.076;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // 4-sub-pulse ~100 Hz M61 Vulcan rotary buzz cluster
          const pulseOffsets = [0.0, 0.012, 0.024, 0.036];
          for (let i = 0; i < pulseOffsets.length; i++) {
            const t0 = pulseOffsets[i];
            const amp = i === 0 ? 1.0 : i === 1 ? 0.88 : i === 2 ? 0.78 : 0.62;

            const drive = offline.createWaveShaper();
            drive.curve = softClipCurve;
            drive.oversample = '2x';
            const lp = offline.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.setValueAtTime(1950, t0);
            lp.Q.setValueAtTime(1.4, t0);
            const pG = offline.createGain();
            pG.gain.setValueAtTime(0.0001, t0);
            pG.gain.linearRampToValueAtTime(0.68 * amp, t0 + 0.0012);
            pG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.015);

            const sqOsc = offline.createOscillator();
            sqOsc.type = 'square';
            sqOsc.frequency.setValueAtTime(215 - i * 4, t0);
            sqOsc.frequency.exponentialRampToValueAtTime(76, t0 + 0.013);
            const sqG = offline.createGain();
            sqG.gain.value = 0.56;
            sqOsc.connect(sqG);
            sqG.connect(lp);

            const sawOsc = offline.createOscillator();
            sawOsc.type = 'sawtooth';
            sawOsc.frequency.setValueAtTime(420, t0);
            sawOsc.frequency.exponentialRampToValueAtTime(145, t0 + 0.011);
            const sawG = offline.createGain();
            sawG.gain.value = 0.44;
            sawOsc.connect(sawG);
            sawG.connect(lp);

            lp.connect(drive);
            drive.connect(pG);
            pG.connect(out);
            sqOsc.start(t0);
            sawOsc.start(t0);
            sqOsc.stop(t0 + 0.016);
            sawOsc.stop(t0 + 0.015);

            // Crisp supersonic muzzle snap per rotary cycle
            const snap = offline.createBufferSource();
            snap.buffer = makeNoiseBuf(offline, whiteData, 0.016, 0.05 + i * 0.13);
            const snapBp = offline.createBiquadFilter();
            snapBp.type = 'bandpass';
            snapBp.frequency.setValueAtTime(2600, t0);
            snapBp.Q.setValueAtTime(1.15, t0);
            const snapG = offline.createGain();
            snapG.gain.setValueAtTime(0.0001, t0);
            snapG.gain.linearRampToValueAtTime(0.76 * amp, t0 + 0.001);
            snapG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.012);
            snap.connect(snapBp);
            snapBp.connect(snapG);
            snapG.connect(out);
            snap.start(t0);
          }

          // Mechanical rotary drive whine / breech buzz
          const whirrOsc = offline.createOscillator();
          whirrOsc.type = 'triangle';
          whirrOsc.frequency.setValueAtTime(1180, 0);
          whirrOsc.frequency.exponentialRampToValueAtTime(980, 0.055);
          const whirrG = offline.createGain();
          whirrG.gain.setValueAtTime(0.0001, 0);
          whirrG.gain.linearRampToValueAtTime(0.24, 0.003);
          whirrG.gain.exponentialRampToValueAtTime(0.0001, 0.058);
          whirrOsc.connect(whirrG);
          whirrG.connect(out);
          whirrOsc.start(0);
          whirrOsc.stop(0.060);

          const tailAir = offline.createBufferSource();
          tailAir.buffer = makeNoiseBuf(offline, whiteData, 0.025, 0.42);
          const tailHp = offline.createBiquadFilter();
          tailHp.type = 'highpass';
          tailHp.frequency.setValueAtTime(3400, 0.01);
          const tailG = offline.createGain();
          tailG.gain.setValueAtTime(0.0001, 0.01);
          tailG.gain.linearRampToValueAtTime(0.28, 0.016);
          tailG.gain.exponentialRampToValueAtTime(0.0001, 0.058);
          tailAir.connect(tailHp);
          tailHp.connect(tailG);
          tailG.connect(out);
          tailAir.start(0.01);

          return offline.startRendering();
        }

        case 'gun_30mm': {
          const dur = 0.105;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // GAU-8 Avenger characteristic guttural ~68 Hz "BRRRT" 3-sub-pulse cluster
          const pulseOffsets = [0.0, 0.0145, 0.029];
          for (let i = 0; i < pulseOffsets.length; i++) {
            const t0 = pulseOffsets[i];
            const amp = i === 0 ? 1.0 : i === 1 ? 0.90 : 0.78;

            const drive = offline.createWaveShaper();
            drive.curve = hardClipCurve;
            drive.oversample = '2x';
            const lp = offline.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.setValueAtTime(760, t0);
            lp.Q.setValueAtTime(1.6, t0);
            const slamG = offline.createGain();
            slamG.gain.setValueAtTime(0.0001, t0);
            slamG.gain.linearRampToValueAtTime(0.88 * amp, t0 + 0.0014);
            slamG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);

            const saw = offline.createOscillator();
            saw.type = 'sawtooth';
            saw.frequency.setValueAtTime(136 - i * 4, t0);
            saw.frequency.exponentialRampToValueAtTime(66, t0 + 0.020);
            const sawG = offline.createGain();
            sawG.gain.value = 0.72;
            saw.connect(sawG);
            sawG.connect(drive);

            const sub = offline.createOscillator();
            sub.type = 'sine';
            sub.frequency.setValueAtTime(95, t0);
            sub.frequency.exponentialRampToValueAtTime(42, t0 + 0.022);
            const subG = offline.createGain();
            subG.gain.value = 0.78;
            sub.connect(subG);
            subG.connect(drive);

            drive.connect(lp);
            lp.connect(slamG);
            slamG.connect(out);
            saw.start(t0);
            sub.start(t0);
            saw.stop(t0 + 0.026);
            sub.stop(t0 + 0.026);

            // Supersonic 30mm muzzle crack
            const crack = offline.createBufferSource();
            crack.buffer = makeNoiseBuf(offline, whiteData, 0.018, 0.31 + i * 0.17);
            const crackBp = offline.createBiquadFilter();
            crackBp.type = 'bandpass';
            crackBp.frequency.setValueAtTime(1900, t0);
            crackBp.frequency.exponentialRampToValueAtTime(680, t0 + 0.015);
            crackBp.Q.setValueAtTime(0.95, t0);
            const crackG = offline.createGain();
            crackG.gain.setValueAtTime(0.0001, t0);
            crackG.gain.linearRampToValueAtTime(0.68 * amp, t0 + 0.0012);
            crackG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.015);
            crack.connect(crackBp);
            crackBp.connect(crackG);
            crackG.connect(out);
            crack.start(t0);
          }

          // Heavy brass/blast body roar
          const blast = offline.createBufferSource();
          blast.buffer = makeNoiseBuf(offline, brownData, 0.088, 0.21);
          const blastBp = offline.createBiquadFilter();
          blastBp.type = 'bandpass';
          blastBp.frequency.setValueAtTime(520, 0);
          blastBp.frequency.exponentialRampToValueAtTime(190, 0.082);
          blastBp.Q.setValueAtTime(0.85, 0);
          const blastDrive = offline.createWaveShaper();
          blastDrive.curve = softClipCurve;
          const blastG = offline.createGain();
          blastG.gain.setValueAtTime(0.0001, 0);
          blastG.gain.linearRampToValueAtTime(0.82, 0.003);
          blastG.gain.exponentialRampToValueAtTime(0.0001, 0.088);
          blast.connect(blastBp);
          blastBp.connect(blastDrive);
          blastDrive.connect(blastG);
          blastG.connect(out);
          blast.start(0);

          // Rotary bolt mechanical clatter
          const boltOsc = offline.createOscillator();
          boltOsc.type = 'square';
          boltOsc.frequency.setValueAtTime(1320, 0.008);
          boltOsc.frequency.exponentialRampToValueAtTime(680, 0.032);
          const boltBp = offline.createBiquadFilter();
          boltBp.type = 'bandpass';
          boltBp.frequency.setValueAtTime(2200, 0.008);
          boltBp.Q.setValueAtTime(2.8, 0.008);
          const boltOscG = offline.createGain();
          boltOscG.gain.setValueAtTime(0.0001, 0.008);
          boltOscG.gain.linearRampToValueAtTime(0.28, 0.010);
          boltOscG.gain.exponentialRampToValueAtTime(0.0001, 0.034);
          boltOsc.connect(boltBp);
          boltBp.connect(boltOscG);
          boltOscG.connect(out);
          boltOsc.start(0.008);
          boltOsc.stop(0.036);

          return offline.startRendering();
        }

        case 'missile_launch_light': {
          const dur = 0.88;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Pyrotechnic igniter snap
          const ign = offline.createBufferSource();
          ign.buffer = makeNoiseBuf(offline, whiteData, 0.048, 0.11);
          const ignBp = offline.createBiquadFilter();
          ignBp.type = 'bandpass';
          ignBp.frequency.setValueAtTime(2300, 0);
          ignBp.frequency.exponentialRampToValueAtTime(780, 0.038);
          ignBp.Q.setValueAtTime(1.0, 0);
          const ignG = offline.createGain();
          ignG.gain.setValueAtTime(0.0001, 0);
          ignG.gain.linearRampToValueAtTime(0.75, 0.002);
          ignG.gain.exponentialRampToValueAtTime(0.0001, 0.038);
          ign.connect(ignBp);
          ignBp.connect(ignG);
          ignG.connect(out);
          ign.start(0);

          const rail = offline.createOscillator();
          rail.type = 'sine';
          rail.frequency.setValueAtTime(185, 0);
          rail.frequency.exponentialRampToValueAtTime(62, 0.045);
          const railG = offline.createGain();
          railG.gain.setValueAtTime(0.0001, 0);
          railG.gain.linearRampToValueAtTime(0.55, 0.003);
          railG.gain.exponentialRampToValueAtTime(0.0001, 0.048);
          rail.connect(railG);
          railG.connect(out);
          rail.start(0);
          rail.stop(0.052);

          // Rocket motor bandpass whoosh (brown + white blend)
          const whooshMix = makeNoiseBuf(offline, brownData, 0.86, 0.25);
          const wCh = whooshMix.getChannelData(0);
          const wStart = Math.floor(0.72 * sr);
          for (let i = 0; i < wCh.length; i++) {
            wCh[i] = clamp(wCh[i] * 0.72 + whiteData[(wStart + i) % noiseLen] * 0.36, -1, 1);
          }
          const whoosh = offline.createBufferSource();
          whoosh.buffer = whooshMix;
          const wBp = offline.createBiquadFilter();
          wBp.type = 'bandpass';
          wBp.frequency.setValueAtTime(300, 0.008);
          wBp.frequency.exponentialRampToValueAtTime(1920, 0.15);
          wBp.frequency.exponentialRampToValueAtTime(490, 0.84);
          wBp.Q.setValueAtTime(1.2, 0.008);
          const wG = offline.createGain();
          wG.gain.setValueAtTime(0.0001, 0.008);
          wG.gain.linearRampToValueAtTime(0.88, 0.040);
          wG.gain.exponentialRampToValueAtTime(0.24, 0.38);
          wG.gain.exponentialRampToValueAtTime(0.0001, 0.85);
          whoosh.connect(wBp);
          wBp.connect(wG);
          wG.connect(out);
          whoosh.start(0.008);

          // High-velocity propellant hiss
          const hiss = offline.createBufferSource();
          hiss.buffer = makeNoiseBuf(offline, whiteData, 0.52, 0.91);
          const hp = offline.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.setValueAtTime(1750, 0.005);
          const hissG = offline.createGain();
          hissG.gain.setValueAtTime(0.0001, 0.005);
          hissG.gain.linearRampToValueAtTime(0.32, 0.022);
          hissG.gain.exponentialRampToValueAtTime(0.0001, 0.50);
          hiss.connect(hp);
          hp.connect(hissG);
          hissG.connect(out);
          hiss.start(0.005);

          return offline.startRendering();
        }

        case 'missile_launch_heavy': {
          const dur = 1.12;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Rail detent thump
          const thump = offline.createOscillator();
          thump.type = 'sine';
          thump.frequency.setValueAtTime(142, 0);
          thump.frequency.exponentialRampToValueAtTime(40, 0.065);
          const thumpG = offline.createGain();
          thumpG.gain.setValueAtTime(0.0001, 0);
          thumpG.gain.linearRampToValueAtTime(0.75, 0.004);
          thumpG.gain.exponentialRampToValueAtTime(0.0001, 0.070);
          thump.connect(thumpG);
          thumpG.connect(out);
          thump.start(0);
          thump.stop(0.074);

          // Saturated ignition crack
          const ign = offline.createBufferSource();
          ign.buffer = makeNoiseBuf(offline, whiteData, 0.06, 0.33);
          const ignBp = offline.createBiquadFilter();
          ignBp.type = 'bandpass';
          ignBp.frequency.setValueAtTime(1550, 0);
          ignBp.frequency.exponentialRampToValueAtTime(520, 0.05);
          ignBp.Q.setValueAtTime(0.9, 0);
          const ignDrive = offline.createWaveShaper();
          ignDrive.curve = softClipCurve;
          const ignG = offline.createGain();
          ignG.gain.setValueAtTime(0.0001, 0);
          ignG.gain.linearRampToValueAtTime(0.82, 0.003);
          ignG.gain.exponentialRampToValueAtTime(0.0001, 0.054);
          ign.connect(ignBp);
          ignBp.connect(ignDrive);
          ignDrive.connect(ignG);
          ignG.connect(out);
          ign.start(0);

          // Dual-band booster whoosh — body
          const body = offline.createBufferSource();
          body.buffer = makeNoiseBuf(offline, brownData, 1.09, 0.45);
          const bodyBp = offline.createBiquadFilter();
          bodyBp.type = 'bandpass';
          bodyBp.frequency.setValueAtTime(185, 0.01);
          bodyBp.frequency.exponentialRampToValueAtTime(1080, 0.21);
          bodyBp.frequency.exponentialRampToValueAtTime(310, 1.06);
          bodyBp.Q.setValueAtTime(0.88, 0.01);
          const bodyDrive = offline.createWaveShaper();
          bodyDrive.curve = softClipCurve;
          const bodyG = offline.createGain();
          bodyG.gain.setValueAtTime(0.0001, 0.01);
          bodyG.gain.linearRampToValueAtTime(0.92, 0.05);
          bodyG.gain.exponentialRampToValueAtTime(0.28, 0.48);
          bodyG.gain.exponentialRampToValueAtTime(0.0001, 1.08);
          body.connect(bodyBp);
          bodyBp.connect(bodyDrive);
          bodyDrive.connect(bodyG);
          bodyG.connect(out);
          body.start(0.01);

          // Dual-band booster whoosh — jet shear
          const shear = offline.createBufferSource();
          shear.buffer = makeNoiseBuf(offline, whiteData, 0.98, 1.02);
          const shearBp = offline.createBiquadFilter();
          shearBp.type = 'bandpass';
          shearBp.frequency.setValueAtTime(680, 0.01);
          shearBp.frequency.exponentialRampToValueAtTime(2450, 0.17);
          shearBp.frequency.exponentialRampToValueAtTime(640, 0.95);
          shearBp.Q.setValueAtTime(1.45, 0.01);
          const shearG = offline.createGain();
          shearG.gain.setValueAtTime(0.0001, 0.01);
          shearG.gain.linearRampToValueAtTime(0.45, 0.045);
          shearG.gain.exponentialRampToValueAtTime(0.12, 0.42);
          shearG.gain.exponentialRampToValueAtTime(0.0001, 0.96);
          shear.connect(shearBp);
          shearBp.connect(shearG);
          shearG.connect(out);
          shear.start(0.01);

          // Exhaust tear
          const tear = offline.createBufferSource();
          tear.buffer = makeNoiseBuf(offline, whiteData, 0.68, 1.55);
          const tearHp = offline.createBiquadFilter();
          tearHp.type = 'highpass';
          tearHp.frequency.setValueAtTime(1350, 0.008);
          const tearG = offline.createGain();
          tearG.gain.setValueAtTime(0.0001, 0.008);
          tearG.gain.linearRampToValueAtTime(0.32, 0.032);
          tearG.gain.exponentialRampToValueAtTime(0.0001, 0.66);
          tear.connect(tearHp);
          tearHp.connect(tearG);
          tearG.connect(out);
          tear.start(0.008);

          return offline.startRendering();
        }

        case 'bomb_release': {
          const dur = 0.24;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Mechanical shackle unlock pings
          const p1 = offline.createOscillator();
          p1.type = 'triangle';
          p1.frequency.setValueAtTime(2450, 0);
          p1.frequency.exponentialRampToValueAtTime(1920, 0.018);
          const p1G = offline.createGain();
          p1G.gain.setValueAtTime(0.0001, 0);
          p1G.gain.linearRampToValueAtTime(0.35, 0.0012);
          p1G.gain.exponentialRampToValueAtTime(0.0001, 0.018);
          p1.connect(p1G);
          p1G.connect(out);
          p1.start(0);
          p1.stop(0.020);

          const p2 = offline.createOscillator();
          p2.type = 'sine';
          p2.frequency.setValueAtTime(1420, 0);
          p2.frequency.exponentialRampToValueAtTime(980, 0.020);
          const p2G = offline.createGain();
          p2G.gain.setValueAtTime(0.0001, 0);
          p2G.gain.linearRampToValueAtTime(0.30, 0.0015);
          p2G.gain.exponentialRampToValueAtTime(0.0001, 0.020);
          p2.connect(p2G);
          p2G.connect(out);
          p2.start(0);
          p2.stop(0.022);

          const clack = offline.createBufferSource();
          clack.buffer = makeNoiseBuf(offline, whiteData, 0.022, 0.61);
          const clackBp = offline.createBiquadFilter();
          clackBp.type = 'bandpass';
          clackBp.frequency.setValueAtTime(2800, 0);
          clackBp.Q.setValueAtTime(2.6, 0);
          const clackG = offline.createGain();
          clackG.gain.setValueAtTime(0.0001, 0);
          clackG.gain.linearRampToValueAtTime(0.45, 0.001);
          clackG.gain.exponentialRampToValueAtTime(0.0001, 0.018);
          clack.connect(clackBp);
          clackBp.connect(clackG);
          clackG.connect(out);
          clack.start(0);

          // Pneumatic ejector piston thump
          const ej = offline.createOscillator();
          ej.type = 'sine';
          ej.frequency.setValueAtTime(128, 0.004);
          ej.frequency.exponentialRampToValueAtTime(38, 0.13);
          const ejG = offline.createGain();
          ejG.gain.setValueAtTime(0.0001, 0.004);
          ejG.gain.linearRampToValueAtTime(0.78, 0.009);
          ejG.gain.exponentialRampToValueAtTime(0.0001, 0.135);
          ej.connect(ejG);
          ejG.connect(out);
          ej.start(0.004);
          ej.stop(0.14);

          // Brief airflow separation puff
          const puff = offline.createBufferSource();
          puff.buffer = makeNoiseBuf(offline, brownData, 0.21, 0.85);
          const puffBp = offline.createBiquadFilter();
          puffBp.type = 'bandpass';
          puffBp.frequency.setValueAtTime(460, 0.012);
          puffBp.frequency.exponentialRampToValueAtTime(200, 0.21);
          puffBp.Q.setValueAtTime(0.95, 0.012);
          const puffG = offline.createGain();
          puffG.gain.setValueAtTime(0.0001, 0.012);
          puffG.gain.linearRampToValueAtTime(0.42, 0.030);
          puffG.gain.exponentialRampToValueAtTime(0.0001, 0.215);
          puff.connect(puffBp);
          puffBp.connect(puffG);
          puffG.connect(out);
          puff.start(0.012);

          return offline.startRendering();
        }

        case 'flare_pop': {
          const dur = 0.34;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Sharp pyrotechnic squib cartridge pop
          const popSrc = offline.createBufferSource();
          popSrc.buffer = makeNoiseBuf(offline, whiteData, 0.024, 0.14);
          const popBp = offline.createBiquadFilter();
          popBp.type = 'bandpass';
          popBp.frequency.setValueAtTime(1850, 0);
          popBp.frequency.exponentialRampToValueAtTime(620, 0.018);
          popBp.Q.setValueAtTime(1.2, 0);
          const popG = offline.createGain();
          popG.gain.setValueAtTime(0.0001, 0);
          popG.gain.linearRampToValueAtTime(0.95, 0.0012);
          popG.gain.exponentialRampToValueAtTime(0.0001, 0.019);
          popSrc.connect(popBp);
          popBp.connect(popG);
          popG.connect(out);
          popSrc.start(0);

          // Ejection tube canister thump
          const thump = offline.createOscillator();
          thump.type = 'triangle';
          thump.frequency.setValueAtTime(215, 0);
          thump.frequency.exponentialRampToValueAtTime(78, 0.036);
          const thumpG = offline.createGain();
          thumpG.gain.setValueAtTime(0.0001, 0);
          thumpG.gain.linearRampToValueAtTime(0.62, 0.0018);
          thumpG.gain.exponentialRampToValueAtTime(0.0001, 0.040);
          thump.connect(thumpG);
          thumpG.connect(out);
          thump.start(0);
          thump.stop(0.044);

          // Magnesium ignition sizzle & fizz tail
          const sizzle = offline.createBufferSource();
          sizzle.buffer = makeNoiseBuf(offline, whiteData, 0.31, 0.72);
          const szHp = offline.createBiquadFilter();
          szHp.type = 'highpass';
          szHp.frequency.setValueAtTime(2800, 0.008);
          const szG = offline.createGain();
          szG.gain.setValueAtTime(0.0001, 0.008);
          szG.gain.linearRampToValueAtTime(0.36, 0.022);
          szG.gain.exponentialRampToValueAtTime(0.0001, 0.31);
          sizzle.connect(szHp);
          szHp.connect(szG);
          szG.connect(out);
          sizzle.start(0.008);

          const crackle = offline.createBufferSource();
          crackle.buffer = makeNoiseBuf(offline, whiteData, 0.28, 1.38);
          const crBp = offline.createBiquadFilter();
          crBp.type = 'bandpass';
          crBp.frequency.setValueAtTime(4600, 0.014);
          crBp.Q.setValueAtTime(2.4, 0.014);
          const crG = offline.createGain();
          crG.gain.setValueAtTime(0.0001, 0.014);
          crG.gain.linearRampToValueAtTime(0.24, 0.032);
          crG.gain.exponentialRampToValueAtTime(0.0001, 0.29);
          crackle.connect(crBp);
          crBp.connect(crG);
          crG.connect(out);
          crackle.start(0.014);

          return offline.startRendering();
        }

        case 'impact_cannon': {
          const dur = 0.28;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Snappy HEI surface crack
          const crack = offline.createBufferSource();
          crack.buffer = makeNoiseBuf(offline, whiteData, 0.032, 0.22);
          const crackBp = offline.createBiquadFilter();
          crackBp.type = 'bandpass';
          crackBp.frequency.setValueAtTime(2650, 0);
          crackBp.frequency.exponentialRampToValueAtTime(880, 0.026);
          crackBp.Q.setValueAtTime(0.9, 0);
          const crackG = offline.createGain();
          crackG.gain.setValueAtTime(0.0001, 0);
          crackG.gain.linearRampToValueAtTime(0.88, 0.0018);
          crackG.gain.exponentialRampToValueAtTime(0.0001, 0.028);
          crack.connect(crackBp);
          crackBp.connect(crackG);
          crackG.connect(out);
          crack.start(0);

          // Compact punch
          const pSine = offline.createOscillator();
          pSine.type = 'sine';
          pSine.frequency.setValueAtTime(160, 0);
          pSine.frequency.exponentialRampToValueAtTime(44, 0.13);
          const pTri = offline.createOscillator();
          pTri.type = 'triangle';
          pTri.frequency.setValueAtTime(155, 0);
          pTri.frequency.exponentialRampToValueAtTime(42, 0.11);
          const pTriG = offline.createGain();
          pTriG.gain.value = 0.4;
          const pGain = offline.createGain();
          pGain.gain.setValueAtTime(0.0001, 0);
          pGain.gain.linearRampToValueAtTime(0.75, 0.004);
          pGain.gain.exponentialRampToValueAtTime(0.0001, 0.135);
          pSine.connect(pGain);
          pTri.connect(pTriG);
          pTriG.connect(pGain);
          pGain.connect(out);
          pSine.start(0);
          pTri.start(0);
          pSine.stop(0.14);
          pTri.stop(0.12);

          // Short dirt/shrapnel puff
          const puff = offline.createBufferSource();
          puff.buffer = makeNoiseBuf(offline, brownData, 0.25, 0.41);
          const puffLp = offline.createBiquadFilter();
          puffLp.type = 'lowpass';
          puffLp.frequency.setValueAtTime(820, 0.008);
          puffLp.frequency.exponentialRampToValueAtTime(210, 0.25);
          const puffG = offline.createGain();
          puffG.gain.setValueAtTime(0.0001, 0.008);
          puffG.gain.linearRampToValueAtTime(0.58, 0.016);
          puffG.gain.exponentialRampToValueAtTime(0.0001, 0.255);
          puff.connect(puffLp);
          puffLp.connect(puffG);
          puffG.connect(out);
          puff.start(0.008);

          // 2 high-band shrapnel ticks
          const tickTimes = [0.045, 0.095];
          const tickFreqs = [3400, 2650];
          for (let i = 0; i < tickTimes.length; i++) {
            const t0 = tickTimes[i];
            const s = offline.createBufferSource();
            s.buffer = makeNoiseBuf(offline, whiteData, 0.025, 0.7 + i * 0.3);
            const f = offline.createBiquadFilter();
            f.type = 'bandpass';
            f.frequency.setValueAtTime(tickFreqs[i], t0);
            f.Q.setValueAtTime(2.4, t0);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, t0);
            g.gain.linearRampToValueAtTime(0.28, t0 + 0.002);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.022);
            s.connect(f);
            f.connect(g);
            g.connect(out);
            s.start(t0);
          }

          return offline.startRendering();
        }

        case 'explosion_missile': {
          const dur = 1.50;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // High-explosive warhead crack -> hard-clipper
          const crackDrive = offline.createWaveShaper();
          crackDrive.curve = hardClipCurve;
          crackDrive.oversample = '2x';
          const crackGain = offline.createGain();
          crackGain.gain.setValueAtTime(0.0001, 0);
          crackGain.gain.linearRampToValueAtTime(0.95, 0.0015);
          crackGain.gain.exponentialRampToValueAtTime(0.0001, 0.050);

          const c1 = offline.createBufferSource();
          c1.buffer = makeNoiseBuf(offline, whiteData, 0.056, 0.17);
          const c1Bp = offline.createBiquadFilter();
          c1Bp.type = 'bandpass';
          c1Bp.frequency.setValueAtTime(3250, 0);
          c1Bp.frequency.exponentialRampToValueAtTime(860, 0.048);
          c1Bp.Q.setValueAtTime(0.75, 0);
          c1.connect(c1Bp);
          c1Bp.connect(crackDrive);

          const c2 = offline.createBufferSource();
          c2.buffer = makeNoiseBuf(offline, whiteData, 0.044, 0.62);
          const c2Hp = offline.createBiquadFilter();
          c2Hp.type = 'highpass';
          c2Hp.frequency.setValueAtTime(2000, 0);
          const c2G = offline.createGain();
          c2G.gain.value = 0.62;
          c2.connect(c2Hp);
          c2Hp.connect(c2G);
          c2G.connect(crackDrive);

          crackDrive.connect(crackGain);
          crackGain.connect(out);
          c1.start(0);
          c2.start(0);

          // Metallic casing fragmentation ring-shatter (4 high-Q inharmonic modes)
          const fragDrive = offline.createWaveShaper();
          fragDrive.curve = softClipCurve;
          fragDrive.oversample = '2x';
          const fragOut = offline.createGain();
          fragOut.gain.value = 0.52;
          fragDrive.connect(fragOut);
          fragOut.connect(out);

          const fragModes = [
            { f: 780, q: 7.5, d: 0.16, g: 0.28 },
            { f: 1480, q: 8.2, d: 0.14, g: 0.26 },
            { f: 2560, q: 9.0, d: 0.12, g: 0.24 },
            { f: 3880, q: 10.0, d: 0.10, g: 0.20 },
          ];
          for (const fm of fragModes) {
            const osc = offline.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(fm.f, 0.002);
            osc.frequency.exponentialRampToValueAtTime(fm.f * 0.82, 0.002 + fm.d);
            const bp = offline.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(fm.f, 0.002);
            bp.Q.setValueAtTime(fm.q, 0.002);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, 0.002);
            g.gain.linearRampToValueAtTime(fm.g, 0.004);
            g.gain.exponentialRampToValueAtTime(0.0001, 0.002 + fm.d);
            osc.connect(bp);
            bp.connect(g);
            g.connect(fragDrive);
            osc.start(0.002);
            osc.stop(0.005 + fm.d);
          }

          // Tight punchy sub-bass pressure wave
          const pDrive = offline.createWaveShaper();
          pDrive.curve = softClipCurve;
          pDrive.oversample = '2x';
          const pGain = offline.createGain();
          pGain.gain.setValueAtTime(0.0001, 0.002);
          pGain.gain.linearRampToValueAtTime(0.95, 0.007);
          pGain.gain.exponentialRampToValueAtTime(0.28, 0.20);
          pGain.gain.exponentialRampToValueAtTime(0.0001, 0.52);

          const pSine = offline.createOscillator();
          pSine.type = 'sine';
          pSine.frequency.setValueAtTime(155, 0.002);
          pSine.frequency.exponentialRampToValueAtTime(42, 0.12);
          pSine.frequency.exponentialRampToValueAtTime(28, 0.50);

          const pTri = offline.createOscillator();
          pTri.type = 'triangle';
          pTri.frequency.setValueAtTime(148, 0.002);
          pTri.frequency.exponentialRampToValueAtTime(38, 0.34);
          const pTriG = offline.createGain();
          pTriG.gain.value = 0.40;

          pSine.connect(pDrive);
          pTri.connect(pTriG);
          pTriG.connect(pDrive);
          pDrive.connect(pGain);
          pGain.connect(out);
          pSine.start(0.002);
          pTri.start(0.002);
          pSine.stop(0.53);
          pTri.stop(0.36);

          // Focused blast body
          const body = offline.createBufferSource();
          body.buffer = makeNoiseBuf(offline, brownData, 1.45, 0.15);
          const bodyLp = offline.createBiquadFilter();
          bodyLp.type = 'lowpass';
          bodyLp.frequency.setValueAtTime(1480, 0.008);
          bodyLp.frequency.exponentialRampToValueAtTime(320, 0.36);
          bodyLp.frequency.exponentialRampToValueAtTime(78, 1.45);
          bodyLp.Q.setValueAtTime(1.25, 0.008);
          const bodyG = offline.createGain();
          bodyG.gain.setValueAtTime(0.0001, 0.008);
          bodyG.gain.linearRampToValueAtTime(0.86, 0.020);
          bodyG.gain.exponentialRampToValueAtTime(0.24, 0.50);
          bodyG.gain.exponentialRampToValueAtTime(0.0001, 1.45);
          body.connect(bodyLp);
          bodyLp.connect(bodyG);
          bodyG.connect(out);
          body.start(0.008);

          // 4 crisp high-speed shrapnel snaps
          const shrap = [
            { t: 0.055, f: 3900, d: 0.028 },
            { t: 0.125, f: 2750, d: 0.036 },
            { t: 0.215, f: 4350, d: 0.026 },
            { t: 0.33, f: 3100, d: 0.032 },
          ];
          for (let i = 0; i < shrap.length; i++) {
            const s = shrap[i];
            const src = offline.createBufferSource();
            src.buffer = makeNoiseBuf(offline, whiteData, s.d + 0.01, 1.1 + i * 0.45);
            const f = offline.createBiquadFilter();
            f.type = 'bandpass';
            f.frequency.setValueAtTime(s.f, s.t);
            f.Q.setValueAtTime(1.9 + i * 0.4, s.t);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, s.t);
            g.gain.linearRampToValueAtTime(0.26, s.t + 0.0025);
            g.gain.exponentialRampToValueAtTime(0.0001, s.t + s.d);
            src.connect(f);
            f.connect(g);
            g.connect(out);
            src.start(s.t);
          }

          return offline.startRendering();
        }

        case 'explosion_bomb': {
          const dur = 3.05;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Supersonic shock crack (< 1.2ms attack) -> hard-clipper
          const crack = offline.createBufferSource();
          crack.buffer = makeNoiseBuf(offline, whiteData, 0.080, 0.09);
          const crackBp = offline.createBiquadFilter();
          crackBp.type = 'bandpass';
          crackBp.frequency.setValueAtTime(2800, 0);
          crackBp.frequency.exponentialRampToValueAtTime(580, 0.068);
          crackBp.Q.setValueAtTime(0.72, 0);
          const crackDrive = offline.createWaveShaper();
          crackDrive.curve = hardClipCurve;
          crackDrive.oversample = '2x';
          const crackG = offline.createGain();
          crackG.gain.setValueAtTime(0.0001, 0);
          crackG.gain.linearRampToValueAtTime(0.96, 0.0012);
          crackG.gain.exponentialRampToValueAtTime(0.0001, 0.072);
          crack.connect(crackBp);
          crackBp.connect(crackDrive);
          crackDrive.connect(crackG);
          crackG.connect(out);
          crack.start(0);

          // Chest-rattling sub-bass pressure wave (25-85 Hz)
          const subDrive = offline.createWaveShaper();
          subDrive.curve = softClipCurve;
          subDrive.oversample = '2x';
          const subG = offline.createGain();
          subG.gain.setValueAtTime(0.0001, 0.003);
          subG.gain.linearRampToValueAtTime(1.0, 0.010);
          subG.gain.exponentialRampToValueAtTime(0.38, 0.38);
          subG.gain.exponentialRampToValueAtTime(0.0001, 1.22);

          const subSine = offline.createOscillator();
          subSine.type = 'sine';
          subSine.frequency.setValueAtTime(96, 0.003);
          subSine.frequency.exponentialRampToValueAtTime(32, 0.18);
          subSine.frequency.exponentialRampToValueAtTime(25, 1.20);

          const subTri = offline.createOscillator();
          subTri.type = 'triangle';
          subTri.frequency.setValueAtTime(84, 0.003);
          subTri.frequency.exponentialRampToValueAtTime(28, 0.72);
          const triMix = offline.createGain();
          triMix.gain.value = 0.42;

          subSine.connect(subDrive);
          subTri.connect(triMix);
          triMix.connect(subDrive);
          subDrive.connect(subG);
          subG.connect(out);
          subSine.start(0.003);
          subTri.start(0.003);
          subSine.stop(1.24);
          subTri.stop(0.76);

          // Fireball roar (wave-shaped 220-900 Hz)
          const roar = offline.createBufferSource();
          roar.buffer = makeNoiseBuf(offline, brownData, 1.05, 0.41);
          const roarBp = offline.createBiquadFilter();
          roarBp.type = 'bandpass';
          roarBp.frequency.setValueAtTime(900, 0.010);
          roarBp.frequency.exponentialRampToValueAtTime(220, 0.96);
          roarBp.Q.setValueAtTime(0.78, 0.010);
          const roarDrive = offline.createWaveShaper();
          roarDrive.curve = softClipCurve;
          const roarG = offline.createGain();
          roarG.gain.setValueAtTime(0.0001, 0.010);
          roarG.gain.linearRampToValueAtTime(0.78, 0.030);
          roarG.gain.exponentialRampToValueAtTime(0.0001, 0.98);
          roar.connect(roarBp);
          roarBp.connect(roarDrive);
          roarDrive.connect(roarG);
          roarG.connect(out);
          roar.start(0.010);

          // Primary resonant low-pass thunder/debris tail
          const rumble = offline.createBufferSource();
          rumble.buffer = makeNoiseBuf(offline, brownData, 3.00, 0.12);
          const rLp = offline.createBiquadFilter();
          rLp.type = 'lowpass';
          rLp.frequency.setValueAtTime(1120, 0.015);
          rLp.frequency.exponentialRampToValueAtTime(240, 0.85);
          rLp.frequency.exponentialRampToValueAtTime(48, 3.00);
          rLp.Q.setValueAtTime(1.22, 0.015);
          const rG = offline.createGain();
          rG.gain.setValueAtTime(0.0001, 0.015);
          rG.gain.linearRampToValueAtTime(0.88, 0.032);
          rG.gain.exponentialRampToValueAtTime(0.30, 0.98);
          rG.gain.exponentialRampToValueAtTime(0.0001, 3.00);
          rumble.connect(rLp);
          rLp.connect(rG);
          rG.connect(out);
          rumble.start(0.015);

          // 3 staggered outdoor canyon/terrain echo tails
          const echoes = [
            { t0: 0.20, end: 2.38, fStart: 540, fEnd: 72, gain: 0.44, off: 0.55 },
            { t0: 0.48, end: 2.72, fStart: 360, fEnd: 56, gain: 0.32, off: 1.15 },
            { t0: 0.82, end: 3.00, fStart: 220, fEnd: 46, gain: 0.22, off: 1.85 },
          ];
          for (const e of echoes) {
            const eDur = e.end - e.t0;
            const eSrc = offline.createBufferSource();
            eSrc.buffer = makeNoiseBuf(offline, brownData, eDur + 0.02, e.off);
            const eLp = offline.createBiquadFilter();
            eLp.type = 'lowpass';
            eLp.frequency.setValueAtTime(e.fStart, e.t0);
            eLp.frequency.exponentialRampToValueAtTime(e.fEnd, e.end);
            eLp.Q.setValueAtTime(0.9, e.t0);
            const eG = offline.createGain();
            eG.gain.setValueAtTime(0.0001, e.t0);
            eG.gain.linearRampToValueAtTime(e.gain, e.t0 + 0.08);
            eG.gain.exponentialRampToValueAtTime(0.0001, e.end);
            eSrc.connect(eLp);
            eLp.connect(eG);
            eG.connect(out);
            eSrc.start(e.t0);
          }

          // 6 staggered debris fallout crackles
          const debris = [
            { t: 0.10, f: 2450, q: 1.7, d: 0.036, g: 0.20 },
            { t: 0.23, f: 3900, q: 2.2, d: 0.030, g: 0.16 },
            { t: 0.41, f: 1680, q: 1.6, d: 0.048, g: 0.18 },
            { t: 0.62, f: 3150, q: 2.5, d: 0.034, g: 0.14 },
            { t: 0.84, f: 2050, q: 2.1, d: 0.042, g: 0.11 },
            { t: 1.08, f: 4050, q: 2.8, d: 0.028, g: 0.09 },
          ];
          for (let i = 0; i < debris.length; i++) {
            const d = debris[i];
            const src = offline.createBufferSource();
            src.buffer = makeNoiseBuf(offline, whiteData, d.d + 0.015, 0.35 + i * 0.38);
            const f = offline.createBiquadFilter();
            f.type = 'bandpass';
            f.frequency.setValueAtTime(d.f, d.t);
            f.Q.setValueAtTime(d.q, d.t);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, d.t);
            g.gain.linearRampToValueAtTime(d.g, d.t + 0.003);
            g.gain.exponentialRampToValueAtTime(0.0001, d.t + d.d);
            src.connect(f);
            f.connect(g);
            g.connect(out);
            src.start(d.t);
          }

          return offline.startRendering();
        }

        case 'explosion_jdam': {
          const dur = 4.35;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Layer 1: Double-pulse supersonic thermobaric shock crack
          const crack1 = offline.createBufferSource();
          crack1.buffer = makeNoiseBuf(offline, whiteData, 0.065, 0.07);
          const c1Bp = offline.createBiquadFilter();
          c1Bp.type = 'bandpass';
          c1Bp.frequency.setValueAtTime(3400, 0);
          c1Bp.frequency.exponentialRampToValueAtTime(720, 0.055);
          c1Bp.Q.setValueAtTime(0.68, 0);
          const c1Drive = offline.createWaveShaper();
          c1Drive.curve = hardClipCurve;
          c1Drive.oversample = '2x';
          const c1G = offline.createGain();
          c1G.gain.setValueAtTime(0.0001, 0);
          c1G.gain.linearRampToValueAtTime(0.98, 0.0011);
          c1G.gain.exponentialRampToValueAtTime(0.0001, 0.058);
          crack1.connect(c1Bp);
          c1Bp.connect(c1Drive);
          c1Drive.connect(c1G);
          c1G.connect(out);
          crack1.start(0);

          const crack2 = offline.createBufferSource();
          crack2.buffer = makeNoiseBuf(offline, whiteData, 0.14, 0.37);
          const c2Bp = offline.createBiquadFilter();
          c2Bp.type = 'bandpass';
          c2Bp.frequency.setValueAtTime(1500, 0.018);
          c2Bp.frequency.exponentialRampToValueAtTime(300, 0.145);
          c2Bp.Q.setValueAtTime(0.75, 0.018);
          const c2Drive = offline.createWaveShaper();
          c2Drive.curve = softClipCurve;
          const c2G = offline.createGain();
          c2G.gain.setValueAtTime(0.0001, 0.018);
          c2G.gain.linearRampToValueAtTime(0.95, 0.024);
          c2G.gain.exponentialRampToValueAtTime(0.0001, 0.15);
          crack2.connect(c2Bp);
          c2Bp.connect(c2Drive);
          c2Drive.connect(c2G);
          c2G.connect(out);
          crack2.start(0.018);

          // Layer 2: Massive chest-rattling sustained sub-bass pressure wave (25-85 Hz)
          const subDrive = offline.createWaveShaper();
          subDrive.curve = softClipCurve;
          subDrive.oversample = '2x';
          const subG = offline.createGain();
          subG.gain.setValueAtTime(0.0001, 0.004);
          subG.gain.linearRampToValueAtTime(1.0, 0.014);
          subG.gain.exponentialRampToValueAtTime(0.55, 0.45);
          subG.gain.exponentialRampToValueAtTime(0.18, 1.15);
          subG.gain.exponentialRampToValueAtTime(0.0001, 1.90);

          const subSine = offline.createOscillator();
          subSine.type = 'sine';
          subSine.frequency.setValueAtTime(85, 0.004);
          subSine.frequency.exponentialRampToValueAtTime(34, 0.24);
          subSine.frequency.exponentialRampToValueAtTime(24, 1.85);

          const subTri = offline.createOscillator();
          subTri.type = 'triangle';
          subTri.frequency.setValueAtTime(82, 0.004);
          subTri.frequency.exponentialRampToValueAtTime(30, 0.42);
          subTri.frequency.exponentialRampToValueAtTime(24, 1.65);
          const subTriG = offline.createGain();
          subTriG.gain.value = 0.46;

          const punchSine = offline.createOscillator();
          punchSine.type = 'sine';
          punchSine.frequency.setValueAtTime(82, 0.004);
          punchSine.frequency.exponentialRampToValueAtTime(48, 0.35);
          const punchG = offline.createGain();
          punchG.gain.setValueAtTime(0.0001, 0.004);
          punchG.gain.linearRampToValueAtTime(0.48, 0.012);
          punchG.gain.exponentialRampToValueAtTime(0.0001, 0.42);

          subSine.connect(subDrive);
          subTri.connect(subTriG);
          subTriG.connect(subDrive);
          subDrive.connect(subG);
          subG.connect(out);
          punchSine.connect(punchG);
          punchG.connect(out);
          subSine.start(0.004);
          subTri.start(0.004);
          punchSine.start(0.004);
          subSine.stop(1.92);
          subTri.stop(1.70);
          punchSine.stop(0.44);

          // Layer 3: Colossal combustion fireball roar (120-950 Hz)
          const roarMix = makeNoiseBuf(offline, brownData, 1.72, 0.22);
          const rmCh = roarMix.getChannelData(0);
          const rwStart = Math.floor(0.51 * sr);
          for (let i = 0; i < rmCh.length; i++) {
            rmCh[i] = clamp(rmCh[i] * 0.78 + whiteData[(rwStart + i) % noiseLen] * 0.28, -1, 1);
          }
          const roar = offline.createBufferSource();
          roar.buffer = roarMix;
          const roarBp = offline.createBiquadFilter();
          roarBp.type = 'bandpass';
          roarBp.frequency.setValueAtTime(950, 0.012);
          roarBp.frequency.exponentialRampToValueAtTime(320, 0.65);
          roarBp.frequency.exponentialRampToValueAtTime(120, 1.66);
          roarBp.Q.setValueAtTime(0.72, 0.012);
          const roarDrive = offline.createWaveShaper();
          roarDrive.curve = softClipCurve;
          const roarG = offline.createGain();
          roarG.gain.setValueAtTime(0.0001, 0.012);
          roarG.gain.linearRampToValueAtTime(0.92, 0.042);
          roarG.gain.exponentialRampToValueAtTime(0.32, 0.85);
          roarG.gain.exponentialRampToValueAtTime(0.0001, 1.68);
          roar.connect(roarBp);
          roarBp.connect(roarDrive);
          roarDrive.connect(roarG);
          roarG.connect(out);
          roar.start(0.012);

          // Layer 4: Extended 4.35s rolling valley thunder & heavy structural debris tail
          const mainTail = offline.createBufferSource();
          mainTail.buffer = makeNoiseBuf(offline, brownData, 4.28, 0.05);
          const mtLp = offline.createBiquadFilter();
          mtLp.type = 'lowpass';
          mtLp.frequency.setValueAtTime(860, 0.025);
          mtLp.frequency.exponentialRampToValueAtTime(190, 1.5);
          mtLp.frequency.exponentialRampToValueAtTime(42, 4.30);
          mtLp.Q.setValueAtTime(1.15, 0.025);
          const mtG = offline.createGain();
          mtG.gain.setValueAtTime(0.0001, 0.025);
          mtG.gain.linearRampToValueAtTime(0.90, 0.065);
          mtG.gain.exponentialRampToValueAtTime(0.36, 1.45);
          mtG.gain.exponentialRampToValueAtTime(0.0001, 4.30);
          mainTail.connect(mtLp);
          mtLp.connect(mtG);
          mtG.connect(out);
          mainTail.start(0.025);

          const thunderSwells = [
            { t0: 0.28, end: 3.10, fStart: 460, fEnd: 62, gain: 0.50, off: 0.44 },
            { t0: 0.65, end: 3.65, fStart: 320, fEnd: 52, gain: 0.40, off: 1.05 },
            { t0: 1.12, end: 4.05, fStart: 220, fEnd: 44, gain: 0.30, off: 1.72 },
            { t0: 1.65, end: 4.30, fStart: 155, fEnd: 38, gain: 0.22, off: 2.18 },
          ];
          for (const e of thunderSwells) {
            const eDur = e.end - e.t0;
            const eSrc = offline.createBufferSource();
            eSrc.buffer = makeNoiseBuf(offline, brownData, eDur + 0.02, e.off);
            const eLp = offline.createBiquadFilter();
            eLp.type = 'lowpass';
            eLp.frequency.setValueAtTime(e.fStart, e.t0);
            eLp.frequency.exponentialRampToValueAtTime(e.fEnd, e.end);
            eLp.Q.setValueAtTime(0.92, e.t0);
            const eG = offline.createGain();
            eG.gain.setValueAtTime(0.0001, e.t0);
            eG.gain.linearRampToValueAtTime(e.gain, e.t0 + 0.14);
            eG.gain.exponentialRampToValueAtTime(0.0001, e.end);
            eSrc.connect(eLp);
            eLp.connect(eG);
            eG.connect(out);
            eSrc.start(e.t0);
          }

          const debris = [
            { t: 0.14, f: 2200, q: 1.5, d: 0.048, g: 0.24 },
            { t: 0.29, f: 3450, q: 2.0, d: 0.036, g: 0.20 },
            { t: 0.48, f: 1450, q: 1.4, d: 0.058, g: 0.22 },
            { t: 0.72, f: 2800, q: 2.2, d: 0.044, g: 0.18 },
            { t: 1.02, f: 1850, q: 1.8, d: 0.052, g: 0.16 },
            { t: 1.38, f: 3650, q: 2.6, d: 0.034, g: 0.14 },
            { t: 1.80, f: 1220, q: 1.7, d: 0.062, g: 0.12 },
            { t: 2.25, f: 2450, q: 2.4, d: 0.045, g: 0.10 },
          ];
          for (let i = 0; i < debris.length; i++) {
            const d = debris[i];
            const src = offline.createBufferSource();
            src.buffer = makeNoiseBuf(offline, whiteData, d.d + 0.015, 0.25 + i * 0.31);
            const f = offline.createBiquadFilter();
            f.type = 'bandpass';
            f.frequency.setValueAtTime(d.f, d.t);
            f.Q.setValueAtTime(d.q, d.t);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, d.t);
            g.gain.linearRampToValueAtTime(d.g, d.t + 0.004);
            g.gain.exponentialRampToValueAtTime(0.0001, d.t + d.d);
            src.connect(f);
            f.connect(g);
            g.connect(out);
            src.start(d.t);
          }

          return offline.startRendering();
        }

        case 'explosion_kamikaze': {
          const dur = 2.00;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Metallic shatter & crunch — 4 inharmonic ringing modes
          const metalDrive = offline.createWaveShaper();
          metalDrive.curve = hardClipCurve;
          metalDrive.oversample = '2x';
          const metalOut = offline.createGain();
          metalOut.gain.setValueAtTime(0.7, 0);
          metalDrive.connect(metalOut);
          metalOut.connect(out);

          const modes = [
            { f: 590, type: 'sawtooth' as OscillatorType, q: 6.5, d: 0.15, g: 0.28 },
            { f: 1115, type: 'triangle' as OscillatorType, q: 7.5, d: 0.14, g: 0.26 },
            { f: 1890, type: 'sawtooth' as OscillatorType, q: 8.8, d: 0.12, g: 0.22 },
            { f: 2960, type: 'triangle' as OscillatorType, q: 9.8, d: 0.11, g: 0.18 },
          ];
          for (const m of modes) {
            const osc = offline.createOscillator();
            osc.type = m.type;
            osc.frequency.setValueAtTime(m.f, 0);
            osc.frequency.exponentialRampToValueAtTime(m.f * 0.78, m.d);
            const bp = offline.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(m.f, 0);
            bp.frequency.exponentialRampToValueAtTime(m.f * 0.8, m.d);
            bp.Q.setValueAtTime(m.q, 0);
            const mg = offline.createGain();
            mg.gain.setValueAtTime(0.0001, 0);
            mg.gain.linearRampToValueAtTime(m.g, 0.002);
            mg.gain.exponentialRampToValueAtTime(0.0001, m.d);
            osc.connect(bp);
            bp.connect(mg);
            mg.connect(metalDrive);
            osc.start(0);
            osc.stop(m.d + 0.01);
          }

          // Jagged tearing-metal bursts (0ms, 16ms, 38ms)
          const tears = [0.0, 0.016, 0.038];
          for (let i = 0; i < tears.length; i++) {
            const t0 = tears[i];
            const src = offline.createBufferSource();
            src.buffer = makeNoiseBuf(offline, whiteData, 0.034, 0.2 + i * 0.41);
            const bp = offline.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(2800 - i * 350, t0);
            bp.frequency.exponentialRampToValueAtTime(1400, t0 + 0.028);
            bp.Q.setValueAtTime(1.8, t0);
            const hp = offline.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.setValueAtTime(2200, t0);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, t0);
            g.gain.linearRampToValueAtTime(0.46 - i * 0.09, t0 + 0.0018);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.030);
            src.connect(bp);
            bp.connect(hp);
            hp.connect(g);
            g.connect(out);
            src.start(t0);
          }

          // Instantaneous warhead/fuel detonation
          const blastCrack = offline.createBufferSource();
          blastCrack.buffer = makeNoiseBuf(offline, whiteData, 0.056, 0.77);
          const bcBp = offline.createBiquadFilter();
          bcBp.type = 'bandpass';
          bcBp.frequency.setValueAtTime(2650, 0.005);
          bcBp.frequency.exponentialRampToValueAtTime(680, 0.053);
          bcBp.Q.setValueAtTime(0.75, 0.005);
          const bcG = offline.createGain();
          bcG.gain.setValueAtTime(0.0001, 0.005);
          bcG.gain.linearRampToValueAtTime(0.92, 0.007);
          bcG.gain.exponentialRampToValueAtTime(0.0001, 0.053);
          blastCrack.connect(bcBp);
          bcBp.connect(bcG);
          bcG.connect(out);
          blastCrack.start(0.005);

          const slamDrive = offline.createWaveShaper();
          slamDrive.curve = softClipCurve;
          slamDrive.oversample = '2x';
          const slamG = offline.createGain();
          slamG.gain.setValueAtTime(0.0001, 0.005);
          slamG.gain.linearRampToValueAtTime(0.96, 0.010);
          slamG.gain.exponentialRampToValueAtTime(0.28, 0.22);
          slamG.gain.exponentialRampToValueAtTime(0.0001, 0.60);

          const slamSine = offline.createOscillator();
          slamSine.type = 'sine';
          slamSine.frequency.setValueAtTime(162, 0.005);
          slamSine.frequency.exponentialRampToValueAtTime(30, 0.14);
          const slamSaw = offline.createOscillator();
          slamSaw.type = 'sawtooth';
          slamSaw.frequency.setValueAtTime(120, 0.005);
          slamSaw.frequency.exponentialRampToValueAtTime(29, 0.18);
          const slamSawG = offline.createGain();
          slamSawG.gain.value = 0.34;
          slamSine.connect(slamDrive);
          slamSaw.connect(slamSawG);
          slamSawG.connect(slamDrive);
          slamDrive.connect(slamG);
          slamG.connect(out);
          slamSine.start(0.005);
          slamSaw.start(0.005);
          slamSine.stop(0.62);
          slamSaw.stop(0.45);

          // Fireball tail
          const tail = offline.createBufferSource();
          tail.buffer = makeNoiseBuf(offline, brownData, 1.94, 0.33);
          const tailLp = offline.createBiquadFilter();
          tailLp.type = 'lowpass';
          tailLp.frequency.setValueAtTime(1180, 0.015);
          tailLp.frequency.exponentialRampToValueAtTime(68, 1.95);
          tailLp.Q.setValueAtTime(1.1, 0.015);
          const tailG = offline.createGain();
          tailG.gain.setValueAtTime(0.0001, 0.015);
          tailG.gain.linearRampToValueAtTime(0.84, 0.032);
          tailG.gain.exponentialRampToValueAtTime(0.24, 0.65);
          tailG.gain.exponentialRampToValueAtTime(0.0001, 1.95);
          tail.connect(tailLp);
          tailLp.connect(tailG);
          tailG.connect(out);
          tail.start(0.015);

          // 5 high-Q metallic shrapnel pings
          const pings = [
            { t: 0.09, f: 1420, q: 7.2, d: 0.12, g: 0.22 },
            { t: 0.18, f: 3250, q: 9.5, d: 0.09, g: 0.18 },
            { t: 0.29, f: 980, q: 6.4, d: 0.14, g: 0.20 },
            { t: 0.44, f: 2480, q: 8.6, d: 0.11, g: 0.15 },
            { t: 0.61, f: 3820, q: 10.6, d: 0.08, g: 0.13 },
          ];
          for (const p of pings) {
            const pOsc = offline.createOscillator();
            pOsc.type = 'triangle';
            pOsc.frequency.setValueAtTime(p.f, p.t);
            pOsc.frequency.exponentialRampToValueAtTime(p.f * 0.9, p.t + p.d);
            const pBp = offline.createBiquadFilter();
            pBp.type = 'bandpass';
            pBp.frequency.setValueAtTime(p.f, p.t);
            pBp.Q.setValueAtTime(p.q, p.t);
            const pG = offline.createGain();
            pG.gain.setValueAtTime(0.0001, p.t);
            pG.gain.linearRampToValueAtTime(p.g, p.t + 0.002);
            pG.gain.exponentialRampToValueAtTime(0.0001, p.t + p.d);
            pOsc.connect(pBp);
            pBp.connect(pG);
            pG.connect(out);
            pOsc.start(p.t);
            pOsc.stop(p.t + p.d + 0.01);
          }

          return offline.startRendering();
        }

        case 'airframe_impact': {
          const dur = 0.36;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Airframe thud
          const thud = offline.createOscillator();
          thud.type = 'sine';
          thud.frequency.setValueAtTime(145, 0);
          thud.frequency.exponentialRampToValueAtTime(29, 0.25);
          const thudG = offline.createGain();
          thudG.gain.setValueAtTime(0.0001, 0);
          thudG.gain.linearRampToValueAtTime(0.86, 0.005);
          thudG.gain.exponentialRampToValueAtTime(0.0001, 0.26);
          thud.connect(thudG);
          thudG.connect(out);
          thud.start(0);
          thud.stop(0.28);

          // Surface scrape burst
          const scrape = offline.createBufferSource();
          scrape.buffer = makeNoiseBuf(offline, whiteData, 0.28, 0.53);
          const sBp = offline.createBiquadFilter();
          sBp.type = 'bandpass';
          sBp.frequency.setValueAtTime(1500, 0);
          sBp.frequency.exponentialRampToValueAtTime(280, 0.27);
          sBp.Q.setValueAtTime(1.1, 0);
          const sG = offline.createGain();
          sG.gain.setValueAtTime(0.0001, 0);
          sG.gain.linearRampToValueAtTime(0.72, 0.004);
          sG.gain.exponentialRampToValueAtTime(0.0001, 0.275);
          scrape.connect(sBp);
          sBp.connect(sG);
          sG.connect(out);
          scrape.start(0);

          return offline.startRendering();
        }

        case 'target_lock': {
          const dur = 0.24;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          const toneLp = offline.createBiquadFilter();
          toneLp.type = 'lowpass';
          toneLp.frequency.setValueAtTime(3600, 0);
          toneLp.Q.setValueAtTime(0.85, 0);
          toneLp.connect(out);

          // Pulse 1: crisp tactical acquisition chirp (0.000s -> 0.064s)
          const p1Osc = offline.createOscillator();
          p1Osc.type = 'sine';
          p1Osc.frequency.setValueAtTime(1280, 0);
          p1Osc.frequency.exponentialRampToValueAtTime(1360, 0.012);
          const p1Harm = offline.createOscillator();
          p1Harm.type = 'triangle';
          p1Harm.frequency.setValueAtTime(2040, 0);
          const p1HarmG = offline.createGain();
          p1HarmG.gain.value = 0.28;
          const p1G = offline.createGain();
          p1G.gain.setValueAtTime(0.0001, 0);
          p1G.gain.linearRampToValueAtTime(0.72, 0.0025);
          p1G.gain.exponentialRampToValueAtTime(0.0001, 0.064);
          p1Osc.connect(p1G);
          p1Harm.connect(p1HarmG);
          p1HarmG.connect(p1G);
          p1G.connect(toneLp);
          p1Osc.start(0);
          p1Harm.start(0);
          p1Osc.stop(0.066);
          p1Harm.stop(0.066);

          // Pulse 2: solid avionics lock-on confirmation chime (0.078s -> 0.222s)
          const p2Osc = offline.createOscillator();
          p2Osc.type = 'sine';
          p2Osc.frequency.setValueAtTime(1760, 0.078);
          const p2Sub = offline.createOscillator();
          p2Sub.type = 'sine';
          p2Sub.frequency.setValueAtTime(880, 0.078);
          const p2SubG = offline.createGain();
          p2SubG.gain.value = 0.26;
          const p2Ping = offline.createOscillator();
          p2Ping.type = 'triangle';
          p2Ping.frequency.setValueAtTime(2640, 0.078);
          const p2PingG = offline.createGain();
          p2PingG.gain.setValueAtTime(0.22, 0.078);
          p2PingG.gain.exponentialRampToValueAtTime(0.0001, 0.148);
          const p2G = offline.createGain();
          p2G.gain.setValueAtTime(0.0001, 0.078);
          p2G.gain.linearRampToValueAtTime(0.86, 0.081);
          p2G.gain.setValueAtTime(0.70, 0.150);
          p2G.gain.exponentialRampToValueAtTime(0.0001, 0.222);
          p2Osc.connect(p2G);
          p2Sub.connect(p2SubG);
          p2SubG.connect(p2G);
          p2Ping.connect(p2PingG);
          p2PingG.connect(p2G);
          p2G.connect(toneLp);
          p2Osc.start(0.078);
          p2Sub.start(0.078);
          p2Ping.start(0.078);
          p2Osc.stop(0.226);
          p2Sub.stop(0.226);
          p2Ping.stop(0.152);

          return offline.startRendering();
        }
      }
    };

    let renderedCount = 0;
    for (const type of WEAPON_SOUND_ORDER) {
      if (this.disposed) return;
      try {
        const rendered = await renderRecipe(type);
        if (this.disposed) return;
        finalizeBakedBuffer(rendered, 0.92, 0.014);
        this.weaponBuffers.set(type, rendered);
        renderedCount++;
      } catch {
        // Keep baking the remaining munition buffers
      }
    }

    if (renderedCount > 0) {
      this.prebakeReady = true;
    }

    // Pre-bake stereo outdoor valley/canyon Impulse Response (1.65s) for ConvolverNode
    if (!this.disposed) {
      try {
        const irDur = 1.65;
        const irOffline = new OfflineCtx(2, Math.ceil(irDur * sr), sr);
        const irLen = irOffline.length;
        const irBuf = irOffline.createBuffer(2, irLen, sr);
        const chL = irBuf.getChannelData(0);
        const chR = irBuf.getChannelData(1);

        // Decorrelated diffuse valley decay noise
        for (let i = 0; i < irLen; i++) {
          const t = i / sr;
          const env = Math.pow(Math.max(0, 1 - t / irDur), 2.3);
          const attack = Math.min(1, t / 0.018);
          chL[i] = (rng() * 2 - 1) * env * attack * 0.42;
          chR[i] = (rng() * 2 - 1) * env * attack * 0.42;
        }

        // Staggered stereo early canyon reflections
        const reflections = [
          { t: 0.065, gL: 0.62, gR: 0.28 },
          { t: 0.118, gL: 0.26, gR: 0.56 },
          { t: 0.195, gL: 0.46, gR: 0.34 },
          { t: 0.285, gL: 0.24, gR: 0.40 },
          { t: 0.410, gL: 0.30, gR: 0.22 },
        ];
        for (const r of reflections) {
          const idx = Math.floor(r.t * sr);
          const spread = Math.floor(0.010 * sr);
          for (let k = 0; k < spread && idx + k < irLen; k++) {
            const w = Math.sin((k / spread) * Math.PI);
            const n = (rng() * 2 - 1) * 0.5 + 0.5;
            chL[idx + k] += r.gL * w * n;
            chR[idx + k] += r.gR * w * (1 - n * 0.35);
          }
        }

        // Shape IR through highpass (55 Hz, keeps sub-bass clean in dry signal) + sweeping lowpass (1450 -> 260 Hz)
        const irSrc = irOffline.createBufferSource();
        irSrc.buffer = irBuf;
        const irHp = irOffline.createBiquadFilter();
        irHp.type = 'highpass';
        irHp.frequency.setValueAtTime(55, 0);
        const irLp = irOffline.createBiquadFilter();
        irLp.type = 'lowpass';
        irLp.frequency.setValueAtTime(1450, 0);
        irLp.frequency.exponentialRampToValueAtTime(260, irDur);
        irLp.Q.setValueAtTime(0.75, 0);
        irSrc.connect(irHp);
        irHp.connect(irLp);
        irLp.connect(irOffline.destination);
        irSrc.start(0);

        const renderedIr = await irOffline.startRendering();
        if (!this.disposed) {
          let peak = 0;
          for (let c = 0; c < renderedIr.numberOfChannels; c++) {
            const d = renderedIr.getChannelData(c);
            for (let i = 0; i < d.length; i++) {
              const a = Math.abs(d[i]);
              if (a > peak) peak = a;
            }
          }
          if (peak > 0.001) {
            const sc = 0.55 / peak;
            for (let c = 0; c < renderedIr.numberOfChannels; c++) {
              const d = renderedIr.getChannelData(c);
              for (let i = 0; i < d.length; i++) {
                d[i] = clamp(d[i] * sc, -1, 1);
              }
            }
          }
          this.valleyIrBuffer = renderedIr;
        }
      } catch {
        // Safely continue without reverb IR if offline render fails
      }
    }

    this.syncBuffersToContextSampleRate();
  }

  private syncBuffersToContextSampleRate(): void {
    if (this.disposed || !this.ctx) return;
    const ctx = this.ctx;
    for (const [key, buf] of this.weaponBuffers.entries()) {
      if (buf.sampleRate !== ctx.sampleRate) {
        this.weaponBuffers.set(key, ensureBufferSampleRate(buf, ctx));
      }
    }
    if (this.valleyIrBuffer && this.valleyIrBuffer.sampleRate !== ctx.sampleRate) {
      this.valleyIrBuffer = ensureBufferSampleRate(this.valleyIrBuffer, ctx);
    }
    if (
      this.reverbConvolver &&
      this.valleyIrBuffer &&
      this.reverbConvolver.buffer !== this.valleyIrBuffer
    ) {
      this.reverbConvolver.buffer = this.valleyIrBuffer;
    }
  }

  private yieldFrame(): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = window.setTimeout(finish, 34);
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          window.clearTimeout(timer);
          finish();
        });
      }
    });
  }

  public async ensureResumed(timeoutMs = 400): Promise<boolean> {
    if (this.disposed) return false;
    if (!this.initialized) {
      this.initGraph();
    }
    if (!this.ctx) return false;
    if (this.ctx.state === 'running') return true;

    const ctx = this.ctx;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer =
        typeof window !== 'undefined'
          ? window.setTimeout(finish, Math.max(50, timeoutMs))
          : setTimeout(finish, Math.max(50, timeoutMs));
      ctx
        .resume()
        .catch(() => {
          // Autoplay may remain blocked without a direct user gesture
        })
        .finally(() => {
          clearTimeout(timer);
          finish();
        });
    });

    return (ctx.state as AudioContextState) === 'running';
  }

  public async warmUpWeaponPipeline(): Promise<void> {
    if (this.disposed) return;
    if (!this.initialized) {
      this.initGraph();
    }
    this.syncBuffersToContextSampleRate();

    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;

    const allWeaponsCached =
      this.prebakeReady && this.weaponBuffers.size >= WEAPON_SOUND_ORDER.length;
    if (this.warmedContext === ctx && this.spatialWarmedUp && allWeaponsCached) {
      return;
    }
    if (this.warmUpInFlight) {
      return this.warmUpInFlight;
    }

    this.warmUpInFlight = (async () => {
      const outNode = this.compressor ?? ctx.destination;
      const tempNodes: AudioNode[] = [];
      const tempSources: AudioBufferSourceNode[] = [];

      try {
        const now = ctx.currentTime;
        // Use -80 dB (0.0001) instead of 0 so browsers do NOT bypass HRTF/Convolver/filter DSP graphs
        const silentGain = ctx.createGain();
        silentGain.gain.setValueAtTime(0.0001, now);
        silentGain.connect(outNode);
        tempNodes.push(silentGain);

        const burstSec = 0.035;
        const primeBuffer = (buf: AudioBuffer | null | undefined) => {
          if (!buf) return;
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(silentGain);
          src.start(now, 0, Math.min(burstSec, buf.duration));
          tempNodes.push(src);
          tempSources.push(src);
        };

        for (const buf of this.weaponBuffers.values()) {
          primeBuffer(buf);
        }
        primeBuffer(this.noiseBuffer);
        primeBuffer(this.brownNoiseBuffer);

        const spatialBuf =
          this.weaponBuffers.get('gun_20mm') ??
          this.noiseBuffer ??
          (() => {
            const len = Math.max(1, Math.ceil(ctx.sampleRate * burstSec));
            const micro = ctx.createBuffer(1, len, ctx.sampleRate);
            micro.getChannelData(0)[0] = 1e-4;
            return micro;
          })();

        const spatialSrc = ctx.createBufferSource();
        spatialSrc.buffer = spatialBuf;
        tempNodes.push(spatialSrc);
        tempSources.push(spatialSrc);

        const airFilter = ctx.createBiquadFilter();
        airFilter.type = 'lowpass';
        airFilter.frequency.setValueAtTime(4200, now);
        airFilter.Q.setValueAtTime(0.72, now);
        tempNodes.push(airFilter);

        const panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        if (panner.positionX) {
          panner.positionX.value = this.listenerX;
          panner.positionY.value = this.listenerY;
          panner.positionZ.value = this.listenerZ - 10;
        } else {
          panner.setPosition(this.listenerX, this.listenerY, this.listenerZ - 10);
        }
        tempNodes.push(panner);

        spatialSrc.connect(airFilter);
        airFilter.connect(panner);

        if (this.reverbConvolver?.buffer) {
          // Route directly through the REAL shared ConvolverNode at -80 dB so its FFT partitions initialize
          panner.connect(silentGain);
          const revSend = ctx.createGain();
          revSend.gain.setValueAtTime(0.0001, now);
          tempNodes.push(revSend);
          panner.connect(revSend);
          revSend.connect(this.reverbConvolver);
        } else {
          const tempConvolver = ctx.createConvolver();
          if (this.valleyIrBuffer) {
            tempConvolver.buffer = ensureBufferSampleRate(this.valleyIrBuffer, ctx);
          } else {
            const tinyIr = ctx.createBuffer(
              2,
              Math.max(2, Math.floor(ctx.sampleRate * 0.005)),
              ctx.sampleRate
            );
            tinyIr.getChannelData(0)[0] = 1e-4;
            tinyIr.getChannelData(1)[0] = 1e-4;
            tempConvolver.buffer = tinyIr;
          }
          tempNodes.push(tempConvolver);
          panner.connect(tempConvolver);
          tempConvolver.connect(silentGain);
        }

        spatialSrc.start(now, 0, Math.min(burstSec, spatialBuf.duration));

        await new Promise<void>((resolve) => {
          if (typeof window !== 'undefined') {
            window.setTimeout(resolve, 60);
          } else {
            setTimeout(resolve, 60);
          }
        });

        const hasFullWeaponCache =
          this.prebakeReady && this.weaponBuffers.size >= WEAPON_SOUND_ORDER.length;
        if (ctx.state === 'running' && hasFullWeaponCache && Boolean(this.reverbConvolver?.buffer)) {
          this.spatialWarmedUp = true;
          this.warmedContext = ctx;
        }
      } catch {
        // Never block gameplay if HRTF/Convolver warm-up fails on restricted hardware
      } finally {
        for (const s of tempSources) {
          try {
            s.stop();
          } catch {
            // Ignore already stopped source
          }
        }
        for (const n of tempNodes) {
          try {
            n.disconnect();
          } catch {
            // Ignore disconnect errors
          }
        }
      }
    })().finally(() => {
      this.warmUpInFlight = null;
    });

    return this.warmUpInFlight;
  }

  public async prewarmForFlight(
    onStage?: (stage: string, pct: number) => void
  ): Promise<void> {
    if (this.disposed) return;

    // Initiate AudioContext creation + resume synchronously inside user gesture stack
    const resumePromise = this.ensureResumed(400);
    onStage?.('Ses motoru hazırlanıyor…', 15);
    if (onStage) {
      await this.yieldFrame();
    }
    await resumePromise;
    if (this.disposed) return;

    await this.prebakeWeaponSounds();
    if (this.disposed) return;
    this.syncBuffersToContextSampleRate();
    onStage?.('Ses motoru hazırlanıyor…', 35);

    onStage?.('Ses önbelleği ısıtılıyor…', 45);
    if (onStage) {
      await this.yieldFrame();
    }
    if (this.disposed) return;

    await this.warmUpWeaponPipeline();
    if (this.disposed) return;
    onStage?.('Ses önbelleği ısıtılıyor…', 65);
  }

  public warmUp(): void {
    void this.warmUpWeaponPipeline();
  }

  public unlock(): void {
    if (this.disposed) return;

    if (!this.initialized) {
      this.initGraph();
    }

    if (!this.prebakeReady && !this.prebakePromise) {
      void this.prebakeWeaponSounds();
    }

    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume()
          .then(() => {
            this.warmUp();
          })
          .catch(() => {
            // Browser may require another user gesture
          });
      } else if (this.ctx.state === 'running') {
        this.warmUp();
      }
    }
  }

  public stopAllWeaponVoices(): void {
    const lingering = this.activeVoices.slice();
    for (const v of lingering) {
      try {
        v.source.stop();
      } catch {
        // Ignore already stopped or unstarted source
      }
      v.release();
    }
    this.activeVoices = [];
    this.activeVoicesByType.clear();
  }

  public updateListener(
    px: number,
    py: number,
    pz: number,
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number
  ): void {
    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      !Number.isFinite(pz) ||
      !Number.isFinite(fx) ||
      !Number.isFinite(fy) ||
      !Number.isFinite(fz) ||
      !Number.isFinite(ux) ||
      !Number.isFinite(uy) ||
      !Number.isFinite(uz)
    ) {
      return;
    }
    this.listenerX = px;
    this.listenerY = py;
    this.listenerZ = pz;

    if (!this.ctx) return;
    const listener = this.ctx.listener;
    if (listener.positionX && listener.forwardX && listener.upX) {
      listener.positionX.value = px;
      listener.positionY.value = py;
      listener.positionZ.value = pz;
      listener.forwardX.value = fx;
      listener.forwardY.value = fy;
      listener.forwardZ.value = fz;
      listener.upX.value = ux;
      listener.upY.value = uy;
      listener.upZ.value = uz;
    } else if (typeof listener.setPosition === 'function' && typeof listener.setOrientation === 'function') {
      listener.setPosition(px, py, pz);
      listener.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  private hardZeroGain(gainNode: GainNode | null, now: number): void {
    if (!gainNode) return;
    gainNode.gain.cancelScheduledValues(now);
    gainNode.gain.setValueAtTime(0, now);
  }

  /**
   * Immediately cancels scheduled ramps and mutes every engine/wind/static bus to prevent cross-mode bleed.
   */
  public silenceAll(): void {
    this.spinLevel = 0;
    this.jetSpool = 0;
    this.turbopropSpool = 0;
    this.propwashPhase = 0;

    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.hardZeroGain(this.quadBus, now);
    this.hardZeroGain(this.motorBus, now);
    this.hardZeroGain(this.propNoiseGain, now);
    this.hardZeroGain(this.turbopropBus, now);
    this.hardZeroGain(this.jetBus, now);
    this.hardZeroGain(this.jetExhaustGain, now);
    this.hardZeroGain(this.jetAbGain, now);
    this.hardZeroGain(this.windGain, now);
    this.hardZeroGain(this.windShearGain, now);
    this.hardZeroGain(this.staticGain, now);
    this.stopAllWeaponVoices();
  }

  /**
   * Switches the active audio synthesis bus and immediately zeros all other buses & smoothing states.
   */
  public configureProfile(profile: AircraftAudioProfile, aircraftId?: AircraftId): void {
    this.activeProfile = profile;
    if (aircraftId) {
      this.activeAircraftId = aircraftId;
    }
    this.silenceAll();
  }

  private initGraph(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Gentle output DynamicsCompressor to keep explosions punchy without digital clipping
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, ctx.currentTime);
    compressor.knee.setValueAtTime(18, ctx.currentTime);
    compressor.ratio.setValueAtTime(6, ctx.currentTime);
    compressor.attack.setValueAtTime(0.003, ctx.currentTime);
    compressor.release.setValueAtTime(0.22, ctx.currentTime);
    compressor.connect(ctx.destination);
    this.compressor = compressor;

    // Shared outdoor valley/canyon ConvolverNode reverb bus
    const reverbConvolver = ctx.createConvolver();
    if (this.valleyIrBuffer) {
      this.valleyIrBuffer = ensureBufferSampleRate(this.valleyIrBuffer, ctx);
      reverbConvolver.buffer = this.valleyIrBuffer;
    }
    const reverbReturnGain = ctx.createGain();
    reverbReturnGain.gain.value = 0.85;
    reverbConvolver.connect(reverbReturnGain);
    reverbReturnGain.connect(compressor);
    this.reverbConvolver = reverbConvolver;
    this.reverbReturnGain = reverbReturnGain;

    if (typeof ctx.createMediaStreamDestination === 'function') {
      const dest = ctx.createMediaStreamDestination();
      compressor.connect(dest);
      this.mediaStreamDest = dest;
    }

    const curveLen = 512;
    const curve = new Float32Array(new ArrayBuffer(curveLen * 4));
    for (let i = 0; i < curveLen; i++) {
      const x = (i * 2) / (curveLen - 1) - 1;
      curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2);
    }
    this.softClipCurve = curve;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0;
    masterGain.connect(compressor);
    this.masterGain = masterGain;

    // Shared 2-second white noise buffer
    const bufferSize = ctx.sampleRate * 2;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = noiseBuffer;

    // Shared 3-second brown/pink-weighted low rumble noise buffer
    const brownLen = ctx.sampleRate * 3;
    const brownBuffer = ctx.createBuffer(1, brownLen, ctx.sampleRate);
    const bData = brownBuffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < brownLen; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.045 * white) / 1.045;
      bData[i] = clamp(lastOut * 3.8 + white * 0.14, -1, 1);
    }
    this.brownNoiseBuffer = brownBuffer;

    // =========================================================================
    // BUS 1: Quadcopter / Kamikaze Pusher
    // =========================================================================
    const quadBus = ctx.createGain();
    quadBus.gain.value = 0;
    quadBus.connect(masterGain);
    this.quadBus = quadBus;

    const motorBus = ctx.createGain();
    motorBus.gain.value = 0;
    motorBus.connect(quadBus);
    this.motorBus = motorBus;

    const motorFilter = ctx.createBiquadFilter();
    motorFilter.type = 'lowpass';
    motorFilter.frequency.value = 600;
    motorFilter.Q.value = 2.4;
    motorFilter.connect(motorBus);
    this.motorFilter = motorFilter;

    const oscPrimary = ctx.createOscillator();
    oscPrimary.type = 'sawtooth';
    oscPrimary.frequency.value = 120;
    const gPrimary = ctx.createGain();
    gPrimary.gain.value = 0.14;
    oscPrimary.connect(gPrimary);
    gPrimary.connect(motorFilter);
    oscPrimary.start();
    this.oscPrimary = oscPrimary;

    const oscDetune = ctx.createOscillator();
    oscDetune.type = 'sawtooth';
    oscDetune.frequency.value = 118.2;
    const gDetune = ctx.createGain();
    gDetune.gain.value = 0.11;
    oscDetune.connect(gDetune);
    gDetune.connect(motorFilter);
    oscDetune.start();
    this.oscDetune = oscDetune;

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = 'triangle';
    oscHarmonic.frequency.value = 244;
    const gHarmonic = ctx.createGain();
    gHarmonic.gain.value = 0.1;
    oscHarmonic.connect(gHarmonic);
    gHarmonic.connect(motorFilter);
    oscHarmonic.start();
    this.oscHarmonic = oscHarmonic;

    const propNoiseSource = ctx.createBufferSource();
    propNoiseSource.buffer = noiseBuffer;
    propNoiseSource.loop = true;

    const propNoiseFilter = ctx.createBiquadFilter();
    propNoiseFilter.type = 'bandpass';
    propNoiseFilter.frequency.value = 700;
    propNoiseFilter.Q.value = 1.6;

    const propNoiseGain = ctx.createGain();
    propNoiseGain.gain.value = 0;

    propNoiseSource.connect(propNoiseFilter);
    propNoiseFilter.connect(propNoiseGain);
    propNoiseGain.connect(motorBus);
    propNoiseSource.start();

    this.propNoiseSource = propNoiseSource;
    this.propNoiseFilter = propNoiseFilter;
    this.propNoiseGain = propNoiseGain;

    // =========================================================================
    // BUS 2: Turboprop (MQ-9 Reaper)
    // =========================================================================
    const turbopropBus = ctx.createGain();
    turbopropBus.gain.value = 0;
    turbopropBus.connect(masterGain);
    this.turbopropBus = turbopropBus;

    const tpBladeOsc = ctx.createOscillator();
    tpBladeOsc.type = 'sawtooth';
    tpBladeOsc.frequency.value = 60;
    const tpBladeFilter = ctx.createBiquadFilter();
    tpBladeFilter.type = 'lowpass';
    tpBladeFilter.frequency.value = 200;
    tpBladeFilter.Q.value = 1.4;
    const tpBladeGain = ctx.createGain();
    tpBladeGain.gain.value = 0.24;
    tpBladeOsc.connect(tpBladeFilter);
    tpBladeFilter.connect(tpBladeGain);
    tpBladeGain.connect(turbopropBus);
    tpBladeOsc.start();
    this.tpBladeOsc = tpBladeOsc;
    this.tpBladeFilter = tpBladeFilter;

    const tpTurbineOsc = ctx.createOscillator();
    tpTurbineOsc.type = 'sine';
    tpTurbineOsc.frequency.value = 680;
    const tpTurbineGain = ctx.createGain();
    tpTurbineGain.gain.value = 0.04;
    tpTurbineOsc.connect(tpTurbineGain);
    tpTurbineGain.connect(turbopropBus);
    tpTurbineOsc.start();
    this.tpTurbineOsc = tpTurbineOsc;
    this.tpTurbineGain = tpTurbineGain;

    const tpAirSource = ctx.createBufferSource();
    tpAirSource.buffer = brownBuffer;
    tpAirSource.loop = true;
    const tpAirFilter = ctx.createBiquadFilter();
    tpAirFilter.type = 'bandpass';
    tpAirFilter.frequency.value = 260;
    tpAirFilter.Q.value = 0.85;
    const tpAirGain = ctx.createGain();
    tpAirGain.gain.value = 0;
    tpAirSource.connect(tpAirFilter);
    tpAirFilter.connect(tpAirGain);
    tpAirGain.connect(turbopropBus);
    tpAirSource.start();
    this.tpAirSource = tpAirSource;
    this.tpAirFilter = tpAirFilter;
    this.tpAirGain = tpAirGain;

    // =========================================================================
    // BUS 3: Jet Turbine & Afterburner (F-16C, F-22A, A-10C)
    // =========================================================================
    const jetBus = ctx.createGain();
    jetBus.gain.value = 0;
    jetBus.connect(masterGain);
    this.jetBus = jetBus;

    const jetCoreOsc = ctx.createOscillator();
    jetCoreOsc.type = 'sine';
    jetCoreOsc.frequency.value = 460;
    const jetCoreGain = ctx.createGain();
    jetCoreGain.gain.value = 0.065;
    jetCoreOsc.connect(jetCoreGain);
    jetCoreGain.connect(jetBus);
    jetCoreOsc.start();
    this.jetCoreOsc = jetCoreOsc;
    this.jetCoreGain = jetCoreGain;

    const jetFanOsc = ctx.createOscillator();
    jetFanOsc.type = 'triangle';
    jetFanOsc.frequency.value = 230;
    const jetFanFilter = ctx.createBiquadFilter();
    jetFanFilter.type = 'bandpass';
    jetFanFilter.frequency.value = 320;
    jetFanFilter.Q.value = 1.2;
    const jetFanGain = ctx.createGain();
    jetFanGain.gain.value = 0.075;
    jetFanOsc.connect(jetFanFilter);
    jetFanFilter.connect(jetFanGain);
    jetFanGain.connect(jetBus);
    jetFanOsc.start();
    this.jetFanOsc = jetFanOsc;
    this.jetFanGain = jetFanGain;

    const jetExhaustSource = ctx.createBufferSource();
    jetExhaustSource.buffer = brownBuffer;
    jetExhaustSource.loop = true;
    const jetExhaustFilter = ctx.createBiquadFilter();
    jetExhaustFilter.type = 'lowpass';
    jetExhaustFilter.frequency.value = 520;
    jetExhaustFilter.Q.value = 0.9;
    const jetExhaustGain = ctx.createGain();
    jetExhaustGain.gain.value = 0;
    jetExhaustSource.connect(jetExhaustFilter);
    jetExhaustFilter.connect(jetExhaustGain);
    jetExhaustGain.connect(jetBus);
    jetExhaustSource.start();
    this.jetExhaustSource = jetExhaustSource;
    this.jetExhaustFilter = jetExhaustFilter;
    this.jetExhaustGain = jetExhaustGain;

    // Dedicated Afterburner Roar Layer (brown + white blend -> bandpass -> soft clip)
    const jetAbSource = ctx.createBufferSource();
    jetAbSource.buffer = brownBuffer;
    jetAbSource.loop = true;
    const jetAbFilter = ctx.createBiquadFilter();
    jetAbFilter.type = 'bandpass';
    jetAbFilter.frequency.value = 240;
    jetAbFilter.Q.value = 0.65;
    const jetAbDrive = ctx.createWaveShaper();
    jetAbDrive.curve = curve;
    jetAbDrive.oversample = '2x';
    const jetAbGain = ctx.createGain();
    jetAbGain.gain.value = 0;
    jetAbSource.connect(jetAbFilter);
    jetAbFilter.connect(jetAbDrive);
    jetAbDrive.connect(jetAbGain);
    jetAbGain.connect(jetBus);
    jetAbSource.start();
    this.jetAbSource = jetAbSource;
    this.jetAbFilter = jetAbFilter;
    this.jetAbDrive = jetAbDrive;
    this.jetAbGain = jetAbGain;

    // --- Analog Static / Crackle Layer (FPV / Kamikaze only) ---
    const staticNoiseSource = ctx.createBufferSource();
    staticNoiseSource.buffer = noiseBuffer;
    staticNoiseSource.loop = true;

    const staticFilter = ctx.createBiquadFilter();
    staticFilter.type = 'bandpass';
    staticFilter.frequency.value = 2200;
    staticFilter.Q.value = 0.9;

    const staticGain = ctx.createGain();
    staticGain.gain.value = 0;

    staticNoiseSource.connect(staticFilter);
    staticFilter.connect(staticGain);
    staticGain.connect(masterGain);
    staticNoiseSource.start();

    this.staticNoiseSource = staticNoiseSource;
    this.staticFilter = staticFilter;
    this.staticGain = staticGain;

    // --- High-Speed Wind Rush / Airflow Shear Layer ---
    const windNoiseSource = ctx.createBufferSource();
    windNoiseSource.buffer = noiseBuffer;
    windNoiseSource.loop = true;

    const windBandpass = ctx.createBiquadFilter();
    windBandpass.type = 'bandpass';
    windBandpass.frequency.value = 320;
    windBandpass.Q.value = 0.72;

    const windLowpass = ctx.createBiquadFilter();
    windLowpass.type = 'lowpass';
    windLowpass.frequency.value = 900;

    const windGain = ctx.createGain();
    windGain.gain.value = 0;

    windNoiseSource.connect(windBandpass);
    windBandpass.connect(windLowpass);
    windLowpass.connect(windGain);
    windGain.connect(masterGain);

    const windShearFilter = ctx.createBiquadFilter();
    windShearFilter.type = 'bandpass';
    windShearFilter.frequency.value = 1100;
    windShearFilter.Q.value = 2.8;

    const windShearGain = ctx.createGain();
    windShearGain.gain.value = 0;

    windNoiseSource.connect(windShearFilter);
    windShearFilter.connect(windShearGain);
    windShearGain.connect(masterGain);

    windNoiseSource.start();

    this.windNoiseSource = windNoiseSource;
    this.windBandpass = windBandpass;
    this.windLowpass = windLowpass;
    this.windGain = windGain;
    this.windShearFilter = windShearFilter;
    this.windShearGain = windShearGain;

    this.initialized = true;
    this.syncBuffersToContextSampleRate();
  }

  public update(params: AudioUpdateParams): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    if (this.ctx.state !== 'running') return;

    const desiredProfile = params.audioProfile ?? this.activeProfile;
    if (desiredProfile !== this.activeProfile) {
      this.configureProfile(desiredProfile, params.aircraftId);
    } else if (params.aircraftId) {
      this.activeAircraftId = params.aircraftId;
    }

    const now = this.ctx.currentTime;
    const safeDt = Math.max(0.001, Math.min(params.dt, 0.1));

    const targetMaster = params.active ? this.masterVolume : 0;
    this.masterGain.gain.setTargetAtTime(targetMaster, now, 0.05);

    if (!params.active) {
      this.hardZeroGain(this.quadBus, now);
      this.hardZeroGain(this.turbopropBus, now);
      this.hardZeroGain(this.jetBus, now);
      this.hardZeroGain(this.staticGain, now);
      this.hardZeroGain(this.windGain, now);
      this.hardZeroGain(this.windShearGain, now);
      return;
    }

    const thr = clamp(params.throttle, 0, 1);
    const load = clamp(params.angularLoad, 0, 1.5);
    const ab = clamp(params.afterburner ?? 0, 0, 1);
    const speedFactor = clamp(params.speedKmh / 180, 0, 1);

    if (this.activeProfile === 'jet') {
      // Strictly isolate non-jet buses at zero
      this.hardZeroGain(this.quadBus, now);
      this.hardZeroGain(this.motorBus, now);
      this.hardZeroGain(this.propNoiseGain, now);
      this.hardZeroGain(this.turbopropBus, now);
      this.hardZeroGain(this.staticGain, now);

      const targetSpool = params.motorsArmed ? 0.25 + thr * 0.75 : 0;
      const spoolRate = params.motorsArmed ? 2.4 : 1.4;
      this.jetSpool += (targetSpool - this.jetSpool) * (1 - Math.exp(-spoolRate * safeDt));
      if (!params.motorsArmed && this.jetSpool < 0.004) this.jetSpool = 0;

      const isA10 = this.activeAircraftId === 'a10c';
      const coreBase = isA10 ? 240 : 340;
      const coreSpan = isA10 ? 440 : 620;
      const fanBase = isA10 ? 125 : 170;
      const fanSpan = isA10 ? 190 : 270;

      this.jetCoreOsc?.frequency.setTargetAtTime(coreBase + this.jetSpool * coreSpan, now, 0.06);
      this.jetCoreGain?.gain.setTargetAtTime(this.jetSpool * (isA10 ? 0.06 : 0.07), now, 0.06);

      this.jetFanOsc?.frequency.setTargetAtTime(fanBase + this.jetSpool * fanSpan, now, 0.06);
      this.jetFanGain?.gain.setTargetAtTime(this.jetSpool * (isA10 ? 0.095 : 0.07), now, 0.06);

      const exhaustCutoff = (isA10 ? 200 : 240) + this.jetSpool * (isA10 ? 640 : 910) + ab * 320;
      this.jetExhaustFilter?.frequency.setTargetAtTime(exhaustCutoff, now, 0.06);
      const exhaustVol = this.jetSpool * (0.18 + thr * 0.24 + load * 0.04);
      this.jetExhaustGain?.gain.setTargetAtTime(exhaustVol, now, 0.05);

      const abActive = params.motorsArmed && !isA10 && ab > 0.02;
      this.jetAbFilter?.frequency.setTargetAtTime(110 + ab * 350, now, 0.05);
      this.jetAbGain?.gain.setTargetAtTime(abActive ? ab * 0.34 : 0, now, 0.05);

      this.jetBus?.gain.setTargetAtTime(this.jetSpool * this.motorVolume, now, 0.05);

      // Balanced subtle wind rush (~70% quieter max gain so turbine/AB stay clean & non-fatiguing)
      const wf = clamp((params.speedKmh - 180) / 900, 0, 1);
      const wc = wf * wf;
      this.windBandpass?.frequency.setTargetAtTime(220 + wf * 340, now, 0.08);
      this.windLowpass?.frequency.setTargetAtTime(420 + wf * 780, now, 0.08);
      this.windGain?.gain.setTargetAtTime(wc * 0.09, now, 0.08);
      this.windShearFilter?.frequency.setTargetAtTime(680 + wf * 540, now, 0.08);
      this.windShearGain?.gain.setTargetAtTime(wc * 0.018, now, 0.08);
      return;
    }

    if (this.activeProfile === 'turboprop') {
      // Strictly isolate quad & jet & analog static buses at zero
      this.hardZeroGain(this.quadBus, now);
      this.hardZeroGain(this.motorBus, now);
      this.hardZeroGain(this.propNoiseGain, now);
      this.hardZeroGain(this.jetBus, now);
      this.hardZeroGain(this.jetExhaustGain, now);
      this.hardZeroGain(this.jetAbGain, now);
      this.hardZeroGain(this.staticGain, now);

      const targetTp = params.motorsArmed ? 0.32 + thr * 0.68 : 0;
      const tpRate = params.motorsArmed ? 3.0 : 1.6;
      this.turbopropSpool += (targetTp - this.turbopropSpool) * (1 - Math.exp(-tpRate * safeDt));
      if (!params.motorsArmed && this.turbopropSpool < 0.004) this.turbopropSpool = 0;

      // Low-frequency blade-pass thrum (45–98 Hz) + gentle turbine shaft whine (520–1050 Hz)
      this.tpBladeOsc?.frequency.setTargetAtTime(45 + this.turbopropSpool * 53, now, 0.06);
      this.tpBladeFilter?.frequency.setTargetAtTime(140 + this.turbopropSpool * 100, now, 0.06);
      this.tpTurbineOsc?.frequency.setTargetAtTime(520 + this.turbopropSpool * 530, now, 0.06);
      this.tpTurbineGain?.gain.setTargetAtTime(this.turbopropSpool * 0.038, now, 0.06);

      this.tpAirFilter?.frequency.setTargetAtTime(180 + this.turbopropSpool * 240, now, 0.07);
      this.tpAirGain?.gain.setTargetAtTime(this.turbopropSpool * (0.09 + thr * 0.14), now, 0.06);
      this.turbopropBus?.gain.setTargetAtTime(this.turbopropSpool * this.motorVolume, now, 0.05);

      const wf = clamp((params.speedKmh - 90) / 360, 0, 1);
      const wc = wf * wf;
      this.windBandpass?.frequency.setTargetAtTime(200 + wf * 300, now, 0.08);
      this.windLowpass?.frequency.setTargetAtTime(400 + wf * 650, now, 0.08);
      this.windGain?.gain.setTargetAtTime(wc * 0.08, now, 0.08);
      this.windShearFilter?.frequency.setTargetAtTime(620 + wf * 420, now, 0.08);
      this.windShearGain?.gain.setTargetAtTime(wc * 0.012, now, 0.08);
      return;
    }

    // Quad / Kamikaze Pusher bus (isolate turboprop & jet buses)
    this.hardZeroGain(this.turbopropBus, now);
    this.hardZeroGain(this.jetBus, now);
    this.hardZeroGain(this.jetExhaustGain, now);
    this.hardZeroGain(this.jetAbGain, now);
    this.quadBus?.gain.setTargetAtTime(1.0, now, 0.02);

    const targetSpin = params.motorsArmed ? 1 : 0;
    const spinRate = params.motorsArmed ? 8.0 : 2.2;
    this.spinLevel += (targetSpin - this.spinLevel) * (1 - Math.exp(-spinRate * safeDt));
    if (this.spinLevel < 0.003 && !params.motorsArmed) {
      this.spinLevel = 0;
    }

    const propwash = clamp(params.propwashIntensity, 0, 1);

    let minFreq = 135;
    let pitchSpan = 560;
    let cutoffMult = 1.0;
    if (this.activeProfile === 'kamikaze_pusher') {
      minFreq = 112;
      pitchSpan = 420;
      cutoffMult = 0.85;
    } else if (params.droneProfile === 'racing') {
      minFreq = 160;
      pitchSpan = 710;
      cutoffMult = 1.18;
    } else if (params.droneProfile === 'cinewhoop') {
      minFreq = 92;
      pitchSpan = 310;
      cutoffMult = 0.68;
    }

    let flutter = 1.0;
    if (propwash > 0.05) {
      this.propwashPhase += safeDt * (180 + propwash * 65);
      flutter = 1.0 + Math.sin(this.propwashPhase) * propwash * 0.22;
    }

    const activePitch = (minFreq + thr * pitchSpan + load * 110 + speedFactor * 45) * (1 + (flutter - 1) * 0.14);
    const baseFreq = Math.max(28, activePitch * (0.18 + 0.82 * this.spinLevel));

    this.oscPrimary?.frequency.setTargetAtTime(baseFreq, now, 0.025);
    this.oscDetune?.frequency.setTargetAtTime(baseFreq * (0.984 - load * 0.012), now, 0.025);
    this.oscHarmonic?.frequency.setTargetAtTime(baseFreq * 2.03, now, 0.025);

    const filterCutoff = (420 + thr * 2200 + load * 620) * cutoffMult;
    this.motorFilter?.frequency.setTargetAtTime(filterCutoff * this.spinLevel + 120, now, 0.035);

    const motorVol = this.spinLevel * (0.14 + thr * 0.24 + load * 0.08) * this.motorVolume;
    this.motorBus?.gain.setTargetAtTime(motorVol, now, 0.035);

    const washFreq = (520 + thr * 1650 + speedFactor * 650) * cutoffMult;
    this.propNoiseFilter?.frequency.setTargetAtTime(washFreq, now, 0.04);
    const washGain =
      this.spinLevel *
      (0.04 + thr * 0.16 + load * 0.09 + speedFactor * 0.08 + propwash * 0.14) *
      flutter;
    this.propNoiseGain?.gain.setTargetAtTime(washGain, now, 0.03);

    // Analog static / crackle when damaged, scaled by impactStaticVolume
    const staticAmt = clamp(params.staticIntensity, 0, 1);
    const flicker = staticAmt > 0.02 ? 0.75 + Math.random() * 0.5 : 0;
    const targetStatic = staticAmt * staticAmt * 0.16 * flicker * this.impactStaticVolume;
    this.staticGain?.gain.setTargetAtTime(targetStatic, now, 0.025);
    if (this.staticFilter && staticAmt > 0.05) {
      this.staticFilter.frequency.setTargetAtTime(1600 + Math.random() * 1400, now, 0.04);
    }

    // FPV Wind Rush curve
    const windFactor = clamp((params.speedKmh - 65) / 195, 0, 1.25);
    const windCurved = windFactor * windFactor * (0.65 + 0.35 * Math.min(1, windFactor));
    this.windBandpass?.frequency.setTargetAtTime(260 + windFactor * 920, now, 0.05);
    this.windLowpass?.frequency.setTargetAtTime(650 + windFactor * 3400, now, 0.05);
    this.windGain?.gain.setTargetAtTime(windCurved * 0.30, now, 0.045);

    const shearFactor = clamp((params.speedKmh - 135) / 135, 0, 1.2);
    this.windShearFilter?.frequency.setTargetAtTime(980 + shearFactor * 1350, now, 0.05);
    this.windShearGain?.gain.setTargetAtTime(shearFactor * shearFactor * 0.075, now, 0.05);
  }

  /**
   * Plays a pre-baked weapon/explosion AudioBuffer with optional 3D HRTF spatialization,
   * speed-of-sound propagation delay (343 m/s), distance low-pass air absorption,
   * valley ConvolverNode reverb send, natural pitch variation, and voice cap / eviction.
   */
  public playWeaponSound(
    type: WeaponSoundType,
    intensity = 1.0,
    worldPos?: { x: number; y: number; z: number },
    forceSpatial = false
  ): void {
    if (this.disposed || !this.initialized || !this.ctx) return;
    if (this.ctx.state !== 'running') return;

    const masterVol = this.masterVolume * this.impactStaticVolume;
    if (masterVol <= 0.001) return;

    const buffer = this.weaponBuffers.get(type);
    if (!buffer) {
      if (!this.prebakeReady && !this.prebakePromise) {
        void this.prebakeWeaponSounds();
      }
      return;
    }

    const cfg = WEAPON_VOICE_CONFIG[type];
    const now = this.ctx.currentTime;
    const lastTime = this.lastTriggerTimeByType.get(type) ?? -999;
    if (now - lastTime < cfg.minIntervalSec) return;

    // Enforce per-type voice cap by evicting the oldest voice of the same type
    const typeActive = this.activeVoicesByType.get(type) ?? 0;
    if (typeActive >= cfg.maxVoices) {
      let oldest: ActiveWeaponVoice | null = null;
      for (const v of this.activeVoices) {
        if (v.type === type && (!oldest || v.startTime < oldest.startTime)) {
          oldest = v;
        }
      }
      if (oldest) {
        try {
          oldest.source.stop();
        } catch {
          // Ignore already stopped source
        }
        oldest.release();
      }
    }

    // Enforce global voice cap by evicting the lowest-priority oldest voice
    if (this.activeVoices.length >= MAX_TOTAL_WEAPON_VOICES) {
      let victim: ActiveWeaponVoice | null = null;
      for (const v of this.activeVoices) {
        if (
          !victim ||
          v.priority < victim.priority ||
          (v.priority === victim.priority && v.startTime < victim.startTime)
        ) {
          victim = v;
        }
      }
      if (victim && victim.priority <= cfg.priority) {
        try {
          victim.source.stop();
        } catch {
          // Ignore already stopped source
        }
        victim.release();
      } else {
        return;
      }
    }

    const sameActive = this.activeVoicesByType.get(type) ?? 0;
    const totalActive = this.activeVoices.length;
    const polyScale = 1 / Math.sqrt(1 + sameActive * 0.42 + totalActive * 0.10);
    const clampedIntensity = clamp(intensity, 0.1, 1.45);
    const finalGain = clamp(masterVol * cfg.baseGain * clampedIntensity * polyScale, 0.0001, 1.35);

    const outNode = this.compressor ?? this.ctx.destination;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    if (type === 'gun_20mm' || type === 'gun_30mm') {
      source.playbackRate.value = 0.986 + Math.random() * 0.028;
    } else if (type === 'target_lock') {
      source.playbackRate.value = 1.0;
    } else {
      source.playbackRate.value = 0.94 + Math.random() * 0.12;
    }

    const gainNode = this.ctx.createGain();
    gainNode.gain.value = finalGain;

    const cleanupNodes: AudioNode[] = [source, gainNode];
    let startTime = now;

    const hasValidWorldPos =
      worldPos !== undefined &&
      Number.isFinite(worldPos.x) &&
      Number.isFinite(worldPos.y) &&
      Number.isFinite(worldPos.z);

    if (hasValidWorldPos) {
      const dx = worldPos.x - this.listenerX;
      const dy = worldPos.y - this.listenerY;
      const dz = worldPos.z - this.listenerZ;
      const dist = Math.hypot(dx, dy, dz);
      const delay = dist < NEAR_DIRECT_DIST_M ? 0 : Math.min(dist / SPEED_OF_SOUND_MS, MAX_AUDIO_DELAY_SEC);
      startTime = now + delay;

      const isExplosion = type.startsWith('explosion_');
      const useSpatial =
        forceSpatial ||
        dist >= NEAR_DIRECT_DIST_M ||
        isExplosion ||
        type === 'impact_cannon' ||
        type === 'flare_pop';

      if (useSpatial) {
        const nyquistMax = this.ctx.sampleRate * 0.48;
        const maxCutoff = Math.min(16000, nyquistMax);
        const minCutoff = type === 'explosion_jdam' ? 460 : 540;
        let cutoff = maxCutoff;
        if (dist > NEAR_DIRECT_DIST_M) {
          // Logarithmic air absorption: 25m -> 16 kHz, 400m -> ~3.2 kHz, 900m -> ~1.35 kHz, 1800m+ -> ~460-540 Hz
          const normDist = clamp((dist - NEAR_DIRECT_DIST_M) / 1775, 0, 1);
          const curved = Math.pow(normDist, 0.72);
          cutoff = maxCutoff * Math.pow(minCutoff / maxCutoff, curved);
        }

        const airFilter = this.ctx.createBiquadFilter();
        airFilter.type = 'lowpass';
        airFilter.frequency.value = clamp(cutoff, minCutoff, maxCutoff);
        airFilter.Q.value = 0.72;
        cleanupNodes.push(airFilter);

        const panner = this.ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        if (type === 'explosion_jdam') {
          panner.refDistance = 95;
          panner.rolloffFactor = 0.52;
          panner.maxDistance = 4500;
        } else if (type === 'explosion_bomb' || type === 'explosion_kamikaze') {
          panner.refDistance = 65;
          panner.rolloffFactor = 0.60;
          panner.maxDistance = 3500;
        } else if (type === 'explosion_missile') {
          panner.refDistance = 55;
          panner.rolloffFactor = 0.65;
          panner.maxDistance = 3000;
        } else if (type === 'impact_cannon') {
          panner.refDistance = 28;
          panner.rolloffFactor = 0.82;
          panner.maxDistance = 2000;
        } else if (type === 'flare_pop') {
          panner.refDistance = 15;
          panner.rolloffFactor = 0.85;
          panner.maxDistance = 1200;
        } else {
          panner.refDistance = 40;
          panner.rolloffFactor = 0.72;
          panner.maxDistance = 2500;
        }

        if (panner.positionX) {
          panner.positionX.value = worldPos.x;
          panner.positionY.value = worldPos.y;
          panner.positionZ.value = worldPos.z;
        } else {
          panner.setPosition(worldPos.x, worldPos.y, worldPos.z);
        }
        cleanupNodes.push(panner);

        source.connect(airFilter);
        airFilter.connect(panner);
        panner.connect(gainNode);
        gainNode.connect(outNode);

        if (this.reverbConvolver?.buffer) {
          const distFactor = clamp((dist - 30) / 1170, 0, 1);
          const wetAmount = isExplosion
            ? 0.06 + distFactor * 0.56
            : distFactor * 0.28;
          if (wetAmount > 0.015) {
            const wetGain = this.ctx.createGain();
            wetGain.gain.value = finalGain * wetAmount;
            cleanupNodes.push(wetGain);
            panner.connect(wetGain);
            wetGain.connect(this.reverbConvolver);
          }
        }
      } else {
        source.connect(gainNode);
        gainNode.connect(outNode);
      }
    } else {
      source.connect(gainNode);
      gainNode.connect(outNode);
    }

    let released = false;
    const voiceEntry: ActiveWeaponVoice = {
      type,
      source,
      gainNode,
      startTime,
      priority: cfg.priority,
      release: () => {
        if (released) return;
        released = true;
        const idx = this.activeVoices.indexOf(voiceEntry);
        if (idx >= 0) {
          this.activeVoices.splice(idx, 1);
        }
        const cur = this.activeVoicesByType.get(type) ?? 0;
        if (cur <= 1) {
          this.activeVoicesByType.delete(type);
        } else {
          this.activeVoicesByType.set(type, cur - 1);
        }
        for (const node of cleanupNodes) {
          try {
            node.disconnect();
          } catch {
            // Ignore disconnect error
          }
        }
      },
    };

    this.lastTriggerTimeByType.set(type, now);
    this.activeVoices.push(voiceEntry);
    this.activeVoicesByType.set(type, sameActive + 1);
    source.onended = voiceEntry.release;

    try {
      source.start(startTime);
    } catch {
      voiceEntry.release();
    }
  }

  public playImpact(intensity: number): void {
    this.playWeaponSound('airframe_impact', clamp(intensity, 0.08, 1));
  }

  public playTargetLock(): void {
    this.playWeaponSound('target_lock', 0.7);
  }

  /**
   * Pre-baked aircraft cannon shot (M61 20mm buzz vs GAU-8 30mm deep punch).
   */
  public playGunshot(caliber: '20mm' | '30mm'): void {
    this.playWeaponSound(caliber === '30mm' ? 'gun_30mm' : 'gun_20mm', 1.0);
  }

  /**
   * Pre-baked missile ignition whoosh.
   */
  public playMissileLaunch(weaponId?: 'hellfire' | 'maverick'): void {
    this.playWeaponSound(
      weaponId === 'maverick' ? 'missile_launch_heavy' : 'missile_launch_light',
      1.0
    );
  }

  public playExplosionSound(
    intensity = 1.0,
    soundType: WeaponSoundType = 'explosion_bomb',
    worldPos?: { x: number; y: number; z: number }
  ): void {
    this.playWeaponSound(soundType, intensity, worldPos);
  }

  public getAudioStream(): MediaStream | null {
    if (this.disposed) return null;
    if (!this.initialized) {
      this.unlock();
    }
    return this.mediaStreamDest?.stream ?? null;
  }

  public async renderReplayAudioOffline(
    params: OfflineReplayAudioParams
  ): Promise<AudioBuffer> {
    if (!this.prebakeReady) {
      await this.prebakeWeaponSounds();
    }

    const sr = params.sampleRate;
    const dur = Math.max(0.25, params.durationSec);
    const totalSamples = Math.max(sr, Math.ceil(dur * sr));
    const offline = new OfflineAudioContext(2, totalSamples, sr);

    const compressor = offline.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, 0);
    compressor.knee.setValueAtTime(18, 0);
    compressor.ratio.setValueAtTime(6, 0);
    compressor.attack.setValueAtTime(0.003, 0);
    compressor.release.setValueAtTime(0.22, 0);
    compressor.connect(offline.destination);

    const whiteLen = sr * 2;
    const whiteBuf = offline.createBuffer(1, whiteLen, sr);
    const wData = whiteBuf.getChannelData(0);
    for (let i = 0; i < whiteLen; i++) wData[i] = Math.random() * 2 - 1;

    const brownLen = sr * 3;
    const brownBuf = offline.createBuffer(1, brownLen, sr);
    const bData = brownBuf.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < brownLen; i++) {
      const w = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.045 * w) / 1.045;
      bData[i] = clamp(lastOut * 3.8 + w * 0.14, -1, 1);
    }

    const masterGain = offline.createGain();
    masterGain.gain.setValueAtTime(this.masterVolume, 0);
    masterGain.connect(compressor);

    const windSrc = offline.createBufferSource();
    windSrc.buffer = whiteBuf;
    windSrc.loop = true;
    const windBp = offline.createBiquadFilter();
    windBp.type = 'bandpass';
    windBp.Q.value = 0.72;
    const windLp = offline.createBiquadFilter();
    windLp.type = 'lowpass';
    const windGain = offline.createGain();
    windGain.gain.setValueAtTime(0, 0);
    windSrc.connect(windBp);
    windBp.connect(windLp);
    windLp.connect(windGain);
    windGain.connect(masterGain);

    const profile: AircraftAudioProfile = params.audioProfile ?? this.activeProfile;
    const isA10 = (params.aircraftId ?? this.activeAircraftId) === 'a10c';

    if (profile === 'jet') {
      const jetBus = offline.createGain();
      jetBus.gain.setValueAtTime(0, 0);
      jetBus.connect(masterGain);

      const coreOsc = offline.createOscillator();
      coreOsc.type = 'sine';
      const coreG = offline.createGain();
      coreG.gain.value = isA10 ? 0.06 : 0.07;
      coreOsc.connect(coreG);
      coreG.connect(jetBus);

      const fanOsc = offline.createOscillator();
      fanOsc.type = 'triangle';
      const fanF = offline.createBiquadFilter();
      fanF.type = 'bandpass';
      fanF.frequency.value = 320;
      fanF.Q.value = 1.2;
      const fanG = offline.createGain();
      fanG.gain.value = isA10 ? 0.095 : 0.07;
      fanOsc.connect(fanF);
      fanF.connect(fanG);
      fanG.connect(jetBus);

      const exSrc = offline.createBufferSource();
      exSrc.buffer = brownBuf;
      exSrc.loop = true;
      const exF = offline.createBiquadFilter();
      exF.type = 'lowpass';
      const exG = offline.createGain();
      exG.gain.setValueAtTime(0, 0);
      exSrc.connect(exF);
      exF.connect(exG);
      exG.connect(jetBus);

      const abSrc = offline.createBufferSource();
      abSrc.buffer = brownBuf;
      abSrc.loop = true;
      const abF = offline.createBiquadFilter();
      abF.type = 'bandpass';
      abF.Q.value = 0.65;
      const abG = offline.createGain();
      abG.gain.setValueAtTime(0, 0);
      abSrc.connect(abF);
      abF.connect(abG);
      abG.connect(jetBus);

      for (const s of params.samples) {
        const t = clamp(s.timeSec, 0, dur);
        const thr = clamp(s.throttle, 0, 1);
        const spool = s.motorsArmed ? 0.25 + thr * 0.75 : 0;
        const ab = clamp(s.afterburner ?? 0, 0, 1);

        coreOsc.frequency.setValueAtTime((isA10 ? 240 : 340) + spool * (isA10 ? 440 : 620), t);
        fanOsc.frequency.setValueAtTime((isA10 ? 125 : 170) + spool * (isA10 ? 190 : 270), t);
        exF.frequency.setValueAtTime((isA10 ? 200 : 240) + spool * (isA10 ? 640 : 910) + ab * 320, t);
        exG.gain.setValueAtTime(spool * (0.18 + thr * 0.24), t);
        abF.frequency.setValueAtTime(110 + ab * 350, t);
        abG.gain.setValueAtTime(!isA10 && s.motorsArmed && ab > 0.02 ? ab * 0.34 : 0, t);
        jetBus.gain.setValueAtTime(spool * this.motorVolume, t);

        const wf = clamp((s.speedKmh - 180) / 900, 0, 1);
        windBp.frequency.setValueAtTime(220 + wf * 340, t);
        windLp.frequency.setValueAtTime(420 + wf * 780, t);
        windGain.gain.setValueAtTime(wf * wf * 0.09, t);
      }

      coreOsc.start(0);
      fanOsc.start(0);
      exSrc.start(0);
      abSrc.start(0);
      coreOsc.stop(dur);
      fanOsc.stop(dur);
      exSrc.stop(dur);
      abSrc.stop(dur);
    } else if (profile === 'turboprop') {
      const tpBus = offline.createGain();
      tpBus.gain.setValueAtTime(0, 0);
      tpBus.connect(masterGain);

      const bOsc = offline.createOscillator();
      bOsc.type = 'sawtooth';
      const bF = offline.createBiquadFilter();
      bF.type = 'lowpass';
      const bG = offline.createGain();
      bG.gain.value = 0.24;
      bOsc.connect(bF);
      bF.connect(bG);
      bG.connect(tpBus);

      const tOsc = offline.createOscillator();
      tOsc.type = 'sine';
      const tG = offline.createGain();
      tG.gain.value = 0.038;
      tOsc.connect(tG);
      tG.connect(tpBus);

      const aSrc = offline.createBufferSource();
      aSrc.buffer = brownBuf;
      aSrc.loop = true;
      const aF = offline.createBiquadFilter();
      aF.type = 'bandpass';
      aF.Q.value = 0.85;
      const aG = offline.createGain();
      aG.gain.setValueAtTime(0, 0);
      aSrc.connect(aF);
      aF.connect(aG);
      aG.connect(tpBus);

      for (const s of params.samples) {
        const t = clamp(s.timeSec, 0, dur);
        const thr = clamp(s.throttle, 0, 1);
        const tp = s.motorsArmed ? 0.32 + thr * 0.68 : 0;

        bOsc.frequency.setValueAtTime(45 + tp * 53, t);
        bF.frequency.setValueAtTime(140 + tp * 100, t);
        tOsc.frequency.setValueAtTime(520 + tp * 530, t);
        aF.frequency.setValueAtTime(180 + tp * 240, t);
        aG.gain.setValueAtTime(tp * (0.09 + thr * 0.14), t);
        tpBus.gain.setValueAtTime(tp * this.motorVolume, t);

        const wf = clamp((s.speedKmh - 90) / 360, 0, 1);
        windBp.frequency.setValueAtTime(200 + wf * 300, t);
        windLp.frequency.setValueAtTime(400 + wf * 650, t);
        windGain.gain.setValueAtTime(wf * wf * 0.08, t);
      }

      bOsc.start(0);
      tOsc.start(0);
      aSrc.start(0);
      bOsc.stop(dur);
      tOsc.stop(dur);
      aSrc.stop(dur);
    } else {
      const motorBus = offline.createGain();
      motorBus.gain.setValueAtTime(0, 0);
      motorBus.connect(masterGain);

      const motorFilter = offline.createBiquadFilter();
      motorFilter.type = 'lowpass';
      motorFilter.Q.value = 2.2;
      motorFilter.connect(motorBus);

      const oscP = offline.createOscillator();
      oscP.type = 'sawtooth';
      const gP = offline.createGain();
      gP.gain.value = 0.14;
      oscP.connect(gP);
      gP.connect(motorFilter);

      const oscD = offline.createOscillator();
      oscD.type = 'sawtooth';
      const gD = offline.createGain();
      gD.gain.value = 0.11;
      oscD.connect(gD);
      gD.connect(motorFilter);

      const oscH = offline.createOscillator();
      oscH.type = 'triangle';
      const gH = offline.createGain();
      gH.gain.value = 0.1;
      oscH.connect(gH);
      gH.connect(motorFilter);

      let minFreq = 135;
      let pitchSpan = 560;
      let cutoffMult = 1.0;
      if (profile === 'kamikaze_pusher') {
        minFreq = 112;
        pitchSpan = 420;
        cutoffMult = 0.85;
      } else if (params.droneProfile === 'racing') {
        minFreq = 160;
        pitchSpan = 710;
        cutoffMult = 1.18;
      } else if (params.droneProfile === 'cinewhoop') {
        minFreq = 92;
        pitchSpan = 310;
        cutoffMult = 0.68;
      }

      for (const s of params.samples) {
        const t = clamp(s.timeSec, 0, dur);
        const spin = s.motorsArmed ? 1 : 0;
        const thr = clamp(s.throttle, 0, 1);
        const speedFactor = clamp(s.speedKmh / 180, 0, 1);
        const baseFreq = Math.max(28, (minFreq + thr * pitchSpan + speedFactor * 45) * (0.18 + 0.82 * spin));

        oscP.frequency.setValueAtTime(baseFreq, t);
        oscD.frequency.setValueAtTime(baseFreq * 0.984, t);
        oscH.frequency.setValueAtTime(baseFreq * 2.03, t);
        motorFilter.frequency.setValueAtTime((420 + thr * 2200) * cutoffMult * spin + 120, t);
        motorBus.gain.setValueAtTime(spin * (0.14 + thr * 0.24) * this.motorVolume, t);

        const wf = clamp((s.speedKmh - 65) / 195, 0, 1.25);
        const wc = wf * wf * (0.65 + 0.35 * Math.min(1, wf));
        windBp.frequency.setValueAtTime(260 + wf * 920, t);
        windLp.frequency.setValueAtTime(650 + wf * 3400, t);
        windGain.gain.setValueAtTime(wc * 0.28, t);
      }

      oscP.start(0);
      oscD.start(0);
      oscH.start(0);
      oscP.stop(dur);
      oscD.stop(dur);
      oscH.stop(dur);
    }

    windSrc.start(0);
    windSrc.stop(dur);

    const sfxVol = this.masterVolume * this.impactStaticVolume;
    if (sfxVol > 0.001) {
      const offlineRng = mulberry32(0x1337beef);
      const scheduleBaked = (
        type: WeaponSoundType,
        timeSec: number,
        intensity = 1.0
      ): void => {
        const baked = this.weaponBuffers.get(type);
        if (!baked) return;
        const t0 = clamp(timeSec, 0, Math.max(0, dur - 0.02));
        const src = offline.createBufferSource();
        src.buffer = baked;
        src.playbackRate.value = 0.94 + offlineRng() * 0.12;
        const g = offline.createGain();
        const cfg = WEAPON_VOICE_CONFIG[type];
        g.gain.setValueAtTime(
          clamp(sfxVol * cfg.baseGain * clamp(intensity, 0.1, 1.35), 0.0001, 1.15),
          t0
        );
        src.connect(g);
        g.connect(compressor);
        src.start(t0);
      };

      // Scheduled pre-baked gunshots
      if (params.gunshots) {
        for (const shot of params.gunshots) {
          scheduleBaked(shot.caliber === '30mm' ? 'gun_30mm' : 'gun_20mm', shot.time, 1.0);
        }
      }

      // Scheduled pre-baked missile launches
      if (params.missileLaunches) {
        for (const m of params.missileLaunches) {
          scheduleBaked(
            m.weaponId === 'maverick' ? 'missile_launch_heavy' : 'missile_launch_light',
            m.time,
            1.0
          );
        }
      }

      // Scheduled pre-baked munition explosions
      for (const ev of params.explosions) {
        scheduleBaked(ev.soundType ?? 'explosion_bomb', ev.time, clamp(ev.scale, 0.28, 1.25));
      }
    }

    return offline.startRendering();
  }

  public dispose(): void {
    this.disposed = true;
    const lingering = this.activeVoices.slice();
    for (const v of lingering) {
      try {
        v.source.stop();
      } catch {
        // Ignore already stopped source
      }
      v.release();
    }
    this.activeVoices = [];
    this.activeVoicesByType.clear();
    this.lastTriggerTimeByType.clear();
    this.weaponBuffers.clear();
    this.valleyIrBuffer = null;
    try {
      this.reverbConvolver?.disconnect();
      this.reverbReturnGain?.disconnect();
    } catch {
      // Ignore disconnect error
    }
    this.reverbConvolver = null;
    this.reverbReturnGain = null;
    this.spatialWarmedUp = false;
    this.warmedContext = null;
    this.warmUpInFlight = null;
    this.prebakePromise = null;
    this.prebakeReady = false;

    try {
      this.oscPrimary?.stop();
      this.oscHarmonic?.stop();
      this.oscDetune?.stop();
      this.propNoiseSource?.stop();
      this.tpBladeOsc?.stop();
      this.tpTurbineOsc?.stop();
      this.tpAirSource?.stop();
      this.jetCoreOsc?.stop();
      this.jetFanOsc?.stop();
      this.jetExhaustSource?.stop();
      this.jetAbSource?.stop();
      this.staticNoiseSource?.stop();
      this.windNoiseSource?.stop();
    } catch {
      // Ignore already stopped oscillators
    }

    if (this.ctx) {
      this.ctx.close().catch(() => {
        // Ignore close errors
      });
      this.ctx = null;
    }

    this.initialized = false;
  }
}
