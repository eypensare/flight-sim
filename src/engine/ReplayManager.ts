import * as THREE from 'three';
import type {
  CameraMode,
  FlightMode,
  GimbalZoom,
  ReplayState,
  SihaFlightMode,
  WeaponType,
} from './types';
import type { ReplayProjectileEvent } from './BallisticsManager';
import type { WeaponSoundType } from './AudioEngine';

export interface ReplaySampleInput {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  quaternion: THREE.Quaternion;
  throttle: number;
  speedKmh: number;
  altitudeM: number;
  pitchDeg: number;
  rollDeg: number;
  headingDeg: number;
  flightMode: FlightMode;
  motorsArmed: boolean;
  droneVisible?: boolean;
  cameraMode?: CameraMode;
  gimbalYaw?: number;
  gimbalPitch?: number;
  gimbalZoom?: GimbalZoom;
  flirEnabled?: boolean;
  laserActive?: boolean;
  laserDistM?: number;
  afterburner?: number;
  gForce?: number;
  aoaDeg?: number;
  mach?: number;
  airspeedKts?: number;
  stallWarning?: boolean;
  sihaFlightMode?: SihaFlightMode;
  activeWeaponIdx?: number;
  ammo0?: number;
  ammo1?: number;
  ammo2?: number;
  ammo3?: number;
  kamikazeDestroyed?: number;
  kamikazeDronesRem?: number;
  sihaDestroyed?: number;
}

export interface ReplayExplosionEvent {
  time: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  soundType?: WeaponSoundType;
}

export interface ReplayBombDropEvent {
  time: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface ReplayFlareEvent {
  time: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface InterpolatedReplayFrame {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  quaternion: THREE.Quaternion;
  throttle: number;
  speedKmh: number;
  altitudeM: number;
  pitchDeg: number;
  rollDeg: number;
  headingDeg: number;
  flightMode: FlightMode;
  motorsArmed: boolean;
  droneVisible: boolean;
  cameraMode: CameraMode;
  gimbalYaw: number;
  gimbalPitch: number;
  gimbalZoom: GimbalZoom;
  flirEnabled: boolean;
  laserActive: boolean;
  laserDistM: number;
  afterburner: number;
  gForce: number;
  aoaDeg: number;
  mach: number;
  airspeedKts: number;
  stallWarning: boolean;
  sihaFlightMode: SihaFlightMode;
  activeWeaponIdx: number;
  ammo0: number;
  ammo1: number;
  ammo2: number;
  ammo3: number;
  kamikazeDestroyed: number;
  kamikazeDronesRem: number;
  sihaDestroyed: number;
}

const SAMPLE_HZ = 60;
const SAMPLE_INTERVAL = 1 / SAMPLE_HZ;
const MIN_TRIM_CLIP_SEC = 0.5;
const INITIAL_CAPACITY = SAMPLE_HZ * 60; // 3600 samples (60s @ 60Hz)
const MAX_CAPACITY = SAMPLE_HZ * 60 * 30; // 108000 samples (30 min @ 60Hz)
const MAX_SECONDS = MAX_CAPACITY / SAMPLE_HZ; // 1800s (30 min)

function growFloat32(src: Float32Array, nextCap: number): Float32Array<ArrayBuffer> {
  const dst = new Float32Array(nextCap);
  dst.set(src);
  return dst;
}

function growUint16(src: Uint16Array, nextCap: number): Uint16Array<ArrayBuffer> {
  const dst = new Uint16Array(nextCap);
  dst.set(src);
  return dst;
}

function growUint8(src: Uint8Array, nextCap: number): Uint8Array<ArrayBuffer> {
  const dst = new Uint8Array(nextCap);
  dst.set(src);
  return dst;
}

const CAMERA_MODES: CameraMode[] = ['fpv', 'gopro', 'chase', 'los', 'gimbal'];

function encodeCameraMode(mode?: CameraMode): number {
  const idx = mode ? CAMERA_MODES.indexOf(mode) : 0;
  return idx >= 0 ? idx : 0;
}

function decodeCameraMode(code: number): CameraMode {
  return CAMERA_MODES[code] ?? 'fpv';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + diff * t) % 360) + 360) % 360;
}

