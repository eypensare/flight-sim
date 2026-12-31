import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  dot,
  float,
  fract,
  max,
  mix,
  normalView,
  normalize,
  positionLocal,
  positionViewDirection,
  pow,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';

/**
 * Builds the primary faceted 3D spearhead arrow geometry pointing toward local -Z,
 * plus a trailing detached chevron fin so the forward tip is unmistakable from any angle.
 */
function buildSpearheadArrowGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];

  const pushTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number]
  ) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  // Spearhead vertices (-Z = forward tip)
  const tip = [0, 0, -0.62] as const;
  const spineTop = [0, 0.095, -0.14] as const;
  const spineBot = [0, -0.095, -0.14] as const;
  const shL = [-0.14, 0, -0.12] as const;
  const shR = [0.14, 0, -0.12] as const;
  const wingL = [-0.30, 0, 0.34] as const;
  const wingR = [0.30, 0, 0.34] as const;
  const notchTop = [0, 0.048, 0.16] as const;
  const notchBot = [0, -0.048, 0.16] as const;
  const spurL = [-0.15, 0, 0.44] as const;
  const spurR = [0.15, 0, 0.44] as const;

  // Forward blade facets (tip -> spine -> shoulders)
  pushTri(tip, spineTop, shL);
  pushTri(tip, shR, spineTop);
  pushTri(tip, shL, spineBot);
  pushTri(tip, spineBot, shR);

  // Mid swept delta wings (shoulders -> spine -> wings -> tail notch/spurs)
  pushTri(shL, spineTop, wingL);
  pushTri(spineTop, notchTop, wingL);
  pushTri(wingL, notchTop, spurL);

  pushTri(spineTop, shR, wingR);
  pushTri(notchTop, spineTop, wingR);
  pushTri(notchTop, wingR, spurR);

  // Underside swept delta wings
  pushTri(spineBot, shL, wingL);
  pushTri(notchBot, spineBot, wingL);
  pushTri(notchBot, wingL, spurL);

  pushTri(shR, spineBot, wingR);
  pushTri(spineBot, notchBot, wingR);
  pushTri(wingR, notchBot, spurR);

  // Rear V-notch closing faces
  pushTri(notchTop, spurL, notchBot);
  pushTri(notchTop, notchBot, spurR);

  // Secondary detached trailing chevron fin (z = 0.46 .. 0.60)
  const cTipTop = [0, 0.042, 0.40] as const;
  const cTipBot = [0, -0.042, 0.40] as const;
  const cMidTop = [0, 0.032, 0.50] as const;
  const cMidBot = [0, -0.032, 0.50] as const;
  const cWingL = [-0.16, 0, 0.60] as const;
  const cWingR = [0.16, 0, 0.60] as const;
  const cInnerL = [-0.09, 0, 0.56] as const;
  const cInnerR = [0.09, 0, 0.56] as const;

  // Chevron top
  pushTri(cTipTop, cWingL, cMidTop);
  pushTri(cTipTop, cMidTop, cWingR);
  pushTri(cMidTop, cWingL, cInnerL);
  pushTri(cMidTop, cInnerR, cWingR);
  // Chevron bottom
  pushTri(cTipBot, cMidBot, cWingL);
  pushTri(cTipBot, cWingR, cMidBot);
  pushTri(cMidBot, cInnerL, cWingL);
  pushTri(cMidBot, cWingR, cInnerR);
  // Chevron front/rear rim
  pushTri(cTipTop, cTipBot, cWingL);
  pushTri(cTipTop, cWingR, cTipBot);
  pushTri(cInnerL, cMidBot, cMidTop);
  pushTri(cInnerR, cMidTop, cMidBot);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * 3D Holographic Target Direction Arrow rendered in camera-front upper-center space
 * with true 3D yaw + pitch orientation toward the active SİHA target.
 */
export class SihaHologramArrow {
  private scene: THREE.Scene;
  private root: THREE.Group;
  private arrowPivot: THREE.Group;
  private horizonRing: THREE.Mesh;

