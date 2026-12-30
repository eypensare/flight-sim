import * as THREE from 'three';
import type { PhysicsWorld } from './PhysicsWorld';
import type {
  CityColliderBox,
  KamikazeTelemetry,
  MapTargetZone,
  SihaTelemetry,
} from './types';

interface SihaBomb {
  mesh: THREE.Group;
  position: THREE.Vector3;
  prevPosition: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
}

export interface BombImpactResult {
  hitPos: THREE.Vector3;
  destroyedNow: number;
  targetsRemaining: number;
  allDestroyed: boolean;
}

type TargetVariant = 'vehicle' | 'depot' | 'radar' | 'vessel';

interface KamikazeTarget {
  id: number;
  variant: TargetVariant;
  group: THREE.Group;
  position: THREE.Vector3;
  centerOffsetY: number;
  hitRadius: number;
  destroyed: boolean;
  spawnRecordTime: number;
  destroyRecordTime: number;
  markerRing: THREE.Object3D;
  rotor?: THREE.Object3D;
  phase: number;
}

interface PooledExplosion {
  active: boolean;
  group: THREE.Group;
  points: THREE.Points;
  pointsMat: THREE.PointsMaterial;
  velocities: Float32Array;
  positions: Float32Array;
  flashMesh: THREE.Mesh;
  flashMat: THREE.MeshBasicMaterial;
  shockRingMesh: THREE.Mesh;
  shockRingMat: THREE.MeshBasicMaterial;
  shockDomeMesh: THREE.Mesh;
  shockDomeMat: THREE.MeshBasicMaterial;
  light: THREE.PointLight;
  age: number;
  duration: number;
  scale: number;
}

const EXPLOSION_POOL_SIZE = 6;
const EXPLOSION_PARTICLE_COUNT = 110;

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
    const dx = ax - cx;
    const dy = ay - cy;
    const dz = az - cz;
    return dx * dx + dy * dy + dz * dz;
  }
  const t = Math.max(0, Math.min(1, ((cx - ax) * abx + (cy - ay) * aby + (cz - az) * abz) / abLenSq));
  const px = ax + abx * t;
  const py = ay + aby * t;
  const pz = az + abz * t;
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  return dx * dx + dy * dy + dz * dz;
}

export class KamikazeManager {
  private scene: THREE.Scene;
  private physics: PhysicsWorld | null = null;
  private root: THREE.Group;
  private targets: KamikazeTarget[] = [];
  private archivedTargets: KamikazeTarget[] = [];
  private explosionPool: PooledExplosion[] = [];
  private bombs: SihaBomb[] = [];
  private replayBombs: SihaBomb[] = [];
  private sharedFlashSphereGeo = new THREE.SphereGeometry(1.4, 12, 10);
  private sharedShockRingGeo = new THREE.RingGeometry(0.80, 1.0, 48);
  private sharedShockDomeGeo = new THREE.SphereGeometry(1.0, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.52);
  private tmpBombDir = new THREE.Vector3();
  private tmpBombQuat = new THREE.Quaternion();
  private tmpBombStep = new THREE.Vector3();
  private tmpDownAxis = new THREE.Vector3(0, -1, 0);

  private active = false;
  private isSihaMode = false;
  private mobileAssistEnabled = false;
  private targetCount = 0;
  private desiredActiveTargets = 4;
  private nextTargetId = 1;
  private destroyedCount = 0;
  private elapsedTime = 0;
  private ammoMax = 12;
  private ammoRemaining = 12;
  private bombCooldown = 0;
  private resupplyTimer = 0;
  private pendingRespawns: number[] = [];
  private lastSpawnPoint = { x: 0, y: 12, z: 30 };
  private cachedBoxColliders: CityColliderBox[] = [];
  private cachedExcludeObjects: THREE.Object3D[] = [];
  private cachedTargetZones: MapTargetZone[] = [];

  // Shared radial gradient particle texture (prevents square Points sprites)
  private particleTexture: THREE.CanvasTexture | null = null;

  // SİHA CCIP (Constantly Computed Impact Point) ground reticle
  private ccipGroup: THREE.Group;
  private ccipOuterMat: THREE.MeshBasicMaterial;
  private ccipInnerMat: THREE.MeshBasicMaterial;
  private ccipDotMat: THREE.MeshBasicMaterial;
  private ccipSimPos = new THREE.Vector3();
  private ccipSimPrev = new THREE.Vector3();
  private ccipSimVel = new THREE.Vector3();
  private ccipStepDir = new THREE.Vector3();

  private lastImpactSpeedKmh = 0;
  private lastDestroyTimeSec = 0;
  private lastExplosionPos = new THREE.Vector3();

  private prevDronePos = new THREE.Vector3();
  private hasPrevDronePos = false;

  // Shared military materials & geometries (zero per-target GPU allocations)
  private sharedMetalDark = new THREE.MeshStandardMaterial({
    color: 0x2c302b,
    roughness: 0.62,
    metalness: 0.48,
  });
  private sharedMetalTrim = new THREE.MeshStandardMaterial({
    color: 0x454a42,
    roughness: 0.52,
    metalness: 0.55,
  });
  private sharedStripeMat = new THREE.MeshStandardMaterial({
    color: 0xff5a1f,
    emissive: 0xff3b0a,
    emissiveIntensity: 0.45,
    roughness: 0.5,
    metalness: 0.2,
  });
  private sharedOliveMat = new THREE.MeshStandardMaterial({
    color: 0x4b5340,
    roughness: 0.8,
    metalness: 0.18,
  });
  private sharedSandCamoMat = new THREE.MeshStandardMaterial({
    color: 0x5c5a4e,
    roughness: 0.84,
    metalness: 0.14,
  });
  private sharedTireMat = new THREE.MeshStandardMaterial({
    color: 0x171819,
    roughness: 0.92,
    metalness: 0.05,
  });
  private sharedSandbagMat = new THREE.MeshStandardMaterial({
    color: 0x8b7d63,
    roughness: 0.94,
    metalness: 0.04,
  });
  private sharedBarrelMat = new THREE.MeshStandardMaterial({
    color: 0x5b382a,
    roughness: 0.58,
    metalness: 0.42,
  });
  private sharedCrateMat = new THREE.MeshStandardMaterial({
    color: 0x6a5f48,
    roughness: 0.86,
    metalness: 0.1,
  });
  private sharedTacticalMarkerMat = new THREE.MeshBasicMaterial({
    color: 0xff3b1f,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  // Shared unit geometries reused across all military targets
  private sharedUnitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  private sharedWheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.34, 10);
  private sharedBarrelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.95, 8);
  private sharedMarkerRingGeo = new THREE.RingGeometry(1.55, 1.82, 4);
  private sharedMarkerPipGeo = new THREE.OctahedronGeometry(0.32, 0);

  private raycaster = new THREE.Raycaster();
  private downDir = new THREE.Vector3(0, -1, 0);
  private tmpOrigin = new THREE.Vector3();
  private tmpToTarget = new THREE.Vector3();
  private tmpLocalTarget = new THREE.Vector3();
  private tmpInvQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(scene: THREE.Scene, physics?: PhysicsWorld) {
    this.scene = scene;
    this.physics = physics ?? null;
    this.root = new THREE.Group();
    this.root.name = 'kamikaze_root';
    this.scene.add(this.root);

    this.particleTexture = this.createRadialParticleTexture();
    this.sharedShockRingGeo.rotateX(-Math.PI / 2);

    // Build SİHA CCIP ground impact ring
    this.ccipGroup = new THREE.Group();
    this.ccipGroup.visible = false;

    this.ccipOuterMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(2.6, 3.05, 40),
      this.ccipOuterMat
    );
    outerRing.rotation.x = -Math.PI / 2;
    this.ccipGroup.add(outerRing);

    this.ccipInnerMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const innerDisc = new THREE.Mesh(
      new THREE.CircleGeometry(2.6, 32),
      this.ccipInnerMat
    );
    innerDisc.rotation.x = -Math.PI / 2;
    this.ccipGroup.add(innerDisc);

    this.ccipDotMat = new THREE.MeshBasicMaterial({
      color: 0xa7f3d0,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const centerDot = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.45, 20),
      this.ccipDotMat
    );
    centerDot.rotation.x = -Math.PI / 2;
    this.ccipGroup.add(centerDot);

    this.root.add(this.ccipGroup);

    // Pre-allocate pooled explosion slots (avoids shader recompilation from dynamic PointLights & GC spikes!)
    const cWhite = new THREE.Color(0xffffff);
    const cOrange = new THREE.Color(0xff6a1a);
    const cAmber = new THREE.Color(0xffaa33);
    const tmpColor = new THREE.Color();

