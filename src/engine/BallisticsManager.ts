import * as THREE from 'three';
import { SpriteNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn,
  color,
  dot as tslDot,
  float,
  instancedBufferAttribute,
  smoothstep,
  uv,
  vec2,
} from 'three/tsl';
import type { PhysicsWorld } from './PhysicsWorld';
import type { KamikazeManager, BombImpactResult } from './KamikazeManager';
import type { AircraftId, MissileLockState, WeaponSlotState, WeaponType } from './types';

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
  gbu31: {
    id: 'gbu31',
    label: 'GBU-31 JDAM 2000lb',
    kind: 'bomb',
    maxAmmo: 4,
    cooldownSec: 0.85,
    dragCoeff: 0.00048,
    muzzleSpeedMs: 0,
    blastRadiusM: 46,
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
    blastRadiusM: 18,
    burnTimeSec: 4.5,
    burnAccelMs2: 105,
    proNavN: 4.5,
    maxTurnG: 32,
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
  f16c: ['gun_20mm', 'mk82', 'gbu31', 'maverick'],
  f22a: ['gun_20mm', 'gbu12'],
  a10c: ['gun_30mm', 'maverick', 'mk82', 'gbu31'],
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
  missileLockState: MissileLockState;
  missileLockProgress: number;
  flareAmmo: number;
  flareMaxAmmo: number;
}

interface PooledFlare {
  active: boolean;
  group: THREE.Group;
  coreMat: THREE.MeshBasicMaterial;
  haloMat: THREE.MeshBasicMaterial;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  emitSmokeAccum: number;
  emitSparkAccum: number;
}

