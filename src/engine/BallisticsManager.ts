import * as THREE from 'three';
import type { PhysicsWorld } from './PhysicsWorld';
import type { KamikazeManager, BombImpactResult } from './KamikazeManager';
import type { AircraftId, WeaponSlotState, WeaponType } from './types';

interface WeaponSpec {
  id: WeaponType;
  label: string;
  kind: 'bomb' | 'missile' | 'gun';
  maxAmmo: number;
  cooldownSec: number;
  dragCoeff: number; // quadratic drag: a_drag = -dragCoeff * speed * vel
  muzzleSpeedMs: number;
  blastRadiusM: number;
  burnTimeSec: number;
  burnAccelMs2: number;
  proNavN: number;
  maxTurnG: number;
}

const WEAPON_SPECS: Record<WeaponType, WeaponSpec> = {
  gbu12: {
    id: 'gbu12',
    label: 'GBU-12 Paveway II',
    kind: 'bomb',
    maxAmmo: 6,
    cooldownSec: 0.7,
    dragCoeff: 0.00055,
    muzzleSpeedMs: 0,
    blastRadiusM: 18,
    burnTimeSec: 0,
    burnAccelMs2: 0,
    proNavN: 0,
    maxTurnG: 0,
  },
  mk82: {
    id: 'mk82',
    label: 'Mk-82 500lb',
    kind: 'bomb',
    maxAmmo: 6,
    cooldownSec: 0.45,
    dragCoeff: 0.00065,
    muzzleSpeedMs: 0,
    blastRadiusM: 16,
    burnTimeSec: 0,
    burnAccelMs2: 0,
    proNavN: 0,
    maxTurnG: 0,
  },
  hellfire: {
    id: 'hellfire',
    label: 'AGM-114 Hellfire',
    kind: 'missile',
    maxAmmo: 4,
    cooldownSec: 0.9,
    dragCoeff: 0.0009,
    muzzleSpeedMs: 28,
    blastRadiusM: 14,
    burnTimeSec: 3.2,
    burnAccelMs2: 95,
    proNavN: 4.0,
    maxTurnG: 25,
  },
  maverick: {
    id: 'maverick',
    label: 'AGM-65 Maverick',
    kind: 'missile',
    maxAmmo: 4,
    cooldownSec: 0.9,
    dragCoeff: 0.0008,
    muzzleSpeedMs: 36,
    blastRadiusM: 17,
    burnTimeSec: 4.0,
    burnAccelMs2: 110,
    proNavN: 4.2,
    maxTurnG: 25,
  },
  gun_20mm: {
    id: 'gun_20mm',
    label: 'M61 Vulcan 20mm',
    kind: 'gun',
    maxAmmo: 510,
    cooldownSec: 0.048,
    dragCoeff: 0.00012,
    muzzleSpeedMs: 1030,
    blastRadiusM: 3.5,
    burnTimeSec: 0,
    burnAccelMs2: 0,
    proNavN: 0,
    maxTurnG: 0,
  },
  gun_30mm: {
    id: 'gun_30mm',
    label: 'GAU-8 Avenger 30mm',
    kind: 'gun',
    maxAmmo: 1150,
    cooldownSec: 0.040,
    dragCoeff: 0.00011,
    muzzleSpeedMs: 1010,
    blastRadiusM: 5.5,
    burnTimeSec: 0,
    burnAccelMs2: 0,
    proNavN: 0,
    maxTurnG: 0,
  },
};

const AIRCRAFT_LOADOUTS: Partial<Record<AircraftId, WeaponType[]>> = {
  mq9_reaper: ['gbu12', 'hellfire'],
  f16c: ['gun_20mm', 'mk82', 'maverick'],
  f22a: ['gun_20mm', 'gbu12'],
  a10c: ['gun_30mm', 'maverick', 'mk82'],
};

const GUN_WING_POD_CONFIG: Record<
  string,
  { x: number; y: number; z: number; boresightY: number }
> = {
  f16c: { x: 2.05, y: -1.12, z: -0.35, boresightY: 0.04 },
  f22a: { x: 2.45, y: -1.02, z: -0.55, boresightY: 0.02 },
  a10c: { x: 2.75, y: -0.45, z: -0.85, boresightY: 1.08 },
  default: { x: 2.1, y: -0.85, z: -0.45, boresightY: 0.05 },
};
const DEFAULT_GUN_CONVERGENCE_M = 520;

const GRAVITY_MS2 = 9.81;

interface ActiveProjectile {
  spec: WeaponSpec;
  mesh: THREE.Object3D;
  position: THREE.Vector3;
  prevPosition: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  flameMesh?: THREE.Mesh;
  targetPoint: THREE.Vector3 | null;
  targetId: number | null;
}

export interface ReplayProjectileEvent {
  time: number;
  weaponId: WeaponType;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  hasTarget: boolean;
  targetX: number;
  targetY: number;
  targetZ: number;
}

export interface FiredProjectileInfo {
  spec: WeaponSpec;
  spawnPos: THREE.Vector3;
  initVel: THREE.Vector3;
  targetPoint: THREE.Vector3 | null;
}

export interface BallisticsTelemetrySnapshot {
  activeWeapon: WeaponType;
  activeWeaponLabel: string;
  weapons: WeaponSlotState[];
  ccipScreen: { x: number; y: number; visible: boolean; inRange: boolean };
  lockedTargetScreen: { x: number; y: number; visible: boolean; distanceM: number };
}

function segmentToSphereSq(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  if (abLenSq < 1e-8) {
    return (ax - cx) ** 2 + (ay - cy) ** 2 + (az - cz) ** 2;
  }
  const t = Math.max(0, Math.min(1, ((cx - ax) * abx + (cy - ay) * aby + (cz - az) * abz) / abLenSq));
  const dx = ax + abx * t - cx;
  const dy = ay + aby * t - cy;
  const dz = az + abz * t - cz;
  return dx * dx + dy * dy + dz * dz;
}

export class BallisticsManager {
  private scene: THREE.Scene;
  private physics: PhysicsWorld;
  private kamikaze: KamikazeManager;
  private root: THREE.Group;

