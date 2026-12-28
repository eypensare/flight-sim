import * as THREE from 'three';
import type { ControlInput } from './InputManager';
import type { PhysicsWorld } from './PhysicsWorld';
import {
  DEFAULT_GAME_SETTINGS,
  type CameraMode,
  type DroneProfile,
  type FlightMode,
  type GameMode,
  type GameSettings,
  type LightingPreset,
  type ReplayState,
  type TelemetryData,
} from './types';

export interface DroneControllerCallbacks {
  onImpact?: (strength: number) => void;
  onCrash?: () => void;
}

interface DroneProfileSpec {
  twr: number;
  hoverThrottle: number;
  /** Lateral X quadratic drag */
  dragQuadX: number;
  /** Nose/Forward Z quadratic drag (razor-low so skyscraper dives scream past 220-260+ km/h) */
  dragQuadZ: number;
  /** +Y prop-inflow quadratic drag during powered thrust sprints */
  dragQuadYTop: number;
  /** -Y belly air-braking quadratic drag (~35-40x nose drag so dive pull-outs bite the air hard!) */
  dragQuadYBelly: number;
  dragLinear: number;
  rateScale: number;
  pidResponse: number;
  angleResponse: number;
}

const DRONE_MASS = 0.65;
const GRAVITY = 16.2;
const WEIGHT = DRONE_MASS * GRAVITY;

const PROFILE_SPECS: Record<DroneProfile, DroneProfileSpec> = {
  // 5" 6S Freestyle: 7.2:1 TWR, 220-260+ km/h dives, hard belly air-braking on pull-out
  freestyle: {
    twr: 7.2,
    hoverThrottle: 0.24,
    dragQuadX: 0.0042,
    dragQuadZ: 0.0015,
    dragQuadYTop: 0.0155,
    dragQuadYBelly: 0.058,
    dragLinear: 0.005,
    rateScale: 1.0,
    pidResponse: 28,
    angleResponse: 18,
  },
  // Racing: 9.5:1 TWR, ultra-snappy PID, 260-300+ km/h sprints & dives
  racing: {
    twr: 9.5,
    hoverThrottle: 0.19,
    dragQuadX: 0.0032,
    dragQuadZ: 0.0011,
    dragQuadYTop: 0.0118,
    dragQuadYBelly: 0.046,
    dragLinear: 0.004,
    rateScale: 1.22,
    pidResponse: 34,
    angleResponse: 22,
  },
  // Cinewhoop: 3.8:1 TWR, heavier ducted aero damping, smooth controllable flight
  cinewhoop: {
    twr: 3.8,
    hoverThrottle: 0.36,
    dragQuadX: 0.011,
    dragQuadZ: 0.0055,
    dragQuadYTop: 0.036,
    dragQuadYBelly: 0.092,
    dragLinear: 0.02,
    rateScale: 0.68,
    pidResponse: 15,
    angleResponse: 12,
  },
};

// Base Acro mode max angular rates (rad/s) before settings & profile multipliers
const BASE_ACRO_PITCH_RATE = 6.2;
const BASE_ACRO_ROLL_RATE = 6.8;
const BASE_ACRO_YAW_RATE = 4.2;

// Angle / Self-Level limits (55° max tilt for steep fast flight in ANGLE mode too)
const ANGLE_MAX_TILT_RAD = THREE.MathUtils.degToRad(55);
const BASE_ANGLE_YAW_RATE = 2.8;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function applyExpo(x: number, expo: number): number {
  const e = clamp(expo, 0, 0.85);
  return x * (1 - e) + x * x * x * e;
}

function throttleToThrustRatio(t: number): number {
  const clamped = clamp(t, 0, 1);
  return 0.45 * clamped + 0.55 * clamped * clamped;
}

export class DroneController {
  private gameMode: GameMode = 'fly';
  private flightMode: FlightMode = 'ACRO';
  private settings: GameSettings = { ...DEFAULT_GAME_SETTINGS };
  private callbacks: DroneControllerCallbacks = {};

  private healthPct = 100;
  private signalPct = 99;
  private staticIntensity = 0;
  private impactGlitch = 0;
  private lastImpactStrength = 0;
  private motorsArmed = true;
  private flightTimeSec = 0;
  private currentThrottle = PROFILE_SPECS.freestyle.hoverThrottle;
  private prevThrottle = PROFILE_SPECS.freestyle.hoverThrottle;
  private currentAngularLoad = 0;
  private propwashIntensity = 0;
  private propwashPhase = 0;

