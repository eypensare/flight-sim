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
  | 'bomb_release'         // Mk-82 / GBU-12 / SIHA pylon ejector release clunk
  | 'impact_cannon'        // 20mm / 30mm HEI shell surface/armor impact
  | 'explosion_bomb'       // Mk-82 / GBU-12 / SIHA large bomb deep sub-bass + echoing tail
  | 'explosion_missile'    // Hellfire / Maverick warhead sharp crack + mid-hard pressure wave
  | 'explosion_kamikaze'   // Switchblade 600 / crash metallic shatter + sudden blast
  | 'airframe_impact';     // Non-lethal physical collision thud/scrape

interface WeaponVoiceConfig {
  baseGain: number;
  maxVoices: number;
  minIntervalSec: number;
  priority: number;
}

const WEAPON_VOICE_CONFIG: Record<WeaponSoundType, WeaponVoiceConfig> = {
  gun_20mm: { baseGain: 0.42, maxVoices: 6, minIntervalSec: 0.020, priority: 2 },
  gun_30mm: { baseGain: 0.56, maxVoices: 6, minIntervalSec: 0.020, priority: 2 },
  missile_launch_light: { baseGain: 0.68, maxVoices: 4, minIntervalSec: 0.035, priority: 3 },
  missile_launch_heavy: { baseGain: 0.76, maxVoices: 4, minIntervalSec: 0.035, priority: 3 },
  bomb_release: { baseGain: 0.44, maxVoices: 3, minIntervalSec: 0.040, priority: 1 },
  impact_cannon: { baseGain: 0.36, maxVoices: 5, minIntervalSec: 0.032, priority: 1 },
  explosion_missile: { baseGain: 0.88, maxVoices: 4, minIntervalSec: 0.028, priority: 4 },
  explosion_bomb: { baseGain: 1.00, maxVoices: 4, minIntervalSec: 0.032, priority: 5 },
  explosion_kamikaze: { baseGain: 0.96, maxVoices: 3, minIntervalSec: 0.035, priority: 5 },
  airframe_impact: { baseGain: 0.58, maxVoices: 4, minIntervalSec: 0.035, priority: 2 },
};

const MAX_TOTAL_WEAPON_VOICES = 20;