  private slots: Array<{ spec: WeaponSpec; ammo: number }> = [];
  private activeSlotIdx = 0;
  private currentAircraftId: AircraftId = 'f16c';
  private cooldown = 0;
  private projectiles: ActiveProjectile[] = [];
  private replayProjectiles: ActiveProjectile[] = [];

  // Dual wing-pod muzzle flashes
  private leftMuzzleFlash: THREE.Group;
  private rightMuzzleFlash: THREE.Group;
  private muzzleFlashTimer = 0;
  private muzzleFlashCoreGeo = new THREE.SphereGeometry(0.22, 8, 8);
  private muzzleFlashConeGeo = new THREE.ConeGeometry(0.24, 1.35, 8);
  private muzzleFlashFlareGeo = new THREE.PlaneGeometry(0.95, 0.22);
  private muzzleFlashCoreMat = new THREE.MeshBasicMaterial({
    color: 0xfff5cc,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  private muzzleFlashConeMat = new THREE.MeshBasicMaterial({
    color: 0xff9429,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private muzzleFlashFlareMat = new THREE.MeshBasicMaterial({
    color: 0xffd27a,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // 3D CCIP ground reticle & laser designation dot
  private ccipGroup: THREE.Group;
  private ccipRingMat: THREE.MeshBasicMaterial;
  private ccipWorldPos = new THREE.Vector3();
  private ccipVisible = false;
  private ccipInRange = false;

  private laserDot: THREE.Mesh;
  private laserWorldPos = new THREE.Vector3();
  private laserActive = false;

  private lockedTargetPos = new THREE.Vector3();
  private lockedTargetDistM = 0;
  private hasLock = false;

  // Shared geometries & materials
  private bombBodyGeo = new THREE.CylinderGeometry(0.18, 0.22, 1.8, 10);
  private missileBodyGeo = new THREE.CylinderGeometry(0.12, 0.14, 2.0, 10);
  private tracerGeo = new THREE.CylinderGeometry(0.075, 0.075, 3.4, 6);
  private flameGeo = new THREE.ConeGeometry(0.18, 1.6, 8);
  private bombMat = new THREE.MeshStandardMaterial({ color: 0x3b4238, roughness: 0.55, metalness: 0.35 });
  private missileMat = new THREE.MeshStandardMaterial({ color: 0xd4d4d8, roughness: 0.45, metalness: 0.4 });
  private tracer20Mat = new THREE.MeshBasicMaterial({ color: 0xffd27a });
  private tracer30Mat = new THREE.MeshBasicMaterial({ color: 0xff7b29 });
  private flameMat = new THREE.MeshBasicMaterial({
    color: 0xff9a3c,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  // Reusable math objects
  private tmpForward = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpLocalUp = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpAimPoint = new THREE.Vector3();
  private tmpBoresightOrigin = new THREE.Vector3();
  private tmpConvFallback = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpTwistQuat = new THREE.Quaternion();
  private tmpUp = new THREE.Vector3(0, 1, 0);
  private tmpNegZ = new THREE.Vector3(0, 0, -1);
  private tmpSimPos = new THREE.Vector3();
  private tmpSimPrev = new THREE.Vector3();
  private tmpSimVel = new THREE.Vector3();
  private tmpStep = new THREE.Vector3();
  private tmpRelPos = new THREE.Vector3();
  private tmpRelVel = new THREE.Vector3();
  private tmpOmega = new THREE.Vector3();
  private tmpAccel = new THREE.Vector3();
  private tmpProj = new THREE.Vector3();
  private tmpOffset = new THREE.Vector3();

  constructor(scene: THREE.Scene, physics: PhysicsWorld, kamikaze: KamikazeManager) {
    this.scene = scene;
    this.physics = physics;
    this.kamikaze = kamikaze;

    this.root = new THREE.Group();
    this.root.name = 'ballistics_root';
    this.scene.add(this.root);

    this.bombBodyGeo.rotateX(Math.PI / 2);
    this.missileBodyGeo.rotateX(Math.PI / 2);
    this.tracerGeo.rotateX(Math.PI / 2);
    this.flameGeo.rotateX(-Math.PI / 2);
    this.flameGeo.translate(0, 0, 1.5);
    this.muzzleFlashConeGeo.rotateX(-Math.PI / 2);
    this.muzzleFlashConeGeo.translate(0, 0, -0.7);

    // Dual wing-pod muzzle flashes
    this.leftMuzzleFlash = this.createMuzzleFlashGroup();
    this.rightMuzzleFlash = this.createMuzzleFlashGroup();
    this.root.add(this.leftMuzzleFlash);
    this.root.add(this.rightMuzzleFlash);

    // 3D CCIP reticle
    this.ccipGroup = new THREE.Group();
    this.ccipGroup.visible = false;
    this.ccipRingMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.2, 4.1, 36), this.ccipRingMat);
    ring.rotation.x = -Math.PI / 2;
    this.ccipGroup.add(ring);
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.9, 16), this.ccipRingMat);
    dot.rotation.x = -Math.PI / 2;
    this.ccipGroup.add(dot);
    this.root.add(this.ccipGroup);

    // Laser designation spot
    const laserMat = new THREE.MeshBasicMaterial({
      color: 0xff2a2a,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.laserDot = new THREE.Mesh(new THREE.SphereGeometry(0.85, 12, 10), laserMat);
    this.laserDot.visible = false;
    this.root.add(this.laserDot);
  }

  private createMuzzleFlashGroup(): THREE.Group {
    const grp = new THREE.Group();
    grp.visible = false;
    const core = new THREE.Mesh(this.muzzleFlashCoreGeo, this.muzzleFlashCoreMat);
    grp.add(core);
    const cone = new THREE.Mesh(this.muzzleFlashConeGeo, this.muzzleFlashConeMat);
    grp.add(cone);
    const flareA = new THREE.Mesh(this.muzzleFlashFlareGeo, this.muzzleFlashFlareMat);
    const flareB = new THREE.Mesh(this.muzzleFlashFlareGeo, this.muzzleFlashFlareMat);
    flareB.rotation.z = Math.PI / 2;
    flareA.position.z = -0.15;
    flareB.position.z = -0.15;
    grp.add(flareA, flareB);
    return grp;
  }

  private getGunPodConfig() {
    return GUN_WING_POD_CONFIG[this.currentAircraftId] ?? GUN_WING_POD_CONFIG.default;
  }

  private syncMuzzleFlashesPose(
    originPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion,
    randomizeTwist = false
  ): void {
    const cfg = this.getGunPodConfig();
    this.tmpOffset.set(-cfg.x, cfg.y, cfg.z).applyQuaternion(aircraftQuat).add(originPos);
    this.leftMuzzleFlash.position.copy(this.tmpOffset);
    this.tmpOffset.set(cfg.x, cfg.y, cfg.z).applyQuaternion(aircraftQuat).add(originPos);
    this.rightMuzzleFlash.position.copy(this.tmpOffset);

    if (randomizeTwist) {
      this.tmpTwistQuat.setFromAxisAngle(this.tmpNegZ, Math.random() * Math.PI);
      this.leftMuzzleFlash.quaternion.copy(aircraftQuat).multiply(this.tmpTwistQuat);
      this.tmpTwistQuat.setFromAxisAngle(this.tmpNegZ, Math.random() * Math.PI);
      this.rightMuzzleFlash.quaternion.copy(aircraftQuat).multiply(this.tmpTwistQuat);
      const s = 0.85 + Math.random() * 0.4;
      this.leftMuzzleFlash.scale.setScalar(s);
      this.rightMuzzleFlash.scale.setScalar(0.85 + Math.random() * 0.4);
    } else {
      this.leftMuzzleFlash.quaternion.copy(aircraftQuat);
      this.rightMuzzleFlash.quaternion.copy(aircraftQuat);
    }
  }

  private resolveGunConvergenceDist(
    boresightOrigin: THREE.Vector3,
    forwardDir: THREE.Vector3
  ): number {
    let bestDist = Infinity;

    const rayToi = this.physics.castRay(boresightOrigin, forwardDir, 950);
    if (rayToi !== null && rayToi > 20) {
      bestDist = rayToi;
    }

    const targets = this.kamikaze.getLivingTargets();
    for (const t of targets) {
      const tx = t.position.x - boresightOrigin.x;
      const ty = t.position.y + t.centerOffsetY - boresightOrigin.y;
      const tz = t.position.z - boresightOrigin.z;
      const proj = tx * forwardDir.x + ty * forwardDir.y + tz * forwardDir.z;
      if (proj < 25 || proj > 950) continue;
      const perpSq = tx * tx + ty * ty + tz * tz - proj * proj;
      const tubeR = Math.max(12, t.hitRadius + 4);
      if (perpSq <= tubeR * tubeR && proj < bestDist) {
        bestDist = proj;
      }
    }

    if (bestDist < Infinity) {
      return Math.max(120, Math.min(950, bestDist));
    }

    if (this.hasLock) {
      this.tmpRelPos.subVectors(this.lockedTargetPos, boresightOrigin);
      const len = this.tmpRelPos.length();
      if (len > 40) {
        const dot = this.tmpRelPos.dot(forwardDir) / len;
        if (dot > 0.97) {
          return Math.max(140, Math.min(900, this.lockedTargetDistM));
        }
      }
    }

    return DEFAULT_GUN_CONVERGENCE_M;
  }

  public configureForAircraft(aircraftId: AircraftId): void {
    this.clear();
    this.currentAircraftId = aircraftId;
    const list = AIRCRAFT_LOADOUTS[aircraftId] ?? [];
    this.slots = list.map((wId) => ({
      spec: WEAPON_SPECS[wId],
      ammo: WEAPON_SPECS[wId].maxAmmo,
    }));
    this.activeSlotIdx = 0;
    this.cooldown = 0;
  }

  public getActiveWeaponSpec(): WeaponSpec | null {
    return this.slots[this.activeSlotIdx]?.spec ?? null;
  }

  public getActiveSlotIndex(): number {
    return this.activeSlotIdx;
  }

  public getAmmoTuple(): [number, number, number] {
    return [
      this.slots[0]?.ammo ?? 0,
      this.slots[1]?.ammo ?? 0,
      this.slots[2]?.ammo ?? 0,
    ];
  }

  public setLiveProjectilesVisible(visible: boolean): void {
    for (const p of this.projectiles) {
      p.mesh.visible = visible;
    }
  }

  public clearReplayProjectiles(): void {
    for (const p of this.replayProjectiles) {
      this.root.remove(p.mesh);
    }
    this.replayProjectiles = [];
  }

  public triggerReplayProjectile(ev: ReplayProjectileEvent): void {
    const spec = WEAPON_SPECS[ev.weaponId];
    if (!spec) return;

    const startPos = new THREE.Vector3(ev.x, ev.y, ev.z);
    const initVel = new THREE.Vector3(ev.vx, ev.vy, ev.vz);
    const targetPoint = ev.hasTarget
      ? new THREE.Vector3(ev.targetX, ev.targetY, ev.targetZ)
      : null;

    let mesh: THREE.Object3D;
    let flameMesh: THREE.Mesh | undefined;
    if (spec.kind === 'bomb') {
      mesh = new THREE.Mesh(this.bombBodyGeo, this.bombMat);
    } else if (spec.kind === 'missile') {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(this.missileBodyGeo, this.missileMat);
      grp.add(body);
      flameMesh = new THREE.Mesh(this.flameGeo, this.flameMat);
      grp.add(flameMesh);
      mesh = grp;
    } else {
      mesh = new THREE.Mesh(
        this.tracerGeo,
        spec.id === 'gun_30mm' ? this.tracer30Mat : this.tracer20Mat
      );
    }

    mesh.position.copy(startPos);
    if (initVel.lengthSq() > 0.25) {
      this.tmpDir.copy(initVel).normalize();
      this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.tmpDir);
      mesh.quaternion.copy(this.tmpQuat);
    }
    this.root.add(mesh);

    this.replayProjectiles.push({
      spec,
      mesh,
      position: startPos,
      prevPosition: startPos.clone(),
      velocity: initVel,
      age: 0,
      maxAge: spec.kind === 'gun' ? 3.2 : 18.0,
      flameMesh,
      targetPoint,
      targetId: null,
    });
  }

  public updateReplayProjectiles(dt: number): void {
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);
      if (this.muzzleFlashTimer <= 0) {
        this.leftMuzzleFlash.visible = false;
        this.rightMuzzleFlash.visible = false;
      }
    }
    const targets = this.kamikaze.getLivingTargets();
    for (let i = this.replayProjectiles.length - 1; i >= 0; i--) {
      const p = this.replayProjectiles[i];
      p.age += dt;
      p.prevPosition.copy(p.position);

      const speed = p.velocity.length();
      if (p.spec.kind === 'missile') {
        if (p.flameMesh) {
          p.flameMesh.visible = p.age <= p.spec.burnTimeSec;
        }
        if (p.age <= p.spec.burnTimeSec) {
          if (speed > 0.5) {
            this.tmpDir.copy(p.velocity).divideScalar(speed);
          } else {
            this.tmpDir.set(0, 0, -1);
          }
          p.velocity.addScaledVector(this.tmpDir, p.spec.burnAccelMs2 * dt);
        }
        if (p.targetPoint && speed > 5) {
          this.tmpRelPos.subVectors(p.targetPoint, p.position);
          const rSq = this.tmpRelPos.lengthSq();
          if (rSq > 4.0) {
            this.tmpRelVel.copy(p.velocity).negate();
            this.tmpOmega.crossVectors(this.tmpRelPos, this.tmpRelVel).divideScalar(rSq);
            this.tmpAccel.crossVectors(p.velocity, this.tmpOmega).multiplyScalar(p.spec.proNavN);
            const maxAccel = p.spec.maxTurnG * GRAVITY_MS2;
            const accelMag = this.tmpAccel.length();
            if (accelMag > maxAccel) {
              this.tmpAccel.multiplyScalar(maxAccel / accelMag);
            }
            p.velocity.addScaledVector(this.tmpAccel, dt);
          }
        }
      }

      p.velocity.y -= GRAVITY_MS2 * dt;
      const dragFactor = p.spec.dragCoeff * p.velocity.length() * dt;
      if (dragFactor > 0) {
        p.velocity.multiplyScalar(Math.max(0.2, 1.0 - dragFactor));
      }

      p.position.addScaledVector(p.velocity, dt);
      p.mesh.position.copy(p.position);

      if (p.velocity.lengthSq() > 0.25) {
        this.tmpDir.copy(p.velocity).normalize();
        this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.tmpDir);
        p.mesh.quaternion.copy(this.tmpQuat);
      }

      let hit = false;
      for (const t of targets) {
        const rad = t.hitRadius + (p.spec.kind === 'gun' ? 2.4 : 3.2);
        const dSq = segmentToSphereSq(
          p.prevPosition.x,
          p.prevPosition.y,
          p.prevPosition.z,
          p.position.x,
          p.position.y,
          p.position.z,
          t.position.x,
          t.position.y + t.centerOffsetY,
          t.position.z
        );
        if (dSq <= rad * rad) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        this.tmpStep.subVectors(p.position, p.prevPosition);
        const stepLen = this.tmpStep.length();
        if (stepLen > 0.05) {
          this.tmpStep.divideScalar(stepLen);
          if (this.physics.castRay(p.prevPosition, this.tmpStep, stepLen) !== null) {
            hit = true;
          }
        }
      }

      if (hit || p.position.y <= 0.1 || p.age >= p.maxAge) {
        this.root.remove(p.mesh);
        this.replayProjectiles.splice(i, 1);
      }
    }
  }

  public selectWeapon(indexOrNext: number | 'next'): WeaponSpec | null {
    if (this.slots.length === 0) return null;
    if (indexOrNext === 'next') {
      this.activeSlotIdx = (this.activeSlotIdx + 1) % this.slots.length;
    } else if (indexOrNext >= 0 && indexOrNext < this.slots.length) {
      this.activeSlotIdx = indexOrNext;
    }
    return this.slots[this.activeSlotIdx].spec;
  }

  public setLaserDesignation(active: boolean, worldPos?: THREE.Vector3): void {
    this.laserActive = active && Boolean(worldPos);
    if (this.laserActive && worldPos) {
      this.laserWorldPos.copy(worldPos);
      this.laserDot.position.copy(worldPos);
      this.laserDot.visible = true;
    } else {
      this.laserDot.visible = false;
    }
  }

  public isGunActive(): boolean {
    return this.getActiveWeaponSpec()?.kind === 'gun';
  }

  public fire(
    originPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion,
    aircraftVel: THREE.Vector3,
    useContinuousGun: boolean
  ): FiredProjectileInfo[] {
    const slot = this.slots[this.activeSlotIdx];
    if (!slot || slot.ammo <= 0 || this.cooldown > 0) return [];
    if (useContinuousGun && slot.spec.kind !== 'gun') return [];

    const spec = slot.spec;
    slot.ammo -= 1;
    this.cooldown = spec.cooldownSec;

    this.tmpForward.set(0, 0, -1).applyQuaternion(aircraftQuat).normalize();
    this.tmpRight.set(1, 0, 0).applyQuaternion(aircraftQuat).normalize();
    this.tmpLocalUp.set(0, 1, 0).applyQuaternion(aircraftQuat).normalize();

    if (spec.kind === 'gun') {
      const cfg = this.getGunPodConfig();
      this.tmpBoresightOrigin.copy(originPos).addScaledVector(this.tmpLocalUp, cfg.boresightY);
      const convDist = this.resolveGunConvergenceDist(this.tmpBoresightOrigin, this.tmpForward);
      this.tmpAimPoint.copy(this.tmpBoresightOrigin).addScaledVector(this.tmpForward, convDist);

      const forwardAirspeed = Math.max(0, aircraftVel.dot(this.tmpForward));
      const totalSpeed = spec.muzzleSpeedMs + forwardAirspeed;

      const firedList: FiredProjectileInfo[] = [];
      for (const side of [-1, 1] as const) {
        const startPos = new THREE.Vector3(side * cfg.x, cfg.y, cfg.z)
          .applyQuaternion(aircraftQuat)
          .add(originPos);

        this.tmpDir.subVectors(this.tmpAimPoint, startPos).normalize();
        this.tmpDir.x += (Math.random() - 0.5) * 0.0038;
        this.tmpDir.y += (Math.random() - 0.5) * 0.0038;
        this.tmpDir.z += (Math.random() - 0.5) * 0.0038;
        this.tmpDir.normalize();

        const initVel = this.tmpDir.clone().multiplyScalar(totalSpeed);
        const mesh = new THREE.Mesh(
          this.tracerGeo,
          spec.id === 'gun_30mm' ? this.tracer30Mat : this.tracer20Mat
        );
        mesh.position.copy(startPos);
        this.tmpQuat.setFromUnitVectors(this.tmpNegZ, this.tmpDir);
        mesh.quaternion.copy(this.tmpQuat);
        this.root.add(mesh);

        this.projectiles.push({
          spec,
          mesh,
          position: startPos,
          prevPosition: startPos.clone(),
          velocity: initVel,
          age: 0,
          maxAge: 2.2,
          targetPoint: null,
          targetId: null,
        });

        firedList.push({
          spec,
          spawnPos: startPos.clone(),
          initVel: initVel.clone(),
          targetPoint: null,
        });
      }

      this.muzzleFlashTimer = 0.046;
      this.leftMuzzleFlash.visible = true;
      this.rightMuzzleFlash.visible = true;
      this.syncMuzzleFlashesPose(originPos, aircraftQuat, true);

      return firedList;
    }

    // Alternate left/right wing pylon offset in aircraft local frame
    const side = slot.ammo % 2 === 0 ? 1 : -1;
    const startPos = new THREE.Vector3(side * 1.9, -0.85, 0)
      .applyQuaternion(aircraftQuat)
      .add(originPos);
    this.tmpDir.copy(this.tmpForward);

    // Inherit aircraft instantaneous velocity vector + muzzle velocity
    const initVel = aircraftVel.clone();
    if (spec.muzzleSpeedMs > 0) {
      initVel.addScaledVector(this.tmpDir, spec.muzzleSpeedMs);
    } else {
      initVel.y -= 1.8; // clean ejector rack push
    }

    let mesh: THREE.Object3D;
    let flameMesh: THREE.Mesh | undefined;
    let targetPoint: THREE.Vector3 | null = null;
    let targetId: number | null = null;

    if (spec.kind === 'bomb') {
      mesh = new THREE.Mesh(this.bombBodyGeo, this.bombMat);
    } else {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(this.missileBodyGeo, this.missileMat);
      grp.add(body);
      flameMesh = new THREE.Mesh(this.flameGeo, this.flameMat);
      grp.add(flameMesh);
      mesh = grp;

      // Acquire lock: laser spot takes priority, else nearest target in forward cone
      if (this.laserActive) {
        targetPoint = this.laserWorldPos.clone();
      } else {
        const best = this.findBestForwardTarget(originPos, this.tmpForward);
        if (best) {
          targetId = best.id;
          targetPoint = new THREE.Vector3(
            best.position.x,
            best.position.y + best.centerOffsetY,
            best.position.z
          );
        }
      }
    }

    mesh.position.copy(startPos);
    if (initVel.lengthSq() > 0.5) {
      this.tmpQuat.setFromUnitVectors(this.tmpNegZ, initVel.clone().normalize());
      mesh.quaternion.copy(this.tmpQuat);
    }
    this.root.add(mesh);

    this.projectiles.push({
      spec,
      mesh,
      position: startPos,
      prevPosition: startPos.clone(),
      velocity: initVel,
      age: 0,
      maxAge: 18.0,
      flameMesh,
      targetPoint,
      targetId,
    });

    return [
      {
        spec,
        spawnPos: startPos.clone(),
        initVel: initVel.clone(),
        targetPoint: targetPoint ? targetPoint.clone() : null,
      },
    ];
  }

  private findBestForwardTarget(origin: THREE.Vector3, forward: THREE.Vector3) {
    const targets = this.kamikaze.getLivingTargets();
    let best: (typeof targets)[number] | null = null;
    let bestScore = -1;
    for (const t of targets) {
      this.tmpRelPos.set(
        t.position.x - origin.x,
        t.position.y + t.centerOffsetY - origin.y,
        t.position.z - origin.z
      );
      const dist = this.tmpRelPos.length();
      if (dist < 15 || dist > 1600) continue;
      this.tmpRelPos.divideScalar(dist);
      const dot = this.tmpRelPos.dot(forward);
      if (dot < 0.72) continue;
      const score = dot - dist * 0.00018;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  public update(
    dt: number,
    flightTimeSec: number,
    recordTimeSec: number,
    onImpact?: (res: BombImpactResult, spec: WeaponSpec) => void
  ): void {
    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - dt);
    }
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);
      if (this.muzzleFlashTimer <= 0) {
        this.leftMuzzleFlash.visible = false;
        this.rightMuzzleFlash.visible = false;
      }
    }

    const targets = this.kamikaze.getLivingTargets();

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.age += dt;
      p.prevPosition.copy(p.position);

      const speed = p.velocity.length();

      // Guided missile motor burn + 3D Proportional Navigation
      if (p.spec.kind === 'missile') {
        if (p.flameMesh) {
          p.flameMesh.visible = p.age <= p.spec.burnTimeSec;
        }
        if (p.age <= p.spec.burnTimeSec) {
          // Accelerate along current missile axis
          if (speed > 0.5) {
            this.tmpDir.copy(p.velocity).divideScalar(speed);
          } else {
            this.tmpDir.set(0, 0, -1);
          }
          p.velocity.addScaledVector(this.tmpDir, p.spec.burnAccelMs2 * dt);
        }

        // Update tracked target position (laser updates live, or moving/living target)
        if (this.laserActive && p.targetId === null) {
          p.targetPoint = this.laserWorldPos;
        } else if (p.targetId !== null) {
          const living = targets.find((t) => t.id === p.targetId);
          if (living) {
            if (!p.targetPoint) p.targetPoint = new THREE.Vector3();
            p.targetPoint.set(
              living.position.x,
              living.position.y + living.centerOffsetY,
              living.position.z
            );
          }
        }

        // Proportional Navigation: a_cmd = N * (V_m x Omega), Omega = (R x V_rel) / |R|^2
        if (p.targetPoint && speed > 5) {
          this.tmpRelPos.subVectors(p.targetPoint, p.position);
          const rSq = this.tmpRelPos.lengthSq();
          if (rSq > 4.0) {
            // Target assumed stationary -> V_rel = -V_m
            this.tmpRelVel.copy(p.velocity).negate();
            this.tmpOmega.crossVectors(this.tmpRelPos, this.tmpRelVel).divideScalar(rSq);
            this.tmpAccel.crossVectors(p.velocity, this.tmpOmega).multiplyScalar(p.spec.proNavN);

            const maxAccel = p.spec.maxTurnG * GRAVITY_MS2;
            const accelMag = this.tmpAccel.length();
            if (accelMag > maxAccel) {
              this.tmpAccel.multiplyScalar(maxAccel / accelMag);
            }
            p.velocity.addScaledVector(this.tmpAccel, dt);
          }
        }
      }

      // Gravity (9.81 m/s²) + quadratic air drag
      p.velocity.y -= GRAVITY_MS2 * dt;
      const dragFactor = p.spec.dragCoeff * p.velocity.length() * dt;
      if (dragFactor > 0) {
        p.velocity.multiplyScalar(Math.max(0.2, 1.0 - dragFactor));
      }

      p.position.addScaledVector(p.velocity, dt);
      p.mesh.position.copy(p.position);

      if (p.velocity.lengthSq() > 0.25) {
        this.tmpDir.copy(p.velocity).normalize();
        this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.tmpDir);
        p.mesh.quaternion.copy(this.tmpQuat);
      }

