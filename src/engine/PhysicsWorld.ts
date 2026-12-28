import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { CityColliderBox, TrimeshColliderData } from './types';

export interface DronePose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  linvel: THREE.Vector3;
  angvel: THREE.Vector3;
}

export type CollisionCallback = (impactSpeed: number, angleFactor: number) => void;

export const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;
const DRONE_MASS = 0.65;
const DRONE_RADIUS = 0.24;
const GRAVITY_Y = -16.2;

let rapierInitPromise: Promise<void> | null = null;

async function ensureRapierInit(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  await rapierInitPromise;
}

export class PhysicsWorld {
  private world: RAPIER.World | null = null;
  private eventQueue: RAPIER.EventQueue | null = null;
  private droneBody: RAPIER.RigidBody | null = null;
  private droneCollider: RAPIER.Collider | null = null;
  private mapColliders: RAPIER.Collider[] = [];

  private accumulator = 0;
  private collisionCooldown = 0;
  private onCollision: CollisionCallback | null = null;

  // Reusable vectors to avoid per-step allocations
  private prevVel = new THREE.Vector3();
  private currVel = new THREE.Vector3();
  private deltaVel = new THREE.Vector3();
  private normalVec = new THREE.Vector3();
  private prevDir = new THREE.Vector3();

  private pose: DronePose = {
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    linvel: new THREE.Vector3(),
    angvel: new THREE.Vector3(),
  };