  // Reusable math objects
  private localUp = new THREE.Vector3();
  private thrustVec = new THREE.Vector3();
  private localVel = new THREE.Vector3();
  private localDrag = new THREE.Vector3();
  private worldDrag = new THREE.Vector3();
  private localAngVel = new THREE.Vector3();
  private targetLocalAngVel = new THREE.Vector3();
  private worldAngVel = new THREE.Vector3();
  private invQuat = new THREE.Quaternion();
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(initialSettings?: GameSettings) {
    if (initialSettings) {
      this.settings = { ...initialSettings };
    }
    this.currentThrottle = this.getProfileSpec().hoverThrottle;
    this.prevThrottle = this.currentThrottle;
  }

  private getProfileSpec(): DroneProfileSpec {
    return PROFILE_SPECS[this.settings.droneProfile] ?? PROFILE_SPECS.freestyle;
  }

  public getHoverThrottle(): number {
    return this.getProfileSpec().hoverThrottle;
  }

  public setCallbacks(callbacks: DroneControllerCallbacks): void {
    this.callbacks = callbacks;
  }

  public updateSettings(settings: GameSettings): void {
    this.settings = { ...settings };
    this.updateSignalAndStatic();
  }

  public reset(mode: GameMode, initialFlightMode?: FlightMode): void {
    this.gameMode = mode;
    this.flightMode =
      initialFlightMode ?? (mode === 'training' ? 'ANGLE' : 'ACRO');
    this.healthPct = 100;
    this.signalPct = 99;
    this.staticIntensity = 0;
    this.impactGlitch = 0;
    this.lastImpactStrength = 0;
    this.motorsArmed = true;
    this.flightTimeSec = 0;
    this.currentThrottle = this.getProfileSpec().hoverThrottle;
    this.prevThrottle = this.currentThrottle;
    this.currentAngularLoad = 0;
    this.propwashIntensity = 0;
    this.propwashPhase = 0;
  }

  public respawnPreservingTime(): void {
    this.healthPct = 100;
    this.signalPct = 99;
    this.staticIntensity = 0;
    this.impactGlitch = 0;
    this.lastImpactStrength = 0;
    this.motorsArmed = true;
    this.currentThrottle = this.getProfileSpec().hoverThrottle;
    this.prevThrottle = this.currentThrottle;
    this.currentAngularLoad = 0;
    this.propwashIntensity = 0;
    this.propwashPhase = 0;
  }

  public setMotorsArmed(armed: boolean): void {
    this.motorsArmed = armed;
    if (!armed) {
      this.currentThrottle = 0;
      this.prevThrottle = 0;
      this.currentAngularLoad = 0;
      this.propwashIntensity = 0;
    }
  }

  public getMode(): GameMode {
    return this.gameMode;
  }

  public getFlightMode(): FlightMode {
    return this.flightMode;
  }

  public setFlightMode(mode: FlightMode): void {
    this.flightMode = mode;
  }

  public toggleFlightMode(): FlightMode {
    this.flightMode = this.flightMode === 'ACRO' ? 'ANGLE' : 'ACRO';
    return this.flightMode;
  }

  public isMotorsArmed(): boolean {
    return this.motorsArmed;
  }

  public getStaticIntensity(): number {
    return this.staticIntensity;
  }

  public getAngularLoad(): number {
    return this.currentAngularLoad;
  }

  public getThrottle(): number {
    return this.currentThrottle;
  }

  public getPropwashIntensity(): number {
    return this.propwashIntensity;
  }

  public getFlightTimeSec(): number {
    return this.flightTimeSec;
  }

  public getHealthPct(): number {
    return this.healthPct;
  }

  public getSignalPct(): number {
    return this.signalPct;
  }

  public getLastImpactStrength(): number {
    return this.lastImpactStrength;
  }