const WEAPON_SOUND_ORDER: readonly WeaponSoundType[] = [
  'gun_20mm',
  'gun_30mm',
  'missile_launch_light',
  'missile_launch_heavy',
  'bomb_release',
  'impact_cannon',
  'explosion_missile',
  'explosion_bomb',
  'explosion_kamikaze',
  'airframe_impact',
];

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

  // Pre-baked weapon & explosion sound cache + polyphony limiter
  private weaponBuffers: Map<WeaponSoundType, AudioBuffer> = new Map();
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
          const dur = 0.068;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Rotary barrel mechanical punch
          const drive = offline.createWaveShaper();
          drive.curve = softClipCurve;
          drive.oversample = '2x';
          const lp = offline.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.setValueAtTime(1450, 0);
          lp.Q.setValueAtTime(1.2, 0);
          const punchGain = offline.createGain();
          punchGain.gain.setValueAtTime(0.0001, 0);
          punchGain.gain.linearRampToValueAtTime(0.75, 0.0015);
          punchGain.gain.exponentialRampToValueAtTime(0.0001, 0.034);

          const sqOsc = offline.createOscillator();
          sqOsc.type = 'square';
          sqOsc.frequency.setValueAtTime(215, 0);
          sqOsc.frequency.exponentialRampToValueAtTime(60, 0.030);
          const sqG = offline.createGain();
          sqG.gain.value = 0.58;
          sqOsc.connect(sqG);
          sqG.connect(lp);

          const sawOsc = offline.createOscillator();
          sawOsc.type = 'sawtooth';
          sawOsc.frequency.setValueAtTime(320, 0);
          sawOsc.frequency.exponentialRampToValueAtTime(90, 0.022);
          const sawG = offline.createGain();
          sawG.gain.value = 0.42;
          sawOsc.connect(sawG);
          sawG.connect(lp);

          lp.connect(drive);
          drive.connect(punchGain);
          punchGain.connect(out);
          sqOsc.start(0);
          sawOsc.start(0);
          sqOsc.stop(0.036);
          sawOsc.stop(0.028);

          // Supersonic muzzle snap
          const snap = offline.createBufferSource();
          snap.buffer = makeNoiseBuf(offline, whiteData, 0.032, 0.05);
          const snapBp = offline.createBiquadFilter();
          snapBp.type = 'bandpass';
          snapBp.frequency.setValueAtTime(2350, 0);
          snapBp.Q.setValueAtTime(1.05, 0);
          const snapG = offline.createGain();
          snapG.gain.setValueAtTime(0.0001, 0);
          snapG.gain.linearRampToValueAtTime(0.85, 0.0015);
          snapG.gain.exponentialRampToValueAtTime(0.0001, 0.024);
          snap.connect(snapBp);
          snapBp.connect(snapG);
          snapG.connect(out);
          snap.start(0);

          // Mechanical breech click
          const clickOsc = offline.createOscillator();
          clickOsc.type = 'triangle';
          clickOsc.frequency.setValueAtTime(3500, 0);
          clickOsc.frequency.exponentialRampToValueAtTime(1250, 0.009);
          const clickOscG = offline.createGain();
          clickOscG.gain.setValueAtTime(0.0001, 0);
          clickOscG.gain.linearRampToValueAtTime(0.32, 0.001);
          clickOscG.gain.exponentialRampToValueAtTime(0.0001, 0.010);
          clickOsc.connect(clickOscG);
          clickOscG.connect(out);
          clickOsc.start(0);
          clickOsc.stop(0.012);

          const tickSrc = offline.createBufferSource();
          tickSrc.buffer = makeNoiseBuf(offline, whiteData, 0.012, 0.21);
          const tickHp = offline.createBiquadFilter();
          tickHp.type = 'highpass';
          tickHp.frequency.setValueAtTime(3800, 0);
          const tickG = offline.createGain();
          tickG.gain.setValueAtTime(0.0001, 0);
          tickG.gain.linearRampToValueAtTime(0.42, 0.0008);
          tickG.gain.exponentialRampToValueAtTime(0.0001, 0.0085);
          tickSrc.connect(tickHp);
          tickHp.connect(tickG);
          tickG.connect(out);
          tickSrc.start(0);

          return offline.startRendering();
        }

        case 'gun_30mm': {
          const dur = 0.095;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Heavy chamber slam + sub-punch
          const drive = offline.createWaveShaper();
          drive.curve = hardClipCurve;
          drive.oversample = '2x';
          const lp = offline.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.setValueAtTime(640, 0);
          lp.Q.setValueAtTime(1.45, 0);
          const slamG = offline.createGain();
          slamG.gain.setValueAtTime(0.0001, 0);
          slamG.gain.linearRampToValueAtTime(0.92, 0.002);
          slamG.gain.exponentialRampToValueAtTime(0.0001, 0.068);

          const saw = offline.createOscillator();
          saw.type = 'sawtooth';
          saw.frequency.setValueAtTime(112, 0);
          saw.frequency.exponentialRampToValueAtTime(33, 0.060);
          const sawG = offline.createGain();
          sawG.gain.value = 0.65;
          saw.connect(sawG);
          sawG.connect(drive);

          const sub = offline.createOscillator();
          sub.type = 'sine';
          sub.frequency.setValueAtTime(135, 0);
          sub.frequency.exponentialRampToValueAtTime(36, 0.056);
          const subG = offline.createGain();
          subG.gain.value = 0.72;
          sub.connect(subG);
          subG.connect(drive);

          drive.connect(lp);
          lp.connect(slamG);
          slamG.connect(out);
          saw.start(0);
          sub.start(0);
          saw.stop(0.072);
          sub.stop(0.070);

          // 30mm blast crack
          const blast = offline.createBufferSource();
          blast.buffer = makeNoiseBuf(offline, whiteData, 0.064, 0.31);
          const blastBp = offline.createBiquadFilter();
          blastBp.type = 'bandpass';
          blastBp.frequency.setValueAtTime(940, 0);
          blastBp.frequency.exponentialRampToValueAtTime(390, 0.054);
          blastBp.Q.setValueAtTime(0.82, 0);
          const blastG = offline.createGain();
          blastG.gain.setValueAtTime(0.0001, 0);
          blastG.gain.linearRampToValueAtTime(0.85, 0.002);
          blastG.gain.exponentialRampToValueAtTime(0.0001, 0.054);
          blast.connect(blastBp);
          blastBp.connect(blastG);
          blastG.connect(out);
          blast.start(0);

          // Sharp initial 2000Hz 10ms crack
          const crack = offline.createBufferSource();
          crack.buffer = makeNoiseBuf(offline, whiteData, 0.015, 0.44);
          const crackBp = offline.createBiquadFilter();
          crackBp.type = 'bandpass';
          crackBp.frequency.setValueAtTime(2000, 0);
          crackBp.Q.setValueAtTime(1.1, 0);
          const crackG = offline.createGain();
          crackG.gain.setValueAtTime(0.0001, 0);
          crackG.gain.linearRampToValueAtTime(0.65, 0.0012);
          crackG.gain.exponentialRampToValueAtTime(0.0001, 0.011);
          crack.connect(crackBp);
          crackBp.connect(crackG);
          crackG.connect(out);
          crack.start(0);

          // Heavy rotary bolt clack at t = 0.007s
          const boltOsc = offline.createOscillator();
          boltOsc.type = 'sine';
          boltOsc.frequency.setValueAtTime(1480, 0.007);
          boltOsc.frequency.exponentialRampToValueAtTime(760, 0.023);
          const boltOscG = offline.createGain();
          boltOscG.gain.setValueAtTime(0.0001, 0.007);
          boltOscG.gain.linearRampToValueAtTime(0.28, 0.0085);
          boltOscG.gain.exponentialRampToValueAtTime(0.0001, 0.023);
          boltOsc.connect(boltOscG);
          boltOscG.connect(out);
          boltOsc.start(0.007);
          boltOsc.stop(0.025);

          const boltNoise = offline.createBufferSource();
          boltNoise.buffer = makeNoiseBuf(offline, whiteData, 0.020, 0.52);
          const boltBp = offline.createBiquadFilter();
          boltBp.type = 'bandpass';
          boltBp.frequency.setValueAtTime(2600, 0.007);
          boltBp.Q.setValueAtTime(3.2, 0.007);
          const boltNG = offline.createGain();
          boltNG.gain.setValueAtTime(0.0001, 0.007);
          boltNG.gain.linearRampToValueAtTime(0.42, 0.0085);
          boltNG.gain.exponentialRampToValueAtTime(0.0001, 0.023);
          boltNoise.connect(boltBp);
          boltBp.connect(boltNG);
          boltNG.connect(out);
          boltNoise.start(0.007);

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
          const dur = 1.42;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // High-explosive warhead crack -> soft-clipper
          const crackDrive = offline.createWaveShaper();
          crackDrive.curve = softClipCurve;
          crackDrive.oversample = '2x';
          const crackGain = offline.createGain();
          crackGain.gain.setValueAtTime(0.0001, 0);
          crackGain.gain.linearRampToValueAtTime(0.95, 0.002);
          crackGain.gain.exponentialRampToValueAtTime(0.0001, 0.046);

          const c1 = offline.createBufferSource();
          c1.buffer = makeNoiseBuf(offline, whiteData, 0.052, 0.17);
          const c1Bp = offline.createBiquadFilter();
          c1Bp.type = 'bandpass';
          c1Bp.frequency.setValueAtTime(3100, 0);
          c1Bp.frequency.exponentialRampToValueAtTime(860, 0.044);
          c1Bp.Q.setValueAtTime(0.75, 0);
          c1.connect(c1Bp);
          c1Bp.connect(crackDrive);

          const c2 = offline.createBufferSource();
          c2.buffer = makeNoiseBuf(offline, whiteData, 0.042, 0.62);
          const c2Hp = offline.createBiquadFilter();
          c2Hp.type = 'highpass';
          c2Hp.frequency.setValueAtTime(1800, 0);
          const c2G = offline.createGain();
          c2G.gain.value = 0.55;
          c2.connect(c2Hp);
          c2Hp.connect(c2G);
          c2G.connect(crackDrive);

          crackDrive.connect(crackGain);
          crackGain.connect(out);
          c1.start(0);
          c2.start(0);

          // Mid-hard pressure wave
          const pDrive = offline.createWaveShaper();
          pDrive.curve = softClipCurve;
          pDrive.oversample = '2x';
          const pGain = offline.createGain();
          pGain.gain.setValueAtTime(0.0001, 0.002);
          pGain.gain.linearRampToValueAtTime(0.92, 0.007);
          pGain.gain.exponentialRampToValueAtTime(0.24, 0.19);
          pGain.gain.exponentialRampToValueAtTime(0.0001, 0.48);

          const pSine = offline.createOscillator();
          pSine.type = 'sine';
          pSine.frequency.setValueAtTime(180, 0.002);
          pSine.frequency.exponentialRampToValueAtTime(38, 0.11);
          pSine.frequency.exponentialRampToValueAtTime(26, 0.46);

          const pTri = offline.createOscillator();
          pTri.type = 'triangle';
          pTri.frequency.setValueAtTime(176, 0.002);
          pTri.frequency.exponentialRampToValueAtTime(36, 0.32);
          const pTriG = offline.createGain();
          pTriG.gain.value = 0.38;

          pSine.connect(pDrive);
          pTri.connect(pTriG);
          pTriG.connect(pDrive);
          pDrive.connect(pGain);
          pGain.connect(out);
          pSine.start(0.002);
          pTri.start(0.002);
          pSine.stop(0.49);
          pTri.stop(0.35);

          // Focused blast body
          const body = offline.createBufferSource();
          body.buffer = makeNoiseBuf(offline, brownData, 1.38, 0.15);
          const bodyLp = offline.createBiquadFilter();
          bodyLp.type = 'lowpass';
          bodyLp.frequency.setValueAtTime(1380, 0.008);
          bodyLp.frequency.exponentialRampToValueAtTime(320, 0.34);
          bodyLp.frequency.exponentialRampToValueAtTime(82, 1.38);
          bodyLp.Q.setValueAtTime(1.2, 0.008);
          const bodyG = offline.createGain();
          bodyG.gain.setValueAtTime(0.0001, 0.008);
          bodyG.gain.linearRampToValueAtTime(0.84, 0.020);
          bodyG.gain.exponentialRampToValueAtTime(0.24, 0.48);
          bodyG.gain.exponentialRampToValueAtTime(0.0001, 1.38);
          body.connect(bodyLp);
          bodyLp.connect(bodyG);
          bodyG.connect(out);
          body.start(0.008);

          // 3 crisp shrapnel crackles
          const shrap = [
            { t: 0.075, f: 3800, d: 0.032 },
            { t: 0.17, f: 2450, d: 0.040 },
            { t: 0.31, f: 4250, d: 0.028 },
          ];
          for (let i = 0; i < shrap.length; i++) {
            const s = shrap[i];
            const src = offline.createBufferSource();
            src.buffer = makeNoiseBuf(offline, whiteData, s.d + 0.01, 1.1 + i * 0.45);
            const f = offline.createBiquadFilter();
            f.type = 'bandpass';
            f.frequency.setValueAtTime(s.f, s.t);
            f.Q.setValueAtTime(1.8 + i * 0.4, s.t);
            const g = offline.createGain();
            g.gain.setValueAtTime(0.0001, s.t);
            g.gain.linearRampToValueAtTime(0.24, s.t + 0.003);
            g.gain.exponentialRampToValueAtTime(0.0001, s.t + s.d);
            src.connect(f);
            f.connect(g);
            g.connect(out);
            src.start(s.t);
          }

          return offline.startRendering();
        }

        case 'explosion_bomb': {
          const dur = 2.85;
          const offline = new OfflineCtx(1, Math.ceil(dur * sr), sr);
          const out = offline.destination;

          // Full-spectrum blast crack -> soft-clipper
          const crack = offline.createBufferSource();
          crack.buffer = makeNoiseBuf(offline, whiteData, 0.075, 0.09);
          const crackBp = offline.createBiquadFilter();
          crackBp.type = 'bandpass';
          crackBp.frequency.setValueAtTime(2100, 0);
          crackBp.frequency.exponentialRampToValueAtTime(520, 0.065);
          crackBp.Q.setValueAtTime(0.7, 0);
          const crackDrive = offline.createWaveShaper();
          crackDrive.curve = softClipCurve;
          crackDrive.oversample = '2x';
          const crackG = offline.createGain();
          crackG.gain.setValueAtTime(0.0001, 0);
          crackG.gain.linearRampToValueAtTime(0.95, 0.0025);
          crackG.gain.exponentialRampToValueAtTime(0.0001, 0.068);
          crack.connect(crackBp);
          crackBp.connect(crackDrive);
          crackDrive.connect(crackG);
          crackG.connect(out);
          crack.start(0);

          // Deep sub-bass shockwave
          const subDrive = offline.createWaveShaper();
          subDrive.curve = softClipCurve;
          subDrive.oversample = '2x';
          const subG = offline.createGain();
          subG.gain.setValueAtTime(0.0001, 0.004);
          subG.gain.linearRampToValueAtTime(0.98, 0.011);
          subG.gain.exponentialRampToValueAtTime(0.32, 0.34);
          subG.gain.exponentialRampToValueAtTime(0.0001, 1.08);

          const subSine = offline.createOscillator();
          subSine.type = 'sine';
          subSine.frequency.setValueAtTime(138, 0.004);
          subSine.frequency.exponentialRampToValueAtTime(27, 0.16);
          subSine.frequency.exponentialRampToValueAtTime(19, 1.05);

          const subTri = offline.createOscillator();
          subTri.type = 'triangle';
          subTri.frequency.setValueAtTime(135, 0.004);
          subTri.frequency.exponentialRampToValueAtTime(26, 0.68);
          const triMix = offline.createGain();
          triMix.gain.value = 0.38;

          subSine.connect(subDrive);
          subTri.connect(triMix);
          triMix.connect(subDrive);
          subDrive.connect(subG);
          subG.connect(out);
          subSine.start(0.004);
          subTri.start(0.004);
          subSine.stop(1.10);
          subTri.stop(0.72);

          // Primary resonant low-pass rumble tail
          const rumble = offline.createBufferSource();
          rumble.buffer = makeNoiseBuf(offline, brownData, 2.80, 0.12);
          const rLp = offline.createBiquadFilter();
          rLp.type = 'lowpass';
          rLp.frequency.setValueAtTime(1080, 0.015);
          rLp.frequency.exponentialRampToValueAtTime(250, 0.78);
          rLp.frequency.exponentialRampToValueAtTime(52, 2.80);
          rLp.Q.setValueAtTime(1.22, 0.015);
          const rG = offline.createGain();
          rG.gain.setValueAtTime(0.0001, 0.015);
          rG.gain.linearRampToValueAtTime(0.86, 0.032);
          rG.gain.exponentialRampToValueAtTime(0.28, 0.92);
          rG.gain.exponentialRampToValueAtTime(0.0001, 2.80);
          rumble.connect(rLp);
          rLp.connect(rG);
          rG.connect(out);
          rumble.start(0.015);

          // 3 staggered outdoor canyon/terrain echo tails
          const echoes = [
            { t0: 0.18, end: 2.25, fStart: 540, fEnd: 75, gain: 0.42, off: 0.55 },
            { t0: 0.43, end: 2.55, fStart: 360, fEnd: 60, gain: 0.31, off: 1.15 },
            { t0: 0.76, end: 2.80, fStart: 230, fEnd: 48, gain: 0.22, off: 1.85 },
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
  }

  public unlock(): void {
    if (this.disposed) return;

    if (!this.initialized) {
      this.initGraph();
    }

    if (!this.prebakeReady && !this.prebakePromise) {
      void this.prebakeWeaponSounds();
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {
        // Browser may require another user gesture
      });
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
   * Plays a pre-baked weapon/explosion AudioBuffer with natural pitch variation (0.94-1.06),
   * retrigger throttling, voice cap / smart eviction, and polyphony gain scaling.
   */
  public playWeaponSound(type: WeaponSoundType, intensity = 1.0): void {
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
    const polyScale = 1 / Math.sqrt(1 + sameActive * 0.45 + totalActive * 0.12);
    const clampedIntensity = clamp(intensity, 0.1, 1.35);
    const finalGain = clamp(masterVol * cfg.baseGain * clampedIntensity * polyScale, 0.0001, 1.15);

    const outNode = this.compressor ?? this.ctx.destination;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.94 + Math.random() * 0.12;

    const gainNode = this.ctx.createGain();
    gainNode.gain.value = finalGain;

    source.connect(gainNode);
    gainNode.connect(outNode);

    let released = false;
    const voiceEntry: ActiveWeaponVoice = {
      type,
      source,
      gainNode,
      startTime: now,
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
        try {
          source.disconnect();
        } catch {
          // Ignore disconnect error
        }
        try {
          gainNode.disconnect();
        } catch {
          // Ignore disconnect error
        }
      },
    };

    this.lastTriggerTimeByType.set(type, now);
    this.activeVoices.push(voiceEntry);
    this.activeVoicesByType.set(type, sameActive + 1);
    source.onended = voiceEntry.release;

    try {
      source.start(now);
    } catch {
      voiceEntry.release();
    }
  }

  public playImpact(intensity: number): void {
    this.playWeaponSound('airframe_impact', clamp(intensity, 0.08, 1));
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
    soundType: WeaponSoundType = 'explosion_bomb'
  ): void {
    this.playWeaponSound(soundType, intensity);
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
