import * as THREE from 'three';
import type { ControlInput } from './InputManager';
import type { PhysicsWorld } from './PhysicsWorld';
import type { AircraftId, SihaFlightMode } from './types';

export interface FixedWingProfileSpec {
  id: AircraftId;
  /** Physical simulation mass used by Rapier body is normalized (0.65 kg); forces are scaled via massRatio = bodyMass / mass */
  massKg: number;
  wingAreaM2: number;
  cl0: number;
  clAlpha: number; // per rad
  clMax: number;
  stallAoaDeg: number;
  cd0: number;
  inducedDragK: number;
  maxThrustN: number;
  afterburnerMult: number; // 1.0 = no afterburner
  cruiseSpeedMs: number;
  stallSpeedMs: number;
  maxSpeedMs: number;
  maxPitchRate: number; // rad/s
  maxRollRate: number; // rad/s
  maxYawRate: number; // rad/s
  maxG: number;
  spawnAltitudeM: number;
  highAoaAuthority?: boolean; // F-22A thrust vectoring
}

export const FIXED_WING_PROFILES: Partial<Record<AircraftId, FixedWingProfileSpec>> = {
  mq9_reaper: {
    id: 'mq9_reaper',
    massKg: 2223,
    wingAreaM2: 24.4,
    cl0: 0.36,
    clAlpha: 5.2,
    clMax: 1.55,
    stallAoaDeg: 14.5,
    cd0: 0.024,
    inducedDragK: 0.032,
    maxThrustN: 12500,
    afterburnerMult: 1.0,
    cruiseSpeedMs: 52, // ~101 kts (scaled cleanly for valley combat map)
    stallSpeedMs: 28,
    maxSpeedMs: 112,
    maxPitchRate: 0.72,
    maxRollRate: 0.95,
    maxYawRate: 0.45,
    maxG: 4.0,
    spawnAltitudeM: 115,
  },
  f16c: {
    id: 'f16c',
    massKg: 12000,
    wingAreaM2: 27.87,
    cl0: 0.28,
    clAlpha: 4.1,
    clMax: 1.48,
    stallAoaDeg: 21.0,
    cd0: 0.032,
    inducedDragK: 0.068,
    maxThrustN: 118000,
    afterburnerMult: 1.75,
    cruiseSpeedMs: 135,
    stallSpeedMs: 56,
    maxSpeedMs: 410,
    maxPitchRate: 1.65,
    maxRollRate: 3.6,
    maxYawRate: 0.75,
    maxG: 10.5,
    spawnAltitudeM: 155,
  },
  f22a: {
    id: 'f22a',
    massKg: 19700,
    wingAreaM2: 78.04,
    cl0: 0.24,
    clAlpha: 4.35,
    clMax: 1.72,
    stallAoaDeg: 28.0,
    cd0: 0.028,
    inducedDragK: 0.052,
    maxThrustN: 215000,
    afterburnerMult: 1.85,
    cruiseSpeedMs: 150,
    stallSpeedMs: 48,
    maxSpeedMs: 465,
    maxPitchRate: 2.05,
    maxRollRate: 3.9,
    maxYawRate: 0.95,
    maxG: 11.5,
    spawnAltitudeM: 165,
    highAoaAuthority: true,
  },
  a10c: {
    id: 'a10c',
    massKg: 14800,
    wingAreaM2: 47.01,
    cl0: 0.42,
    clAlpha: 4.9,
    clMax: 1.62,
    stallAoaDeg: 17.5,
    cd0: 0.044,
    inducedDragK: 0.044,
    maxThrustN: 122000,
    afterburnerMult: 1.0,
    cruiseSpeedMs: 92,
    stallSpeedMs: 42,
    maxSpeedMs: 210,
    maxPitchRate: 1.15,
    maxRollRate: 1.85,
    maxYawRate: 0.72,
    maxG: 8.2,
    spawnAltitudeM: 135,
  },
};