      let hitPos: THREE.Vector3 | null = null;

      // 1. Direct segment vs target sphere check
      for (const t of targets) {
        const rad = t.hitRadius + (p.spec.kind === 'gun' ? 2.4 : 3.2);
        const dSq = segmentToSphereSq(
          p.prevPosition.x,
          p.prevPosition.y,
          p.prevPosition.z,
          p.position.x,
          p.position.y,
          p.position.z,
          t.position.x,
          t.position.y + t.centerOffsetY,
          t.position.z
        );
        if (dSq <= rad * rad) {
          hitPos = p.position.clone();
          break;
        }
      }

      // 2. Rapier castRay collision (works with preset AND custom GLB trimesh maps!)
      if (!hitPos) {
        this.tmpStep.subVectors(p.position, p.prevPosition);
        const stepLen = this.tmpStep.length();
        if (stepLen > 0.05) {
          this.tmpStep.divideScalar(stepLen);
          const toi = this.physics.castRay(p.prevPosition, this.tmpStep, stepLen);
          if (toi !== null) {
            hitPos = p.prevPosition.clone().addScaledVector(this.tmpStep, toi);
          }
        }
      }

      // 3. Ground floor fallback / timeout
      if (!hitPos && p.position.y <= 0.1) {
        hitPos = new THREE.Vector3(p.position.x, 0.1, p.position.z);
      }