export class ReplayManager {
  // Dynamically growing typed buffers for zero-GC full-flight recording (up to 30 min)
  private capacity = INITIAL_CAPACITY;
  private px = new Float32Array(INITIAL_CAPACITY);
  private py = new Float32Array(INITIAL_CAPACITY);
  private pz = new Float32Array(INITIAL_CAPACITY);

  private vx = new Float32Array(INITIAL_CAPACITY);
  private vy = new Float32Array(INITIAL_CAPACITY);
  private vz = new Float32Array(INITIAL_CAPACITY);

  private qx = new Float32Array(INITIAL_CAPACITY);
  private qy = new Float32Array(INITIAL_CAPACITY);
  private qz = new Float32Array(INITIAL_CAPACITY);
  private qw = new Float32Array(INITIAL_CAPACITY);

  private throttle = new Float32Array(INITIAL_CAPACITY);
  private speedKmh = new Float32Array(INITIAL_CAPACITY);
  private altitudeM = new Float32Array(INITIAL_CAPACITY);
  private pitchDeg = new Float32Array(INITIAL_CAPACITY);
  private rollDeg = new Float32Array(INITIAL_CAPACITY);
  private headingDeg = new Float32Array(INITIAL_CAPACITY);
  private flightMode = new Uint8Array(INITIAL_CAPACITY); // 0 = ACRO, 1 = ANGLE
  private motorsArmed = new Uint8Array(INITIAL_CAPACITY); // 0 or 1

  // Extended aircraft / camera / weapon / mission state buffers
  private droneVisible = new Uint8Array(INITIAL_CAPACITY);
  private cameraModeBuf = new Uint8Array(INITIAL_CAPACITY);
  private gimbalYaw = new Float32Array(INITIAL_CAPACITY);
  private gimbalPitch = new Float32Array(INITIAL_CAPACITY);
  private gimbalZoom = new Uint8Array(INITIAL_CAPACITY);
  private flirEnabled = new Uint8Array(INITIAL_CAPACITY);
  private laserActive = new Uint8Array(INITIAL_CAPACITY);
  private laserDistM = new Float32Array(INITIAL_CAPACITY);

  private afterburner = new Float32Array(INITIAL_CAPACITY);
  private gForce = new Float32Array(INITIAL_CAPACITY);
  private aoaDeg = new Float32Array(INITIAL_CAPACITY);
  private mach = new Float32Array(INITIAL_CAPACITY);
  private airspeedKts = new Float32Array(INITIAL_CAPACITY);
  private stallWarning = new Uint8Array(INITIAL_CAPACITY);
  private sihaFlightMode = new Uint8Array(INITIAL_CAPACITY); // 0 = CRUISE, 1 = LOITER

  private activeWeaponIdx = new Uint8Array(INITIAL_CAPACITY);
  private ammo0 = new Uint16Array(INITIAL_CAPACITY);
  private ammo1 = new Uint16Array(INITIAL_CAPACITY);
  private ammo2 = new Uint16Array(INITIAL_CAPACITY);
  private ammo3 = new Uint16Array(INITIAL_CAPACITY);

  private kamikazeDestroyed = new Uint16Array(INITIAL_CAPACITY);
  private kamikazeDronesRem = new Uint16Array(INITIAL_CAPACITY);
  private sihaDestroyed = new Uint16Array(INITIAL_CAPACITY);

  private writeIndex = 0;
  private count = 0;
  private recordAccumulator = 0;
  private recordedTimeSec = 0;
  private explosionEvents: ReplayExplosionEvent[] = [];
  private bombDropEvents: ReplayBombDropEvent[] = [];
  private projectileFireEvents: ReplayProjectileEvent[] = [];
  private flareEvents: ReplayFlareEvent[] = [];

  private active = false;
  private paused = false;
  private playbackTimeSec = 0;
  private trimStartSec = 0;
  private trimEndSec = 0;

