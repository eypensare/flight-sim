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

export interface OfflineReplayAudioParams {
  durationSec: number;
  sampleRate: number;
  droneProfile: DroneProfile;
  audioProfile?: AircraftAudioProfile;
  aircraftId?: AircraftId;
  samples: OfflineReplayAudioSample[];
  explosions: Array<{ time: number; scale: number }>;
  gunshots?: Array<{ time: number; caliber: '20mm' | '30mm' }>;
  missileLaunches?: Array<{ time: number }>;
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

  public unlock(): void {
    if (this.disposed) return;

    if (!this.initialized) {
      this.initGraph();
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

  public playImpact(intensity: number): void {
    if (!this.initialized || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (this.ctx.state !== 'running') return;
    if (this.impactStaticVolume <= 0.001) return;

    const strength = clamp(intensity, 0.08, 1);
    const vol = this.impactStaticVolume;
    const now = this.ctx.currentTime;

    const thumpOsc = this.ctx.createOscillator();
    thumpOsc.type = 'sine';
    thumpOsc.frequency.setValueAtTime(100 + strength * 70, now);
    thumpOsc.frequency.exponentialRampToValueAtTime(28, now + 0.14 + strength * 0.12);

    const thumpGain = this.ctx.createGain();
    thumpGain.gain.setValueAtTime(0.001, now);
    thumpGain.gain.linearRampToValueAtTime(0.45 * strength * vol, now + 0.006);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18 + strength * 0.14);

    thumpOsc.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thumpOsc.start(now);
    thumpOsc.stop(now + 0.35);

    const burst = this.ctx.createBufferSource();
    burst.buffer = this.noiseBuffer;

    const burstFilter = this.ctx.createBiquadFilter();
    burstFilter.type = 'bandpass';
    burstFilter.frequency.setValueAtTime(600 + strength * 1800, now);
    burstFilter.frequency.exponentialRampToValueAtTime(260, now + 0.16 + strength * 0.18);
    burstFilter.Q.value = 1.1;

    const burstGain = this.ctx.createGain();
    burstGain.gain.setValueAtTime(0.001, now);
    burstGain.gain.linearRampToValueAtTime(0.38 * strength * vol, now + 0.004);
    burstGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14 + strength * 0.22);

    burst.connect(burstFilter);
    burstFilter.connect(burstGain);
    burstGain.connect(this.masterGain);
    burst.start(now, Math.random() * 0.5, 0.4);
  }

  /**
   * Procedural aircraft cannon shot (M61 20mm buzz vs GAU-8 30mm deep punch).
   */
  public playGunshot(caliber: '20mm' | '30mm'): void {
    if (!this.initialized || !this.ctx || !this.noiseBuffer) return;
    if (this.ctx.state !== 'running') return;

    const vol = this.masterVolume * this.impactStaticVolume;
    if (vol <= 0.001) return;

    const now = this.ctx.currentTime;
    const outNode = this.compressor ?? this.ctx.destination;
    const is30 = caliber === '30mm';

    const osc = this.ctx.createOscillator();
    osc.type = is30 ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(is30 ? 92 : 165, now);
    osc.frequency.exponentialRampToValueAtTime(is30 ? 34 : 58, now + (is30 ? 0.052 : 0.032));

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime((is30 ? 0.32 : 0.18) * vol, now + 0.002);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + (is30 ? 0.055 : 0.036));

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = is30 ? 480 : 920;

    osc.connect(lp);
    lp.connect(oscGain);
    oscGain.connect(outNode);
    osc.start(now);
    osc.stop(now + 0.06);

    const crack = this.ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    const cf = this.ctx.createBiquadFilter();
    cf.type = 'bandpass';
    cf.frequency.setValueAtTime(is30 ? 950 : 1850, now);
    cf.Q.value = 0.85;
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.001, now);
    cg.gain.linearRampToValueAtTime((is30 ? 0.28 : 0.16) * vol, now + 0.002);
    cg.gain.exponentialRampToValueAtTime(0.001, now + (is30 ? 0.048 : 0.028));
    crack.connect(cf);
    cf.connect(cg);
    cg.connect(outNode);
    crack.start(now, Math.random() * 0.8, 0.06);
  }

  /**
   * Procedural missile ignition whoosh.
   */
  public playMissileLaunch(): void {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.brownNoiseBuffer) return;
    if (this.ctx.state !== 'running') return;

    const vol = this.masterVolume * this.impactStaticVolume;
    if (vol <= 0.001) return;

    const now = this.ctx.currentTime;
    const outNode = this.compressor ?? this.ctx.destination;

    const src = this.ctx.createBufferSource();
    src.buffer = this.brownNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(1400, now + 0.18);
    filter.frequency.exponentialRampToValueAtTime(420, now + 0.72);
    filter.Q.value = 0.9;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.62 * vol, now + 0.035);
    g.gain.exponentialRampToValueAtTime(0.18 * vol, now + 0.35);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.78);

    src.connect(filter);
    filter.connect(g);
    g.connect(outNode);
    src.start(now, Math.random() * 0.4, 0.82);

    const hiss = this.ctx.createBufferSource();
    hiss.buffer = this.noiseBuffer;
    const hf = this.ctx.createBiquadFilter();
    hf.type = 'highpass';
    hf.frequency.setValueAtTime(1200, now);
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(0.001, now);
    hg.gain.linearRampToValueAtTime(0.22 * vol, now + 0.02);
    hg.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    hiss.connect(hf);
    hf.connect(hg);
    hg.connect(outNode);
    hiss.start(now, Math.random() * 0.5, 0.48);
  }

  public playExplosionSound(intensity = 1.0): void {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.brownNoiseBuffer) return;
    if (this.ctx.state !== 'running') return;

    const vol = this.masterVolume * this.impactStaticVolume;
    if (vol <= 0.001) return;

    const strength = clamp(intensity, 0.28, 1.25);
    const now = this.ctx.currentTime;
    const outNode = this.compressor ?? this.ctx.destination;

    const expBus = this.ctx.createGain();
    expBus.gain.setValueAtTime(vol, now);
    expBus.connect(outNode);

    const crackDur = 0.038 + strength * 0.02;
    const crack = this.ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;

    const crackFilter = this.ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(2400, now);
    crackFilter.frequency.exponentialRampToValueAtTime(780, now + crackDur);
    crackFilter.Q.value = 0.75;

    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime(0.001, now);
    crackGain.gain.linearRampToValueAtTime(0.95 * strength, now + 0.002);
    crackGain.gain.exponentialRampToValueAtTime(0.001, now + crackDur);

    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(expBus);
    crack.start(now, Math.random() * 0.8, crackDur + 0.02);

    const targetSubHz = 28 + Math.random() * 7;
    const subDrive = this.ctx.createWaveShaper();
    if (this.softClipCurve) {
      subDrive.curve = this.softClipCurve;
      subDrive.oversample = '2x';
    }

    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.92 * strength, now + 0.006);
    subGain.gain.exponentialRampToValueAtTime(0.28 * strength, now + 0.24);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.78);

    const subSine = this.ctx.createOscillator();
    subSine.type = 'sine';
    subSine.frequency.setValueAtTime(140, now);
    subSine.frequency.exponentialRampToValueAtTime(targetSubHz, now + 0.14);
    subSine.frequency.exponentialRampToValueAtTime(22, now + 0.72);

    const subTri = this.ctx.createOscillator();
    subTri.type = 'triangle';
    subTri.frequency.setValueAtTime(138, now);
    subTri.frequency.exponentialRampToValueAtTime(targetSubHz * 0.96, now + 0.12);
    const triMix = this.ctx.createGain();
    triMix.gain.value = 0.34;

    subSine.connect(subDrive);
    subTri.connect(triMix);
    triMix.connect(subDrive);
    subDrive.connect(subGain);
    subGain.connect(expBus);

    subSine.start(now);
    subTri.start(now);
    subSine.stop(now + 0.82);
    subTri.stop(now + 0.55);

    const tailDur = clamp(1.55 + strength * 0.95 + Math.random() * 0.25, 1.5, 2.8);
    const rumble = this.ctx.createBufferSource();
    rumble.buffer = this.brownNoiseBuffer;
    rumble.loop = true;

    const rumbleFilter = this.ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.setValueAtTime(980 * (0.85 + 0.25 * strength), now);
    rumbleFilter.frequency.exponentialRampToValueAtTime(260, now + tailDur * 0.32);
    rumbleFilter.frequency.exponentialRampToValueAtTime(62, now + tailDur);
    rumbleFilter.Q.value = 1.15;

    const rumbleGain = this.ctx.createGain();
    rumbleGain.gain.setValueAtTime(0.001, now);
    rumbleGain.gain.linearRampToValueAtTime(0.82 * strength, now + 0.018);
    rumbleGain.gain.exponentialRampToValueAtTime(0.26 * strength, now + tailDur * 0.38);
    rumbleGain.gain.exponentialRampToValueAtTime(0.001, now + tailDur);

    rumble.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(expBus);
    rumble.start(now, Math.random() * 0.6, tailDur + 0.05);

    const debrisCount = 4 + Math.floor(Math.random() * 3);
    for (let i = 0; i < debrisCount; i++) {
      const delay = 0.1 + Math.random() * 0.5;
      const t0 = now + delay;
      const dDur = 0.025 + Math.random() * 0.045;

      const debrisSrc = this.ctx.createBufferSource();
      debrisSrc.buffer = this.noiseBuffer;

      const debrisFilter = this.ctx.createBiquadFilter();
      debrisFilter.type = 'bandpass';
      debrisFilter.frequency.setValueAtTime(1700 + Math.random() * 3400, t0);
      debrisFilter.Q.value = 1.4 + Math.random() * 1.8;

      const debrisGain = this.ctx.createGain();
      const peak = (0.14 + Math.random() * 0.16) * strength;
      debrisGain.gain.setValueAtTime(0.001, t0);
      debrisGain.gain.linearRampToValueAtTime(peak, t0 + 0.003);
      debrisGain.gain.exponentialRampToValueAtTime(0.001, t0 + dDur);

      debrisSrc.connect(debrisFilter);
      debrisFilter.connect(debrisGain);
      debrisGain.connect(expBus);
      debrisSrc.start(t0, Math.random() * 1.1, dDur + 0.015);
    }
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
      // Scheduled gunshots
      if (params.gunshots) {
        for (const shot of params.gunshots) {
          const t0 = clamp(shot.time, 0, Math.max(0, dur - 0.04));
          const is30 = shot.caliber === '30mm';
          const osc = offline.createOscillator();
          osc.type = is30 ? 'sawtooth' : 'square';
          osc.frequency.setValueAtTime(is30 ? 92 : 165, t0);
          osc.frequency.exponentialRampToValueAtTime(is30 ? 34 : 58, t0 + (is30 ? 0.05 : 0.03));
          const lp = offline.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = is30 ? 480 : 920;
          const g = offline.createGain();
          g.gain.setValueAtTime(0.001, t0);
          g.gain.linearRampToValueAtTime((is30 ? 0.3 : 0.16) * sfxVol, t0 + 0.002);
          g.gain.exponentialRampToValueAtTime(0.001, t0 + (is30 ? 0.055 : 0.034));
          osc.connect(lp);
          lp.connect(g);
          g.connect(compressor);
          osc.start(t0);
          osc.stop(Math.min(dur, t0 + 0.06));
        }
      }

      // Scheduled missile launches
      if (params.missileLaunches) {
        for (const m of params.missileLaunches) {
          const t0 = clamp(m.time, 0, Math.max(0, dur - 0.1));
          const mDur = Math.min(0.78, dur - t0);
          const src = offline.createBufferSource();
          src.buffer = brownBuf;
          const f = offline.createBiquadFilter();
          f.type = 'bandpass';
          f.frequency.setValueAtTime(220, t0);
          f.frequency.exponentialRampToValueAtTime(1400, t0 + Math.min(0.18, mDur * 0.4));
          f.frequency.exponentialRampToValueAtTime(420, t0 + mDur);
          const g = offline.createGain();
          g.gain.setValueAtTime(0.001, t0);
          g.gain.linearRampToValueAtTime(0.58 * sfxVol, t0 + 0.03);
          g.gain.exponentialRampToValueAtTime(0.001, t0 + mDur);
          src.connect(f);
          f.connect(g);
          g.connect(compressor);
          src.start(t0, Math.random() * 0.4, mDur + 0.02);
        }
      }

      // Scheduled 4-layer explosions
      for (const ev of params.explosions) {
        const t0 = clamp(ev.time, 0, Math.max(0, dur - 0.05));
        const str = clamp(ev.scale, 0.35, 1.25);

        const expBus = offline.createGain();
        expBus.gain.setValueAtTime(sfxVol, t0);
        expBus.connect(compressor);

        const crack = offline.createBufferSource();
        crack.buffer = whiteBuf;
        const cf = offline.createBiquadFilter();
        cf.type = 'bandpass';
        cf.frequency.setValueAtTime(2400, t0);
        cf.frequency.exponentialRampToValueAtTime(780, t0 + 0.05);
        const cg = offline.createGain();
        cg.gain.setValueAtTime(0.001, t0);
        cg.gain.linearRampToValueAtTime(0.9 * str, t0 + 0.003);
        cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.055);
        crack.connect(cf);
        cf.connect(cg);
        cg.connect(expBus);
        crack.start(t0, Math.random() * 0.5, 0.08);

        const sub = offline.createOscillator();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(140, t0);
        sub.frequency.exponentialRampToValueAtTime(30, t0 + 0.14);
        sub.frequency.exponentialRampToValueAtTime(22, t0 + 0.7);
        const sg = offline.createGain();
        sg.gain.setValueAtTime(0.001, t0);
        sg.gain.linearRampToValueAtTime(0.9 * str, t0 + 0.006);
        sg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.76);
        sub.connect(sg);
        sg.connect(expBus);
        sub.start(t0);
        sub.stop(Math.min(dur, t0 + 0.8));

        const tailDur = Math.min(2.2, Math.max(0.4, dur - t0));
        const rSrc = offline.createBufferSource();
        rSrc.buffer = brownBuf;
        rSrc.loop = true;
        const rf = offline.createBiquadFilter();
        rf.type = 'lowpass';
        rf.frequency.setValueAtTime(950, t0);
        rf.frequency.exponentialRampToValueAtTime(65, t0 + tailDur);
        const rg = offline.createGain();
        rg.gain.setValueAtTime(0.001, t0);
        rg.gain.linearRampToValueAtTime(0.8 * str, t0 + 0.018);
        rg.gain.exponentialRampToValueAtTime(0.001, t0 + tailDur);
        rSrc.connect(rf);
        rf.connect(rg);
        rg.connect(expBus);
        rSrc.start(t0, Math.random() * 0.4, tailDur + 0.02);

        for (let d = 0; d < 4; d++) {
          const dt0 = t0 + 0.12 + Math.random() * 0.45;
          if (dt0 >= dur - 0.04) continue;
          const ds = offline.createBufferSource();
          ds.buffer = whiteBuf;
          const df = offline.createBiquadFilter();
          df.type = 'bandpass';
          df.frequency.setValueAtTime(1800 + Math.random() * 3000, dt0);
          const dg = offline.createGain();
          dg.gain.setValueAtTime(0.001, dt0);
          dg.gain.linearRampToValueAtTime(0.2 * str, dt0 + 0.003);
          dg.gain.exponentialRampToValueAtTime(0.001, dt0 + 0.045);
          ds.connect(df);
          df.connect(dg);
          dg.connect(expBus);
          ds.start(dt0, Math.random() * 0.5, 0.06);
        }
      }
    }

    return offline.startRendering();
  }

  public dispose(): void {
    this.disposed = true;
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