      if (hitPos || p.age >= p.maxAge) {
        if (hitPos) {
          const res = this.kamikaze.detonateAt(
            hitPos,
            p.spec.blastRadiusM,
            flightTimeSec,
            recordTimeSec
          );
          onImpact?.(res, p.spec);
        }
        this.root.remove(p.mesh);
        this.projectiles.splice(i, 1);
      }
    }
  }

  /**
   * Computes CCIP (Constantly Computed Impact Point) using exact ballistic integration
   * (g = 9.81 m/s² + quadratic air drag) and Rapier castRay for custom/preset map accuracy.
   */
  public computeCcip(
    originPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion,
    aircraftVel: THREE.Vector3,
    show3dMarker: boolean
  ): void {
    if (this.muzzleFlashTimer > 0) {
      this.syncMuzzleFlashesPose(originPos, aircraftQuat, false);
    }

    const slot = this.slots[this.activeSlotIdx];
    if (!slot) {
      this.ccipVisible = false;
      this.ccipGroup.visible = false;
      this.hasLock = false;
      return;
    }

    const spec = slot.spec;
    this.tmpForward.set(0, 0, -1).applyQuaternion(aircraftQuat).normalize();
    this.tmpLocalUp.set(0, 1, 0).applyQuaternion(aircraftQuat).normalize();

    // Update target lock indicator for guided missiles / HUD
    const best = this.findBestForwardTarget(originPos, this.tmpForward);
    if (best) {
      this.lockedTargetPos.set(
        best.position.x,
        best.position.y + best.centerOffsetY,
        best.position.z
      );
      this.lockedTargetDistM = Math.round(originPos.distanceTo(this.lockedTargetPos));
      this.hasLock = true;
    } else if (this.laserActive) {
      this.lockedTargetPos.copy(this.laserWorldPos);
      this.lockedTargetDistM = Math.round(originPos.distanceTo(this.laserWorldPos));
      this.hasLock = true;
    } else {
      this.hasLock = false;
    }

    // For guided missiles, reticle tracks laser or lock point directly
    if (spec.kind === 'missile') {
      if (this.hasLock) {
        this.ccipWorldPos.copy(this.lockedTargetPos);
        this.ccipVisible = true;
        this.ccipInRange = true;
      } else {
        this.ccipVisible = false;
        this.ccipInRange = false;
      }
      this.ccipGroup.visible = show3dMarker && this.ccipVisible;
      if (this.ccipGroup.visible) {
        this.ccipGroup.position.set(this.ccipWorldPos.x, this.ccipWorldPos.y + 0.3, this.ccipWorldPos.z);
        this.ccipRingMat.color.setHex(0xff5a1f);
      }
      return;
    }

    if (spec.kind === 'gun') {
      const cfg = this.getGunPodConfig();
      this.tmpBoresightOrigin.copy(originPos).addScaledVector(this.tmpLocalUp, cfg.boresightY);
      const convDist = this.resolveGunConvergenceDist(this.tmpBoresightOrigin, this.tmpForward);
      const forwardAirspeed = Math.max(0, aircraftVel.dot(this.tmpForward));

      this.tmpSimPos.copy(this.tmpBoresightOrigin);
      this.tmpSimVel.copy(this.tmpForward).multiplyScalar(spec.muzzleSpeedMs + forwardAirspeed);
      this.tmpConvFallback.copy(this.tmpBoresightOrigin).addScaledVector(this.tmpForward, convDist);
      let capturedConv = false;
      let hitSurface = false;
      let inRange = false;

      const targets = this.kamikaze.getLivingTargets();
      const stepDt = 0.025;
      const maxSteps = 46;

      for (let s = 0; s < maxSteps; s++) {
        this.tmpSimPrev.copy(this.tmpSimPos);
        this.tmpSimVel.y -= GRAVITY_MS2 * stepDt;
        const dragFactor = spec.dragCoeff * this.tmpSimVel.length() * stepDt;
        if (dragFactor > 0) {
          this.tmpSimVel.multiplyScalar(Math.max(0.2, 1.0 - dragFactor));
        }
        this.tmpSimPos.addScaledVector(this.tmpSimVel, stepDt);

        if (!capturedConv && this.tmpSimPos.distanceTo(this.tmpBoresightOrigin) >= convDist) {
          this.tmpConvFallback.copy(this.tmpSimPos);
          capturedConv = true;
        }

        // Direct target sphere hit check
        for (const t of targets) {
          const rad = t.hitRadius + 3.5;
          const dSq = segmentToSphereSq(
            this.tmpSimPrev.x,
            this.tmpSimPrev.y,
            this.tmpSimPrev.z,
            this.tmpSimPos.x,
            this.tmpSimPos.y,
            this.tmpSimPos.z,
            t.position.x,
            t.position.y + t.centerOffsetY,
            t.position.z
          );
          if (dSq <= rad * rad) {
            this.ccipWorldPos.copy(this.tmpSimPos);
            hitSurface = true;
            inRange = true;
            break;
          }
        }
        if (hitSurface) break;

        this.tmpStep.subVectors(this.tmpSimPos, this.tmpSimPrev);
        const stepLen = this.tmpStep.length();
        if (stepLen > 0.05) {
          this.tmpStep.divideScalar(stepLen);
          const toi = this.physics.castRay(this.tmpSimPrev, this.tmpStep, stepLen);
          if (toi !== null) {
            this.ccipWorldPos.copy(this.tmpSimPrev).addScaledVector(this.tmpStep, toi);
            hitSurface = true;
            break;
          }
        }

        if (this.tmpSimPos.y <= 0) {
          const denom = this.tmpSimPrev.y - this.tmpSimPos.y;
          const frac = denom > 1e-4 ? Math.max(0, Math.min(1, this.tmpSimPrev.y / denom)) : 1;
          this.ccipWorldPos.lerpVectors(this.tmpSimPrev, this.tmpSimPos, frac);
          this.ccipWorldPos.y = 0;
          hitSurface = true;
          break;
        }
      }

      if (hitSurface) {
        if (!inRange) {
          for (const t of targets) {
            const r = Math.max(12, t.hitRadius + 5);
            const dx = t.position.x - this.ccipWorldPos.x;
            const dy = t.position.y + t.centerOffsetY - this.ccipWorldPos.y;
            const dz = t.position.z - this.ccipWorldPos.z;
            if (dx * dx + dy * dy + dz * dz <= r * r) {
              inRange = true;
              break;
            }
          }
        }
        this.ccipInRange = inRange;
      } else {
        this.ccipWorldPos.copy(this.tmpConvFallback);
        this.ccipInRange = false;
      }

      this.ccipVisible = true;
      this.ccipGroup.visible = false;
      return;
    }

    const stepDt = 0.14;
    const maxSteps = 70;

    this.tmpSimPos.copy(originPos);
    this.tmpSimPos.y -= 0.85;

    this.tmpSimVel.copy(aircraftVel);
    if (spec.muzzleSpeedMs > 0) {
      this.tmpSimVel.addScaledVector(this.tmpForward, spec.muzzleSpeedMs);
    } else {
      this.tmpSimVel.y -= 1.8;
    }

    let found = false;
    for (let s = 0; s < maxSteps; s++) {
      this.tmpSimPrev.copy(this.tmpSimPos);
      this.tmpSimVel.y -= GRAVITY_MS2 * stepDt;
      const dragFactor = spec.dragCoeff * this.tmpSimVel.length() * stepDt;
      if (dragFactor > 0) {
        this.tmpSimVel.multiplyScalar(Math.max(0.2, 1.0 - dragFactor));
      }
      this.tmpSimPos.addScaledVector(this.tmpSimVel, stepDt);

      this.tmpStep.subVectors(this.tmpSimPos, this.tmpSimPrev);
      const stepLen = this.tmpStep.length();
      if (stepLen > 0.05) {
        this.tmpStep.divideScalar(stepLen);
        const toi = this.physics.castRay(this.tmpSimPrev, this.tmpStep, stepLen);
        if (toi !== null) {
          this.ccipWorldPos.copy(this.tmpSimPrev).addScaledVector(this.tmpStep, toi);
          found = true;
          break;
        }
      }

      if (this.tmpSimPos.y <= 0) {
        const denom = this.tmpSimPrev.y - this.tmpSimPos.y;
        const frac = denom > 1e-4 ? Math.max(0, Math.min(1, this.tmpSimPrev.y / denom)) : 1;
        this.ccipWorldPos.lerpVectors(this.tmpSimPrev, this.tmpSimPos, frac);
        this.ccipWorldPos.y = 0;
        found = true;
        break;
      }
    }

    this.ccipVisible = found;
    this.ccipInRange = false;

    if (found) {
      const targets = this.kamikaze.getLivingTargets();
      const splashSq = Math.max(10, spec.blastRadiusM) ** 2;
      for (const t of targets) {
        const dx = t.position.x - this.ccipWorldPos.x;
        const dy = t.position.y + t.centerOffsetY - this.ccipWorldPos.y;
        const dz = t.position.z - this.ccipWorldPos.z;
        if (dx * dx + dy * dy + dz * dz <= splashSq) {
          this.ccipInRange = true;
          break;
        }
      }
    }

    this.ccipGroup.visible = show3dMarker && found;
    if (this.ccipGroup.visible) {
      this.ccipGroup.position.set(this.ccipWorldPos.x, this.ccipWorldPos.y + 0.35, this.ccipWorldPos.z);
      this.ccipRingMat.color.setHex(this.ccipInRange ? 0xff7a1a : 0x34d399);
    }
  }

  private projectToScreen(
    worldPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera
  ): { x: number; y: number; visible: boolean } {
    this.tmpProj.copy(worldPos).project(camera);
    const inFront = this.tmpProj.z >= -1 && this.tmpProj.z <= 1;
    const x = (this.tmpProj.x * 0.5 + 0.5) * 100;
    const y = (-this.tmpProj.y * 0.5 + 0.5) * 100;
    const visible = inFront && x >= -4 && x <= 104 && y >= -4 && y <= 104;
    return { x, y, visible };
  }

  public computeCcipForReplay(
    originPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion,
    aircraftVel: THREE.Vector3,
    activeSlotIdx: number,
    show3dMarker: boolean,
    laserActive: boolean,
    laserWorldPos?: THREE.Vector3
  ): void {
    const prevIdx = this.activeSlotIdx;
    const prevLaser = this.laserActive;
    const prevLaserPos = this.laserWorldPos.clone();
    if (activeSlotIdx >= 0 && activeSlotIdx < this.slots.length) {
      this.activeSlotIdx = activeSlotIdx;
    }
    this.laserActive = laserActive && Boolean(laserWorldPos);
    if (this.laserActive && laserWorldPos) {
      this.laserWorldPos.copy(laserWorldPos);
    }
    this.computeCcip(originPos, aircraftQuat, aircraftVel, show3dMarker);
    this.activeSlotIdx = prevIdx;
    this.laserActive = prevLaser;
    this.laserWorldPos.copy(prevLaserPos);
  }

  public getWeaponsForReplay(
    activeSlotIdx: number,
    ammoTuple: [number, number, number],
    camera: THREE.PerspectiveCamera
  ): BallisticsTelemetrySnapshot {
    const clampedIdx = Math.max(0, Math.min(Math.max(0, this.slots.length - 1), activeSlotIdx));
    const active = this.slots[clampedIdx];
    const ccipProj = this.ccipVisible
      ? this.projectToScreen(this.ccipWorldPos, camera)
      : { x: 50, y: 50, visible: false };
    const lockProj = this.hasLock
      ? this.projectToScreen(this.lockedTargetPos, camera)
      : { x: 50, y: 50, visible: false };

    return {
      activeWeapon: active?.spec.id ?? 'mk82',
      activeWeaponLabel: active?.spec.label ?? 'N/A',
      weapons: this.slots.map((s, idx) => ({
        id: s.spec.id,
        label: s.spec.label,
        ammo: Math.max(0, Math.min(s.spec.maxAmmo, Math.round(ammoTuple[idx] ?? s.ammo))),
        maxAmmo: s.spec.maxAmmo,
      })),
      ccipScreen: {
        ...ccipProj,
        inRange: this.ccipInRange,
      },
      lockedTargetScreen: {
        ...lockProj,
        distanceM: this.lockedTargetDistM,
      },
    };
  }

  public getTelemetry(camera: THREE.PerspectiveCamera): BallisticsTelemetrySnapshot {
    const active = this.slots[this.activeSlotIdx];
    const ccipProj = this.ccipVisible
      ? this.projectToScreen(this.ccipWorldPos, camera)
      : { x: 50, y: 50, visible: false };
    const lockProj = this.hasLock
      ? this.projectToScreen(this.lockedTargetPos, camera)
      : { x: 50, y: 50, visible: false };

    return {
      activeWeapon: active?.spec.id ?? 'mk82',
      activeWeaponLabel: active?.spec.label ?? 'N/A',
      weapons: this.slots.map((s) => ({
        id: s.spec.id,
        label: s.spec.label,
        ammo: s.ammo,
        maxAmmo: s.spec.maxAmmo,
      })),
      ccipScreen: {
        ...ccipProj,
        inRange: this.ccipInRange,
      },
      lockedTargetScreen: {
        ...lockProj,
        distanceM: this.lockedTargetDistM,
      },
    };
  }

  public clear(): void {
    for (const p of this.projectiles) {
      this.root.remove(p.mesh);
    }
    this.projectiles = [];
    this.clearReplayProjectiles();
    this.muzzleFlashTimer = 0;
    this.leftMuzzleFlash.visible = false;
    this.rightMuzzleFlash.visible = false;
    this.ccipGroup.visible = false;
    this.ccipVisible = false;
    this.laserDot.visible = false;
    this.laserActive = false;
    this.hasLock = false;
  }

  public dispose(): void {
    this.clear();
    this.muzzleFlashCoreGeo.dispose();
    this.muzzleFlashConeGeo.dispose();
    this.muzzleFlashFlareGeo.dispose();
    this.muzzleFlashCoreMat.dispose();
    this.muzzleFlashConeMat.dispose();
    this.muzzleFlashFlareMat.dispose();
    this.bombBodyGeo.dispose();
    this.missileBodyGeo.dispose();
    this.tracerGeo.dispose();
    this.flameGeo.dispose();
    this.bombMat.dispose();
    this.missileMat.dispose();
    this.tracer20Mat.dispose();
    this.tracer30Mat.dispose();
    this.flameMat.dispose();
    this.ccipRingMat.dispose();
    this.ccipGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
    (this.laserDot.material as THREE.Material).dispose();
    this.laserDot.geometry.dispose();
    this.scene.remove(this.root);
    // keep unused tmpUp lint clean
    void this.tmpUp;
  }
}