  public handleCollision(impactSpeed: number, angleFactor: number): void {
    const strength = clamp((impactSpeed - 1.5) / 24, 0.08, 1);
    this.lastImpactStrength = strength;
    this.callbacks.onImpact?.(strength);

    if (this.gameMode === 'training' || this.gameMode === 'siha') {
      this.healthPct = 100;
      this.signalPct = 99;
      this.staticIntensity = 0;
      return;
    }

    if (impactSpeed < 2.2) return;

    const damage = (impactSpeed - 2.0) * (2.2 + 4.6 * angleFactor);
    this.healthPct = Math.max(0, this.healthPct - damage);
    this.impactGlitch = Math.min(1, this.impactGlitch + strength * 0.85);

    if (this.healthPct <= 0 && this.motorsArmed) {
      this.healthPct = 0;
      this.motorsArmed = false;
      this.signalPct = 0;
      this.staticIntensity = clamp(1.0 * clamp(this.settings.staticMultiplier, 0, 1.5), 0, 1);
      this.callbacks.onCrash?.();
    } else {
      this.updateSignalAndStatic();
    }
  }

  private updateSignalAndStatic(): void {
    if (this.gameMode === 'training' || this.gameMode === 'siha') {
      this.signalPct = 99;
      this.staticIntensity = 0;
      return;
    }

    const staticMult = clamp(this.settings.staticMultiplier ?? 1.0, 0, 1.5);

    if (!this.motorsArmed || this.healthPct <= 0) {
      this.signalPct = 0;
      this.staticIntensity = clamp(1.0 * staticMult, 0, 1);
      return;
    }

    const damageRatio = (100 - this.healthPct) / 100;
    this.signalPct = clamp(Math.round(99 - damageRatio * 88 - this.impactGlitch * 25), 5, 99);

    const baseStatic = this.healthPct < 90 ? Math.pow(damageRatio, 1.35) * 0.82 : 0;
    this.staticIntensity = clamp((baseStatic + this.impactGlitch * 0.65) * staticMult, 0, 1);
  }