  private arrowGeo: THREE.BufferGeometry;
  private edgesGeo: THREE.EdgesGeometry;
  private tipGeo: THREE.SphereGeometry;
  private ringGeo: THREE.RingGeometry;

  private holoMat: MeshBasicNodeMaterial;
  private holoTimeUniform = uniform(0.0);
  private edgesMat: THREE.LineBasicMaterial;
  private tipMat: THREE.MeshBasicMaterial;
  private ringMat: THREE.MeshBasicMaterial;

  private time = 0;
  private quatInitialized = false;

  private tmpCamFwd = new THREE.Vector3();
  private tmpCamUp = new THREE.Vector3();
  private tmpToTarget = new THREE.Vector3();
  private tmpLookMatrix = new THREE.Matrix4();
  private tmpTargetQuat = new THREE.Quaternion();
  private tmpWorldUp = new THREE.Vector3(0, 1, 0);
  private tmpAltUp = new THREE.Vector3(0, 0, 1);

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.root = new THREE.Group();
    this.root.name = 'siha_hologram_arrow_root';
    this.root.visible = false;
    this.root.renderOrder = 995;

    this.arrowPivot = new THREE.Group();
    this.arrowPivot.name = 'siha_hologram_arrow_pivot';
    this.root.add(this.arrowPivot);

    // Subtle horizontal world-horizon ring so 3D pitch angle is immediately legible
    this.ringGeo = new THREE.RingGeometry(0.46, 0.488, 44);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.horizonRing = new THREE.Mesh(this.ringGeo, this.ringMat);
    this.horizonRing.renderOrder = 995;
    this.horizonRing.frustumCulled = false;
    this.root.add(this.horizonRing);

    // Main faceted holographic spearhead arrow body (pure TSL MeshBasicNodeMaterial)
    this.arrowGeo = buildSpearheadArrowGeometry();
    const uTime = this.holoTimeUniform;
    this.holoMat = new MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.holoMat.colorNode = Fn(() => {
      const t = clamp(float(0.6).sub(positionLocal.z).div(1.22), float(0.0), float(1.0));
      const tailColor = vec3(0.13, 0.83, 0.93);
      const midColor = vec3(0.96, 0.62, 0.04);
      const tipColor = vec3(1.0, 0.28, 0.1);
      const base0 = mix(tailColor, midColor, smoothstep(0.0, 0.58, t));
      const baseColor = mix(base0, tipColor, smoothstep(0.55, 1.0, t));

      const fresnel = pow(
        max(float(1.0).sub(abs(dot(normalize(normalView), normalize(positionViewDirection)))), float(0.0001)),
        float(1.75)
      );
      const scan = float(0.86).add(sin(positionLocal.z.mul(58.0).add(uTime.mul(7.5))).mul(0.14));
      const pulseWave = float(1.0).sub(smoothstep(0.0, 0.22, abs(fract(uTime.mul(0.85)).sub(t))));

      const lit = baseColor
        .mul(float(0.72).add(fresnel.mul(0.85)).add(pulseWave.mul(0.65)))
        .mul(scan);
      const highlight = vec3(1.0, 0.88, 0.55).mul(
        pow(max(t, float(0.0001)), float(3.0)).mul(0.35).add(pulseWave.mul(0.28))
      );
      return lit.add(highlight);
    })();
    this.holoMat.opacityNode = Fn(() => {
      const t = clamp(float(0.6).sub(positionLocal.z).div(1.22), float(0.0), float(1.0));
      const fresnel = pow(
        max(float(1.0).sub(abs(dot(normalize(normalView), normalize(positionViewDirection)))), float(0.0001)),
        float(1.75)
      );
      const pulseWave = float(1.0).sub(smoothstep(0.0, 0.22, abs(fract(uTime.mul(0.85)).sub(t))));
      const heartBeat = float(0.88).add(sin(uTime.mul(4.2)).mul(0.12));
      const alpha = mix(float(0.2), float(0.82), smoothstep(0.0, 0.95, t))
        .add(fresnel.mul(0.24))
        .add(pulseWave.mul(0.22))
        .mul(heartBeat);
      return clamp(alpha, float(0.12), float(0.94));
    })();
    const bodyMesh = new THREE.Mesh(this.arrowGeo, this.holoMat);
    bodyMesh.renderOrder = 996;
    bodyMesh.frustumCulled = false;
    this.arrowPivot.add(bodyMesh);