const RAPIER_BODY_MASS = 0.65;
const SEA_LEVEL_RHO = 1.225;
const SCALE_HEIGHT_M = 8500;
const SPEED_OF_SOUND_MS = 340.3;
const GRAVITY_MS2 = 9.81;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngleRad(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

export interface FixedWingTelemetrySnapshot {
  airspeedKts: number;
  mach: number;
  aoaDeg: number;
  gForce: number;
  stallWarning: boolean;
  afterburnerPct: number;
  sihaFlightMode: SihaFlightMode;
}

export class FixedWingPhysics {
  private aircraftId: AircraftId = 'f16c';
  private spec: FixedWingProfileSpec = FIXED_WING_PROFILES.f16c!;
  private sihaFlightMode: SihaFlightMode = 'CRUISE';
  private loiterCenter = new THREE.Vector3(0, 120, 0);
  private loiterRadiusM = 185;
  private loiterAltM = 120;

  private currentThrottle = 0.55;
  private prevThrottle = 0.55;
  private throttleDecreaseTimer = 0;
  private airbrake = 0; // 0..1
  private afterburner = 0; // 0..1
  private aoaDeg = 0;
  private gForce = 1.0;
  private stallWarning = false;
  private mach = 0;
  private airspeedKts = 0;
  private flightTimeSec = 0;

  // Reusable vectors
  private invQuat = new THREE.Quaternion();
  private localVel = new THREE.Vector3();
  private alignedLocalVel = new THREE.Vector3();
  private alignedWorldVel = new THREE.Vector3();
  private localForce = new THREE.Vector3();
  private worldForce = new THREE.Vector3();
  private localAngVel = new THREE.Vector3();
  private targetAngVel = new THREE.Vector3();
  private worldAngVel = new THREE.Vector3();
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  public configure(aircraftId: AircraftId): FixedWingProfileSpec {
    this.aircraftId = aircraftId;
    this.spec = FIXED_WING_PROFILES[aircraftId] ?? FIXED_WING_PROFILES.f16c!;
    this.sihaFlightMode = 'CRUISE';
    this.currentThrottle = aircraftId === 'mq9_reaper' ? 0.58 : 0.65;
    this.prevThrottle = this.currentThrottle;
    this.throttleDecreaseTimer = 0;
    this.airbrake = 0;
    this.afterburner = 0;
    this.aoaDeg = 0;
    this.gForce = 1.0;
    this.stallWarning = false;
    this.mach = 0;
    this.airspeedKts = 0;
    this.flightTimeSec = 0;
    return this.spec;
  }

  public resetState(): void {
    this.sihaFlightMode = 'CRUISE';
    this.currentThrottle = 0;
    this.prevThrottle = 0;
    this.throttleDecreaseTimer = 0;
    this.airbrake = 0;
    this.afterburner = 0;
    this.aoaDeg = 0;
    this.gForce = 1.0;
    this.stallWarning = false;
    this.mach = 0;
    this.airspeedKts = 0;
    this.flightTimeSec = 0;
  }

  public getSpec(): FixedWingProfileSpec {
    return this.spec;
  }

  public getThrottle(): number {
    return this.currentThrottle;
  }

  public getAfterburner(): number {
    return this.afterburner;
  }

  public getAoaDeg(): number {
    return this.aoaDeg;
  }

  public getGForce(): number {
    return this.gForce;
  }

  public isStalling(): boolean {
    return this.stallWarning;
  }

  public getSihaFlightMode(): SihaFlightMode {
    return this.sihaFlightMode;
  }

  public getFlightTimeSec(): number {
    return this.flightTimeSec;
  }

  public toggleLoiter(currentPos: THREE.Vector3, targetPos?: THREE.Vector3): SihaFlightMode {
    if (this.sihaFlightMode === 'CRUISE') {
      this.sihaFlightMode = 'LOITER';
      if (targetPos) {
        this.loiterCenter.set(targetPos.x, currentPos.y, targetPos.z);
        const dist = Math.hypot(currentPos.x - targetPos.x, currentPos.z - targetPos.z);
        this.loiterRadiusM = clamp(dist, 120, 260);
      } else {
        this.loiterCenter.set(currentPos.x, currentPos.y, currentPos.z - 165);
        this.loiterRadiusM = 175;
      }
      this.loiterAltM = Math.max(90, currentPos.y);
    } else {
      this.sihaFlightMode = 'CRUISE';
    }
    return this.sihaFlightMode;
  }

  public setLoiterMode(mode: SihaFlightMode): void {
    this.sihaFlightMode = mode;
  }

  public getTelemetrySnapshot(): FixedWingTelemetrySnapshot {
    return {
      airspeedKts: Math.round(this.airspeedKts),
      mach: Math.round(this.mach * 100) / 100,
      aoaDeg: Math.round(this.aoaDeg * 10) / 10,
      gForce: Math.round(this.gForce * 10) / 10,
      stallWarning: this.stallWarning,
      afterburnerPct: Math.round(this.afterburner * 100),
      sihaFlightMode: this.sihaFlightMode,
    };
  }

  /**
   * Fixed-timestep aerodynamic simulation (120Hz).
   * Axes: -Z forward, +Y up, +X right.
   */
  public stepPhysics(
    physics: PhysicsWorld,
    input: ControlInput,
    fixedDt: number,
    motorsArmed = true
  ): void {
    const pose = physics.getDronePose();
    const spec = this.spec;
    const forceScale = RAPIER_BODY_MASS / spec.massKg;

    if (motorsArmed) {
      this.flightTimeSec += fixedDt;
    }

    // Altitude-dependent air density
    const altM = Math.max(0, pose.position.y);
    const rho = SEA_LEVEL_RHO * Math.exp(-altM / SCALE_HEIGHT_M);
    const speedOfSound = SPEED_OF_SOUND_MS * Math.sqrt(Math.max(0.75, 1 - altM * 0.00002255));

    // Velocity in local airframe space
    this.invQuat.copy(pose.quaternion).invert();
    this.localVel.copy(pose.linvel).applyQuaternion(this.invQuat);

    const forwardSpeed = -this.localVel.z; // + when flying forward (-Z)
    const speed = this.localVel.length();
    const safeSpeed = Math.max(speed, 0.5);

    this.airspeedKts = speed * 1.94384;
    this.mach = speed / speedOfSound;

    // Angle of Attack (AoA): positive when airflow comes from below (-Y local)
    const rawAoaRad =
      forwardSpeed > 4.0
        ? Math.atan2(-this.localVel.y, Math.max(4.0, forwardSpeed))
        : 0;
    const aoaRad = clamp(rawAoaRad, -0.75, 0.75);
    this.aoaDeg = THREE.MathUtils.radToDeg(aoaRad);

    // Sideslip angle (airflow from right/left)
    const betaRad =
      forwardSpeed > 4.0
        ? Math.atan2(this.localVel.x, Math.max(4.0, forwardSpeed))
        : 0;

    // Determine throttle & control inputs (override with autopilot if MQ-9 LOITER)
    let cmdThrottle = clamp(input.throttle, 0, 1);
    let cmdPitch = input.pitch;
    let cmdRoll = input.roll;
    let cmdYaw = input.yaw;

    if (this.aircraftId === 'mq9_reaper' && this.sihaFlightMode === 'LOITER') {
      const dx = pose.position.x - this.loiterCenter.x;
      const dz = pose.position.z - this.loiterCenter.z;
      const radialDist = Math.max(1, Math.hypot(dx, dz));
      // Tangent heading for clockwise orbit
      const radialAngle = Math.atan2(dz, dx);
      const tangentX = -Math.sin(radialAngle);
      const tangentZ = Math.cos(radialAngle);
      const radialErr = (radialDist - this.loiterRadiusM) / this.loiterRadiusM;
      const corrX = -dx / radialDist;
      const corrZ = -dz / radialDist;
      const desiredDirX = tangentX + corrX * clamp(radialErr * 1.6, -0.75, 0.75);
      const desiredDirZ = tangentZ + corrZ * clamp(radialErr * 1.6, -0.75, 0.75);
      const desiredYaw = Math.atan2(-desiredDirX, -desiredDirZ);

      this.euler.setFromQuaternion(pose.quaternion, 'YXZ');
      const headingErr = wrapAngleRad(desiredYaw - this.euler.y);
      const targetBank = clamp(-headingErr * 1.35 - 0.34, -0.58, 0.42);
      const rollErr = wrapAngleRad(targetBank - this.euler.z);

      const altErr = this.loiterAltM - pose.position.y;
      const targetPitch = clamp(altErr * 0.018 + 0.03, -0.18, 0.22);
      const pitchErr = targetPitch - this.euler.x;

      cmdRoll = clamp(-rollErr * 1.9, -0.75, 0.75);
      cmdPitch = clamp(-pitchErr * 2.2, -0.6, 0.6);
      cmdYaw = clamp(-headingErr * 0.35, -0.25, 0.25);

      // Preserve player W/S throttle input in LOITER; only enforce a gentle stall-protection floor
      cmdThrottle = Math.max(cmdThrottle, speed < spec.stallSpeedMs + 6 ? 0.52 : 0);
    }

    this.currentThrottle = motorsArmed ? cmdThrottle : 0;

    // Automatic airbrake when throttle drops below 15% or player holds S (throttle actively decreasing)
    if (cmdThrottle < this.prevThrottle - 0.0001) {
      this.throttleDecreaseTimer = 0.12;
    } else {
      this.throttleDecreaseTimer = Math.max(0, this.throttleDecreaseTimer - fixedDt);
    }
    this.prevThrottle = cmdThrottle;

    const airbrakeFromLowThrottle =
      this.currentThrottle < 0.15 ? clamp((0.15 - this.currentThrottle) / 0.15, 0.4, 1.0) : 0;
    const airbrakeFromDecel = this.throttleDecreaseTimer > 0 ? 0.9 : 0;
    const stallFade = clamp((speed - spec.stallSpeedMs * 1.05) / 18, 0, 1);
    const airbrakeTarget = Math.max(airbrakeFromLowThrottle, airbrakeFromDecel) * stallFade;
    this.airbrake += (airbrakeTarget - this.airbrake) * Math.min(1, fixedDt * 12);

    // Afterburner engagement above 80% throttle on AB-equipped jets
    if (motorsArmed && spec.afterburnerMult > 1.0 && this.currentThrottle > 0.80) {
      this.afterburner = clamp((this.currentThrottle - 0.80) / 0.20, 0, 1);
    } else {
      this.afterburner = 0;
    }

    // Lift Coefficient (with smooth post-stall drop-off)
    const stallRad = THREE.MathUtils.degToRad(spec.stallAoaDeg);
    const absAoa = Math.abs(aoaRad);
    let cl = spec.cl0 + spec.clAlpha * aoaRad;
    const isStallNow = forwardSpeed > 6 && (absAoa > stallRad || (speed < spec.stallSpeedMs && pose.position.y > 4));
    this.stallWarning = isStallNow;

    if (absAoa > stallRad) {
      const excess = clamp((absAoa - stallRad) / 0.35, 0, 1);
      const stallFactor = 1.0 - excess * 0.58;
      cl = Math.sign(cl) * Math.min(Math.abs(cl), spec.clMax) * stallFactor;
    } else {
      cl = clamp(cl, -spec.clMax * 0.75, spec.clMax);
    }

    // Dynamic pressure q = 0.5 * rho * V^2
    const q = 0.5 * rho * safeSpeed * safeSpeed;
    const liftN = q * spec.wingAreaM2 * cl;

    // Gentle artificial stability trim lift floor at cruise speeds so level flight feels natural
    const inducedCd = spec.inducedDragK * cl * cl;
    const stallDragExtra = absAoa > stallRad ? 0.35 * (absAoa - stallRad) : 0;
    const highSpeedRatio = Math.max(
      0,
      (speed - spec.cruiseSpeedMs) / Math.max(1, spec.maxSpeedMs - spec.cruiseSpeedMs)
    );
    const highSpeedCd = (spec.id === 'mq9_reaper' ? 0.02 : 0.038) * highSpeedRatio * highSpeedRatio;
    const airbrakeCd = this.airbrake * (spec.id === 'mq9_reaper' ? 0.09 : 0.135);
    const totalCd = spec.cd0 + inducedCd + stallDragExtra + highSpeedCd + airbrakeCd;
    const dragN = q * spec.wingAreaM2 * totalCd;

    // Thrust (scales subtly with density)
    const abMult = 1.0 + this.afterburner * (spec.afterburnerMult - 1.0);
    const densityThrustFactor = clamp(Math.pow(rho / SEA_LEVEL_RHO, 0.7), 0.35, 1.0);
    const thrustN = motorsArmed
      ? this.currentThrottle * spec.maxThrustN * abMult * densityThrustFactor
      : 0;

    // Soft speed ceiling via wave drag above maxSpeedMs
    let overspeedDragN = 0;
    if (speed > spec.maxSpeedMs) {
      const over = speed - spec.maxSpeedMs;
      overspeedDragN = spec.maxThrustN * 0.08 * over * over * 0.05;
    }

    // Additional speed-brake deceleration floor so cutting throttle noticeably slows jets down
    const airbrakeExtraN =
      this.airbrake > 0.01 && speed > spec.stallSpeedMs * 1.15
        ? this.airbrake *
          spec.massKg *
          (spec.id === 'mq9_reaper' ? 2.8 : 4.6) *
          clamp((speed - spec.stallSpeedMs * 1.1) / 35, 0, 1)
        : 0;

    // Airspeed-scaled aerodynamic grip authority (scales lateral/vertical alignment & FBW coupling)
    const aeroGripAuthority = clamp(
      (speed - spec.stallSpeedMs * 0.35) / (spec.stallSpeedMs * 0.65),
      0.12,
      1.0
    );

    // Euler angles for attitude-aware trim, bank-to-turn coupling, and FBW limiters
    this.euler.setFromQuaternion(pose.quaternion, 'YXZ');

    // Strong vertical stabilizer / lateral weathervane force (kills unwanted sideways drift)
    const sideForceN = -q * spec.wingAreaM2 * 3.4 * Math.sin(betaRad);

    // Level-flight 1G trim assist when hands-off so cruise stays flat without vertical drift
    let trimLiftN = 0;
    if (
      Math.abs(cmdPitch) < 0.06 &&
      speed >= spec.stallSpeedMs &&
      Math.abs(this.euler.x) < 0.35
    ) {
      const desiredLevelLiftN = spec.massKg * GRAVITY_MS2 * Math.max(0.2, Math.cos(this.euler.x));
      trimLiftN = clamp((desiredLevelLiftN - liftN) * 0.55, -spec.massKg * GRAVITY_MS2 * 0.6, spec.massKg * GRAVITY_MS2 * 1.1);
    }

    // G-limited local velocity-vector alignment toward -Z (prevents spaceship-style sideways/vertical drifting)
    let alignmentNormalAccel = 0;
    if (forwardSpeed > 4.0) {
      const latGripRate = (spec.id === 'mq9_reaper' ? 8.0 : 11.5) * aeroGripAuthority;
      const nextVx = this.localVel.x * Math.exp(-latGripRate * fixedDt);

      const vertGripRate = (spec.id === 'mq9_reaper' ? 5.2 : 7.8) * aeroGripAuthority;
      const maxStepDeltaVy = spec.maxG * 1.2 * GRAVITY_MS2 * fixedDt;
      const rawDeltaVy = -this.localVel.y * (1 - Math.exp(-vertGripRate * fixedDt));
      const deltaVy = clamp(rawDeltaVy, -maxStepDeltaVy, maxStepDeltaVy);
      const nextVy = this.localVel.y + deltaVy;
      alignmentNormalAccel = Math.abs(deltaVy) / Math.max(fixedDt, 0.0001);

      // Energy-conserving redirection of removed perpendicular velocity into forward -Z (58% retained -> realistic turn bleed)
      const oldPerpSq = this.localVel.x * this.localVel.x + this.localVel.y * this.localVel.y;
      const newPerpSq = nextVx * nextVx + nextVy * nextVy;
      const redirectedSq = Math.max(0, oldPerpSq - newPerpSq) * 0.58;
      const nextForward = Math.sqrt(Math.max(0, forwardSpeed * forwardSpeed + redirectedSq));

      this.alignedLocalVel.set(nextVx, nextVy, -nextForward);
      this.alignedWorldVel.copy(this.alignedLocalVel).applyQuaternion(pose.quaternion);
      physics.setLinearVelocity(
        this.alignedWorldVel.x,
        this.alignedWorldVel.y,
        this.alignedWorldVel.z
      );
    }

    // Build local aerodynamic force vector (-Z thrust, +Y lift, opposing drag along velocity)
    const vNormX = this.localVel.x / safeSpeed;
    const vNormY = this.localVel.y / safeSpeed;
    const vNormZ = this.localVel.z / safeSpeed;
    const totalDragN = dragN + overspeedDragN + airbrakeExtraN;
    const totalLiftN = liftN + trimLiftN;

    this.localForce.set(
      sideForceN - vNormX * totalDragN,
      totalLiftN - vNormY * totalDragN,
      -thrustN - vNormZ * totalDragN
    );

    // Clamp peak G-force to structural envelope and combine aero lift + velocity redirection for accurate G telemetry
    const aeroG = Math.abs(totalLiftN) / (spec.massKg * GRAVITY_MS2);
    if (aeroG > spec.maxG) {
      this.localForce.y *= spec.maxG / aeroG;
    }
    const redirectG = alignmentNormalAccel / GRAVITY_MS2;
    const rawTotalG = clamp(aeroG + redirectG * 0.55, 0, spec.maxG);
    this.gForce += (rawTotalG - this.gForce) * Math.min(1, fixedDt * 12);

    // Transform forces to world space & scale to Rapier body mass
    this.worldForce.copy(this.localForce).applyQuaternion(pose.quaternion).multiplyScalar(forceScale);
    physics.applyForce(this.worldForce.x, this.worldForce.y, this.worldForce.z);

    // Fly-by-Wire (FBW) rotational control authority scaled by airspeed & G-limit
    const controlAuthority = spec.highAoaAuthority
      ? clamp(speed / (spec.stallSpeedMs * 0.72), 0.50, 1.0)
      : clamp(speed / (spec.stallSpeedMs * 0.95), 0.25, 1.0);

    const effectiveSpeed = Math.max(speed, spec.stallSpeedMs);

    // G-limited pitch rate with minimum floor and corner-speed agility boost so high-speed turns stay fluid
    const pitchMargin = spec.highAoaAuthority ? 1.55 : 1.40;
    const gLimitedPitchRate = ((spec.maxG * GRAVITY_MS2) / effectiveSpeed) * pitchMargin;
    const minPitchFloor = spec.maxPitchRate * (spec.id === 'mq9_reaper' ? 0.52 : 0.48);
    const cornerDist = Math.abs(speed - spec.cruiseSpeedMs * 0.95) / Math.max(25, spec.cruiseSpeedMs * 0.85);
    const cornerBoost = 1.0 + clamp(1.0 - cornerDist, 0, 1) * (spec.id === 'mq9_reaper' ? 0.14 : 0.24);
    const basePitchCap = Math.min(
      spec.maxPitchRate * cornerBoost,
      Math.max(minPitchFloor, gLimitedPitchRate) * cornerBoost
    );
    const maxAllowedPitchRate = basePitchCap * controlAuthority;

    // AoA protection limiter prevents stalling/snap-drifting when pulling hard
    let aoaLimiter = 1.0;
    if (absAoa > stallRad * 0.75 && Math.sign(-cmdPitch) === Math.sign(aoaRad)) {
      aoaLimiter = clamp(1 - (absAoa - stallRad * 0.75) / (stallRad * 0.25), 0.28, 1.0);
    }
    const targetPitchRate = -cmdPitch * maxAllowedPitchRate * aoaLimiter;

    // High-speed roll damping for crisp, controllable FBW roll feel
    const highSpeedRollDamp =
      speed > spec.cruiseSpeedMs * 1.4
        ? clamp(1 - (speed - spec.cruiseSpeedMs * 1.4) / (spec.maxSpeedMs * 1.6), 0.82, 1.0)
        : 1.0;
    const targetRollRate = -cmdRoll * spec.maxRollRate * controlAuthority * highSpeedRollDamp;

    // G-limited & weathervane-damped yaw rate with coordinated bank-to-turn coupling
    const lateralMaxG = spec.id === 'mq9_reaper' ? 1.2 : 2.2;
    const gLimitedYawRate = (lateralMaxG * GRAVITY_MS2) / effectiveSpeed;
    const maxAllowedYawRate = Math.min(spec.maxYawRate * 0.65, gLimitedYawRate) * controlAuthority;
    const weathervaneYaw = -betaRad * 2.4 * aeroGripAuthority;
    const bankTurnYaw =
      Math.sin(this.euler.z) *
      (GRAVITY_MS2 / effectiveSpeed) *
      Math.cos(this.euler.x) *
      (spec.id === 'mq9_reaper' ? 0.55 : 0.42) *
      aeroGripAuthority;
    const targetYawRate = (-cmdYaw * maxAllowedYawRate) + bankTurnYaw + weathervaneYaw;

    // Gentle nose-drop tendency during deep stall
    const stallDropPitch = absAoa > stallRad + 0.08 ? -0.45 : 0;

    this.invQuat.copy(pose.quaternion).invert();
    this.localAngVel.copy(pose.angvel).applyQuaternion(this.invQuat);
    this.targetAngVel.set(targetPitchRate + stallDropPitch, targetYawRate, targetRollRate);

    const response = 1 - Math.exp(-(spec.id === 'mq9_reaper' ? 6.5 : 10.5) * fixedDt);
    this.localAngVel.lerp(this.targetAngVel, response);

    this.worldAngVel.copy(this.localAngVel).applyQuaternion(pose.quaternion);
    physics.setAngvel(this.worldAngVel.x, this.worldAngVel.y, this.worldAngVel.z);
  }
}