  /**
   * Called inside PhysicsWorld's fixed-timestep loop (120Hz).
   * Zero artificial velocity caps — pure thrust, gravity, and 3-axis anisotropic aerodynamic drag.
   */
  public stepPhysics(physics: PhysicsWorld, input: ControlInput, fixedDt: number): void {
    const pose = physics.getDronePose();
    const spec = this.getProfileSpec();
    const maxThrust = WEIGHT * spec.twr;

    if (this.motorsArmed) {
      this.flightTimeSec += fixedDt;
    }

    if (this.impactGlitch > 0) {
      this.impactGlitch = Math.max(0, this.impactGlitch - fixedDt * 2.1);
    }
    if (this.lastImpactStrength > 0) {
      this.lastImpactStrength = Math.max(0, this.lastImpactStrength - fixedDt * 2.8);
    }
    this.updateSignalAndStatic();

    // True 3-axis anisotropic quadratic drag in drone local space:
    // - Nose (-Z): ultra-low drag so steep dives accelerate past 220-260+ km/h
    // - Lateral (X): low drag for crisp rolls & knife-edge lines
    // - Belly (-Y, localVel.y < 0): ~38x higher drag so pitching belly into airflow brakes hard!
    this.invQuat.copy(pose.quaternion).invert();
    this.localVel.copy(pose.linvel).applyQuaternion(this.invQuat);
    const speed = this.localVel.length();

    const dragQuadY = this.localVel.y < 0 ? spec.dragQuadYBelly : spec.dragQuadYTop;

    this.localDrag.set(
      -this.localVel.x * (spec.dragLinear + spec.dragQuadX * speed),
      -this.localVel.y * (spec.dragLinear + dragQuadY * speed),
      -this.localVel.z * (spec.dragLinear + spec.dragQuadZ * speed)
    );
    this.worldDrag.copy(this.localDrag).applyQuaternion(pose.quaternion);
    physics.applyForce(this.worldDrag.x, this.worldDrag.y, this.worldDrag.z);

    if (!this.motorsArmed) {
      this.currentThrottle = 0;
      this.prevThrottle = 0;
      this.currentAngularLoad = 0;
      this.propwashIntensity = Math.max(0, this.propwashIntensity - fixedDt * 5);
      return;
    }

    this.prevThrottle = this.currentThrottle;
    this.currentThrottle = clamp(input.throttle, 0, 1);
    const throttleRate = (this.currentThrottle - this.prevThrottle) / fixedDt;

    // Drone local +Y axis in world space
    this.localUp.set(0, 1, 0).applyQuaternion(pose.quaternion);

    // Nonlinear 6S ESC thrust curve
    let thrustMag = throttleToThrustRatio(this.currentThrottle) * maxThrust;

    if (this.flightMode === 'ANGLE') {
      const isSiha = this.gameMode === 'siha';
      const deadband = isSiha ? 0.16 : 0.085;
      const nearNeutral = Math.abs(this.currentThrottle - spec.hoverThrottle) < deadband;
      const cosTilt = Math.max(0.55, this.localUp.y);
      if (nearNeutral) {
        const hoverRatio = throttleToThrustRatio(spec.hoverThrottle);
        const deltaRatio = throttleToThrustRatio(this.currentThrottle) - hoverRatio;
        thrustMag = WEIGHT / cosTilt + deltaRatio * maxThrust;
        const dampGain = isSiha ? 4.8 : 2.6;
        const altDamp = clamp(-pose.linvel.y * dampGain * DRONE_MASS, -WEIGHT * 0.75, WEIGHT * 1.0);
        thrustMag = Math.max(0, thrustMag + altDamp);
      }
    }

    this.thrustVec.copy(this.localUp).multiplyScalar(thrustMag);
    physics.applyForce(this.thrustVec.x, this.thrustVec.y, this.thrustVec.z);

    // Betaflight Airmode: 100% rotational PID authority even at 0% throttle!
    this.localAngVel.copy(pose.angvel).applyQuaternion(this.invQuat);

    const pitchRateMult = clamp(this.settings.pitchRate ?? 1.0, 0.4, 2.0) * spec.rateScale;
    const rollRateMult = clamp(this.settings.rollRate ?? 1.0, 0.4, 2.0) * spec.rateScale;
    const yawRateMult = clamp(this.settings.yawRate ?? 1.0, 0.4, 2.0) * spec.rateScale;
    const expo = clamp(this.settings.expo ?? 0.35, 0, 0.85);

    if (this.flightMode === 'ACRO') {
      const targetPitchRate = -applyExpo(input.pitch, expo) * BASE_ACRO_PITCH_RATE * pitchRateMult;
      const targetYawRate = -applyExpo(input.yaw, expo * 0.75) * BASE_ACRO_YAW_RATE * yawRateMult;
      const targetRollRate = -applyExpo(input.roll, expo) * BASE_ACRO_ROLL_RATE * rollRateMult;

      this.targetLocalAngVel.set(targetPitchRate, targetYawRate, targetRollRate);

      const response = 1 - Math.exp(-spec.pidResponse * fixedDt);
      this.localAngVel.lerp(this.targetLocalAngVel, response);
    } else {
      // ANGLE / Self-Level auto-stabilization (55° max bank/pitch)
      this.euler.setFromQuaternion(pose.quaternion, 'YXZ');
      const currentPitch = this.euler.x;
      const currentRoll = this.euler.z;

      const targetPitch = -applyExpo(input.pitch, expo * 0.5) * ANGLE_MAX_TILT_RAD;
      const targetRoll = -applyExpo(input.roll, expo * 0.5) * ANGLE_MAX_TILT_RAD;

      const pitchErr = targetPitch - currentPitch;
      const rollErr = targetRoll - currentRoll;

      const kpPitch = 9.2 * Math.min(1.5, 0.65 + 0.35 * pitchRateMult);
      const kpRoll = 9.2 * Math.min(1.5, 0.65 + 0.35 * rollRateMult);
      const targetPitchRate = clamp(pitchErr * kpPitch, -5.6, 5.6);
      const targetRollRate = clamp(rollErr * kpRoll, -5.6, 5.6);
      const targetYawRate = -applyExpo(input.yaw, expo * 0.5) * BASE_ANGLE_YAW_RATE * yawRateMult;

      this.targetLocalAngVel.set(targetPitchRate, targetYawRate, targetRollRate);

      const response = 1 - Math.exp(-spec.angleResponse * fixedDt);
      this.localAngVel.lerp(this.targetLocalAngVel, response);
    }

    // Subtle Propwash / Turbulence during hard belly pull-outs from fast dives
    const angSpeed = this.localAngVel.length();
    let targetPropwash = 0;
    if ((pose.linvel.y < -5.5 || this.localVel.y < -6.0) && this.currentThrottle > 0.38) {
      const descentSpeed = Math.max(-pose.linvel.y, -this.localVel.y);
      const descentFactor = clamp((descentSpeed - 5.5) / 18, 0, 1);
      const pulloutFactor = clamp((this.currentThrottle - 0.35) / 0.55, 0, 1);
      targetPropwash = Math.max(targetPropwash, descentFactor * pulloutFactor);
    }
    if (angSpeed > 2.8 && throttleRate > 0.75) {
      const surgeFactor = clamp((angSpeed - 2.8) / 4.5, 0, 1) * clamp(throttleRate / 3.0, 0, 1);
      targetPropwash = Math.max(targetPropwash, surgeFactor * 0.75);
    }

    const propwashAlpha =
      targetPropwash > this.propwashIntensity
        ? 1 - Math.exp(-12 * fixedDt)
        : 1 - Math.exp(-4.5 * fixedDt);
    this.propwashIntensity += (targetPropwash - this.propwashIntensity) * propwashAlpha;
    if (this.propwashIntensity < 0.004) this.propwashIntensity = 0;

    if (this.propwashIntensity > 0.02) {
      this.propwashPhase += fixedDt * 58;
      const osc = Math.sin(this.propwashPhase) * this.propwashIntensity * 0.32;
      const osc2 = Math.cos(this.propwashPhase * 1.31) * this.propwashIntensity * 0.24;
      this.localAngVel.z += osc;
      this.localAngVel.x += osc2;
    }

    this.currentAngularLoad = clamp(angSpeed / 6.0, 0, 1.5);

    this.worldAngVel.copy(this.localAngVel).applyQuaternion(pose.quaternion);
    physics.setAngvel(this.worldAngVel.x, this.worldAngVel.y, this.worldAngVel.z);
  }