  public async init(spawnPoint: { x: number; y: number; z: number }): Promise<void> {
    await ensureRapierInit();

    this.dispose();

    const world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });
    world.timestep = FIXED_DT;
    this.world = world;
    this.eventQueue = new RAPIER.EventQueue(true);

    // 1. Ground plane collider at y = 0 (thick static slab covering outer skirts so jets/bombs never tunnel)
    const groundDesc = RAPIER.ColliderDesc.cuboid(8000, 1.0, 8000)
      .setTranslation(0, -1.0, 0)
      .setRestitution(0.35)
      .setFriction(0.6);
    world.createCollider(groundDesc);

    // 2. Drone dynamic RigidBody with CCD (zero built-in linear damping; 3-axis aero drag handled in DroneController)
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawnPoint.x, spawnPoint.y, spawnPoint.z)
      .setLinearDamping(0.0)
      .setAngularDamping(0.35)
      .setCcdEnabled(true)
      .setCanSleep(false);

    const droneBody = world.createRigidBody(bodyDesc);
    this.droneBody = droneBody;

    const colliderDesc = RAPIER.ColliderDesc.ball(DRONE_RADIUS)
      .setMass(DRONE_MASS)
      .setRestitution(0.18)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max)
      .setFriction(0.5)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

    this.droneCollider = world.createCollider(colliderDesc, droneBody);
    this.syncPose();
  }

  /**
   * Replaces all map-specific static colliders (cuboids + trimeshes) while keeping
   * the ground plane collider and drone rigid body intact.
   */
  public loadMapColliders(
    boxes: CityColliderBox[],
    trimeshes: TrimeshColliderData[]
  ): void {
    if (!this.world) return;

    // Remove previous map colliders cleanly
    for (let i = 0; i < this.mapColliders.length; i++) {
      const col = this.mapColliders[i];
      if (this.world.getCollider(col.handle)) {
        this.world.removeCollider(col, true);
      }
    }
    this.mapColliders = [];

    // 1. Static cuboid colliders
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.hx <= 0 || box.hy <= 0 || box.hz <= 0) continue;
      const desc = RAPIER.ColliderDesc.cuboid(box.hx, box.hy, box.hz)
        .setTranslation(box.x, box.y, box.z)
        .setRestitution(0.4)
        .setFriction(0.5);
      const created = this.world.createCollider(desc);
      this.mapColliders.push(created);
    }

    // 2. Static trimesh colliders (for GLB/GLTF/FBX/OBJ custom or preset maps)
    for (let i = 0; i < trimeshes.length; i++) {
      const mesh = trimeshes[i];
      if (!mesh || mesh.vertices.length < 9 || mesh.indices.length < 3) continue;
      try {
        const desc = RAPIER.ColliderDesc.trimesh(mesh.vertices, mesh.indices)
          .setRestitution(0.4)
          .setFriction(0.5);
        const created = this.world.createCollider(desc);
        this.mapColliders.push(created);
      } catch {
        // Skip degenerate trimesh geometries safely
      }
    }

    this.world.updateSceneQueries();
  }

  public castRay(
    origin: { x: number; y: number; z: number },
    dir: { x: number; y: number; z: number },
    maxDist: number
  ): number | null {
    if (!this.world) return null;
    const ray = new RAPIER.Ray(origin, dir);
    const hit = this.world.castRay(
      ray,
      maxDist,
      true,
      undefined,
      undefined,
      this.droneCollider ?? undefined
    );
    return hit ? hit.timeOfImpact : null;
  }

  public setCollisionCallback(cb: CollisionCallback | null): void {
    this.onCollision = cb;
  }

  public setRestitution(restitution: number, friction = 0.45): void {
    if (!this.droneCollider) return;
    this.droneCollider.setRestitution(restitution);
    this.droneCollider.setFriction(friction);
  }

  public resetDrone(pos: { x: number; y: number; z: number }, yawRad = 0): void {
    if (!this.droneBody) return;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
    this.droneBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    this.droneBody.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.droneBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.droneBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.droneBody.resetForces(true);
    this.droneBody.resetTorques(true);
    this.accumulator = 0;
    this.collisionCooldown = 0.25;
    this.syncPose();
  }

  public resetBodyFull(
    pos: { x: number; y: number; z: number },
    yawRad: number,
    opts: {
      gravityY: number;
      linearDamping: number;
      angularDamping: number;
      restitution: number;
      friction: number;
      initialLinvel?: { x: number; y: number; z: number };
    }
  ): void {
    if (!this.world || !this.droneBody) return;
    this.world.gravity = { x: 0, y: opts.gravityY, z: 0 };
    this.droneBody.setLinearDamping(opts.linearDamping);
    this.droneBody.setAngularDamping(opts.angularDamping);
    if (this.droneCollider) {
      this.droneCollider.setRestitution(opts.restitution);
      this.droneCollider.setFriction(opts.friction);
    }

    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
    this.droneBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    this.droneBody.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.droneBody.setLinvel(
      opts.initialLinvel
        ? { x: opts.initialLinvel.x, y: opts.initialLinvel.y, z: opts.initialLinvel.z }
        : { x: 0, y: 0, z: 0 },
      true
    );
    this.droneBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.droneBody.resetForces(true);
    this.droneBody.resetTorques(true);

    if (this.eventQueue) {
      this.eventQueue.drainCollisionEvents(() => {
        // Flush stale collision events across mode/respawn transitions
      });
    }

    this.accumulator = 0;
    this.collisionCooldown = 0.25;
    this.syncPose();
  }

  public applyForce(fx: number, fy: number, fz: number): void {
    if (!this.droneBody) return;
    this.droneBody.addForce({ x: fx, y: fy, z: fz }, true);
  }

  public setGravity(gy: number): void {
    if (!this.world) return;
    this.world.gravity = { x: 0, y: gy, z: 0 };
  }

  public setLinearVelocity(vx: number, vy: number, vz: number): void {
    if (!this.droneBody) return;
    this.droneBody.setLinvel({ x: vx, y: vy, z: vz }, true);
    this.syncPose();
  }

  public setAngvel(wx: number, wy: number, wz: number): void {
    if (!this.droneBody) return;
    this.droneBody.setAngvel({ x: wx, y: wy, z: wz }, true);
  }

  public getDronePose(): DronePose {
    return this.pose;
  }

  public step(frameDt: number, onPreSubstep: (fixedDt: number) => void): void {
    if (!this.world || !this.eventQueue || !this.droneBody || !this.droneCollider) return;

    const clampedDt = Math.min(Math.max(frameDt, 0), MAX_FRAME_DT);
    this.accumulator += clampedDt;

    while (this.accumulator >= FIXED_DT) {
      if (this.collisionCooldown > 0) {
        this.collisionCooldown = Math.max(0, this.collisionCooldown - FIXED_DT);
      }

      this.syncPose();
      this.prevVel.copy(this.pose.linvel);

      // Clear accumulated forces before controller applies this substep's forces
      this.droneBody.resetForces(true);
      onPreSubstep(FIXED_DT);

      this.world.step(this.eventQueue);

      const vAfter = this.droneBody.linvel();
      this.currVel.set(vAfter.x, vAfter.y, vAfter.z);

      this.processCollisions();

      this.accumulator -= FIXED_DT;
    }

    this.syncPose();
  }

  private processCollisions(): void {
    if (!this.world || !this.eventQueue || !this.droneCollider) return;

    const droneHandle = this.droneCollider.handle;
    let collided = false;
    let otherHandle = -1;

    this.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
      if (!started) return;
      if (handle1 === droneHandle) {
        collided = true;
        otherHandle = handle2;
      } else if (handle2 === droneHandle) {
        collided = true;
        otherHandle = handle1;
      }
    });

    if (!collided || this.collisionCooldown > 0) return;

    const prevSpeed = this.prevVel.length();
    this.deltaVel.subVectors(this.currVel, this.prevVel);
    const dvMag = this.deltaVel.length();

    // Try to extract contact normal from Rapier narrow-phase contact pair
    let hasNormal = false;
    if (otherHandle >= 0) {
      const otherCollider = this.world.getCollider(otherHandle);
      if (otherCollider) {
        this.world.contactPair(this.droneCollider, otherCollider, (manifold) => {
          const n = manifold.normal();
          if (n) {
            this.normalVec.set(n.x, n.y, n.z);
            if (this.normalVec.lengthSq() > 0.0001) {
              this.normalVec.normalize();
              hasNormal = true;
            }
          }
        });
      }
    }

    if (!hasNormal && dvMag > 0.01) {
      this.normalVec.copy(this.deltaVel).divideScalar(dvMag);
      hasNormal = true;
    }

    let impactSpeed = dvMag;
    let angleFactor = 0.5;

    if (hasNormal && prevSpeed > 0.05) {
      this.prevDir.copy(this.prevVel).divideScalar(prevSpeed);
      const alignment = Math.abs(this.prevDir.dot(this.normalVec));
      angleFactor = Math.max(0.15, Math.min(1.0, alignment));
      const normalSpeed = prevSpeed * alignment;
      impactSpeed = Math.max(normalSpeed, dvMag * 0.65);
    }

    // Ignore micro-contacts (resting on ground / gentle touch)
    if (impactSpeed < 1.8) return;

    this.collisionCooldown = 0.08;
    this.onCollision?.(impactSpeed, angleFactor);
  }

  private syncPose(): void {
    if (!this.droneBody) return;
    const t = this.droneBody.translation();
    const r = this.droneBody.rotation();
    const lv = this.droneBody.linvel();
    const av = this.droneBody.angvel();

    this.pose.position.set(t.x, t.y, t.z);
    this.pose.quaternion.set(r.x, r.y, r.z, r.w);
    this.pose.linvel.set(lv.x, lv.y, lv.z);
    this.pose.angvel.set(av.x, av.y, av.z);
  }

  public dispose(): void {
    this.mapColliders = [];
    if (this.eventQueue) {
      this.eventQueue.free();
      this.eventQueue = null;
    }
    if (this.world) {
      this.world.free();
      this.world = null;
    }
    this.droneBody = null;
    this.droneCollider = null;
  }
}