    for (let slot = 0; slot < EXPLOSION_POOL_SIZE; slot++) {
      const group = new THREE.Group();
      group.visible = false;

      const positions = new Float32Array(EXPLOSION_PARTICLE_COUNT * 3);
      const velocities = new Float32Array(EXPLOSION_PARTICLE_COUNT * 3);
      const colors = new Float32Array(EXPLOSION_PARTICLE_COUNT * 3);

      for (let i = 0; i < EXPLOSION_PARTICLE_COUNT; i++) {
        const i3 = i * 3;
        const r = (i * 0.6180339887) % 1;
        if (r < 0.3) tmpColor.copy(cWhite);
        else if (r < 0.72) tmpColor.copy(cOrange);
        else tmpColor.copy(cAmber);
        colors[i3] = tmpColor.r;
        colors[i3 + 1] = tmpColor.g;
        colors[i3 + 2] = tmpColor.b;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

      const pointsMat = new THREE.PointsMaterial({
        size: 2.45,
        map: this.particleTexture ?? undefined,
        vertexColors: true,
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
      });

      const points = new THREE.Points(geometry, pointsMat);
      points.frustumCulled = false;
      group.add(points);

      const flashMat = new THREE.MeshBasicMaterial({
        color: 0xffd2a0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const flashMesh = new THREE.Mesh(this.sharedFlashSphereGeo, flashMat);
      group.add(flashMesh);

      const shockRingMat = new THREE.MeshBasicMaterial({
        color: 0xfff0d4,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const shockRingMesh = new THREE.Mesh(this.sharedShockRingGeo, shockRingMat);
      shockRingMesh.position.y = 0.35;
      group.add(shockRingMesh);

      const shockDomeMat = new THREE.MeshBasicMaterial({
        color: 0xffe8c2,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const shockDomeMesh = new THREE.Mesh(this.sharedShockDomeGeo, shockDomeMat);
      group.add(shockDomeMesh);

      const light = new THREE.PointLight(0xff7a29, 0, 115, 1.35);
      group.add(light);

      this.root.add(group);
      this.explosionPool.push({
        active: false,
        group,
        points,
        pointsMat,
        velocities,
        positions,
        flashMesh,
        flashMat,
        shockRingMesh,
        shockRingMat,
        shockDomeMesh,
        shockDomeMat,
        light,
        age: 0,
        duration: 1.55,
        scale: 1.0,
      });
    }
  }

  private createRadialParticleTexture(): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.25)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  public setMobileAssist(enabled: boolean): void {
    this.mobileAssistEnabled = enabled;
  }

  public resetPrevDronePos(): void {
    this.hasPrevDronePos = false;
  }

  public getRemainingTargetCount(): number {
    return this.targets.filter((t) => !t.destroyed).length;
  }

  public getTargetCount(): number {
    return this.targetCount;
  }

  public getDestroyedCount(): number {
    return this.destroyedCount;
  }

  public getReplayTargetCountsAt(absReplayTimeSec: number): {
    total: number;
    destroyed: number;
    remaining: number;
  } {
    let total = 0;
    let remaining = 0;
    for (const t of this.targets) {
      if (absReplayTimeSec >= t.spawnRecordTime - 0.05) {
        total += 1;
        if (absReplayTimeSec < t.destroyRecordTime) remaining += 1;
      }
    }
    for (const t of this.archivedTargets) {
      if (absReplayTimeSec >= t.spawnRecordTime - 0.05) {
        total += 1;
        if (absReplayTimeSec < t.destroyRecordTime) remaining += 1;
      }
    }
    const safeTotal = Math.max(total, this.isSihaMode ? this.desiredActiveTargets : this.targetCount);
    const destroyed = Math.max(0, safeTotal - remaining);
    return { total: safeTotal, destroyed, remaining };
  }

  public isActive(): boolean {
    return this.active;
  }

  public getLivingTargets(): Array<{
    id: number;
    position: THREE.Vector3;
    centerOffsetY: number;
    hitRadius: number;
  }> {
    const out: Array<{
      id: number;
      position: THREE.Vector3;
      centerOffsetY: number;
      hitRadius: number;
    }> = [];
    for (const t of this.targets) {
      if (!t.destroyed) {
        out.push({
          id: t.id,
          position: t.position,
          centerOffsetY: t.centerOffsetY,
          hitRadius: t.hitRadius,
        });
      }
    }
    return out;
  }

  public getLastExplosionPosition(): THREE.Vector3 {
    return this.lastExplosionPos;
  }

  public resetExplosionPool(): void {
    for (const ex of this.explosionPool) {
      ex.active = false;
      ex.group.visible = false;
      ex.light.intensity = 0;
      ex.age = 0;
    }
  }

  public triggerExplosionVisual(x: number, y: number, z: number, scale = 1.0): void {
    this.tmpOrigin.set(x, y, z);
    this.spawnExplosion(this.tmpOrigin, scale);
  }

  public spawnTargets(
    spawnPoint: { x: number; y: number; z: number },
    boxColliders: CityColliderBox[],
    excludeObjects: THREE.Object3D[] = [],
    sihaMode = false,
    targetZones: MapTargetZone[] = []
  ): void {
    this.clearTargetsAndExplosions();

    this.active = true;
    this.isSihaMode = sihaMode;
    this.destroyedCount = 0;
    this.lastImpactSpeedKmh = 0;
    this.lastDestroyTimeSec = 0;
    this.hasPrevDronePos = false;
    this.elapsedTime = 0;
    this.ammoMax = 12;
    this.ammoRemaining = 12;
    this.bombCooldown = 0;
    this.resupplyTimer = 0;
    this.pendingRespawns = [];
    this.nextTargetId = 1;
    this.lastSpawnPoint = { ...spawnPoint };
    this.cachedBoxColliders = boxColliders;
    this.cachedExcludeObjects = excludeObjects;
    this.cachedTargetZones = targetZones;

    // Pick at least 4 targets so multi-target Kamikaze & combat modes always have 4+ targets
    const desiredCount =
      targetZones.length > 0
        ? Math.max(4, targetZones.length)
        : 4;
    this.desiredActiveTargets = desiredCount;
    const placements =
      targetZones.length > 0
        ? this.pickZoneTargetPlacements(spawnPoint, boxColliders, targetZones, desiredCount)
        : this.pickTargetPlacements(spawnPoint, boxColliders, desiredCount, excludeObjects);

    const variants: TargetVariant[] = ['vehicle', 'depot', 'radar'];
    placements.forEach((p, idx) => {
      const variant =
        p.variantHint ??
        variants[(idx + Math.floor(Math.random() * variants.length)) % variants.length];
      const target = this.createTargetMesh(this.nextTargetId++, variant, p.pos, 0);
      this.targets.push(target);
      this.root.add(target.group);
    });

    this.targetCount = this.targets.length;
  }

  public clear(): void {
    this.clearTargetsAndExplosions();
    this.active = false;
    this.isSihaMode = false;
    this.targetCount = 0;
    this.destroyedCount = 0;
    this.lastImpactSpeedKmh = 0;
    this.lastDestroyTimeSec = 0;
    this.hasPrevDronePos = false;
    this.ammoRemaining = this.ammoMax;
    this.bombCooldown = 0;
    this.resupplyTimer = 0;
    this.pendingRespawns = [];
    this.cachedBoxColliders = [];
    this.cachedExcludeObjects = [];
    this.cachedTargetZones = [];
    this.ccipGroup.visible = false;
  }

  private clearTargetsAndExplosions(): void {
    for (const t of this.targets) {
      this.disposeObject3D(t.group);
      this.root.remove(t.group);
    }
    this.targets = [];

    for (const t of this.archivedTargets) {
      this.disposeObject3D(t.group);
      this.root.remove(t.group);
    }
    this.archivedTargets = [];

    for (const ex of this.explosionPool) {
      ex.active = false;
      ex.group.visible = false;
      ex.light.intensity = 0;
      ex.age = 0;
    }

    for (const b of this.bombs) {
      this.disposeObject3D(b.mesh);
      this.root.remove(b.mesh);
    }
    this.bombs = [];

    this.clearReplayBombs();
  }

  public clearReplayBombs(): void {
    for (const b of this.replayBombs) {
      this.disposeObject3D(b.mesh);
      this.root.remove(b.mesh);
    }
    this.replayBombs = [];
  }

  public setLiveBombsVisible(visible: boolean): void {
    for (const b of this.bombs) {
      b.mesh.visible = visible;
    }
  }

  public triggerReplayBombVisual(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number
  ): void {
    const bombGroup = this.createBombMesh();
    const startPos = new THREE.Vector3(x, y, z);
    const initVel = new THREE.Vector3(vx, vy, vz);
    bombGroup.position.copy(startPos);
    if (initVel.lengthSq() > 0.25) {
      this.tmpBombDir.copy(initVel).normalize();
      this.tmpBombQuat.setFromUnitVectors(this.tmpDownAxis, this.tmpBombDir);
      bombGroup.quaternion.copy(this.tmpBombQuat);
    }
    this.root.add(bombGroup);
    this.replayBombs.push({
      mesh: bombGroup,
      position: startPos,
      prevPosition: startPos.clone(),
      velocity: initVel,
      age: 0,
    });
  }

  private isSharedGeometry(geo: THREE.BufferGeometry): boolean {
    return (
      geo === this.sharedUnitBoxGeo ||
      geo === this.sharedWheelGeo ||
      geo === this.sharedBarrelGeo ||
      geo === this.sharedMarkerRingGeo ||
      geo === this.sharedMarkerPipGeo ||
      geo === this.sharedFlashSphereGeo
    );
  }

  private isSharedMaterial(mat: THREE.Material): boolean {
    return (
      mat === this.sharedMetalDark ||
      mat === this.sharedMetalTrim ||
      mat === this.sharedStripeMat ||
      mat === this.sharedOliveMat ||
      mat === this.sharedSandCamoMat ||
      mat === this.sharedTireMat ||
      mat === this.sharedSandbagMat ||
      mat === this.sharedBarrelMat ||
      mat === this.sharedCrateMat ||
      mat === this.sharedTacticalMarkerMat
    );
  }

  private disposeObject3D(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.Points) {
        if (!this.isSharedGeometry(child.geometry)) {
          child.geometry.dispose();
        }
        const mat = child.material;
        const list = Array.isArray(mat) ? mat : [mat];
        for (const m of list) {
          if (!this.isSharedMaterial(m)) {
            m.dispose();
          }
        }
      }
    });
  }

  private pickPlacementInZone(
    zone: MapTargetZone,
    spawnPoint: { x: number; y: number; z: number },
    boxColliders: CityColliderBox[],
    existingPositions: THREE.Vector3[]
  ): { pos: THREE.Vector3; surface: 'roof' | 'ground'; variantHint?: TargetVariant } | null {
    const minDistFromSpawn = 28;
    const minSpacing = 32;
    const sampleY = (x: number, z: number): number =>
      zone.sampleHeight ? zone.sampleHeight(x, z) : (zone.elevationY ?? 0);
    const defaultVariant = zone.variantHint ?? (zone.surface === 'water' ? 'vessel' : undefined);

    const isFarEnough = (x: number, z: number): boolean => {
      if (Math.hypot(x - spawnPoint.x, z - spawnPoint.z) < minDistFromSpawn) return false;
      for (const ep of existingPositions) {
        if (Math.hypot(x - ep.x, z - ep.z) < minSpacing) return false;
      }
      return true;
    };

    // Water target zones skip rooftops and spawn naval vessels on the water surface clear of ships/piers
    if (zone.surface === 'water') {
      const waterY = zone.elevationY ?? 0;
      for (let attempt = 0; attempt < 48; attempt++) {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * zone.radius * 0.92;
        const x = zone.x + Math.cos(angle) * r;
        const z = zone.z + Math.sin(angle) * r;
        if (!isFarEnough(x, z)) continue;

        let blocked = false;
        for (const b of boxColliders) {
          // Ignore deep sea-floor slab colliders (top <= 0.1)
          if (b.y + b.hy <= 0.15) continue;
          if (Math.abs(x - b.x) <= b.hx + 5.5 && Math.abs(z - b.z) <= b.hz + 5.5) {
            blocked = true;
            break;
          }
        }
        if (!blocked) {
          return {
            pos: new THREE.Vector3(x, waterY, z),
            surface: 'ground',
            variantHint: defaultVariant ?? 'vessel',
          };
        }
      }
      if (isFarEnough(zone.x, zone.z)) {
        return {
          pos: new THREE.Vector3(zone.x, waterY, zone.z),
          surface: 'ground',
          variantHint: defaultVariant ?? 'vessel',
        };
      }
      return null;
    }

    // Gather flat-roofed colliders inside this zone (relative to local terrain height!)
    const roofCandidates = boxColliders.filter((b) => {
      const topY = b.y + b.hy;
      if (topY <= 0.15) return false;
      const baseY = sampleY(b.x, b.z);
      const footprint = Math.min(b.hx, b.hz) * 2;
      return (
        footprint >= 5.5 &&
        topY >= baseY + 3.0 &&
        topY <= baseY + 55 &&
        Math.hypot(b.x - zone.x, b.z - zone.z) <= zone.radius &&
        isFarEnough(b.x, b.z)
      );
    });

    for (let i = roofCandidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = roofCandidates[i];
      roofCandidates[i] = roofCandidates[j];
      roofCandidates[j] = tmp;
    }

    // Mix rooftop and open-ground targets inside the zone
    if (roofCandidates.length > 0 && Math.random() < 0.4) {
      const b = roofCandidates[0];
      return {
        pos: new THREE.Vector3(b.x, b.y + b.hy, b.z),
        surface: 'roof',
        variantHint: defaultVariant,
      };
    }

    // Sample open ground points inside the zone, avoiding wall/tower colliders above local surface
    for (let attempt = 0; attempt < 48; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * zone.radius * 0.92;
      const x = zone.x + Math.cos(angle) * r;
      const z = zone.z + Math.sin(angle) * r;
      if (!isFarEnough(x, z)) continue;

      const localY = sampleY(x, z);
      // Sample 4 footprint offsets so ground targets never hang off steep slopes
      const sN = sampleY(x, z - 3.2);
      const sS = sampleY(x, z + 3.2);
      const sW = sampleY(x - 3.2, z);
      const sE = sampleY(x + 3.2, z);
      const minY = Math.min(localY, sN, sS, sW, sE);
      const maxY = Math.max(localY, sN, sS, sW, sE);
      if (maxY - minY > 1.15) continue;

      let blocked = false;
      for (const b of boxColliders) {
        const topY = b.y + b.hy;
        // Ignore ground/pier slabs sitting at or below local surface elevation
        if (topY <= localY + 0.5) continue;
        if (Math.abs(x - b.x) <= b.hx + 3.2 && Math.abs(z - b.z) <= b.hz + 3.2) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        const seatedY = minY + (localY - minY) * 0.35;
        return {
          pos: new THREE.Vector3(x, seatedY, z),
          surface: 'ground',
          variantHint: defaultVariant,
        };
      }
    }

    // Fallback to a valid roof candidate in this zone if ground sampling was crowded
    if (roofCandidates.length > 0) {
      const b = roofCandidates[0];
      return {
        pos: new THREE.Vector3(b.x, b.y + b.hy, b.z),
        surface: 'roof',
        variantHint: defaultVariant,
      };
    }

    // Final zone fallback at zone center (if clear of spawn)
    if (isFarEnough(zone.x, zone.z)) {
      return {
        pos: new THREE.Vector3(zone.x, sampleY(zone.x, zone.z), zone.z),
        surface: 'ground',
        variantHint: defaultVariant,
      };
    }

    return null;
  }

  private pickZoneTargetPlacements(
    spawnPoint: { x: number; y: number; z: number },
    boxColliders: CityColliderBox[],
    targetZones: MapTargetZone[],
    desiredCount: number
  ): Array<{ pos: THREE.Vector3; surface: 'roof' | 'ground'; variantHint?: TargetVariant }> {
    const placements: Array<{ pos: THREE.Vector3; surface: 'roof' | 'ground'; variantHint?: TargetVariant }> = [];
    const existingPositions: THREE.Vector3[] = [];

    // Shuffle zone order and cycle evenly so every operational zone gets represented
    const shuffledZones = [...targetZones];
    for (let i = shuffledZones.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = shuffledZones[i];
      shuffledZones[i] = shuffledZones[j];
      shuffledZones[j] = tmp;
    }

    for (let i = 0; i < desiredCount; i++) {
      const zone = shuffledZones[i % shuffledZones.length];
      const picked = this.pickPlacementInZone(zone, spawnPoint, boxColliders, existingPositions);
      if (picked) {
        placements.push(picked);
        existingPositions.push(picked.pos);
      }
    }

    return placements;
  }

  private pickTargetPlacements(
    spawnPoint: { x: number; y: number; z: number },
    boxColliders: CityColliderBox[],
    desiredCount: number,
    excludeObjects: THREE.Object3D[]
  ): Array<{ pos: THREE.Vector3; surface: 'roof' | 'ground'; variantHint?: TargetVariant }> {
    const placements: Array<{ pos: THREE.Vector3; surface: 'roof' | 'ground'; variantHint?: TargetVariant }> = [];
    const minDistFromSpawn = 28;
    const minSpacingBetweenTargets = 28;

    const isFarEnough = (x: number, z: number): boolean => {
      const ds = Math.hypot(x - spawnPoint.x, z - spawnPoint.z);
      if (ds < minDistFromSpawn) return false;
      for (const p of placements) {
        if (Math.hypot(x - p.pos.x, z - p.pos.z) < minSpacingBetweenTargets) {
          return false;
        }
      }
      return true;
    };

    // 1. Gather rooftop candidates from box colliders (buildings/blocks)
    if (boxColliders.length > 0) {
      const roofCandidates = boxColliders.filter((b) => {
        const topY = b.y + b.hy;
        const footprint = Math.min(b.hx, b.hz) * 2;
        const dist = Math.hypot(b.x - spawnPoint.x, b.z - spawnPoint.z);
        return (
          footprint >= 5.5 &&
          topY >= 3.5 &&
          topY <= 72 &&
          dist >= minDistFromSpawn &&
          dist <= 190
        );
      });

      // Shuffle rooftop candidates
      for (let i = roofCandidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = roofCandidates[i];
        roofCandidates[i] = roofCandidates[j];
        roofCandidates[j] = tmp;
      }

      const maxRoofTargets = Math.max(1, Math.floor(desiredCount / 2));
      for (const box of roofCandidates) {
        if (placements.length >= maxRoofTargets) break;
        if (!isFarEnough(box.x, box.z)) continue;
        placements.push({
          pos: new THREE.Vector3(box.x, box.y + box.hy, box.z),
          surface: 'roof',
        });
      }
    }

    // 2. Collect raycastable meshes for street / open-area placement (works on custom GLBs too!)
    const excludeSet = new Set<THREE.Object3D>(excludeObjects);
    excludeSet.add(this.root);
    const raycastTargets: THREE.Object3D[] = [];
    for (const child of this.scene.children) {
      if (excludeSet.has(child)) continue;
      if (child instanceof THREE.Light || child instanceof THREE.Camera) continue;
      raycastTargets.push(child);
    }

    // 3. Fill remaining slots with street / open-area / rooftop raycast hits
    const maxAttempts = 80;
    for (let attempt = 0; attempt < maxAttempts && placements.length < desiredCount; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 38 + Math.random() * 125;
      const x = spawnPoint.x + Math.cos(angle) * radius;
      const z = spawnPoint.z + Math.sin(angle) * radius;

      if (!isFarEnough(x, z)) continue;

      let groundY = 0;
      let surface: 'roof' | 'ground' = 'ground';

      if (this.physics) {
        const toi = this.physics.castRay({ x, y: 140, z }, this.downDir, 160);
        if (toi === null) continue;
        const centerY = 140 - toi;
        if (centerY < -2 || centerY > 75) continue;
        // Reject steep dune slopes or narrow ledges using 4-point ray spread
        const tN = this.physics.castRay({ x, y: 140, z: z - 3.0 }, this.downDir, 160);
        const tS = this.physics.castRay({ x, y: 140, z: z + 3.0 }, this.downDir, 160);
        const tW = this.physics.castRay({ x: x - 3.0, y: 140, z }, this.downDir, 160);
        const tE = this.physics.castRay({ x: x + 3.0, y: 140, z }, this.downDir, 160);
        if (tN === null || tS === null || tW === null || tE === null) continue;
        const minY = Math.min(centerY, 140 - tN, 140 - tS, 140 - tW, 140 - tE);
        const maxY = Math.max(centerY, 140 - tN, 140 - tS, 140 - tW, 140 - tE);
        if (maxY - minY > 0.8) continue;
        groundY = minY + (centerY - minY) * 0.35;
        surface = groundY > 2.5 ? 'roof' : 'ground';
      } else if (boxColliders.length > 0) {
        let highestTop = -Infinity;
        for (const b of boxColliders) {
          if (Math.abs(x - b.x) <= b.hx + 1.2 && Math.abs(z - b.z) <= b.hz + 1.2) {
            const topY = b.y + b.hy;
            if (topY > highestTop) highestTop = topY;
          }
        }
        if (highestTop > -Infinity && highestTop < 75) {
          groundY = highestTop;
          surface = highestTop > 2.5 ? 'roof' : 'ground';
        }
      } else if (raycastTargets.length > 0) {
        this.tmpOrigin.set(x, 220, z);
        this.raycaster.set(this.tmpOrigin, this.downDir);
        this.raycaster.near = 0.5;
        this.raycaster.far = 360;
        const hits = this.raycaster.intersectObjects(raycastTargets, true);
        if (hits.length > 0 && hits[0].point.y > -20 && hits[0].point.y < 120) {
          groundY = hits[0].point.y;
          surface = groundY > spawnPoint.y - 2 ? 'roof' : 'ground';
        } else {
          continue;
        }
      }

      placements.push({
        pos: new THREE.Vector3(x, groundY, z),
        surface,
      });
    }

    // 4. Safety fallback so Kamikaze mode always has at least 3 targets
    const fallbackOffsets = [
      [0, 0, -55],
      [48, 0, -85],
      [-48, 0, -85],
      [35, 0, -130],
    ];
    for (let i = 0; i < fallbackOffsets.length && placements.length < Math.min(3, desiredCount); i++) {
      const [ox, oy, oz] = fallbackOffsets[i];
      const fx = spawnPoint.x + ox;
      const fz = spawnPoint.z + oz;
      if (!isFarEnough(fx, fz)) continue;
      placements.push({
        pos: new THREE.Vector3(fx, Math.max(0, oy), fz),
        surface: 'ground',
      });
    }

    return placements;
  }

  /**
   * Synchronizes all live and recently-destroyed targets to a specific absolute replay timeline
   * timestamp so targets destroyed during the 20s replay window remain visible until their exact
   * explosion moment and hide immediately afterward (scrub-safe & export-safe).
   */
  public syncReplayTargetsAt(absReplayTimeSec: number): void {
    for (const t of this.targets) {
      t.group.visible =
        absReplayTimeSec >= t.spawnRecordTime - 0.05 &&
        absReplayTimeSec < t.destroyRecordTime;
    }
    for (const t of this.archivedTargets) {
      t.group.visible =
        absReplayTimeSec >= t.spawnRecordTime - 0.05 &&
        absReplayTimeSec < t.destroyRecordTime;
    }
  }

  /**
   * Restores exact live visibility of active targets and hides archived/destroyed targets
   * when exiting Instant Replay back to live flight.
   */
  public restoreLiveTargets(): void {
    for (const t of this.targets) {
      t.group.visible = !t.destroyed;
    }
    for (const t of this.archivedTargets) {
      t.group.visible = false;
    }
    this.clearReplayBombs();
    this.setLiveBombsVisible(true);
    this.resetExplosionPool();
  }

  private pruneArchivedTargets(currentRecordTimeSec: number): void {
    if (this.archivedTargets.length === 0) return;
    const cutoff = currentRecordTimeSec - 1805;
    for (let i = this.archivedTargets.length - 1; i >= 0; i--) {
      const t = this.archivedTargets[i];
      if (t.destroyRecordTime < cutoff) {
        this.disposeObject3D(t.group);
        this.root.remove(t.group);
        this.archivedTargets.splice(i, 1);
      }
    }
  }

  private spawnReplacementTarget(recordTimeSec = 0): void {
    const existingPositions = this.targets
      .filter((t) => !t.destroyed)
      .map((t) => t.position);

    let chosenPos: THREE.Vector3 | null = null;
    let chosenVariantHint: TargetVariant | undefined;

    if (this.cachedTargetZones.length > 0) {
      // Prefer zones with the fewest currently living targets so action stays spread across the valley
      const zoneCounts = this.cachedTargetZones.map((zone) => {
        let count = 0;
        for (const ep of existingPositions) {
          if (Math.hypot(ep.x - zone.x, ep.z - zone.z) <= zone.radius) {
            count++;
          }
        }
        return { zone, count };
      });
      const minCount = Math.min(...zoneCounts.map((z) => z.count));
      const leastPopulated = zoneCounts.filter((z) => z.count === minCount).map((z) => z.zone);
      // Shuffle least-populated zones, then try remaining zones as fallback
      const orderedZones = [
        ...leastPopulated.sort(() => Math.random() - 0.5),
        ...zoneCounts
          .filter((z) => z.count > minCount)
          .map((z) => z.zone)
          .sort(() => Math.random() - 0.5),
      ];

      for (const zone of orderedZones) {
        const picked = this.pickPlacementInZone(
          zone,
          this.lastSpawnPoint,
          this.cachedBoxColliders,
          existingPositions
        );
        if (picked) {
          chosenPos = picked.pos;
          chosenVariantHint = picked.variantHint;
          break;
        }
      }
    } else {
      const candidates = this.pickTargetPlacements(
        this.lastSpawnPoint,
        this.cachedBoxColliders,
        Math.max(4, this.desiredActiveTargets + 2),
        this.cachedExcludeObjects
      );

      for (const c of candidates) {
        let tooClose = false;
        for (const ep of existingPositions) {
          if (Math.hypot(c.pos.x - ep.x, c.pos.z - ep.z) < 24) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) {
          chosenPos = c.pos;
          break;
        }
      }

      if (!chosenPos && candidates.length > 0) {
        chosenPos = candidates[0].pos;
      }
    }

    if (!chosenPos) return;

    const variants: TargetVariant[] = ['vehicle', 'depot', 'radar'];
    const variant = chosenVariantHint ?? variants[Math.floor(Math.random() * variants.length)];
    const target = this.createTargetMesh(this.nextTargetId++, variant, chosenPos, recordTimeSec);
    this.targets.push(target);
    this.root.add(target.group);
    this.targetCount = this.targets.filter((t) => !t.destroyed).length;
  }

  private createTargetMesh(
    id: number,
    variant: TargetVariant,
    position: THREE.Vector3,
    spawnRecordTime = 0
  ): KamikazeTarget {
    const group = new THREE.Group();
    group.position.copy(position);

    const modelGroup = new THREE.Group();
    modelGroup.rotation.y = Math.random() * Math.PI * 2;
    group.add(modelGroup);

    const addBox = (
      parent: THREE.Object3D,
      x: number,
      y: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      mat: THREE.Material
    ) => {
      const m = new THREE.Mesh(this.sharedUnitBoxGeo, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    const bodyMat = Math.random() > 0.45 ? this.sharedOliveMat : this.sharedSandCamoMat;
    let centerOffsetY = 1.6;
    let hitRadius = 3.5;
    let markerY = 4.2;
    let rotor: THREE.Object3D | undefined;

    if (variant === 'vehicle') {
      // Variant A: Armored Truck / APC Convoy Unit
      // Lower chassis hull
      addBox(modelGroup, 0, 0.95, 0, 2.55, 0.85, 5.8, this.sharedMetalDark);
      // Front armored cab + windshield slit
      addBox(modelGroup, 0, 1.85, -1.55, 2.35, 1.05, 1.85, bodyMat);
      addBox(modelGroup, 0, 2.02, -2.49, 1.95, 0.42, 0.08, this.sharedTireMat);
      // Rear armored troop/cargo bed
      addBox(modelGroup, 0, 1.92, 0.95, 2.45, 1.25, 3.1, bodyMat);
      // Low turret cupola + cannon barrel on roof
      addBox(modelGroup, 0, 2.75, 0.35, 1.15, 0.48, 1.15, this.sharedMetalTrim);
      addBox(modelGroup, 0, 2.82, -0.95, 0.16, 0.16, 1.95, this.sharedMetalDark);
      // 6 rugged wheels
      for (const wz of [-1.85, 0.35, 1.85]) {
        for (const wx of [-1.34, 1.34]) {
          const wheel = new THREE.Mesh(this.sharedWheelGeo, this.sharedTireMat);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(wx, 0.46, wz);
          wheel.castShadow = true;
          modelGroup.add(wheel);
        }
      }
      centerOffsetY = 1.5;
      hitRadius = 3.6;
      markerY = 4.2;
    } else if (variant === 'depot') {
      // Variant B: Munitions / Supply Depot (sandbag walls, pallets, barrels, camo crates)
      // Base pallet platform
      addBox(modelGroup, 0, 0.16, 0, 4.8, 0.32, 4.4, this.sharedMetalDark);
      // Sandbag defensive perimeter (3 sides)
      addBox(modelGroup, 0, 0.65, -2.25, 5.2, 1.3, 0.55, this.sharedSandbagMat);
      addBox(modelGroup, -2.45, 0.65, 0, 0.55, 1.3, 4.6, this.sharedSandbagMat);
      addBox(modelGroup, 2.45, 0.65, 0, 0.55, 1.3, 4.6, this.sharedSandbagMat);
      // Camo-tarped munitions crates
      addBox(modelGroup, -0.95, 0.98, -0.55, 1.75, 1.35, 1.45, this.sharedOliveMat);
      addBox(modelGroup, 0.9, 0.85, -0.75, 1.5, 1.1, 1.25, this.sharedCrateMat);
      addBox(modelGroup, -0.85, 1.92, -0.55, 1.2, 0.58, 1.05, this.sharedSandCamoMat);
      // Fuel / munitions barrels cluster
      const barrelCoords: Array<[number, number]> = [
        [0.65, 0.85],
        [1.35, 0.95],
        [1.0, 1.52],
        [-0.35, 1.15],
      ];
      for (const [bx, bz] of barrelCoords) {
        const barrel = new THREE.Mesh(this.sharedBarrelGeo, this.sharedBarrelMat);
        barrel.position.set(bx, 0.78, bz);
        barrel.castShadow = true;
        barrel.receiveShadow = true;
        modelGroup.add(barrel);
      }
      centerOffsetY = 1.3;
      hitRadius = 3.7;
      markerY = 3.8;
    } else if (variant === 'vessel') {
      // Variant D: Armored Naval Patrol Gunboat / Missile Boat (open-sea targets)
      // Lower steel hull + pointed bow wedge
      addBox(modelGroup, 0, 0.75, 0, 3.4, 1.5, 11.4, this.sharedMetalDark);
      addBox(modelGroup, 0, 0.82, -6.2, 2.3, 1.35, 1.9, this.sharedMetalDark);
      addBox(modelGroup, 0, 1.55, 0, 3.2, 0.18, 11.0, this.sharedMetalTrim);
      // Forward gun turret & barrel
      addBox(modelGroup, 0, 2.05, -3.5, 1.35, 0.9, 1.45, bodyMat);
      addBox(modelGroup, 0, 2.15, -4.85, 0.18, 0.18, 2.1, this.sharedMetalDark);
      // Superstructure bridge cabin & tinted slit
      addBox(modelGroup, 0, 2.65, 0.55, 2.45, 2.05, 4.4, bodyMat);
      addBox(modelGroup, 0, 3.15, -1.68, 1.95, 0.48, 0.08, this.sharedTireMat);
      // Twin stern missile launcher pods
      addBox(modelGroup, -0.82, 2.2, 3.85, 0.78, 0.95, 2.1, this.sharedMetalTrim);
      addBox(modelGroup, 0.82, 2.2, 3.85, 0.78, 0.95, 2.1, this.sharedMetalTrim);
      // White sea-foam waterline wake trim
      addBox(modelGroup, 0, 0.08, 6.2, 2.8, 0.06, 2.6, this.sharedCrateMat);
      // Rotating naval radar mast
      const rotorGroup = new THREE.Group();
      rotorGroup.position.set(0, 4.15, 0.8);
      addBox(rotorGroup, 0, -0.35, 0, 0.35, 0.75, 0.35, this.sharedMetalDark);
      addBox(rotorGroup, 0, 0.25, 0, 2.5, 0.45, 0.22, this.sharedMetalTrim);
      modelGroup.add(rotorGroup);
      rotor = rotorGroup;

      centerOffsetY = 1.9;
      hitRadius = 4.5;
      markerY = 5.6;
    } else {
      // Variant C: Mobile Radar / Command Vehicle
      // Heavy 6x6 platform + forward cab
      addBox(modelGroup, 0, 0.92, 0, 2.5, 0.78, 5.6, this.sharedMetalDark);
      addBox(modelGroup, 0, 1.8, -1.75, 2.28, 1.05, 1.65, bodyMat);
      addBox(modelGroup, 0, 1.96, -2.59, 1.85, 0.4, 0.08, this.sharedTireMat);
      // Rear armored command/radar shelter
      addBox(modelGroup, 0, 2.15, 0.85, 2.38, 1.75, 3.15, bodyMat);
      // Antenna mast
      addBox(modelGroup, 0.88, 3.65, 1.95, 0.1, 2.1, 0.1, this.sharedMetalTrim);
      // 6 wheels
      for (const wz of [-1.8, 0.35, 1.8]) {
        for (const wx of [-1.32, 1.32]) {
          const wheel = new THREE.Mesh(this.sharedWheelGeo, this.sharedTireMat);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(wx, 0.46, wz);
          wheel.castShadow = true;
          modelGroup.add(wheel);
        }
      }
      // Rotating compact radar dish assembly on shelter roof
      const rotorGroup = new THREE.Group();
      rotorGroup.position.set(0, 3.55, 0.55);
      addBox(rotorGroup, 0, -0.25, 0, 0.42, 0.55, 0.42, this.sharedMetalDark);
      addBox(rotorGroup, 0, 0.35, 0, 2.85, 0.75, 0.18, this.sharedMetalTrim);
      addBox(rotorGroup, 0, 0.35, 0.38, 0.22, 0.22, 0.65, this.sharedMetalDark);
      modelGroup.add(rotorGroup);
      rotor = rotorGroup;

      centerOffsetY = 1.9;
      hitRadius = 3.6;
      markerY = 5.2;
    }

    // Subtle, crisp tactical red target square + tiny diamond pip (clean in EO-IR gimbal, no giant beam/PointLight)
    const markerGroup = new THREE.Group();
    markerGroup.position.y = markerY;
    const squareRing = new THREE.Mesh(this.sharedMarkerRingGeo, this.sharedTacticalMarkerMat);
    squareRing.rotation.x = -Math.PI / 2;
    squareRing.rotation.z = Math.PI / 4;
    const pip = new THREE.Mesh(this.sharedMarkerPipGeo, this.sharedTacticalMarkerMat);
    pip.position.y = 0.25;
    markerGroup.add(squareRing, pip);
    group.add(markerGroup);

    return {
      id,
      variant,
      group,
      position: position.clone(),
      centerOffsetY,
      hitRadius,
      destroyed: false,
      spawnRecordTime,
      destroyRecordTime: Infinity,
      markerRing: markerGroup,
      rotor,
      phase: Math.random() * Math.PI * 2,
    };
  }

  private spawnExplosion(worldPos: THREE.Vector3, scale = 1.0): void {
    // Pick an idle pooled slot, or recycle the oldest active slot (zero allocations, zero shader recompile!)
    let slot = this.explosionPool.find((e) => !e.active);
    if (!slot) {
      slot = this.explosionPool.reduce((oldest, cur) =>
        cur.age > oldest.age ? cur : oldest
      );
    }

    const s = Math.max(0.4, Math.min(3.6, scale));
    slot.active = true;
    slot.age = 0;
    slot.scale = s;
    slot.duration = s >= 2.5 ? 3.1 : 1.55 + (s - 1.0) * 0.35;
    slot.group.position.copy(worldPos);
    slot.group.visible = true;

    for (let i = 0; i < EXPLOSION_PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      slot.positions[i3] = (Math.random() - 0.5) * 0.9 * s;
      slot.positions[i3 + 1] = (Math.random() - 0.5) * 0.9 * s;
      slot.positions[i3 + 2] = (Math.random() - 0.5) * 0.9 * s;

      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = (7 + Math.random() * 27) * Math.pow(s, 0.78);

      slot.velocities[i3] = Math.sin(phi) * Math.cos(theta) * speed;
      slot.velocities[i3 + 1] = (Math.abs(Math.cos(phi)) * speed * 1.05 + 2.8 * s);
      slot.velocities[i3 + 2] = Math.sin(phi) * Math.sin(theta) * speed;
    }

    const posAttr = slot.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;

    slot.pointsMat.size = 2.45 * Math.pow(s, 0.55);
    slot.pointsMat.opacity = 1.0;
    slot.flashMesh.scale.setScalar(s);
    slot.flashMat.opacity = 0.95;
    slot.shockRingMesh.scale.setScalar(1.2 * s);
    slot.shockRingMat.opacity = s >= 1.2 ? 0.85 : 0.45;
    slot.shockDomeMesh.visible = s >= 1.0;
    slot.shockDomeMesh.scale.setScalar(0.8 * s);
    slot.shockDomeMat.opacity = s >= 2.0 ? 0.42 : s >= 1.2 ? 0.24 : 0.0;
    slot.light.distance = 115 * s;
    slot.light.intensity = 210 * s;
  }

  /**
   * Animates beacons, radar rotors, and active pooled explosion particles.
   */
  public updateVisuals(dt: number, isReplay = false, currentRecordTimeSec = 0): void {
    this.elapsedTime += dt;

    // Endless SİHA target respawn queue & archive pruning (frozen during Replay/Export)
    if (!isReplay && this.active && this.isSihaMode) {
      for (let i = this.pendingRespawns.length - 1; i >= 0; i--) {
        this.pendingRespawns[i] -= dt;
        if (this.pendingRespawns[i] <= 0) {
          this.pendingRespawns.splice(i, 1);
          this.spawnReplacementTarget(currentRecordTimeSec);
        }
      }

      // Auto-resupply ammo if completely empty and no bombs in flight
      if (this.ammoRemaining <= 0 && this.bombs.length === 0) {
        this.resupplyTimer += dt;
        if (this.resupplyTimer >= 2.2) {
          this.resupplyTimer = 0;
          this.ammoRemaining = Math.min(this.ammoMax, 6);
        }
      } else {
        this.resupplyTimer = 0;
      }

      this.pruneArchivedTargets(currentRecordTimeSec);
    }

    const markerPulse = 0.92 + 0.08 * Math.sin(this.elapsedTime * 5.2);
    this.sharedTacticalMarkerMat.opacity = 0.62 + 0.3 * Math.sin(this.elapsedTime * 5.2);

    // Animate tactical markers and spinning radar dishes on all currently visible targets (live + replay)
    for (const t of this.targets) {
      if (!t.group.visible) continue;
      t.markerRing.scale.setScalar(markerPulse);
      t.markerRing.rotation.y += dt * 0.9;
      if (t.rotor) {
        t.rotor.rotation.y += dt * 1.6;
      }
    }
    for (const t of this.archivedTargets) {
      if (!t.group.visible) continue;
      t.markerRing.scale.setScalar(markerPulse);
      t.markerRing.rotation.y += dt * 0.9;
      if (t.rotor) {
        t.rotor.rotation.y += dt * 1.6;
      }
    }

    if (isReplay && this.replayBombs.length > 0) {
      this.updateReplayBombs(dt);
    }

    const drag = Math.exp(-2.4 * dt);
    for (const ex of this.explosionPool) {
      if (!ex.active) continue;
      ex.age += dt;
      const u = Math.min(1, ex.age / ex.duration);

      const posAttr = ex.points.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let p = 0; p < ex.velocities.length; p += 3) {
        ex.velocities[p] *= drag;
        ex.velocities[p + 1] = ex.velocities[p + 1] * drag - 10.5 * dt;
        ex.velocities[p + 2] *= drag;

        ex.positions[p] += ex.velocities[p] * dt;
        ex.positions[p + 1] += ex.velocities[p + 1] * dt;
        ex.positions[p + 2] += ex.velocities[p + 2] * dt;
      }
      posAttr.needsUpdate = true;

      ex.pointsMat.opacity = Math.max(0, 1 - u * u);

      const s = ex.scale;
      const flashDur = s >= 2.5 ? 1.15 : 0.52;
      const flashU = Math.min(1, ex.age / flashDur);
      ex.flashMesh.scale.setScalar((1 + flashU * 8.5) * s);
      ex.flashMat.opacity = Math.max(0, (1 - flashU) * 0.95);

      const ringDur = s >= 2.5 ? 1.55 : 0.75;
      const ringU = Math.min(1, ex.age / ringDur);
      const ringEase = 1 - Math.pow(1 - ringU, 2.2);
      ex.shockRingMesh.scale.setScalar((1.2 + ringEase * 16.5) * s);
      ex.shockRingMat.opacity = Math.max(0, (1 - ringU) * (s >= 1.2 ? 0.85 : 0.45));

      if (ex.shockDomeMesh.visible) {
        const domeDur = s >= 2.5 ? 1.35 : 0.65;
        const domeU = Math.min(1, ex.age / domeDur);
        const domeEase = 1 - Math.pow(1 - domeU, 2.0);
        ex.shockDomeMesh.scale.setScalar((0.8 + domeEase * 11.5) * s);
        const baseDomeOp = s >= 2.0 ? 0.42 : s >= 1.2 ? 0.24 : 0.0;
        ex.shockDomeMat.opacity = Math.max(0, (1 - domeU) * baseDomeOp);
      }

      const lightDur = s >= 2.5 ? 1.65 : 0.9;
      ex.light.intensity = Math.max(0, (1 - Math.min(1, ex.age / lightDur)) * 210 * s);

      if (ex.age >= ex.duration) {
        ex.active = false;
        ex.group.visible = false;
        ex.light.intensity = 0;
        ex.shockRingMat.opacity = 0;
        ex.shockDomeMat.opacity = 0;
      }
    }
  }

  /**
   * Checks if the drone collided with any living Kamikaze target (anti-tunneling segment test).
   * Returns impact details if a target was hit this step.
   */
  public checkHit(
    dronePos: THREE.Vector3,
    speedKmh: number,
    flightTimeSec: number,
    recordTimeSec = 0
  ): {
    hit: boolean;
    impactSpeedKmh: number;
    destroyTimeSec: number;
    hitPos: THREE.Vector3;
    targetsRemaining: number;
    allDestroyed: boolean;
  } | null {
    if (!this.active) return null;

    if (!this.hasPrevDronePos) {
      this.prevDronePos.copy(dronePos);
      this.hasPrevDronePos = true;
    }

    let hitTarget: KamikazeTarget | null = null;
    for (const t of this.targets) {
      if (t.destroyed) continue;
      const cx = t.position.x;
      const cy = t.position.y + t.centerOffsetY;
      const cz = t.position.z;
      const effectiveRadius = t.hitRadius * (this.mobileAssistEnabled ? 1.28 : 1.0);
      const rSq = effectiveRadius * effectiveRadius;

      const distSq = segmentToSphereSq(
        this.prevDronePos.x,
        this.prevDronePos.y,
        this.prevDronePos.z,
        dronePos.x,
        dronePos.y,
        dronePos.z,
        cx,
        cy,
        cz
      );

      if (distSq <= rSq) {
        hitTarget = t;
        break;
      }
    }

    this.prevDronePos.copy(dronePos);

    if (!hitTarget) return null;

    // Destroy the target!
    hitTarget.destroyed = true;
    hitTarget.destroyRecordTime = recordTimeSec;
    hitTarget.group.visible = false;
    this.destroyedCount += 1;
    this.lastImpactSpeedKmh = Math.max(0, speedKmh);
    this.lastDestroyTimeSec = Math.max(0, flightTimeSec);

    this.lastExplosionPos.set(
      hitTarget.position.x,
      hitTarget.position.y + hitTarget.centerOffsetY,
      hitTarget.position.z
    );
    this.spawnExplosion(this.lastExplosionPos);

    const targetsRemaining = this.targets.filter((t) => !t.destroyed).length;
    return {
      hit: true,
      impactSpeedKmh: this.lastImpactSpeedKmh,
      destroyTimeSec: this.lastDestroyTimeSec,
      hitPos: this.lastExplosionPos.clone(),
      targetsRemaining,
      allDestroyed: this.targetCount > 0 && targetsRemaining === 0,
    };
  }

  private createBombMesh(): THREE.Group {
    const bombGroup = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.13, 0.68, 8),
      this.sharedMetalDark
    );
    bombGroup.add(body);

    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.11, 0.24, 8),
      this.sharedStripeMat
    );
    nose.position.y = -0.46;
    nose.rotation.x = Math.PI;
    bombGroup.add(nose);