const FLARE_POOL_SIZE = 24;
const FLARE_SMOKE_COUNT = 420;
const FLARE_SPARK_COUNT = 280;
const FLARE_BURST_SIZE = 5;
const FLARE_BURST_INTERVAL_SEC = 0.085;
const FLARE_SALVO_COOLDOWN_SEC = 0.65;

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
  private lockedTargetId: number | null = null;
  private manualLockedTargetId: number | null = null;
  private lockProgress = 0;
  private missileLockState: MissileLockState = 'NONE';
  private hasLock = false;
  private mobileAssistEnabled = false;
  private justLocked = false;

  // Countermeasure Flare magazine, salvo queue & zero-GC particle pools
  private flareMaxAmmo = 60;
  private flareAmmo = 60;
  private flareSalvoCooldown = 0;
  private flareResupplyTimer = 0;
  private flareBurstRemaining = 0;
  private flareBurstTimer = 0;
  private flareBurstStep = 0;
  private flarePool: PooledFlare[] = [];
  private flareCoreGeo = new THREE.SphereGeometry(0.24, 8, 8);
  private flareHaloGeo = new THREE.SphereGeometry(0.72, 8, 8);

  private smokePos = new Float32Array(FLARE_SMOKE_COUNT * 3);
  private smokeVel = new Float32Array(FLARE_SMOKE_COUNT * 3);
  private smokeAge = new Float32Array(FLARE_SMOKE_COUNT);
  private smokeMaxAge = new Float32Array(FLARE_SMOKE_COUNT);
  private smokeSize = new Float32Array(FLARE_SMOKE_COUNT);
  private smokeAlpha = new Float32Array(FLARE_SMOKE_COUNT);
  private smokeCursor = 0;
  private smokePosAttr: THREE.InstancedBufferAttribute;
  private smokeSizeAttr: THREE.InstancedBufferAttribute;
  private smokeAlphaAttr: THREE.InstancedBufferAttribute;
  private smokePoints: THREE.Sprite;
  private smokeMat: SpriteNodeMaterial;

  private sparkPos = new Float32Array(FLARE_SPARK_COUNT * 3);
  private sparkVel = new Float32Array(FLARE_SPARK_COUNT * 3);
  private sparkAge = new Float32Array(FLARE_SPARK_COUNT);
  private sparkMaxAge = new Float32Array(FLARE_SPARK_COUNT);
  private sparkSize = new Float32Array(FLARE_SPARK_COUNT);
  private sparkAlpha = new Float32Array(FLARE_SPARK_COUNT);
  private sparkCursor = 0;
  private sparkPosAttr: THREE.InstancedBufferAttribute;
  private sparkSizeAttr: THREE.InstancedBufferAttribute;
  private sparkAlphaAttr: THREE.InstancedBufferAttribute;
  private sparkPoints: THREE.Sprite;
  private sparkMat: SpriteNodeMaterial;

  // Shared geometries & materials
  private prewarmGroup: THREE.Group;
  private bombBodyGeo = new THREE.CylinderGeometry(0.18, 0.22, 1.8, 10);
  private jdamBodyGeo = new THREE.CylinderGeometry(0.26, 0.32, 2.5, 12);
  private missileBodyGeo = new THREE.CylinderGeometry(0.12, 0.14, 2.0, 10);
  private tracerGeo = new THREE.CylinderGeometry(0.075, 0.075, 3.4, 6);
  private flameGeo = new THREE.ConeGeometry(0.18, 1.6, 8);
  private bombMat = new THREE.MeshStandardMaterial({ color: 0x3b4238, roughness: 0.55, metalness: 0.35 });
  private jdamMat = new THREE.MeshStandardMaterial({ color: 0x2f3632, roughness: 0.5, metalness: 0.42 });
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
    this.jdamBodyGeo.rotateX(Math.PI / 2);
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

    // Pre-allocate countermeasure flare decoy pool
    for (let i = 0; i < FLARE_POOL_SIZE; i++) {
      const grp = new THREE.Group();
      grp.visible = false;
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfffbe6,
        transparent: true,
        opacity: 1,
        depthWrite: false,
      });
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffa938,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      grp.add(new THREE.Mesh(this.flareCoreGeo, coreMat));
      grp.add(new THREE.Mesh(this.flareHaloGeo, haloMat));
      this.root.add(grp);
      this.flarePool.push({
        active: false,
        group: grp,
        coreMat,
        haloMat,
        position: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        age: 0,
        maxAge: 2.6,
        emitSmokeAccum: 0,
        emitSparkAccum: 0,
      });
    }

    const radialParticleAlpha = Fn(([alphaIn]: [Node<'float'>]) => {
      const c = uv().sub(vec2(0.5, 0.5));
      const d = tslDot(c, c);
      const soft = float(1.0).sub(smoothstep(0.02, 0.25, d));
      return soft.mul(alphaIn);
    });

    // 1-draw-call flare smoke trail ring buffer (pure TSL instanced sprites for WebGPU + WebGL 2)
    this.smokePosAttr = new THREE.InstancedBufferAttribute(this.smokePos, 3);
    this.smokeSizeAttr = new THREE.InstancedBufferAttribute(this.smokeSize, 1);
    this.smokeAlphaAttr = new THREE.InstancedBufferAttribute(this.smokeAlpha, 1);
    this.smokeMat = new SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.smokeMat.positionNode = instancedBufferAttribute(this.smokePosAttr, 'vec3');
    this.smokeMat.scaleNode = (instancedBufferAttribute(this.smokeSizeAttr, 'float') as Node<'float'>).mul(0.85);
    this.smokeMat.colorNode = color(0xe4e4e7);
    this.smokeMat.opacityNode = radialParticleAlpha(
      instancedBufferAttribute(this.smokeAlphaAttr, 'float') as Node<'float'>
    );
    this.smokePoints = new THREE.Sprite(this.smokeMat);
    this.smokePoints.count = FLARE_SMOKE_COUNT;
    this.smokePoints.frustumCulled = false;
    this.root.add(this.smokePoints);

    // 1-draw-call flare magnesium sparks ring buffer (pure TSL instanced sprites, additive glitter)
    this.sparkPosAttr = new THREE.InstancedBufferAttribute(this.sparkPos, 3);
    this.sparkSizeAttr = new THREE.InstancedBufferAttribute(this.sparkSize, 1);
    this.sparkAlphaAttr = new THREE.InstancedBufferAttribute(this.sparkAlpha, 1);
    this.sparkMat = new SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sparkMat.positionNode = instancedBufferAttribute(this.sparkPosAttr, 'vec3');
    this.sparkMat.scaleNode = (instancedBufferAttribute(this.sparkSizeAttr, 'float') as Node<'float'>).mul(0.65);
    this.sparkMat.colorNode = color(0xffcf70);
    this.sparkMat.opacityNode = radialParticleAlpha(
      instancedBufferAttribute(this.sparkAlphaAttr, 'float') as Node<'float'>
    );
    this.sparkPoints = new THREE.Sprite(this.sparkMat);
    this.sparkPoints.count = FLARE_SPARK_COUNT;
    this.sparkPoints.frustumCulled = false;
    this.root.add(this.sparkPoints);

    // Hidden prototype meshes for every lazily-spawned projectile material/geometry so
    // compileAsync & MRT pipeline prewarm compile ALL first-shot shaders during loading screen.
    this.prewarmGroup = new THREE.Group();
    this.prewarmGroup.name = 'ballistics_prewarm_prototypes';
    this.prewarmGroup.visible = false;
    this.prewarmGroup.scale.setScalar(0.0001);
    const addProto = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = new THREE.Mesh(geo, mat);
      m.frustumCulled = false;
      this.prewarmGroup.add(m);
    };
    addProto(this.tracerGeo, this.tracer20Mat);
    addProto(this.tracerGeo, this.tracer30Mat);
    addProto(this.bombBodyGeo, this.bombMat);
    addProto(this.jdamBodyGeo, this.jdamMat);
    addProto(this.missileBodyGeo, this.missileMat);
    addProto(this.flameGeo, this.flameMat);
    this.root.add(this.prewarmGroup);
  }

  /**
   * Temporarily sets visible=true and frustumCulled=false on all hidden weapon/VFX meshes
   * so WebGPU/WebGL2 compileAsync + RenderPipeline compile their shaders before flight starts.
   */
  public prepareShaderPrewarm(): () => void {
    const saved: Array<{ obj: THREE.Object3D; visible: boolean; frustumCulled: boolean }> = [];
    const seen = new Set<THREE.Object3D>();
    const reveal = (root: THREE.Object3D | undefined) => {
      if (!root) return;
      root.traverse((obj) => {
        if (seen.has(obj)) return;
        seen.add(obj);
        saved.push({ obj, visible: obj.visible, frustumCulled: obj.frustumCulled });
        obj.visible = true;
        obj.frustumCulled = false;
      });
    };

    reveal(this.prewarmGroup);
    reveal(this.leftMuzzleFlash);
    reveal(this.rightMuzzleFlash);
    reveal(this.ccipGroup);
    reveal(this.laserDot);
    reveal(this.smokePoints);
    reveal(this.sparkPoints);
    for (const flare of this.flarePool) {
      reveal(flare.group);
    }

    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      for (const entry of saved) {
        entry.obj.visible = entry.visible;
        entry.obj.frustumCulled = entry.frustumCulled;
      }
    };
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

  public setMobileAssist(enabled: boolean): void {
    this.mobileAssistEnabled = enabled;
  }

  public consumeJustLocked(): boolean {
    if (!this.justLocked) return false;
    this.justLocked = false;
    return true;
  }

  public cycleOrAcquireTargetLock(
    originPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion
  ): { locked: boolean; switchedWeaponLabel?: string; distanceM?: number } {
    let switchedWeaponLabel: string | undefined;
    const activeSlot = this.slots[this.activeSlotIdx];
    if (!activeSlot || activeSlot.spec.kind !== 'missile') {
      const missileIdx = this.slots.findIndex((s) => s.spec.kind === 'missile' && s.ammo > 0);
      if (missileIdx >= 0) {
        this.activeSlotIdx = missileIdx;
        switchedWeaponLabel = this.slots[missileIdx].spec.label;
      }
    }

    this.tmpForward.set(0, 0, -1).applyQuaternion(aircraftQuat).normalize();
    const minDot = this.mobileAssistEnabled ? 0.2 : 0.32;
    const candidates: Array<{
      target: ReturnType<KamikazeManager['getLivingTargets']>[number];
      dist: number;
      score: number;
    }> = [];

    for (const t of this.kamikaze.getLivingTargets()) {
      this.tmpRelPos.set(
        t.position.x - originPos.x,
        t.position.y + t.centerOffsetY - originPos.y,
        t.position.z - originPos.z
      );
      const dist = this.tmpRelPos.length();
      if (dist < 15 || dist > 3600) continue;
      this.tmpRelPos.divideScalar(dist);
      const dot = this.tmpRelPos.dot(this.tmpForward);
      if (dot < minDot) continue;
      candidates.push({ target: t, dist, score: dot - dist * 0.0001 });
    }

    if (candidates.length === 0) {
      this.manualLockedTargetId = null;
      return { locked: false, switchedWeaponLabel };
    }

    candidates.sort((a, b) => b.score - a.score);
    let chosenIdx = 0;
    if (this.lockedTargetId !== null && candidates.length > 1) {
      const curIdx = candidates.findIndex((c) => c.target.id === this.lockedTargetId);
      if (curIdx >= 0) {
        chosenIdx = (curIdx + 1) % candidates.length;
      }
    }

    const chosen = candidates[chosenIdx];
    this.manualLockedTargetId = chosen.target.id;
    this.lockedTargetId = chosen.target.id;
    this.lockedTargetPos.set(
      chosen.target.position.x,
      chosen.target.position.y + chosen.target.centerOffsetY,
      chosen.target.position.z
    );
    this.lockedTargetDistM = Math.round(chosen.dist);
    this.hasLock = true;
    if (this.slots[this.activeSlotIdx]?.spec.kind === 'missile') {
      this.lockProgress = 1;
      this.missileLockState = 'LOCKED';
      this.justLocked = true;
    }

    return {
      locked: true,
      switchedWeaponLabel,
      distanceM: this.lockedTargetDistM,
    };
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
      const tubeR = this.mobileAssistEnabled
        ? Math.max(20, t.hitRadius + 10)
        : Math.max(12, t.hitRadius + 4);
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
    this.flareAmmo = this.flareMaxAmmo;
    this.flareSalvoCooldown = 0;
    this.flareResupplyTimer = 0;
    this.flareBurstRemaining = 0;
    this.flareBurstTimer = 0;
    this.flareBurstStep = 0;
  }

  public getActiveWeaponSpec(): WeaponSpec | null {
    return this.slots[this.activeSlotIdx]?.spec ?? null;
  }

  public getActiveSlotIndex(): number {
    return this.activeSlotIdx;
  }

  public getAmmoTuple(): [number, number, number, number] {
    return [
      this.slots[0]?.ammo ?? 0,
      this.slots[1]?.ammo ?? 0,
      this.slots[2]?.ammo ?? 0,
      this.slots[3]?.ammo ?? 0,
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
      mesh = spec.id === 'gbu31'
        ? new THREE.Mesh(this.jdamBodyGeo, this.jdamMat)
        : new THREE.Mesh(this.bombBodyGeo, this.bombMat);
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
          const closing = this.tmpRelPos.dot(p.velocity) > 0 || p.age < 0.8;
          if (rSq > 1.0 && closing) {
            // Corrected ProNav: a_cmd = N * (Omega x V_m), Omega = (R x V_rel) / |R|^2
            this.tmpRelVel.copy(p.velocity).negate();
            this.tmpOmega.crossVectors(this.tmpRelPos, this.tmpRelVel).divideScalar(rSq);
            this.tmpAccel.crossVectors(this.tmpOmega, p.velocity).multiplyScalar(p.spec.proNavN);

            // Subtle initial pursuit blend off the rail for wide off-boresight launches
            if (p.age < 0.65) {
              const rLen = Math.sqrt(rSq);
              this.tmpDir.copy(this.tmpRelPos).divideScalar(rLen);
              const pursuitBlend = (1 - p.age / 0.65) * 65.0;
              this.tmpAccel.addScaledVector(this.tmpDir, pursuitBlend);
            }

            // Gravity compensation so missiles don't sag below line-of-sight
            this.tmpAccel.y += GRAVITY_MS2;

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
        const rad = t.hitRadius + (p.spec.kind === 'gun' ? 2.4 : p.spec.kind === 'missile' ? 3.8 : 3.2);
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

      // Gentle mobile cannon aim-assist magnetism within ~6° cone & 1100m
      if (this.mobileAssistEnabled) {
        let bestDot = 0.9945;
        let assistCenter: THREE.Vector3 | null = null;
        for (const t of this.kamikaze.getLivingTargets()) {
          this.tmpRelPos.set(
            t.position.x - this.tmpBoresightOrigin.x,
            t.position.y + t.centerOffsetY - this.tmpBoresightOrigin.y,
            t.position.z - this.tmpBoresightOrigin.z
          );
          const dist = this.tmpRelPos.length();
          if (dist < 25 || dist > 1100) continue;
          const dot = this.tmpRelPos.dot(this.tmpForward) / dist;
          if (dot >= bestDot) {
            bestDot = dot;
            assistCenter = new THREE.Vector3(
              t.position.x,
              t.position.y + t.centerOffsetY,
              t.position.z
            );
          }
        }
        if (assistCenter) {
          this.tmpAimPoint.lerp(assistCenter, 0.62);
        }
      }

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
      mesh = spec.id === 'gbu31'
        ? new THREE.Mesh(this.jdamBodyGeo, this.jdamMat)
        : new THREE.Mesh(this.bombBodyGeo, this.bombMat);
    } else {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(this.missileBodyGeo, this.missileMat);
      grp.add(body);
      flameMesh = new THREE.Mesh(this.flameGeo, this.flameMat);
      grp.add(flameMesh);
      mesh = grp;

      // Acquire lock: laser spot takes priority, else sticky lockedTargetId, else nearest target in wide forward cone
      if (this.laserActive) {
        targetPoint = this.laserWorldPos.clone();
      } else {
        const targets = this.kamikaze.getLivingTargets();
        const sticky = this.lockedTargetId !== null
          ? targets.find((t) => t.id === this.lockedTargetId) ?? null
          : null;
        const chosen = sticky ?? this.findBestForwardTarget(originPos, this.tmpForward);
        if (chosen) {
          targetId = chosen.id;
          targetPoint = new THREE.Vector3(
            chosen.position.x,
            chosen.position.y + chosen.centerOffsetY,
            chosen.position.z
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
    const maxDist = this.mobileAssistEnabled ? 3600 : 3200;
    const baseMinDot = this.mobileAssistEnabled ? 0.42 : 0.57;
    const stickyBase = this.mobileAssistEnabled ? 0.15 : 0.09;

    for (const t of targets) {
      this.tmpRelPos.set(
        t.position.x - origin.x,
        t.position.y + t.centerOffsetY - origin.y,
        t.position.z - origin.z
      );
      const dist = this.tmpRelPos.length();
      if (dist < 15 || dist > maxDist) continue;
      this.tmpRelPos.divideScalar(dist);
      const dot = this.tmpRelPos.dot(forward);
      const isManual = t.id === this.manualLockedTargetId;
      const minDot = isManual ? 0.22 : baseMinDot;
      if (dot < minDot) continue;
      const stickyBonus = (t.id === this.lockedTargetId ? stickyBase : 0) + (isManual ? 0.24 : 0);
      const score = dot - dist * 0.00010 + stickyBonus;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  public deployFlares(): boolean {
    if (this.flareAmmo <= 0 || this.flareSalvoCooldown > 0 || this.flareBurstRemaining > 0) {
      return false;
    }
    this.flareBurstRemaining = Math.min(FLARE_BURST_SIZE, this.flareAmmo);
    this.flareBurstTimer = 0;
    this.flareBurstStep = 0;
    this.flareSalvoCooldown = FLARE_SALVO_COOLDOWN_SEC;
    return true;
  }

  private emitSmokePuff(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const i = this.smokeCursor;
    this.smokeCursor = (this.smokeCursor + 1) % FLARE_SMOKE_COUNT;
    const i3 = i * 3;
    this.smokePos[i3] = x;
    this.smokePos[i3 + 1] = y;
    this.smokePos[i3 + 2] = z;
    this.smokeVel[i3] = vx;
    this.smokeVel[i3 + 1] = vy;
    this.smokeVel[i3 + 2] = vz;
    this.smokeAge[i] = 0;
    this.smokeMaxAge[i] = 2.0 + Math.random() * 0.55;
    this.smokeSize[i] = 1.1;
    this.smokeAlpha[i] = 0.42;
  }

  private emitSpark(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const i = this.sparkCursor;
    this.sparkCursor = (this.sparkCursor + 1) % FLARE_SPARK_COUNT;
    const i3 = i * 3;
    this.sparkPos[i3] = x;
    this.sparkPos[i3 + 1] = y;
    this.sparkPos[i3 + 2] = z;
    this.sparkVel[i3] = vx;
    this.sparkVel[i3 + 1] = vy;
    this.sparkVel[i3 + 2] = vz;
    this.sparkAge[i] = 0;
    this.sparkMaxAge[i] = 0.35 + Math.random() * 0.25;
    this.sparkSize[i] = 0.55 + Math.random() * 0.45;
    this.sparkAlpha[i] = 0.95;
  }

  public spawnReplayFlare(pos: THREE.Vector3, vel: THREE.Vector3): void {
    this.allocateFlareHead(pos, vel);
  }

  private allocateFlareHead(pos: THREE.Vector3, vel: THREE.Vector3): void {
    let slot = this.flarePool.find((f) => !f.active);
    if (!slot) {
      slot = this.flarePool.reduce((oldest, cur) => (cur.age > oldest.age ? cur : oldest));
    }
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 2.6;
    slot.emitSmokeAccum = 0;
    slot.emitSparkAccum = 0;
    slot.position.copy(pos);
    slot.velocity.copy(vel);
    slot.group.position.copy(pos);
    slot.group.visible = true;
    slot.coreMat.opacity = 1.0;
    slot.haloMat.opacity = 0.9;

    // Initial ejection pyrotechnic puff & spark burst
    for (let k = 0; k < 6; k++) {
      this.emitSpark(
        pos.x,
        pos.y,
        pos.z,
        vel.x * 0.4 + (Math.random() - 0.5) * 16,
        vel.y * 0.4 + (Math.random() - 0.5) * 14,
        vel.z * 0.4 + (Math.random() - 0.5) * 16
      );
    }
    this.emitSmokePuff(
      pos.x,
      pos.y,
      pos.z,
      vel.x * 0.2 + (Math.random() - 0.5) * 2,
      1.0 + Math.random() * 1.2,
      vel.z * 0.2 + (Math.random() - 0.5) * 2
    );
  }

  public updateFlares(
    dt: number,
    originPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion,
    aircraftVel: THREE.Vector3,
    onFlarePop?: (worldPos: THREE.Vector3, initVel: THREE.Vector3) => void
  ): void {
    if (this.flareSalvoCooldown > 0) {
      this.flareSalvoCooldown = Math.max(0, this.flareSalvoCooldown - dt);
    }
    if (this.flareAmmo <= 0 && this.flareBurstRemaining <= 0) {
      this.flareResupplyTimer += dt;
      if (this.flareResupplyTimer >= 12.0) {
        this.flareResupplyTimer = 0;
        this.flareAmmo = this.flareMaxAmmo;
      }
    } else {
      this.flareResupplyTimer = 0;
    }

    if (this.flareBurstRemaining > 0) {
      this.flareBurstTimer -= dt;
      if (this.flareBurstTimer <= 0 && this.flareAmmo > 0) {
        const side = this.flareBurstStep % 2 === 0 ? 1 : -1;
        this.flareBurstStep += 1;
        this.flareBurstRemaining -= 1;
        this.flareAmmo -= 1;
        this.flareBurstTimer = FLARE_BURST_INTERVAL_SEC;

        const spawnPos = new THREE.Vector3(side * 1.1, -0.55, 3.2)
          .applyQuaternion(aircraftQuat)
          .add(originPos);
        const ejectVel = new THREE.Vector3(
          side * (19 + Math.random() * 6),
          -5.5 + (Math.random() - 0.5) * 3.5,
          10 + Math.random() * 5
        ).applyQuaternion(aircraftQuat);
        const initVel = aircraftVel.clone().add(ejectVel);

        this.allocateFlareHead(spawnPos, initVel);
        onFlarePop?.(spawnPos, initVel);
      }
    }

    this.updateFlaresVisualOnly(dt);
  }

  public updateFlaresVisualOnly(dt: number): void {
    const flareDrag = Math.exp(-1.75 * dt);
    const puffDrag = Math.exp(-1.35 * dt);

    for (const f of this.flarePool) {
      if (!f.active) continue;
      f.age += dt;
      if (f.age >= f.maxAge) {
        f.active = false;
        f.group.visible = false;
        continue;
      }

      f.velocity.multiplyScalar(flareDrag);
      f.velocity.y -= GRAVITY_MS2 * dt;
      f.position.addScaledVector(f.velocity, dt);
      if (f.position.y <= 0.2) {
        f.position.y = 0.2;
        f.velocity.y = Math.abs(f.velocity.y) * 0.25;
        f.velocity.x *= 0.65;
        f.velocity.z *= 0.65;
      }
      f.group.position.copy(f.position);

      const lifeFrac = f.age / f.maxAge;
      const flicker = 0.85 + Math.random() * 0.3;
      const s = (1.0 - lifeFrac * 0.55) * flicker;
      f.group.scale.setScalar(s);
      f.coreMat.opacity = Math.max(0, 1.0 - lifeFrac * lifeFrac);
      f.haloMat.opacity = Math.max(0, (1.0 - lifeFrac) * 0.9 * flicker);

      f.emitSmokeAccum += dt;
      if (f.emitSmokeAccum >= 0.032) {
        f.emitSmokeAccum = 0;
        this.emitSmokePuff(
          f.position.x + (Math.random() - 0.5) * 0.35,
          f.position.y + (Math.random() - 0.5) * 0.35,
          f.position.z + (Math.random() - 0.5) * 0.35,
          (Math.random() - 0.5) * 1.4,
          0.9 + Math.random() * 0.9,
          (Math.random() - 0.5) * 1.4
        );
      }

      f.emitSparkAccum += dt;
      if (f.emitSparkAccum >= 0.024) {
        f.emitSparkAccum = 0;
        this.emitSpark(
          f.position.x,
          f.position.y,
          f.position.z,
          (Math.random() - 0.5) * 8.5,
          (Math.random() - 0.5) * 8.5,
          (Math.random() - 0.5) * 8.5
        );
      }
    }

    // Update smoke puff ring buffer
    let smokeDirty = false;
    for (let i = 0; i < FLARE_SMOKE_COUNT; i++) {
      const maxA = this.smokeMaxAge[i];
      if (maxA <= 0) continue;
      this.smokeAge[i] += dt;
      const a = this.smokeAge[i];
      if (a >= maxA) {
        this.smokeMaxAge[i] = 0;
        this.smokeAlpha[i] = 0;
        smokeDirty = true;
        continue;
      }
      const u = a / maxA;
      const i3 = i * 3;
      this.smokeVel[i3] *= puffDrag;
      this.smokeVel[i3 + 2] *= puffDrag;
      this.smokePos[i3] += this.smokeVel[i3] * dt;
      this.smokePos[i3 + 1] += this.smokeVel[i3 + 1] * dt;
      this.smokePos[i3 + 2] += this.smokeVel[i3 + 2] * dt;
      this.smokeSize[i] = 1.1 + u * 3.1;
      this.smokeAlpha[i] = Math.max(0, 0.42 * (1 - u));
      smokeDirty = true;
    }
    if (smokeDirty) {
      this.smokePosAttr.needsUpdate = true;
      this.smokeSizeAttr.needsUpdate = true;
      this.smokeAlphaAttr.needsUpdate = true;
    }

    // Update spark ring buffer
    let sparkDirty = false;
    for (let i = 0; i < FLARE_SPARK_COUNT; i++) {
      const maxA = this.sparkMaxAge[i];
      if (maxA <= 0) continue;
      this.sparkAge[i] += dt;
      const a = this.sparkAge[i];
      if (a >= maxA) {
        this.sparkMaxAge[i] = 0;
        this.sparkAlpha[i] = 0;
        sparkDirty = true;
        continue;
      }
      const u = a / maxA;
      const i3 = i * 3;
      this.sparkVel[i3 + 1] -= GRAVITY_MS2 * 0.65 * dt;
      this.sparkPos[i3] += this.sparkVel[i3] * dt;
      this.sparkPos[i3 + 1] += this.sparkVel[i3 + 1] * dt;
      this.sparkPos[i3 + 2] += this.sparkVel[i3 + 2] * dt;
      this.sparkAlpha[i] = Math.max(0, (1 - u) * 0.95);
      sparkDirty = true;
    }
    if (sparkDirty) {
      this.sparkPosAttr.needsUpdate = true;
      this.sparkSizeAttr.needsUpdate = true;
      this.sparkAlphaAttr.needsUpdate = true;
    }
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

    // Advance progressive missile lock-on (~0.30s desktop, ~0.21s mobile)
    const activeSlot = this.slots[this.activeSlotIdx];
    const prevLockState = this.missileLockState;
    if (activeSlot?.spec.kind === 'missile') {
      if (this.laserActive) {
        this.lockProgress = 1;
        this.missileLockState = 'LOCKED';
      } else if (this.hasLock && this.lockedTargetId !== null) {
        const lockTimeSec = this.mobileAssistEnabled ? 0.21 : 0.30;
        this.lockProgress = Math.min(1, this.lockProgress + dt / lockTimeSec);
        this.missileLockState = this.lockProgress >= 1 ? 'LOCKED' : 'ACQ';
      } else {
        this.lockProgress = 0;
        this.missileLockState = 'SEEK';
      }
      if (prevLockState !== 'LOCKED' && this.missileLockState === 'LOCKED') {
        this.justLocked = true;
      }
    } else {
      this.lockProgress = 0;
      this.missileLockState = 'NONE';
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

        // Proportional Navigation: a_cmd = N * (Omega x V_m), Omega = (R x V_rel) / |R|^2
        if (p.targetPoint && speed > 5) {
          this.tmpRelPos.subVectors(p.targetPoint, p.position);
          const rSq = this.tmpRelPos.lengthSq();
          const closing = this.tmpRelPos.dot(p.velocity) > 0 || p.age < 0.8;
          if (rSq > 1.0 && closing) {
            // Target assumed stationary -> V_rel = -V_m
            this.tmpRelVel.copy(p.velocity).negate();
            this.tmpOmega.crossVectors(this.tmpRelPos, this.tmpRelVel).divideScalar(rSq);
            // Fixed sign: Omega x V_m steers TOWARD the target (previously inverted V_m x Omega!)
            this.tmpAccel.crossVectors(this.tmpOmega, p.velocity).multiplyScalar(p.spec.proNavN);

            // Initial pursuit blend off the rail for wide off-boresight shots
            if (p.age < 0.65) {
              const rLen = Math.sqrt(rSq);
              this.tmpDir.copy(this.tmpRelPos).divideScalar(rLen);
              const pursuitBlend = (1 - p.age / 0.65) * 65.0;
              this.tmpAccel.addScaledVector(this.tmpDir, pursuitBlend);
            }

            // Gravity compensation so the missile doesn't sag below line-of-sight
            this.tmpAccel.y += GRAVITY_MS2;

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
      let directHitRadius = 0;

      // 1. Direct segment vs target sphere check (anti-tunneling closest point + mobile tolerance)
      for (const t of targets) {
        const assistPad = this.mobileAssistEnabled
          ? (p.spec.kind === 'gun' ? 1.6 : 1.5)
          : 0;
        const rad = t.hitRadius + (p.spec.kind === 'gun' ? 2.4 : p.spec.kind === 'missile' ? 3.8 : 3.2) + assistPad;
        const cx = t.position.x;
        const cy = t.position.y + t.centerOffsetY;
        const cz = t.position.z;
        const dSq = segmentToSphereSq(
          p.prevPosition.x,
          p.prevPosition.y,
          p.prevPosition.z,
          p.position.x,
          p.position.y,
          p.position.z,
          cx,
          cy,
          cz
        );
        if (dSq <= rad * rad) {
          const abx = p.position.x - p.prevPosition.x;
          const aby = p.position.y - p.prevPosition.y;
          const abz = p.position.z - p.prevPosition.z;
          const abLenSq = abx * abx + aby * aby + abz * abz;
          const projT = abLenSq > 1e-8
            ? Math.max(0, Math.min(1, ((cx - p.prevPosition.x) * abx + (cy - p.prevPosition.y) * aby + (cz - p.prevPosition.z) * abz) / abLenSq))
            : 1;
          hitPos = new THREE.Vector3(
            p.prevPosition.x + abx * projT,
            p.prevPosition.y + aby * projT,
            p.prevPosition.z + abz * projT
          );
          directHitRadius = rad + 0.5;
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
          const bombAssistScale = this.mobileAssistEnabled && p.spec.kind === 'bomb' ? 1.15 : 1.0;
          const effectiveBlastRadius = Math.max(p.spec.blastRadiusM * bombAssistScale, directHitRadius);
          const res = this.kamikaze.detonateAt(
            hitPos,
            effectiveBlastRadius,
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
    if (this.laserActive && spec.kind === 'missile') {
      this.lockedTargetPos.copy(this.laserWorldPos);
      this.lockedTargetDistM = Math.round(originPos.distanceTo(this.laserWorldPos));
      this.lockedTargetId = null;
      this.lockProgress = 1;
      this.missileLockState = 'LOCKED';
      this.hasLock = true;
    } else if (best) {
      if (best.id !== this.lockedTargetId) {
        this.lockedTargetId = best.id;
        this.lockProgress = spec.kind === 'missile' ? 0.25 : 0;
      }
      this.lockedTargetPos.set(
        best.position.x,
        best.position.y + best.centerOffsetY,
        best.position.z
      );
      this.lockedTargetDistM = Math.round(originPos.distanceTo(this.lockedTargetPos));
      this.hasLock = true;
      if (spec.kind === 'missile') {
        this.missileLockState = this.lockProgress >= 1 ? 'LOCKED' : 'ACQ';
      } else {
        this.missileLockState = 'NONE';
      }
    } else if (this.laserActive) {
      this.lockedTargetPos.copy(this.laserWorldPos);
      this.lockedTargetDistM = Math.round(originPos.distanceTo(this.laserWorldPos));
      this.lockedTargetId = null;
      this.hasLock = true;
      this.missileLockState = 'NONE';
    } else {
      this.lockedTargetId = null;
      this.lockProgress = 0;
      this.hasLock = false;
      this.missileLockState = spec.kind === 'missile' ? 'SEEK' : 'NONE';
    }

    // For guided missiles, reticle tracks laser or lock point directly (no unguided bomb marker)
    if (spec.kind === 'missile') {
      if (this.hasLock) {
        this.ccipWorldPos.copy(this.lockedTargetPos);
        this.ccipVisible = true;
        this.ccipInRange = true;
      } else {
        this.ccipVisible = false;
        this.ccipInRange = false;
      }
      this.ccipGroup.visible = false;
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
          const mobilePad = this.mobileAssistEnabled ? 6 : 0;
          for (const t of targets) {
            const r = Math.max(12, t.hitRadius + 5 + mobilePad);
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
    ammoTuple: [number, number, number, number],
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
    const replayLockState: MissileLockState =
      active?.spec.kind === 'missile'
        ? (this.hasLock ? 'LOCKED' : 'SEEK')
        : 'NONE';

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
      missileLockState: replayLockState,
      missileLockProgress: replayLockState === 'LOCKED' ? 1 : 0,
      flareAmmo: this.flareAmmo,
      flareMaxAmmo: this.flareMaxAmmo,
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
      missileLockState: this.missileLockState,
      missileLockProgress: Math.round(this.lockProgress * 100) / 100,
      flareAmmo: this.flareAmmo,
      flareMaxAmmo: this.flareMaxAmmo,
    };
  }

  public clear(): void {
    for (const p of this.projectiles) {
      this.root.remove(p.mesh);
    }
    this.projectiles = [];
    this.clearReplayProjectiles();
    for (const f of this.flarePool) {
      f.active = false;
      f.group.visible = false;
    }
    this.smokeMaxAge.fill(0);
    this.smokeAlpha.fill(0);
    this.sparkMaxAge.fill(0);
    this.sparkAlpha.fill(0);
    this.smokeAlphaAttr.needsUpdate = true;
    this.sparkAlphaAttr.needsUpdate = true;
    this.flareBurstRemaining = 0;
    this.flareBurstTimer = 0;
    this.flareSalvoCooldown = 0;
    this.muzzleFlashTimer = 0;
    this.leftMuzzleFlash.visible = false;
    this.rightMuzzleFlash.visible = false;
    this.ccipGroup.visible = false;
    this.ccipVisible = false;
    this.laserDot.visible = false;
    this.laserActive = false;
    this.hasLock = false;
    this.lockedTargetId = null;
    this.manualLockedTargetId = null;
    this.justLocked = false;
    this.lockProgress = 0;
    this.missileLockState = 'NONE';
  }

  public dispose(): void {
    this.clear();
    for (const f of this.flarePool) {
      f.coreMat.dispose();
      f.haloMat.dispose();
      this.root.remove(f.group);
    }
    this.flarePool = [];
    this.flareCoreGeo.dispose();
    this.flareHaloGeo.dispose();
    this.smokeMat.dispose();
    this.sparkMat.dispose();
    this.muzzleFlashCoreGeo.dispose();
    this.muzzleFlashConeGeo.dispose();
    this.muzzleFlashFlareGeo.dispose();
    this.muzzleFlashCoreMat.dispose();
    this.muzzleFlashConeMat.dispose();
    this.muzzleFlashFlareMat.dispose();
    this.bombBodyGeo.dispose();
    this.jdamBodyGeo.dispose();
    this.missileBodyGeo.dispose();
    this.tracerGeo.dispose();
    this.flameGeo.dispose();
    this.bombMat.dispose();
    this.jdamMat.dispose();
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
    this.root.remove(this.prewarmGroup);
    this.scene.remove(this.root);
    // keep unused tmpUp lint clean
    void this.tmpUp;
  }
}