  public computeEulerAnglesDeg(quaternion: THREE.Quaternion): {
    pitchDeg: number;
    rollDeg: number;
    headingDeg: number;
  } {
    this.euler.setFromQuaternion(quaternion, 'YXZ');
    const pitchDeg = THREE.MathUtils.radToDeg(this.euler.x);
    const rollDeg = -THREE.MathUtils.radToDeg(this.euler.z);
    const rawHeading = -THREE.MathUtils.radToDeg(this.euler.y);
    const headingDeg = ((rawHeading % 360) + 360) % 360;
    return { pitchDeg, rollDeg, headingDeg };
  }

  public buildTelemetry(
    physics: PhysicsWorld,
    input: ControlInput,
    mapName: string,
    headlightOn: boolean,
    lightingPreset: LightingPreset,
    cameraMode: CameraMode,
    cameraTiltDeg: number,
    replay: ReplayState
  ): TelemetryData {
    const pose = physics.getDronePose();
    const speedKmh = pose.linvel.length() * 3.6;
    const altitudeM = Math.max(0, pose.position.y);
    const angles = this.computeEulerAnglesDeg(pose.quaternion);

    return {
      speedKmh: Math.round(speedKmh * 10) / 10,
      altitudeM: Math.round(altitudeM * 10) / 10,
      throttlePct: Math.round(this.currentThrottle * 100),
      pitchDeg: Math.round(angles.pitchDeg * 10) / 10,
      rollDeg: Math.round(angles.rollDeg * 10) / 10,
      headingDeg: Math.round(angles.headingDeg),
      healthPct: Math.round(this.healthPct),
      signalPct: Math.round(this.signalPct),
      staticIntensity: Math.round(this.staticIntensity * 1000) / 1000,
      flightTimeSec: this.flightTimeSec,
      mode: this.gameMode,
      flightMode: this.flightMode,
      mapName,
      motorsArmed: this.motorsArmed,
      pointerLocked: input.pointerLocked,
      gamepadConnected: input.gamepadConnected,
      lastImpactStrength: Math.round(this.lastImpactStrength * 100) / 100,
      headlightOn,
      lightingPreset,
      droneProfile: this.settings.droneProfile,
      propwashIntensity: Math.round(this.propwashIntensity * 1000) / 1000,
      cameraMode,
      cameraTiltDeg: Math.round(cameraTiltDeg),
      replay,
    };
  }
}