  private posA = new THREE.Vector3();
  private posB = new THREE.Vector3();
  private velA = new THREE.Vector3();
  private velB = new THREE.Vector3();
  private quatA = new THREE.Quaternion();
  private quatB = new THREE.Quaternion();
  private outFrame: InterpolatedReplayFrame = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    throttle: 0,
    speedKmh: 0,
    altitudeM: 0,
    pitchDeg: 0,
    rollDeg: 0,
    headingDeg: 0,
    flightMode: 'ACRO',
    motorsArmed: true,
    droneVisible: true,
    cameraMode: 'fpv',
    gimbalYaw: 0,
    gimbalPitch: -62,
    gimbalZoom: 1,
    flirEnabled: false,
    laserActive: false,
    laserDistM: 0,
    afterburner: 0,
    gForce: 1,
    aoaDeg: 0,
    mach: 0,
    airspeedKts: 0,
    stallWarning: false,
    sihaFlightMode: 'CRUISE',
    activeWeaponIdx: 0,
    ammo0: 0,
    ammo1: 0,
    ammo2: 0,
    ammo3: 0,
    kamikazeDestroyed: 0,
    kamikazeDronesRem: 0,
    sihaDestroyed: 0,
  };

  public reset(): void {
    this.writeIndex = 0;
    this.count = 0;
    this.recordAccumulator = 0;
    this.recordedTimeSec = 0;
    this.explosionEvents = [];
    this.bombDropEvents = [];
    this.projectileFireEvents = [];
    this.flareEvents = [];
    this.active = false;
    this.paused = false;
    this.playbackTimeSec = 0;
    this.trimStartSec = 0;
    this.trimEndSec = 0;
  }

  public getPlaybackTimeSec(): number {
    return this.playbackTimeSec;
  }

  public getRecordedTimeSec(): number {
    return this.recordedTimeSec;
  }

  public getWindowStartSec(): number {
    return Math.max(0, this.recordedTimeSec - this.getDurationSec());
  }

  public recordExplosion(
    x: number,
    y: number,
    z: number,
    scale = 1.0,
    soundType?: WeaponSoundType
  ): void {
    if (this.active) return;
    this.explosionEvents.push({
      time: this.recordedTimeSec,
      x,
      y,
      z,
      scale,
      soundType,
    });
    this.pruneOldEvents();
  }

  public recordBombDrop(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number
  ): void {
    if (this.active) return;
    this.bombDropEvents.push({
      time: this.recordedTimeSec,
      x,
      y,
      z,
      vx,
      vy,
      vz,
    });
    this.pruneOldEvents();
  }

  public recordFlare(pos: THREE.Vector3, vel: THREE.Vector3): void {
    if (this.active) return;
    this.flareEvents.push({
      time: this.recordedTimeSec,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      vx: vel.x,
      vy: vel.y,
      vz: vel.z,
    });
    this.pruneOldEvents();
  }

  public recordProjectileFire(
    weaponId: WeaponType,
    spawnPos: THREE.Vector3,
    initVel: THREE.Vector3,
    targetPoint: THREE.Vector3 | null
  ): void {
    if (this.active) return;
    this.projectileFireEvents.push({
      time: this.recordedTimeSec,
      weaponId,
      x: spawnPos.x,
      y: spawnPos.y,
      z: spawnPos.z,
      vx: initVel.x,
      vy: initVel.y,
      vz: initVel.z,
      hasTarget: targetPoint !== null,
      targetX: targetPoint ? targetPoint.x : 0,
      targetY: targetPoint ? targetPoint.y : 0,
      targetZ: targetPoint ? targetPoint.z : 0,
    });
    this.pruneOldEvents();
  }

  private pruneOldEvents(): void {
    const minValidTime = this.recordedTimeSec - MAX_SECONDS;

    if (this.explosionEvents.length > 0) {
      let dropCount = 0;
      while (
        dropCount < this.explosionEvents.length &&
        this.explosionEvents[dropCount].time < minValidTime
      ) {
        dropCount++;
      }
      if (dropCount > 0) {
        this.explosionEvents.splice(0, dropCount);
      }
    }

    if (this.bombDropEvents.length > 0) {
      let dropCount = 0;
      while (
        dropCount < this.bombDropEvents.length &&
        this.bombDropEvents[dropCount].time < minValidTime
      ) {
        dropCount++;
      }
      if (dropCount > 0) {
        this.bombDropEvents.splice(0, dropCount);
      }
    }

    if (this.projectileFireEvents.length > 0) {
      let dropCount = 0;
      while (
        dropCount < this.projectileFireEvents.length &&
        this.projectileFireEvents[dropCount].time < minValidTime
      ) {
        dropCount++;
      }
      if (dropCount > 0) {
        this.projectileFireEvents.splice(0, dropCount);
      }
    }

    if (this.flareEvents.length > 0) {
      let dropCount = 0;
      while (
        dropCount < this.flareEvents.length &&
        this.flareEvents[dropCount].time < minValidTime
      ) {
        dropCount++;
      }
      if (dropCount > 0) {
        this.flareEvents.splice(0, dropCount);
      }
    }
  }

  public getAllFlareEventsNormalized(): ReplayFlareEvent[] {
    if (this.count < 2 || this.flareEvents.length === 0) return [];
    const duration = this.getDurationSec();
    const windowStart = this.recordedTimeSec - duration;
    const result: ReplayFlareEvent[] = [];
    for (const ev of this.flareEvents) {
      const rel = ev.time - windowStart;
      if (rel >= 0 && rel <= duration + 0.05) {
        result.push({ ...ev, time: clamp(rel, 0, duration) });
      }
    }
    return result;
  }

  private filterEventsInWindow<T extends { time: number }>(
    events: T[],
    prevTimeSec: number,
    currTimeSec: number
  ): T[] {
    if (!this.active || this.count < 2 || events.length === 0) return [];
    const duration = this.getDurationSec();
    const windowStart = this.recordedTimeSec - duration;
    const loopStart = this.getTrimStartSec();
    const loopEnd = this.getTrimEndSec();
    const hits: T[] = [];
    const wrapped = currTimeSec < prevTimeSec;

    for (const ev of events) {
      const rel = ev.time - windowStart;
      if (rel < loopStart || rel > loopEnd) continue;
      if (!wrapped) {
        if (rel > prevTimeSec && rel <= currTimeSec) {
          hits.push({ ...ev, time: rel });
        }
      } else if (
        (rel > prevTimeSec && rel <= loopEnd) ||
        (rel >= loopStart && rel <= currTimeSec)
      ) {
        hits.push({ ...ev, time: rel });
      }
    }
    return hits;
  }

  public getFlareEventsInWindow(
    prevTimeSec: number,
    currTimeSec: number
  ): ReplayFlareEvent[] {
    return this.filterEventsInWindow(this.flareEvents, prevTimeSec, currTimeSec);
  }

  public getAllProjectileFireEventsNormalized(): ReplayProjectileEvent[] {
    if (this.count < 2 || this.projectileFireEvents.length === 0) return [];
    const duration = this.getDurationSec();
    const windowStart = this.recordedTimeSec - duration;
    const result: ReplayProjectileEvent[] = [];
    for (const ev of this.projectileFireEvents) {
      const rel = ev.time - windowStart;
      if (rel >= 0 && rel <= duration + 0.05) {
        result.push({
          ...ev,
          time: clamp(rel, 0, duration),
        });
      }
    }
    return result;
  }

  public getProjectileFireEventsInWindow(
    prevTimeSec: number,
    currTimeSec: number
  ): ReplayProjectileEvent[] {
    return this.filterEventsInWindow(this.projectileFireEvents, prevTimeSec, currTimeSec);
  }

  public getAllBombDropEventsNormalized(): ReplayBombDropEvent[] {
    if (this.count < 2 || this.bombDropEvents.length === 0) return [];
    const duration = this.getDurationSec();
    const windowStart = this.recordedTimeSec - duration;
    const result: ReplayBombDropEvent[] = [];
    for (const ev of this.bombDropEvents) {
      const rel = ev.time - windowStart;
      if (rel >= 0 && rel <= duration + 0.05) {
        result.push({
          ...ev,
          time: clamp(rel, 0, duration),
        });
      }
    }
    return result;
  }

  public getBombDropEventsInWindow(
    prevTimeSec: number,
    currTimeSec: number
  ): ReplayBombDropEvent[] {
    return this.filterEventsInWindow(this.bombDropEvents, prevTimeSec, currTimeSec);
  }

  public getAllExplosionEventsNormalized(): ReplayExplosionEvent[] {
    if (this.count < 2 || this.explosionEvents.length === 0) return [];
    const duration = this.getDurationSec();
    const windowStart = this.recordedTimeSec - duration;
    const result: ReplayExplosionEvent[] = [];
    for (const ev of this.explosionEvents) {
      const rel = ev.time - windowStart;
      if (rel >= 0 && rel <= duration + 0.05) {
        result.push({
          ...ev,
          time: clamp(rel, 0, duration),
        });
      }
    }
    return result;
  }

  public getExplosionEventsInWindow(
    prevTimeSec: number,
    currTimeSec: number
  ): ReplayExplosionEvent[] {
    return this.filterEventsInWindow(this.explosionEvents, prevTimeSec, currTimeSec);
  }

  public isActive(): boolean {
    return this.active;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public hasFrames(): boolean {
    return this.count >= 2;
  }

  public getDurationSec(): number {
    return this.count < 2 ? 0 : (this.count - 1) * SAMPLE_INTERVAL;
  }

  public recordStep(dt: number, sample: ReplaySampleInput): void {
    if (this.active) return;

    if (this.count === 0) {
      this.pushSample(sample);
      this.recordAccumulator = 0;
      return;
    }

    this.recordAccumulator += dt;
    if (this.recordAccumulator >= SAMPLE_INTERVAL) {
      this.recordAccumulator = Math.min(this.recordAccumulator - SAMPLE_INTERVAL, SAMPLE_INTERVAL);
      this.pushSample(sample);
    }
  }

  public forceRecordSample(sample: ReplaySampleInput): void {
    if (this.active) return;
    this.recordAccumulator = 0;
    this.pushSample(sample);
  }

  private growBuffersIfNeeded(): void {
    if (this.count < this.capacity || this.capacity >= MAX_CAPACITY) return;
    const nextCap = Math.min(MAX_CAPACITY, this.capacity * 2);
    this.px = growFloat32(this.px, nextCap);
    this.py = growFloat32(this.py, nextCap);
    this.pz = growFloat32(this.pz, nextCap);

    this.vx = growFloat32(this.vx, nextCap);
    this.vy = growFloat32(this.vy, nextCap);
    this.vz = growFloat32(this.vz, nextCap);

    this.qx = growFloat32(this.qx, nextCap);
    this.qy = growFloat32(this.qy, nextCap);
    this.qz = growFloat32(this.qz, nextCap);
    this.qw = growFloat32(this.qw, nextCap);

    this.throttle = growFloat32(this.throttle, nextCap);
    this.speedKmh = growFloat32(this.speedKmh, nextCap);
    this.altitudeM = growFloat32(this.altitudeM, nextCap);
    this.pitchDeg = growFloat32(this.pitchDeg, nextCap);
    this.rollDeg = growFloat32(this.rollDeg, nextCap);
    this.headingDeg = growFloat32(this.headingDeg, nextCap);
    this.flightMode = growUint8(this.flightMode, nextCap);
    this.motorsArmed = growUint8(this.motorsArmed, nextCap);

    this.droneVisible = growUint8(this.droneVisible, nextCap);
    this.cameraModeBuf = growUint8(this.cameraModeBuf, nextCap);
    this.gimbalYaw = growFloat32(this.gimbalYaw, nextCap);
    this.gimbalPitch = growFloat32(this.gimbalPitch, nextCap);
    this.gimbalZoom = growUint8(this.gimbalZoom, nextCap);
    this.flirEnabled = growUint8(this.flirEnabled, nextCap);
    this.laserActive = growUint8(this.laserActive, nextCap);
    this.laserDistM = growFloat32(this.laserDistM, nextCap);

    this.afterburner = growFloat32(this.afterburner, nextCap);
    this.gForce = growFloat32(this.gForce, nextCap);
    this.aoaDeg = growFloat32(this.aoaDeg, nextCap);
    this.mach = growFloat32(this.mach, nextCap);
    this.airspeedKts = growFloat32(this.airspeedKts, nextCap);
    this.stallWarning = growUint8(this.stallWarning, nextCap);
    this.sihaFlightMode = growUint8(this.sihaFlightMode, nextCap);

    this.activeWeaponIdx = growUint8(this.activeWeaponIdx, nextCap);
    this.ammo0 = growUint16(this.ammo0, nextCap);
    this.ammo1 = growUint16(this.ammo1, nextCap);
    this.ammo2 = growUint16(this.ammo2, nextCap);
    this.ammo3 = growUint16(this.ammo3, nextCap);

    this.kamikazeDestroyed = growUint16(this.kamikazeDestroyed, nextCap);
    this.kamikazeDronesRem = growUint16(this.kamikazeDronesRem, nextCap);
    this.sihaDestroyed = growUint16(this.sihaDestroyed, nextCap);

    // Samples are contiguous [0..this.capacity-1] before ceiling is reached
    this.writeIndex = this.capacity;
    this.capacity = nextCap;
  }

  private pushSample(s: ReplaySampleInput): void {
    this.growBuffersIfNeeded();
    const idx = this.writeIndex;
    this.px[idx] = s.position.x;
    this.py[idx] = s.position.y;
    this.pz[idx] = s.position.z;

    this.vx[idx] = s.velocity.x;
    this.vy[idx] = s.velocity.y;
    this.vz[idx] = s.velocity.z;

    this.qx[idx] = s.quaternion.x;
    this.qy[idx] = s.quaternion.y;
    this.qz[idx] = s.quaternion.z;
    this.qw[idx] = s.quaternion.w;

    this.throttle[idx] = s.throttle;
    this.speedKmh[idx] = s.speedKmh;
    this.altitudeM[idx] = s.altitudeM;
    this.pitchDeg[idx] = s.pitchDeg;
    this.rollDeg[idx] = s.rollDeg;
    this.headingDeg[idx] = s.headingDeg;
    this.flightMode[idx] = s.flightMode === 'ANGLE' ? 1 : 0;
    this.motorsArmed[idx] = s.motorsArmed ? 1 : 0;

    this.droneVisible[idx] = s.droneVisible === false ? 0 : 1;
    this.cameraModeBuf[idx] = encodeCameraMode(s.cameraMode);
    this.gimbalYaw[idx] = s.gimbalYaw ?? 0;
    this.gimbalPitch[idx] = s.gimbalPitch ?? -62;
    this.gimbalZoom[idx] = s.gimbalZoom ?? 1;
    this.flirEnabled[idx] = s.flirEnabled ? 1 : 0;
    this.laserActive[idx] = s.laserActive ? 1 : 0;
    this.laserDistM[idx] = s.laserDistM ?? 0;

    this.afterburner[idx] = s.afterburner ?? 0;
    this.gForce[idx] = s.gForce ?? 1;
    this.aoaDeg[idx] = s.aoaDeg ?? 0;
    this.mach[idx] = s.mach ?? 0;
    this.airspeedKts[idx] = s.airspeedKts ?? s.speedKmh / 1.852;
    this.stallWarning[idx] = s.stallWarning ? 1 : 0;
    this.sihaFlightMode[idx] = s.sihaFlightMode === 'LOITER' ? 1 : 0;

    this.activeWeaponIdx[idx] = s.activeWeaponIdx ?? 0;
    this.ammo0[idx] = s.ammo0 ?? 0;
    this.ammo1[idx] = s.ammo1 ?? 0;
    this.ammo2[idx] = s.ammo2 ?? 0;
    this.ammo3[idx] = s.ammo3 ?? 0;

    this.kamikazeDestroyed[idx] = s.kamikazeDestroyed ?? 0;
    this.kamikazeDronesRem[idx] = s.kamikazeDronesRem ?? 0;
    this.sihaDestroyed[idx] = s.sihaDestroyed ?? 0;

    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
    if (this.count > 1) {
      this.recordedTimeSec += SAMPLE_INTERVAL;
      this.pruneOldEvents();
    }
  }

  public startReplay(): boolean {
    if (this.count < 2) return false;
    this.active = true;
    this.paused = false;
    this.playbackTimeSec = 0;
    this.trimStartSec = 0;
    this.trimEndSec = this.getDurationSec();
    return true;
  }

  public exitReplay(): void {
    this.active = false;
    this.paused = false;
  }

  public togglePause(): boolean {
    if (!this.active) return false;
    this.paused = !this.paused;
    return this.paused;
  }

  public setPaused(paused: boolean): void {
    if (!this.active) return;
    this.paused = paused;
  }

  public getTrimStartSec(): number {
    return clamp(this.trimStartSec, 0, this.getDurationSec());
  }

  public getTrimEndSec(): number {
    const dur = this.getDurationSec();
    const minGap = Math.min(MIN_TRIM_CLIP_SEC, dur);
    const start = this.getTrimStartSec();
    const rawEnd = this.trimEndSec > 0 ? this.trimEndSec : dur;
    return clamp(rawEnd, Math.min(dur, start + minGap), dur);
  }

  public setTrimRange(
    inProgress01: number,
    outProgress01: number,
    editedHandle?: 'in' | 'out'
  ): { startSec: number; endSec: number } {
    const dur = this.getDurationSec();
    const minGap = Math.min(MIN_TRIM_CLIP_SEC, dur);
    const rawStart = clamp(inProgress01, 0, 1) * dur;
    const rawEnd = clamp(outProgress01, 0, 1) * dur;

    let start: number;
    let end: number;
    if (editedHandle === 'in') {
      end = clamp(rawEnd, minGap, dur);
      start = clamp(rawStart, 0, Math.max(0, end - minGap));
    } else {
      start = clamp(rawStart, 0, Math.max(0, dur - minGap));
      end = clamp(rawEnd, Math.min(dur, start + minGap), dur);
    }

    this.trimStartSec = start;
    this.trimEndSec = end;
    return { startSec: start, endSec: end };
  }

  public isAllGoProInWindow(startSec: number, endSec: number): boolean {
    if (this.count < 2) return false;
    const iStart = Math.max(0, Math.floor(startSec / SAMPLE_INTERVAL));
    const iEnd = Math.min(this.count - 1, Math.ceil(endSec / SAMPLE_INTERVAL));
    const oldest = this.count < this.capacity ? 0 : this.writeIndex;
    for (let i = iStart; i <= iEnd; i++) {
      const r = (oldest + i) % this.capacity;
      if (decodeCameraMode(this.cameraModeBuf[r]) !== 'gopro') {
        return false;
      }
    }
    return true;
  }

  public seek(progress01: number): void {
    if (!this.active || this.count < 2) return;
    const duration = this.getDurationSec();
    this.playbackTimeSec = clamp(progress01, 0, 1) * duration;
  }

  public advance(
    dt: number,
    preventLoopWrap = false
  ): InterpolatedReplayFrame | null {
    if (!this.active || this.count < 2) return null;

    const loopStart = this.getTrimStartSec();
    const loopEnd = this.getTrimEndSec();
    const clipSpan = loopEnd - loopStart;

    if (!this.paused && clipSpan > 0 && dt > 0) {
      if (this.playbackTimeSec < loopStart) {
        this.playbackTimeSec = loopStart;
      }
      this.playbackTimeSec += dt;
      if (this.playbackTimeSec > loopEnd) {
        if (preventLoopWrap) {
          this.playbackTimeSec = loopEnd;
        } else {
          this.playbackTimeSec =
            clipSpan > 0.0001
              ? loopStart + ((this.playbackTimeSec - loopEnd) % clipSpan)
              : loopStart;
        }
      }
    }

    return this.sampleAtCurrentTime();
  }

  public sampleAtCurrentTime(): InterpolatedReplayFrame | null {
    if (!this.active || this.count < 2) return null;
    return this.sampleAtTime(this.playbackTimeSec);
  }

  public sampleAtTime(timeSec: number): InterpolatedReplayFrame | null {
    if (this.count < 2) return null;

    const fIdx = clamp(timeSec / SAMPLE_INTERVAL, 0, this.count - 1);
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(i0 + 1, this.count - 1);
    const alpha = fIdx - i0;

    const oldest = this.count < this.capacity ? 0 : this.writeIndex;
    const r0 = (oldest + i0) % this.capacity;
    const r1 = (oldest + i1) % this.capacity;

    this.posA.set(this.px[r0], this.py[r0], this.pz[r0]);
    this.posB.set(this.px[r1], this.py[r1], this.pz[r1]);
    this.outFrame.position.copy(this.posA).lerp(this.posB, alpha);

    this.velA.set(this.vx[r0], this.vy[r0], this.vz[r0]);
    this.velB.set(this.vx[r1], this.vy[r1], this.vz[r1]);
    this.outFrame.velocity.copy(this.velA).lerp(this.velB, alpha);

    this.quatA.set(this.qx[r0], this.qy[r0], this.qz[r0], this.qw[r0]);
    this.quatB.set(this.qx[r1], this.qy[r1], this.qz[r1], this.qw[r1]);
    this.outFrame.quaternion.copy(this.quatA).slerp(this.quatB, alpha);

    this.outFrame.throttle = this.throttle[r0] + (this.throttle[r1] - this.throttle[r0]) * alpha;
    this.outFrame.speedKmh = this.speedKmh[r0] + (this.speedKmh[r1] - this.speedKmh[r0]) * alpha;
    this.outFrame.altitudeM = this.altitudeM[r0] + (this.altitudeM[r1] - this.altitudeM[r0]) * alpha;
    this.outFrame.pitchDeg = this.pitchDeg[r0] + (this.pitchDeg[r1] - this.pitchDeg[r0]) * alpha;
    this.outFrame.rollDeg = this.rollDeg[r0] + (this.rollDeg[r1] - this.rollDeg[r0]) * alpha;
    this.outFrame.headingDeg = lerpAngleDeg(this.headingDeg[r0], this.headingDeg[r1], alpha);
    this.outFrame.flightMode = this.flightMode[r0] === 1 ? 'ANGLE' : 'ACRO';
    this.outFrame.motorsArmed = this.motorsArmed[r0] === 1;

    this.outFrame.droneVisible = this.droneVisible[r0] === 1;
    this.outFrame.cameraMode = decodeCameraMode(this.cameraModeBuf[r0]);
    this.outFrame.gimbalYaw = this.gimbalYaw[r0] + (this.gimbalYaw[r1] - this.gimbalYaw[r0]) * alpha;
    this.outFrame.gimbalPitch = this.gimbalPitch[r0] + (this.gimbalPitch[r1] - this.gimbalPitch[r0]) * alpha;
    const rawZoom = this.gimbalZoom[r0];
    this.outFrame.gimbalZoom = rawZoom === 8 ? 8 : rawZoom === 4 ? 4 : 1;
    this.outFrame.flirEnabled = this.flirEnabled[r0] === 1;
    this.outFrame.laserActive = this.laserActive[r0] === 1;
    this.outFrame.laserDistM = this.laserDistM[r0];

    this.outFrame.afterburner = this.afterburner[r0] + (this.afterburner[r1] - this.afterburner[r0]) * alpha;
    this.outFrame.gForce = this.gForce[r0] + (this.gForce[r1] - this.gForce[r0]) * alpha;
    this.outFrame.aoaDeg = this.aoaDeg[r0] + (this.aoaDeg[r1] - this.aoaDeg[r0]) * alpha;
    this.outFrame.mach = this.mach[r0] + (this.mach[r1] - this.mach[r0]) * alpha;
    this.outFrame.airspeedKts = this.airspeedKts[r0] + (this.airspeedKts[r1] - this.airspeedKts[r0]) * alpha;
    this.outFrame.stallWarning = this.stallWarning[r0] === 1;
    this.outFrame.sihaFlightMode = this.sihaFlightMode[r0] === 1 ? 'LOITER' : 'CRUISE';

    this.outFrame.activeWeaponIdx = this.activeWeaponIdx[r0];
    this.outFrame.ammo0 = this.ammo0[r0];
    this.outFrame.ammo1 = this.ammo1[r0];
    this.outFrame.ammo2 = this.ammo2[r0];
    this.outFrame.ammo3 = this.ammo3[r0];

    this.outFrame.kamikazeDestroyed = this.kamikazeDestroyed[r0];
    this.outFrame.kamikazeDronesRem = this.kamikazeDronesRem[r0];
    this.outFrame.sihaDestroyed = this.sihaDestroyed[r0];

    return this.outFrame;
  }

  public getState(): ReplayState {
    if (!this.active || this.count < 2) {
      const duration = this.getDurationSec();
      return {
        active: false,
        paused: false,
        currentTimeSec: 0,
        durationSec: duration,
        progress: 0,
        trimStartSec: 0,
        trimEndSec: duration,
        trimInProgress: 0,
        trimOutProgress: 1,
        hasFrames: this.hasFrames(),
      };
    }

    const duration = this.getDurationSec();
    const current = clamp(this.playbackTimeSec, 0, duration);
    const progress = duration > 0 ? clamp(current / duration, 0, 1) : 0;
    const trimStart = this.getTrimStartSec();
    const trimEnd = this.getTrimEndSec();
    const trimInProgress = duration > 0 ? clamp(trimStart / duration, 0, 1) : 0;
    const trimOutProgress = duration > 0 ? clamp(trimEnd / duration, 0, 1) : 1;

    return {
      active: true,
      paused: this.paused,
      currentTimeSec: Math.round(current * 100) / 100,
      durationSec: Math.round(duration * 100) / 100,
      progress: Math.round(progress * 1000) / 1000,
      trimStartSec: Math.round(trimStart * 100) / 100,
      trimEndSec: Math.round(trimEnd * 100) / 100,
      trimInProgress: Math.round(trimInProgress * 10000) / 10000,
      trimOutProgress: Math.round(trimOutProgress * 10000) / 10000,
      hasFrames: this.hasFrames(),
    };
  }
}