    // Glowing holographic wireframe edges
    this.edgesGeo = new THREE.EdgesGeometry(this.arrowGeo, 12);
    this.edgesMat = new THREE.LineBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.88,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const edgeLines = new THREE.LineSegments(this.edgesGeo, this.edgesMat);
    edgeLines.renderOrder = 997;
    edgeLines.frustumCulled = false;
    this.arrowPivot.add(edgeLines);

    // Bright spear-tip beacon
    this.tipGeo = new THREE.SphereGeometry(0.042, 10, 10);
    this.tipMat = new THREE.MeshBasicMaterial({
      color: 0xff6b2b,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const tipBeacon = new THREE.Mesh(this.tipGeo, this.tipMat);
    tipBeacon.position.set(0, 0, -0.62);
    tipBeacon.renderOrder = 998;
    tipBeacon.frustumCulled = false;
    this.arrowPivot.add(tipBeacon);

    this.scene.add(this.root);
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
    if (!visible) {
      this.quatInitialized = false;
    }
  }

  public update(
    dt: number,
    visible: boolean,
    camera: THREE.PerspectiveCamera,
    aircraftPos: THREE.Vector3,
    targetPos: THREE.Vector3
  ): void {
    if (!visible) {
      this.root.visible = false;
      this.quatInitialized = false;
      return;
    }

    this.root.visible = true;
    this.time += dt;
    this.holoTimeUniform.value = this.time;

    const pulse = 0.86 + 0.14 * Math.sin(this.time * 5.2);
    this.edgesMat.opacity = 0.72 + 0.24 * pulse;
    this.tipMat.opacity = 0.78 + 0.22 * pulse;
    this.ringMat.opacity = 0.16 + 0.08 * pulse;

    // Anchor in camera-front upper-center 3D HUD space, compensating for optical/gimbal zoom FOV
    const d = 2.2;
    const halfTan = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const upOffset = d * halfTan * 0.48;
    const scale = d * halfTan * 0.145;

    this.tmpCamFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this.tmpCamUp.set(0, 1, 0).applyQuaternion(camera.quaternion);

    this.root.position
      .copy(camera.position)
      .addScaledVector(this.tmpCamFwd, d)
      .addScaledVector(this.tmpCamUp, upOffset);
    this.root.scale.setScalar(scale);

    // Keep reference ring parallel to world XZ horizon
    this.horizonRing.quaternion.identity();

    // True 3D world-space orientation toward active target (yaw + pitch inclination)
    this.tmpToTarget.subVectors(targetPos, aircraftPos);
    if (this.tmpToTarget.lengthSq() > 0.01) {
      this.tmpToTarget.normalize();
      const upRef = Math.abs(this.tmpToTarget.y) > 0.99 ? this.tmpAltUp : this.tmpWorldUp;
      this.tmpLookMatrix.lookAt(aircraftPos, targetPos, upRef);
      this.tmpTargetQuat.setFromRotationMatrix(this.tmpLookMatrix);

      if (!this.quatInitialized) {
        this.arrowPivot.quaternion.copy(this.tmpTargetQuat);
        this.quatInitialized = true;
      } else {
        const alpha = 1 - Math.exp(-18 * dt);
        this.arrowPivot.quaternion.slerp(this.tmpTargetQuat, alpha);
      }
    }
  }

  public dispose(): void {
    this.arrowGeo.dispose();
    this.edgesGeo.dispose();
    this.tipGeo.dispose();
    this.ringGeo.dispose();
    this.holoMat.dispose();
    this.edgesMat.dispose();
    this.tipMat.dispose();
    this.ringMat.dispose();
    this.scene.remove(this.root);
  }
}