    const finMat = this.sharedMetalTrim;
    const finA = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.22, 0.03), finMat);
    finA.position.y = 0.26;
    bombGroup.add(finA);
    const finB = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.22, 0.36), finMat);
    finB.position.y = 0.26;
    bombGroup.add(finB);

    const tracerMat = new THREE.MeshBasicMaterial({ color: 0xff6a1a });
    const tracer = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), tracerMat);
    tracer.position.y = 0.4;
    bombGroup.add(tracer);
    return bombGroup;
  }

  private updateReplayBombs(dt: number): void {
    const gravity = 16.2;
    const drag = Math.exp(-0.18 * dt);
    const excludeSet = new Set<THREE.Object3D>(this.cachedExcludeObjects);
    excludeSet.add(this.root);
    let raycastTargets: THREE.Object3D[] | null = null;

    for (let i = this.replayBombs.length - 1; i >= 0; i--) {
      const b = this.replayBombs[i];
      b.age += dt;
      b.prevPosition.copy(b.position);

      b.velocity.y -= gravity * dt;
      b.velocity.x *= drag;
      b.velocity.z *= drag;
      b.position.addScaledVector(b.velocity, dt);
      b.mesh.position.copy(b.position);

      if (b.velocity.lengthSq() > 0.25) {
        this.tmpBombDir.copy(b.velocity).normalize();
        this.tmpBombQuat.setFromUnitVectors(this.tmpDownAxis, this.tmpBombDir);
        b.mesh.quaternion.copy(this.tmpBombQuat);
      }

      let hit = false;

      // Check visible targets (both live and archived targets visible at current replay timestamp)
      for (const t of this.targets) {
        if (!t.group.visible) continue;
        const r = t.hitRadius + 1.8;
        const dSq = segmentToSphereSq(
          b.prevPosition.x,
          b.prevPosition.y,
          b.prevPosition.z,
          b.position.x,
          b.position.y,
          b.position.z,
          t.position.x,
          t.position.y + t.centerOffsetY,
          t.position.z
        );
        if (dSq <= r * r) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        for (const t of this.archivedTargets) {
          if (!t.group.visible) continue;
          const r = t.hitRadius + 1.8;
          const dSq = segmentToSphereSq(
            b.prevPosition.x,
            b.prevPosition.y,
            b.prevPosition.z,
            b.position.x,
            b.position.y,
            b.position.z,
            t.position.x,
            t.position.y + t.centerOffsetY,
            t.position.z
          );
          if (dSq <= r * r) {
            hit = true;
            break;
          }
        }
      }

      // Check Rapier physics raycast (captures mountain/island trimesh colliders & boxes!)
      if (!hit && this.physics) {
        this.tmpBombStep.subVectors(b.position, b.prevPosition);
        const stepLen = this.tmpBombStep.length();
        if (stepLen > 0.01) {
          this.tmpBombStep.divideScalar(stepLen);
          const toi = this.physics.castRay(b.prevPosition, this.tmpBombStep, stepLen);
          if (toi !== null) {
            hit = true;
          }
        }
      }

      // Check boxColliders (rooftops/structures)
      if (!hit && this.cachedBoxColliders.length > 0) {
        for (const box of this.cachedBoxColliders) {
          if (
            Math.abs(b.position.x - box.x) <= box.hx + 0.3 &&
            Math.abs(b.position.z - box.z) <= box.hz + 0.3 &&
            b.position.y <= box.y + box.hy + 0.25 &&
            b.prevPosition.y >= box.y - box.hy - 0.5
          ) {
            hit = true;
            break;
          }
        }
      } else if (!hit && this.cachedBoxColliders.length === 0) {
        if (!raycastTargets) {
          raycastTargets = [];
          for (const child of this.scene.children) {
            if (excludeSet.has(child)) continue;
            if (child instanceof THREE.Light || child instanceof THREE.Camera) continue;
            raycastTargets.push(child);
          }
        }
        this.tmpBombStep.subVectors(b.position, b.prevPosition);
        const stepLen = this.tmpBombStep.length();
        if (stepLen > 0.01 && raycastTargets.length > 0) {
          this.raycaster.set(b.prevPosition, this.tmpBombStep.divideScalar(stepLen));
          this.raycaster.near = 0;
          this.raycaster.far = stepLen + 0.35;
          const hits = this.raycaster.intersectObjects(raycastTargets, true);
          if (hits.length > 0) {
            hit = true;
          }
        }
      }

      if (hit || b.position.y <= 0.15 || b.age > 12) {
        this.disposeObject3D(b.mesh);
        this.root.remove(b.mesh);
        this.replayBombs.splice(i, 1);
      }
    }
  }

  public dropBomb(
    dronePos: THREE.Vector3,
    droneLinvel: THREE.Vector3
  ): { x: number; y: number; z: number; vx: number; vy: number; vz: number } | null {
    if (!this.active || !this.isSihaMode) return null;
    if (this.ammoRemaining <= 0 || this.bombCooldown > 0) return null;

    this.ammoRemaining -= 1;
    this.bombCooldown = 0.55;

    const bombGroup = this.createBombMesh();

    const startPos = new THREE.Vector3(dronePos.x, dronePos.y - 0.32, dronePos.z);
    bombGroup.position.copy(startPos);
    this.root.add(bombGroup);

    const initVel = new THREE.Vector3(
      droneLinvel.x * 0.85,
      Math.min(0, droneLinvel.y) - 2.2,
      droneLinvel.z * 0.85
    );

    this.bombs.push({
      mesh: bombGroup,
      position: startPos.clone(),
      prevPosition: startPos.clone(),
      velocity: initVel,
      age: 0,
    });

    return {
      x: startPos.x,
      y: startPos.y,
      z: startPos.z,
      vx: initVel.x,
      vy: initVel.y,
      vz: initVel.z,
    };
  }

  public updateBombs(
    dt: number,
    flightTimeSec: number,
    recordTimeSec = 0
  ): BombImpactResult[] {
    if (this.bombCooldown > 0) {
      this.bombCooldown = Math.max(0, this.bombCooldown - dt);
    }
    if (!this.active || !this.isSihaMode || this.bombs.length === 0) {
      return [];
    }

    const impacts: BombImpactResult[] = [];
    const gravity = 16.2;

    const excludeSet = new Set<THREE.Object3D>(this.cachedExcludeObjects);
    excludeSet.add(this.root);
    let raycastTargets: THREE.Object3D[] | null = null;

    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const b = this.bombs[i];
      b.age += dt;
      b.prevPosition.copy(b.position);

      b.velocity.y -= gravity * dt;
      // Subtle aerodynamic drag
      const drag = Math.exp(-0.18 * dt);
      b.velocity.x *= drag;
      b.velocity.z *= drag;

      b.position.addScaledVector(b.velocity, dt);
      b.mesh.position.copy(b.position);

      // Point bomb nose along velocity vector (reusing class vectors/quaternions to avoid per-frame GC)
      if (b.velocity.lengthSq() > 0.25) {
        this.tmpBombDir.copy(b.velocity).normalize();
        this.tmpBombQuat.setFromUnitVectors(this.tmpDownAxis, this.tmpBombDir);
        b.mesh.quaternion.copy(this.tmpBombQuat);
      }

      let impactPos: THREE.Vector3 | null = null;

      // 1. Direct/near check against living targets
      for (const t of this.targets) {
        if (t.destroyed) continue;
        const r = t.hitRadius + 1.8;
        const dSq = segmentToSphereSq(
          b.prevPosition.x,
          b.prevPosition.y,
          b.prevPosition.z,
          b.position.x,
          b.position.y,
          b.position.z,
          t.position.x,
          t.position.y + t.centerOffsetY,
          t.position.z
        );
        if (dSq <= r * r) {
          impactPos = b.position.clone();
          break;
        }
      }

      // 2. Check Rapier physics raycast (captures terrain/island trimeshes accurately!)
      if (!impactPos && this.physics) {
        this.tmpBombStep.subVectors(b.position, b.prevPosition);
        const stepLen = this.tmpBombStep.length();
        if (stepLen > 0.01) {
          this.tmpBombStep.divideScalar(stepLen);
          const toi = this.physics.castRay(b.prevPosition, this.tmpBombStep, stepLen);
          if (toi !== null) {
            impactPos = new THREE.Vector3()
              .copy(b.prevPosition)
              .addScaledVector(this.tmpBombStep, toi);
          }
        }
      }

      // 3. Check boxColliders (rooftops/buildings)
      if (!impactPos && this.cachedBoxColliders.length > 0) {
        for (const box of this.cachedBoxColliders) {
          if (
            Math.abs(b.position.x - box.x) <= box.hx + 0.3 &&
            Math.abs(b.position.z - box.z) <= box.hz + 0.3 &&
            b.position.y <= box.y + box.hy + 0.25 &&
            b.prevPosition.y >= box.y - box.hy - 0.5
          ) {
            impactPos = new THREE.Vector3(
              b.position.x,
              Math.min(b.prevPosition.y, box.y + box.hy + 0.2),
              b.position.z
            );
            break;
          }
        }
      } else if (!impactPos && this.cachedBoxColliders.length === 0) {
        // Custom map raycast along bomb step
        if (!raycastTargets) {
          raycastTargets = [];
          for (const child of this.scene.children) {
            if (excludeSet.has(child)) continue;
            if (child instanceof THREE.Light || child instanceof THREE.Camera) continue;
            raycastTargets.push(child);
          }
        }
        this.tmpBombStep.subVectors(b.position, b.prevPosition);
        const stepLen = this.tmpBombStep.length();
        if (stepLen > 0.01 && raycastTargets.length > 0) {
          this.raycaster.set(b.prevPosition, this.tmpBombStep.divideScalar(stepLen));
          this.raycaster.near = 0;
          this.raycaster.far = stepLen + 0.35;
          const hits = this.raycaster.intersectObjects(raycastTargets, true);
          if (hits.length > 0) {
            impactPos = hits[0].point.clone();
          }
        }
      }

      // 3. Ground floor fallback / timeout
      if (!impactPos && (b.position.y <= 0.15 || b.age > 12)) {
        impactPos = new THREE.Vector3(b.position.x, Math.max(0.15, b.position.y), b.position.z);
      }

      if (impactPos) {
        const res = this.detonateAt(impactPos, 12.5, flightTimeSec, recordTimeSec);
        impacts.push(res);

        this.disposeObject3D(b.mesh);
        this.root.remove(b.mesh);
        this.bombs.splice(i, 1);
      }
    }

    return impacts;
  }

  public detonateAt(
    worldPos: THREE.Vector3,
    blastRadius: number,
    flightTimeSec: number,
    recordTimeSec = 0
  ): BombImpactResult {
    this.lastExplosionPos.copy(worldPos);
    const visualScale =
      blastRadius >= 35 ? 3.2 : blastRadius >= 15 ? 1.25 : blastRadius >= 10 ? 1.0 : 0.45;
    this.spawnExplosion(worldPos, visualScale);

    let destroyedNow = 0;
    const rSq = blastRadius * blastRadius;
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      if (t.destroyed) continue;
      const dx = t.position.x - worldPos.x;
      const dy = t.position.y + t.centerOffsetY - worldPos.y;
      const dz = t.position.z - worldPos.z;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        t.destroyed = true;
        t.destroyRecordTime = recordTimeSec;
        t.group.visible = false;
        this.destroyedCount += 1;
        destroyedNow += 1;
        this.lastDestroyTimeSec = Math.max(0, flightTimeSec);

        if (this.isSihaMode) {
          // Archive destroyed target for the 20s replay window (pruned automatically after 22s)
          this.targets.splice(i, 1);
          this.archivedTargets.push(t);
          this.pendingRespawns.push(1.5 + Math.random() * 0.5);
          this.ammoRemaining = Math.min(this.ammoMax, this.ammoRemaining + 2);
        }
      }
    }

    const livingCount = this.targets.filter((t) => !t.destroyed).length;
    if (this.isSihaMode) {
      this.targetCount = livingCount;
      return {
        hitPos: worldPos.clone(),
        destroyedNow,
        targetsRemaining: livingCount,
        allDestroyed: false,
      };
    }

    const targetsRemaining = Math.max(0, this.targetCount - this.destroyedCount);
    return {
      hitPos: worldPos.clone(),
      destroyedNow,
      targetsRemaining,
      allDestroyed: this.targetCount > 0 && targetsRemaining === 0,
    };
  }

  public getSihaTelemetry(
    dronePos: THREE.Vector3,
    droneQuat: THREE.Quaternion,
    gimbalActive: boolean
  ): SihaTelemetry {
    if (!this.active || !this.isSihaMode) {
      return {
        active: false,
        gimbalActive: false,
        ammoRemaining: 0,
        ammoMax: this.ammoMax,
        activeBombs: 0,
        targetsRemaining: 0,
        targetsTotal: 0,
        destroyedCount: 0,
        distanceM: 0,
        bearingDeg: 0,
        lastDestroyTimeSec: 0,
      };
    }

    const base = this.getTelemetry(dronePos, droneQuat);
    const activeTargets = this.targets.filter((t) => !t.destroyed).length;

    let compassBearingDeg = base.bearingDeg;
    let nearest: KamikazeTarget | null = null;
    let nearestDistSq = Infinity;
    for (const t of this.targets) {
      if (t.destroyed) continue;
      const dx = t.position.x - dronePos.x;
      const dy = t.position.y + t.centerOffsetY - dronePos.y;
      const dz = t.position.z - dronePos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearest = t;
      }
    }
    if (nearest) {
      this.tmpEuler.setFromQuaternion(droneQuat, 'YXZ');
      const acHeadingDeg = ((-THREE.MathUtils.radToDeg(this.tmpEuler.y)) % 360 + 360) % 360;
      const dx = nearest.position.x - dronePos.x;
      const dz = nearest.position.z - dronePos.z;
      const tgtHeadingDeg = ((THREE.MathUtils.radToDeg(Math.atan2(dx, -dz))) % 360 + 360) % 360;
      compassBearingDeg = Math.round((((tgtHeadingDeg - acHeadingDeg + 540) % 360) - 180) * 100) / 100;
    }

    return {
      active: true,
      gimbalActive,
      ammoRemaining: this.ammoRemaining,
      ammoMax: this.ammoMax,
      activeBombs: this.bombs.length,
      targetsRemaining: activeTargets,
      targetsTotal: this.desiredActiveTargets,
      destroyedCount: this.destroyedCount,
      distanceM: base.distanceM,
      bearingDeg: compassBearingDeg,
      lastDestroyTimeSec: this.lastDestroyTimeSec,
    };
  }

  public getNearestTargetWorldPosition(
    originPos: THREE.Vector3,
    outPos: THREE.Vector3,
    useVisibility = false
  ): boolean {
    let nearest: KamikazeTarget | null = null;
    let nearestDistSq = Infinity;

    for (const t of this.targets) {
      if (useVisibility ? !t.group.visible : t.destroyed) continue;
      const dx = t.position.x - originPos.x;
      const dy = t.position.y + t.centerOffsetY - originPos.y;
      const dz = t.position.z - originPos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearest = t;
      }
    }

    if (useVisibility) {
      for (const t of this.archivedTargets) {
        if (!t.group.visible) continue;
        const dx = t.position.x - originPos.x;
        const dy = t.position.y + t.centerOffsetY - originPos.y;
        const dz = t.position.z - originPos.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < nearestDistSq) {
          nearestDistSq = dSq;
          nearest = t;
        }
      }
    }

    if (!nearest) return false;
    outPos.set(
      nearest.position.x,
      nearest.position.y + nearest.centerOffsetY,
      nearest.position.z
    );
    return true;
  }

  public getTelemetry(
    dronePos: THREE.Vector3,
    droneQuat: THREE.Quaternion
  ): KamikazeTelemetry {
    if (!this.active) {
      return {
        active: false,
        targetCount: 0,
        destroyedCount: 0,
        dronesRemaining: 0,
        dronesTotal: 0,
        respawning: false,
        distanceM: 0,
        bearingDeg: 0,
        elevationDeg: 0,
        inFront: true,
        impactSpeedKmh: 0,
        destroyTimeSec: 0,
      };
    }

    // Find nearest living target
    let nearest: KamikazeTarget | null = null;
    let nearestDistSq = Infinity;
    for (const t of this.targets) {
      if (t.destroyed) continue;
      const dx = t.position.x - dronePos.x;
      const dy = t.position.y + t.centerOffsetY - dronePos.y;
      const dz = t.position.z - dronePos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearest = t;
      }
    }

    if (!nearest) {
      return {
        active: true,
        targetCount: this.targetCount,
        destroyedCount: this.destroyedCount,
        dronesRemaining: 0,
        dronesTotal: 0,
        respawning: false,
        distanceM: 0,
        bearingDeg: 0,
        elevationDeg: 0,
        inFront: true,
        impactSpeedKmh: this.lastImpactSpeedKmh,
        destroyTimeSec: this.lastDestroyTimeSec,
      };
    }

    this.tmpToTarget.set(
      nearest.position.x - dronePos.x,
      nearest.position.y + nearest.centerOffsetY - dronePos.y,
      nearest.position.z - dronePos.z
    );
    const distanceM = this.tmpToTarget.length();

    // Transform target vector into drone local space (-Z is forward, +X is right, +Y is up)
    this.tmpInvQuat.copy(droneQuat).invert();
    this.tmpLocalTarget.copy(this.tmpToTarget).applyQuaternion(this.tmpInvQuat);

    const forwardDist = -this.tmpLocalTarget.z;
    const rightDist = this.tmpLocalTarget.x;
    const upDist = this.tmpLocalTarget.y;

    const bearingDeg = THREE.MathUtils.radToDeg(Math.atan2(rightDist, forwardDist));
    const horizDist = Math.hypot(rightDist, forwardDist);
    const elevationDeg = THREE.MathUtils.radToDeg(Math.atan2(upDist, Math.max(0.001, horizDist)));
    const inFront = forwardDist > 0;

    return {
      active: true,
      targetCount: this.targetCount,
      destroyedCount: this.destroyedCount,
      dronesRemaining: 0,
      dronesTotal: 0,
      respawning: false,
      distanceM: Math.round(distanceM),
      bearingDeg: Math.round(bearingDeg * 100) / 100,
      elevationDeg: Math.round(elevationDeg * 100) / 100,
      inFront,
      impactSpeedKmh: this.lastImpactSpeedKmh,
      destroyTimeSec: this.lastDestroyTimeSec,
    };
  }

  /**
   * Computes and positions the SİHA CCIP (Constantly Computed Impact Point) ground reticle
   * using the exact same initial velocity, drag, and gravity as dropBomb().
   */
  public updateCcipMarker(
    dronePos: THREE.Vector3,
    droneLinvel: THREE.Vector3,
    show: boolean,
    ignoreAmmo = false
  ): void {
    if (!show || !this.active || !this.isSihaMode || (!ignoreAmmo && this.ammoRemaining <= 0)) {
      this.ccipGroup.visible = false;
      return;
    }

    const gravity = 16.2;
    const stepDt = 0.12;
    const maxSteps = 48; // up to ~5.7s fall time

    this.ccipSimPos.set(dronePos.x, dronePos.y - 0.32, dronePos.z);
    this.ccipSimVel.set(
      droneLinvel.x * 0.85,
      Math.min(0, droneLinvel.y) - 2.2,
      droneLinvel.z * 0.85
    );

    const excludeSet = new Set<THREE.Object3D>(this.cachedExcludeObjects);
    excludeSet.add(this.root);
    let raycastTargets: THREE.Object3D[] | null = null;

    let impactY = 0;
    let found = false;

    for (let s = 0; s < maxSteps; s++) {
      this.ccipSimPrev.copy(this.ccipSimPos);

      this.ccipSimVel.y -= gravity * stepDt;
      const drag = Math.exp(-0.18 * stepDt);
      this.ccipSimVel.x *= drag;
      this.ccipSimVel.z *= drag;
      this.ccipSimPos.addScaledVector(this.ccipSimVel, stepDt);

      if (this.physics) {
        this.ccipStepDir.subVectors(this.ccipSimPos, this.ccipSimPrev);
        const stepLen = this.ccipStepDir.length();
        if (stepLen > 0.01) {
          this.ccipStepDir.divideScalar(stepLen);
          const toi = this.physics.castRay(this.ccipSimPrev, this.ccipStepDir, stepLen);
          if (toi !== null) {
            this.ccipSimPos.copy(this.ccipSimPrev).addScaledVector(this.ccipStepDir, toi);
            impactY = this.ccipSimPos.y;
            found = true;
            break;
          }
        }
      }

      if (this.cachedBoxColliders.length > 0) {
        for (const box of this.cachedBoxColliders) {
          if (
            Math.abs(this.ccipSimPos.x - box.x) <= box.hx &&
            Math.abs(this.ccipSimPos.z - box.z) <= box.hz &&
            this.ccipSimPos.y <= box.y + box.hy &&
            this.ccipSimPrev.y >= box.y - box.hy
          ) {
            const topY = box.y + box.hy;
            const denom = this.ccipSimPrev.y - this.ccipSimPos.y;
            const frac =
              denom > 1e-4
                ? Math.max(0, Math.min(1, (this.ccipSimPrev.y - topY) / denom))
                : 1;
            this.ccipSimPos.lerpVectors(this.ccipSimPrev, this.ccipSimPos, frac);
            impactY = topY;
            found = true;
            break;
          }
        }
        if (found) break;
      } else if (!this.physics) {
        if (!raycastTargets) {
          raycastTargets = [];
          for (const child of this.scene.children) {
            if (excludeSet.has(child)) continue;
            if (child instanceof THREE.Light || child instanceof THREE.Camera) continue;
            raycastTargets.push(child);
          }
        }
        this.ccipStepDir.subVectors(this.ccipSimPos, this.ccipSimPrev);
        const stepLen = this.ccipStepDir.length();
        if (stepLen > 0.01 && raycastTargets.length > 0) {
          this.raycaster.set(this.ccipSimPrev, this.ccipStepDir.divideScalar(stepLen));
          this.raycaster.near = 0;
          this.raycaster.far = stepLen;
          const hits = this.raycaster.intersectObjects(raycastTargets, true);
          if (hits.length > 0) {
            this.ccipSimPos.copy(hits[0].point);
            impactY = hits[0].point.y;
            found = true;
            break;
          }
        }
      }

      if (this.ccipSimPos.y <= 0) {
        const denom = this.ccipSimPrev.y - this.ccipSimPos.y;
        const frac = denom > 1e-4 ? Math.max(0, Math.min(1, this.ccipSimPrev.y / denom)) : 1;
        this.ccipSimPos.lerpVectors(this.ccipSimPrev, this.ccipSimPos, frac);
        impactY = 0;
        found = true;
        break;
      }
    }

    if (!found) {
      impactY = Math.max(0, this.ccipSimPos.y);
    }

    this.ccipGroup.visible = true;
    this.ccipGroup.position.set(this.ccipSimPos.x, impactY + 0.18, this.ccipSimPos.z);

    // Subtle pulse & color shift to orange when within splash radius of any currently visible target
    let inRange = false;
    const splashSq = 12.5 * 12.5;
    for (const t of this.targets) {
      if (!t.group.visible) continue;
      const dx = t.position.x - this.ccipSimPos.x;
      const dy = t.position.y + t.centerOffsetY - impactY;
      const dz = t.position.z - this.ccipSimPos.z;
      if (dx * dx + dy * dy + dz * dz <= splashSq) {
        inRange = true;
        break;
      }
    }
    if (!inRange) {
      for (const t of this.archivedTargets) {
        if (!t.group.visible) continue;
        const dx = t.position.x - this.ccipSimPos.x;
        const dy = t.position.y + t.centerOffsetY - impactY;
        const dz = t.position.z - this.ccipSimPos.z;
        if (dx * dx + dy * dy + dz * dz <= splashSq) {
          inRange = true;
          break;
        }
      }
    }

    const pulse = 0.94 + 0.06 * Math.sin(this.elapsedTime * 7.0);
    this.ccipGroup.scale.setScalar(pulse);

    const ringColor = inRange ? 0xff7a1a : 0x34d399;
    const dotColor = inRange ? 0xffc078 : 0xa7f3d0;
    this.ccipOuterMat.color.setHex(ringColor);
    this.ccipInnerMat.color.setHex(ringColor);
    this.ccipDotMat.color.setHex(dotColor);
    this.ccipOuterMat.opacity = inRange ? 0.92 : 0.72;
    this.ccipInnerMat.opacity = inRange ? 0.22 : 0.14;
  }

  public dispose(): void {
    this.clearTargetsAndExplosions();
    for (const ex of this.explosionPool) {
      ex.points.geometry.dispose();
      ex.pointsMat.dispose();
      ex.flashMat.dispose();
      ex.shockRingMat.dispose();
      ex.shockDomeMat.dispose();
      this.root.remove(ex.group);
    }
    this.explosionPool = [];
    this.sharedFlashSphereGeo.dispose();
    this.sharedShockRingGeo.dispose();
    this.sharedShockDomeGeo.dispose();
    this.disposeObject3D(this.ccipGroup);
    this.root.remove(this.ccipGroup);
    this.scene.remove(this.root);
    this.particleTexture?.dispose();
    this.particleTexture = null;
    this.sharedMetalDark.dispose();
    this.sharedMetalTrim.dispose();
    this.sharedStripeMat.dispose();
    this.sharedOliveMat.dispose();
    this.sharedSandCamoMat.dispose();
    this.sharedTireMat.dispose();
    this.sharedSandbagMat.dispose();
    this.sharedBarrelMat.dispose();
    this.sharedCrateMat.dispose();
    this.sharedTacticalMarkerMat.dispose();
    this.sharedUnitBoxGeo.dispose();
    this.sharedWheelGeo.dispose();
    this.sharedBarrelGeo.dispose();
    this.sharedMarkerRingGeo.dispose();
    this.sharedMarkerPipGeo.dispose();
  }
}
