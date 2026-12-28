import * as THREE from 'three';
import { GLTFLoader, type GLTFLoaderPlugin, type GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  AIRCRAFT_CATALOG,
  type AircraftId,
  type CameraMode,
  type CustomDroneYawDeg,
  type FlightMode,
} from './types';

export interface DroneModelUpdateParams {
  dt: number;
  throttle: number; // 0..1
  motorsArmed: boolean;
  flightMode: FlightMode; // 'ACRO' -> red/orange LED, 'ANGLE' -> electric blue LED
  cameraMode: CameraMode;
  afterburner?: number; // 0..1
  gForce?: number;
  aoaDeg?: number;
  worldPosition?: THREE.Vector3;
  worldQuaternion?: THREE.Quaternion;
}

export interface DroneModelHandle {
  root: THREE.Group;
  /** Local position on the aircraft where the 1st-person FPV/cockpit camera sits. */
  fpvCameraAnchor: THREE.Vector3;
  aircraftId: AircraftId;
  chaseDistance: number;
  chaseHeight: number;
  isCustomModel: boolean;
  modelName: string;
  update: (params: DroneModelUpdateParams) => void;
  setCustomYawDeg: (deg: CustomDroneYawDeg) => void;
  loadAircraft: (id: AircraftId) => Promise<void>;
  setEffectsScene: (scene: THREE.Scene) => void;
  clearTrails: () => void;
  loadCustomFile: (file: File) => Promise<void>;
  resetToDefaultModel: () => Promise<void>;
  dispose: () => void;
}

const DRACO_DECODER_URL = `${import.meta.env.BASE_URL}draco/`;
const GLB_MAGIC = 0x46546c67; // "glTF" little-endian
const TARGET_DRONE_SIZE_M = 0.35;

interface AircraftVisualSpec {
  kind: 'quad' | 'pusher' | 'jet';
  targetSizeM: number;
  fpvAnchor: [number, number, number];
  chaseDistance: number;
  chaseHeight: number;
  attachRearLed: boolean;
  pusherHub?: [number, number, number];
  pusherRadius?: number;
  nozzles?: Array<{ x: number; y: number; z: number; radius: number }>;
  wingtips?: Array<[number, number, number]>;
}

const AIRCRAFT_VISUAL_SPECS: Record<AircraftId, AircraftVisualSpec> = {
  drone: {
    kind: 'quad',
    targetSizeM: 0.35,
    fpvAnchor: [0, 0.036, -0.068],
    chaseDistance: 1.35,
    chaseHeight: 0.45,
    attachRearLed: true,
  },
  switchblade600: {
    kind: 'pusher',
    targetSizeM: 1.6,
    fpvAnchor: [0, 0.02, -0.68],
    chaseDistance: 3.4,
    chaseHeight: 1.05,
    attachRearLed: true,
    pusherHub: [0, 0.0, 0.62],
    pusherRadius: 0.11,
  },
  mq9_reaper: {
    kind: 'pusher',
    targetSizeM: 20.0,
    fpvAnchor: [0, 0.08, -4.88],
    chaseDistance: 24.0,
    chaseHeight: 6.2,
    attachRearLed: false,
    pusherHub: [0, -0.075, 4.76],
    pusherRadius: 1.35,
  },
  f16c: {
    kind: 'jet',
    targetSizeM: 15.06,
    fpvAnchor: [0, 0.04, -3.05],
    chaseDistance: 21.0,
    chaseHeight: 5.5,
    attachRearLed: false,
    nozzles: [{ x: 0, y: -0.995, z: 6.95, radius: 0.39 }],
    wingtips: [
      [-4.68, -0.15, 1.55],
      [4.68, -0.15, 1.55],
    ],
  },
  f22a: {
    kind: 'jet',
    targetSizeM: 18.92,
    fpvAnchor: [0, 0.02, -5.58],
    chaseDistance: 25.0,
    chaseHeight: 6.2,
    attachRearLed: false,
    nozzles: [
      { x: -0.69, y: -0.99, z: 6.95, radius: 0.36 },
      { x: 0.69, y: -0.99, z: 6.95, radius: 0.36 },
    ],
    wingtips: [
      [-6.86, -0.1, 2.2],
      [6.86, -0.1, 2.2],
    ],
  },
  a10c: {
    kind: 'jet',
    targetSizeM: 17.53,
    fpvAnchor: [0, 1.08, -5.05],
    chaseDistance: 24.0,
    chaseHeight: 6.4,
    attachRearLed: false,
    nozzles: [
      { x: -1.45, y: 0.93, z: 5.65, radius: 0.44 },
      { x: 1.45, y: 0.93, z: 5.65, radius: 0.44 },
    ],
    wingtips: [
      [-8.76, 0.25, 0.2],
      [8.76, 0.25, 0.2],
    ],
  },
};

function createPropBlurTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const grad = ctx.createRadialGradient(cx, cx, size * 0.08, cx, cx, cx);
    grad.addColorStop(0.0, 'rgba(220, 232, 248, 0.0)');
    grad.addColorStop(0.22, 'rgba(220, 232, 248, 0.34)');
    grad.addColorStop(0.68, 'rgba(210, 224, 242, 0.28)');
    grad.addColorStop(0.92, 'rgba(220, 232, 248, 0.44)');
    grad.addColorStop(1.0, 'rgba(220, 232, 248, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const MAX_TRAIL_POINTS = 64;

interface ContrailTrack {
  tipLocal: THREE.Vector3;
  positions: Float32Array;
  line: THREE.Line;
  mat: THREE.LineBasicMaterial;
  count: number;
  fade: number;
}

// HDR emissive colors so UnrealBloomPass makes the rear mode LED glow vividly
const ACRO_LED_HDR = new THREE.Color(3.5, 0.48, 0.12);
const ANGLE_LED_HDR = new THREE.Color(0.16, 1.9, 3.6);
const ACRO_LIGHT_HEX = 0xff3b14;
const ANGLE_LIGHT_HEX = 0x0ea5e9;

interface InternalRig {
  container: THREE.Group;
  fpvAnchor: THREE.Vector3;
  modelName: string;
  isCustom: boolean;
  aircraftId: AircraftId;
  chaseDistance: number;
  chaseHeight: number;
  update: (params: DroneModelUpdateParams) => void;
  setYawDeg?: (deg: CustomDroneYawDeg) => void;
  setEffectsScene?: (scene: THREE.Scene) => void;
  clearTrails?: () => void;
  dispose: () => void;
}

function isValidGlbBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const view = new DataView(buf);
  return view.getUint32(0, true) === GLB_MAGIC;
}

function getFileExtension(filename: string): string {
  const lower = filename.toLowerCase().trim();
  const idx = lower.lastIndexOf('.');
  return idx >= 0 ? lower.slice(idx) : '';
}

function disposeMaterialAndTextures(mat: THREE.Material): void {
  const rec = mat as unknown as Record<string, unknown>;
  const texKeys = [
    'map',
    'emissiveMap',
    'roughnessMap',
    'metalnessMap',
    'normalMap',
    'bumpMap',
    'aoMap',
    'alphaMap',
    'lightMap',
    'envMap',
    'specularMap',
    'specularIntensityMap',
    'specularColorMap',
    'clearcoatMap',
    'clearcoatRoughnessMap',
    'clearcoatNormalMap',
    'sheenColorMap',
    'sheenRoughnessMap',
    'transmissionMap',
    'thicknessMap',
    'iridescenceMap',
    'anisotropyMap',
  ];
  for (const key of texKeys) {
    const val = rec[key];
    if (val instanceof THREE.Texture) {
      val.dispose();
    }
  }
  mat.dispose();
}

/**
 * Generates a realistic 2x2 twill carbon-fiber weave texture (albedo + roughness)
 */
function createCarbonFiberTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 128;
  const albCanvas = document.createElement('canvas');
  albCanvas.width = size;
  albCanvas.height = size;
  const albCtx = albCanvas.getContext('2d');

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rghCtx = rghCanvas.getContext('2d');

  if (albCtx && rghCtx) {
    albCtx.fillStyle = '#14171d';
    albCtx.fillRect(0, 0, size, size);
    rghCtx.fillStyle = '#585858';
    rghCtx.fillRect(0, 0, size, size);

    const cell = 8;
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        const diag = ((x / cell + y / cell) & 3) < 2;
        albCtx.fillStyle = diag ? '#252a34' : '#12151b';
        albCtx.fillRect(x, y, cell - 1, cell - 1);

        // Specular highlight thread inside carbon tow
        albCtx.fillStyle = diag ? '#343b48' : '#1b1f28';
        if (diag) {
          albCtx.fillRect(x + 1, y + 2, cell - 3, 2);
        } else {
          albCtx.fillRect(x + 2, y + 1, 2, cell - 3);
        }

        rghCtx.fillStyle = diag ? '#363636' : '#727272';
        rghCtx.fillRect(x, y, cell - 1, cell - 1);
      }
    }
  }

  const map = new THREE.CanvasTexture(albCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(6, 6);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rghCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(6, 6);
  roughnessMap.anisotropy = 4;
  roughnessMap.needsUpdate = true;

  return { map, roughnessMap };
}

/**
 * Generates a radial swept-blade motion-blur propeller disc texture
 */
function createPropDiscTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.48;

    ctx.clearRect(0, 0, size, size);

    // Base translucent swept air disc
    const baseGrad = ctx.createRadialGradient(cx, cy, r * 0.12, cx, cy, r);
    baseGrad.addColorStop(0, 'rgba(180, 200, 225, 0.05)');
    baseGrad.addColorStop(0.55, 'rgba(200, 220, 245, 0.34)');
    baseGrad.addColorStop(0.88, 'rgba(220, 235, 255, 0.46)');
    baseGrad.addColorStop(0.97, 'rgba(110, 215, 255, 0.65)');
    baseGrad.addColorStop(1, 'rgba(110, 215, 255, 0.0)');
    ctx.fillStyle = baseGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // 3 soft angular motion-blur blade fans so rotation is visibly readable even at high RPM!
    for (let b = 0; b < 3; b++) {
      const baseAngle = (b * Math.PI * 2) / 3;
      const steps = 14;
      for (let s = 0; s < steps; s++) {
        const frac = s / steps;
        const a0 = baseAngle + frac * 0.55;
        const a1 = a0 + 0.07;
        const alpha = (1 - frac) * 0.32;
        ctx.fillStyle = `rgba(235, 245, 255, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, r * 0.96, a0, a1);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Crisp outer prop-tip ring (gives great Prop-in-View readability in bottom corners!)
    ctx.strokeStyle = 'rgba(215, 240, 255, 0.72)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.95, 0, Math.PI * 2);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds the default procedural 5-inch (~0.35m) carbon-fiber X-frame FPV quadcopter
 */
function buildProceduralCarbonQuad(): InternalRig {
  const container = new THREE.Group();
  container.name = 'ProceduralCarbonXFrame5Inch';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    textures.push(t);
    return t;
  };

  const carbonTex = createCarbonFiberTextures();
  trackTex(carbonTex.map);
  trackTex(carbonTex.roughnessMap);

  const propDiscTex = trackTex(createPropDiscTexture());

  const carbonMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: carbonTex.map,
      roughnessMap: carbonTex.roughnessMap,
      roughness: 0.42,
      metalness: 0.35,
      envMapIntensity: 1.1,
    })
  );

  const anodizedRedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd93829,
      roughness: 0.32,
      metalness: 0.82,
      envMapIntensity: 1.1,
    })
  );

  const gunmetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262c36,
      roughness: 0.35,
      metalness: 0.85,
      envMapIntensity: 1.1,
    })
  );

  const copperWindingMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc87533,
      roughness: 0.38,
      metalness: 0.88,
      envMapIntensity: 1.0,
    })
  );

  const silverShaftMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd8e0ea,
      roughness: 0.25,
      metalness: 0.92,
    })
  );

  const lipoBodyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1b2230,
      roughness: 0.55,
      metalness: 0.15,
    })
  );

  const strapMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x111318,
      roughness: 0.88,
      metalness: 0.05,
    })
  );

  const xt60Mat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.45,
      metalness: 0.1,
    })
  );

  const propBladeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.28,
      metalness: 0.15,
      transparent: true,
      opacity: 0.86,
    })
  );

  const propDiscMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: propDiscTex,
      transparent: true,
      opacity: 0.15,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  const rearLedMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: ACRO_LED_HDR.clone(),
    })
  );

  // 1. Bottom & Top Carbon-Fiber Sandwich Plates
  const bottomPlate = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.062, 0.0035, 0.162)),
    carbonMat
  );
  bottomPlate.position.set(0, 0.002, 0.005);
  bottomPlate.castShadow = true;
  bottomPlate.receiveShadow = true;
  container.add(bottomPlate);

  // Top plate stops at z = -0.052 so front X-arms & props have a clean unobstructed view from fpvAnchor
  const topPlate = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.054, 0.003, 0.144)),
    carbonMat
  );
  topPlate.position.set(0, 0.025, 0.02);
  topPlate.castShadow = true;
  topPlate.receiveShadow = true;
  container.add(topPlate);

  // Central FC / 4-in-1 ESC Stack between plates
  const escStack = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.038, 0.014, 0.042)),
    gunmetalMat
  );
  escStack.position.set(0, 0.013, 0.004);
  container.add(escStack);

  // Anodized Red Aluminum Standoffs
  const standoffGeo = trackGeo(new THREE.CylinderGeometry(0.0026, 0.0026, 0.021, 8));
  const standoffCoords: ReadonlyArray<[number, number]> = [
    [-0.022, -0.045],
    [0.022, -0.045],
    [-0.024, 0.0],
    [0.024, 0.0],
    [-0.024, 0.045],
    [0.024, 0.045],
    [-0.02, 0.084],
    [0.02, 0.084],
  ];
  for (const [sx, sz] of standoffCoords) {
    const post = new THREE.Mesh(standoffGeo, anodizedRedMat);
    post.position.set(sx, 0.0135, sz);
    container.add(post);
  }

  // 2. Top-mounted 6S 1300mAh LiPo Battery Pack (positioned behind fpvCameraAnchor)
  const lipoMesh = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.038, 0.03, 0.076)),
    lipoBodyMat
  );
  lipoMesh.position.set(0, 0.0415, 0.044);
  lipoMesh.castShadow = true;
  container.add(lipoMesh);

  const batteryStrap = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.041, 0.033, 0.016)),
    strapMat
  );
  batteryStrap.position.set(0, 0.0415, 0.044);
  container.add(batteryStrap);

  const xt60Plug = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.014, 0.009, 0.014)),
    xt60Mat
  );
  xt60Plug.position.set(0.016, 0.034, 0.084);
  container.add(xt60Plug);

  // 3. Front Action-Cam / FPV Camera Cage (visible in Chase & LOS, hidden in 1st-person FPV/GoPro!)
  const firstPersonHiddenGroup = new THREE.Group();
  const goproBody = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.038, 0.034, 0.026)),
    gunmetalMat
  );
  goproBody.position.set(0, 0.043, -0.024);
  goproBody.rotation.x = THREE.MathUtils.degToRad(25);
  goproBody.castShadow = true;
  firstPersonHiddenGroup.add(goproBody);

  const goproLens = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0095, 0.0095, 0.008, 16)),
    strapMat
  );
  goproLens.rotation.x = Math.PI / 2 + THREE.MathUtils.degToRad(25);
  goproLens.position.set(0, 0.046, -0.038);
  firstPersonHiddenGroup.add(goproLens);

  const fpvMicroCam = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.019, 0.019, 0.018)),
    anodizedRedMat
  );
  fpvMicroCam.position.set(0, 0.014, -0.052);
  fpvMicroCam.rotation.x = THREE.MathUtils.degToRad(25);
  firstPersonHiddenGroup.add(fpvMicroCam);
  container.add(firstPersonHiddenGroup);

  // Rear VTX Polarized Stubby Antenna
  const antennaGroup = new THREE.Group();
  antennaGroup.position.set(0, 0.026, 0.088);
  antennaGroup.rotation.x = -0.58;
  const antennaStem = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0022, 0.0022, 0.048, 8)),
    strapMat
  );
  antennaStem.position.y = 0.024;
  const antennaCap = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0068, 0.0068, 0.018, 12)),
    anodizedRedMat
  );
  antennaCap.position.y = 0.052;
  antennaGroup.add(antennaStem, antennaCap);
  container.add(antennaGroup);

  // 4. Four Carbon-Fiber X-Arms + 2207 Brushless Motors + Counter-Rotating Propellers & Blur Discs
  // Motor layout: diagonal pairs counter-rotate (+1 / -1)
  const motorSpecs: ReadonlyArray<{ x: number; z: number; spinDir: number; isRear: boolean }> = [
    { x: 0.116, z: -0.105, spinDir: 1, isRear: false }, // Front-Right
    { x: -0.116, z: -0.105, spinDir: -1, isRear: false }, // Front-Left
    { x: 0.116, z: 0.105, spinDir: -1, isRear: true }, // Rear-Right
    { x: -0.116, z: 0.105, spinDir: 1, isRear: true }, // Rear-Left
  ];

  const motorPadGeo = trackGeo(new THREE.CylinderGeometry(0.0165, 0.0165, 0.0055, 16));
  const statorGeo = trackGeo(new THREE.CylinderGeometry(0.0115, 0.0115, 0.007, 14));
  const bellGeo = trackGeo(new THREE.CylinderGeometry(0.0142, 0.0148, 0.011, 18));
  const shaftGeo = trackGeo(new THREE.CylinderGeometry(0.0026, 0.0032, 0.008, 10));
  const hubGeo = trackGeo(new THREE.CylinderGeometry(0.0068, 0.0068, 0.0055, 12));
  const bladeGeo = trackGeo(new THREE.BoxGeometry(0.0105, 0.0016, 0.058));
  const discGeo = trackGeo(new THREE.CircleGeometry(0.065, 32));
  const armLedGeo = trackGeo(new THREE.BoxGeometry(0.005, 0.0028, 0.062));

  const propHubs: Array<{ group: THREE.Group; spinDir: number }> = [];

  for (const m of motorSpecs) {
    // Sleek angled carbon X-arm from central frame to motor pad
    const startX = Math.sign(m.x) * 0.018;
    const startZ = Math.sign(m.z) * 0.016;
    const dx = m.x - startX;
    const dz = m.z - startZ;
    const armLen = Math.hypot(dx, dz);
    const armAngle = Math.atan2(dx, dz);

    const armGeo = trackGeo(new THREE.BoxGeometry(0.017, 0.0055, armLen));
    const armMesh = new THREE.Mesh(armGeo, carbonMat);
    armMesh.position.set((startX + m.x) * 0.5, 0.0045, (startZ + m.z) * 0.5);
    armMesh.rotation.y = armAngle;
    armMesh.castShadow = true;
    armMesh.receiveShadow = true;
    container.add(armMesh);

    // Rounded carbon motor mount pad
    const padMesh = new THREE.Mesh(motorPadGeo, carbonMat);
    padMesh.position.set(m.x, 0.0045, m.z);
    padMesh.castShadow = true;
    container.add(padMesh);

    // Copper stator windings + dark gunmetal 2207 motor bell + prop locknut
    const stator = new THREE.Mesh(statorGeo, copperWindingMat);
    stator.position.set(m.x, 0.011, m.z);
    const bell = new THREE.Mesh(bellGeo, gunmetalMat);
    bell.position.set(m.x, 0.0155, m.z);
    bell.castShadow = true;
    const shaft = new THREE.Mesh(shaftGeo, silverShaftMat);
    shaft.position.set(m.x, 0.0245, m.z);
    container.add(stator, bell, shaft);

    // Rear arm mode-reactive LED strip (visible from Chase & LOS!)
    if (m.isRear) {
      const armLed = new THREE.Mesh(armLedGeo, rearLedMat);
      armLed.position.set((startX + m.x) * 0.55, 0.0082, (startZ + m.z) * 0.55);
      armLed.rotation.y = armAngle;
      container.add(armLed);
    }

    // Rotating 3-blade propeller + translucent motion-blur disc
    const propGroup = new THREE.Group();
    propGroup.position.set(m.x, 0.0225, m.z);
    propGroup.rotation.y = m.spinDir > 0 ? 0.3 : 1.1;

    const hub = new THREE.Mesh(hubGeo, propBladeMat);
    propGroup.add(hub);

    for (let b = 0; b < 3; b++) {
      const bladePivot = new THREE.Group();
      bladePivot.rotation.y = (b * Math.PI * 2) / 3;
      const blade = new THREE.Mesh(bladeGeo, propBladeMat);
      blade.position.set(0, 0, 0.032);
      blade.rotation.z = m.spinDir * 0.28; // realistic airfoil pitch
      bladePivot.add(blade);
      propGroup.add(bladePivot);
    }

    const blurDisc = new THREE.Mesh(discGeo, propDiscMat);
    blurDisc.rotation.x = -Math.PI / 2;
    blurDisc.position.y = 0.0005;
    blurDisc.renderOrder = 2;
    propGroup.add(blurDisc);

    container.add(propGroup);
    propHubs.push({ group: propGroup, spinDir: m.spinDir });
  }

  // 5. Bright Mode-Reactive Rear Tail COB LED Bar + Subtle Tail Glow Light
  const rearTailLed = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.044, 0.0065, 0.0055)),
    rearLedMat
  );
  rearTailLed.position.set(0, 0.015, 0.092);
  container.add(rearTailLed);

  const rearGlowLight = new THREE.PointLight(ACRO_LIGHT_HEX, 0.9, 1.4, 1.6);
  rearGlowLight.position.set(0, 0.018, 0.11);
  container.add(rearGlowLight);

  // Prop-in-View camera anchor: sits at GoPro lens height slightly behind front plate edge
  // so front two X-arms & spinning prop discs frame the lower-left and lower-right corners!
  const fpvAnchor = new THREE.Vector3(0, 0.043, 0.006);

  let currentSpinRate = 0;
  let lastMode: FlightMode | null = null;

  const update = (params: DroneModelUpdateParams) => {
    const dt = Math.min(params.dt, 0.1);

    // Hide GoPro housing in 1st-person modes so near-plane is crystal clear while keeping arms & props visible
    const isFirstPerson = params.cameraMode === 'fpv' || params.cameraMode === 'gopro';
    firstPersonHiddenGroup.visible = !isFirstPerson;

    // Smooth motor RPM spin-up / disarm spin-down
    const clampedThr = THREE.MathUtils.clamp(params.throttle, 0, 1);
    const targetRate = params.motorsArmed ? 32 + clampedThr * 145 : 0;
    const accelRate = params.motorsArmed ? 14 : 4.5;
    currentSpinRate += (targetRate - currentSpinRate) * Math.min(1, dt * accelRate);

    for (const p of propHubs) {
      p.group.rotation.y = (p.group.rotation.y + p.spinDir * currentSpinRate * dt) % (Math.PI * 2);
    }

    // Dynamic motion-blur disc & solid blade opacity scaling with RPM
    const spinNorm = THREE.MathUtils.clamp(currentSpinRate / 170, 0, 1);
    propDiscMat.opacity = 0.04 + spinNorm * 0.56;
    propBladeMat.opacity = 0.9 - spinNorm * 0.62;

    // Mode-reactive rear LED color (ACRO = red/orange, ANGLE = electric blue)
    if (params.flightMode !== lastMode) {
      lastMode = params.flightMode;
      if (params.flightMode === 'ACRO') {
        rearLedMat.color.copy(ACRO_LED_HDR);
        rearGlowLight.color.setHex(ACRO_LIGHT_HEX);
      } else {
        rearLedMat.color.copy(ANGLE_LED_HDR);
        rearGlowLight.color.setHex(ANGLE_LIGHT_HEX);
      }
    }
  };

  const dispose = () => {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
  };

  return {
    container,
    fpvAnchor,
    modelName: '5" Karbon X-Frame',
    isCustom: false,
    aircraftId: 'drone',
    chaseDistance: 1.35,
    chaseHeight: 0.45,
    update,
    dispose,
  };
}

/**
 * Normalizes a loaded GLB/GLTF aircraft scene to its target real-world size, centers it at (0,0,0),
 * preserves all original PBR materials/textures, and attaches aircraft-specific spinning props +
 * radial blur discs, jet afterburner cones + glow lights, and high-G wingtip contrails.
 */
function buildNormalizedGltfAircraft(
  loadedScene: THREE.Object3D,
  displayName: string,
  isCustom: boolean,
  dracoLoader: DRACOLoader,
  aircraftId: AircraftId = 'drone'
): InternalRig {
  const spec = AIRCRAFT_VISUAL_SPECS[aircraftId] ?? AIRCRAFT_VISUAL_SPECS.drone;
  const targetSizeM = isCustom ? TARGET_DRONE_SIZE_M : spec.targetSizeM;

  const container = new THREE.Group();
  container.name = `LoadedAircraft_${aircraftId}_${displayName}`;

  const customModelPivot = new THREE.Group();
  customModelPivot.name = 'CustomModelYawPivot';
  container.add(customModelPivot);

  loadedScene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(loadedScene);

  if (!rawBox.isEmpty()) {
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    rawBox.getSize(size);
    rawBox.getCenter(center);

    const maxExtent = Math.max(size.x, size.y, size.z, 0.0001);
    const uniformScale = targetSizeM / maxExtent;

    loadedScene.position.set(
      -center.x * uniformScale,
      -center.y * uniformScale,
      -center.z * uniformScale
    );
    loadedScene.scale.multiplyScalar(uniformScale);
    loadedScene.updateMatrixWorld(true);
  }

  // Track spinning prop/rotor/pusher nodes
  const spinningNodes: Array<{ obj: THREE.Object3D; dir: number; axis: 'y' | 'z' }> = [];
  const blurMats: THREE.MeshBasicMaterial[] = [];
  const extraGeos: THREE.BufferGeometry[] = [];
  const extraMats: THREE.Material[] = [];
  const extraTextures: THREE.Texture[] = [];
  let spinIdx = 0;

  loadedScene.traverse((obj) => {
    const lowerName = obj.name.toLowerCase();
    if (spec.kind === 'quad') {
      if (
        lowerName.includes('prop') ||
        lowerName.includes('rotor') ||
        lowerName.includes('blade')
      ) {
        // Avoid spinning stator base meshes
        if (!lowerName.includes('stator')) {
          spinningNodes.push({ obj, dir: spinIdx % 2 === 0 ? 1 : -1, axis: 'y' });
          spinIdx++;
        }
      }
    } else if (spec.kind === 'pusher') {
      if (
        lowerName.includes('pusher') ||
        lowerName.includes('prop') ||
        lowerName.includes('blade')
      ) {
        if (!lowerName.includes('shroud') && !lowerName.includes('spinner')) {
          spinningNodes.push({ obj, dir: 1, axis: 'z' });
        }
      }
    }

    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;

    const rawMat = obj.material;
    if (!rawMat) return;
    const mats = Array.isArray(rawMat) ? rawMat : [rawMat];
    for (const m of mats) {
      if (!m) continue;
      if ('map' in m) {
        const tex = (m as { map?: unknown }).map;
        if (tex instanceof THREE.Texture) {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
        }
      }
      if ('emissiveMap' in m) {
        const emiTex = (m as { emissiveMap?: unknown }).emissiveMap;
        if (emiTex instanceof THREE.Texture) {
          emiTex.colorSpace = THREE.SRGBColorSpace;
          emiTex.needsUpdate = true;
        }
      }
    }
  });

  customModelPivot.add(loadedScene);
  customModelPivot.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(loadedScene);
  const tailZ = !scaledBox.isEmpty() ? scaledBox.max.z + 0.005 : 0.12;
  const topY = !scaledBox.isEmpty() ? scaledBox.max.y : 0.04;

  // Attach translucent radial blur discs for quad props or pusher props
  if (spec.kind === 'quad' && spinningNodes.length > 0) {
    const blurTex = createPropBlurTexture();
    extraTextures.push(blurTex);
    const propDiscGeo = new THREE.CircleGeometry(0.068, 24);
    extraGeos.push(propDiscGeo);

    const nodeWorldPos = new THREE.Vector3();
    for (const node of spinningNodes) {
      node.obj.getWorldPosition(nodeWorldPos);
      // Convert to customModelPivot local space
      customModelPivot.worldToLocal(nodeWorldPos);
      const discMat = new THREE.MeshBasicMaterial({
        map: blurTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      extraMats.push(discMat);
      blurMats.push(discMat);
      const disc = new THREE.Mesh(propDiscGeo, discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.copy(nodeWorldPos);
      customModelPivot.add(disc);
    }
  } else if (spec.kind === 'pusher') {
    const blurTex = createPropBlurTexture();
    extraTextures.push(blurTex);
    const radius = spec.pusherRadius ?? 0.5;
    const discGeo = new THREE.CircleGeometry(radius, 28);
    extraGeos.push(discGeo);
    const discMat = new THREE.MeshBasicMaterial({
      map: blurTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    extraMats.push(discMat);
    blurMats.push(discMat);
    const disc = new THREE.Mesh(discGeo, discMat);
    const hub = spec.pusherHub ?? [0, 0, scaledBox.max.z * 0.96];
    disc.position.set(hub[0], hub[1], hub[2]);
    customModelPivot.add(disc);
  }

  // Optional rear ACRO/ANGLE mode LED bar for small drones (quad / Switchblade)
  let rearLedMat: THREE.MeshBasicMaterial | null = null;
  let rearGlowLight: THREE.PointLight | null = null;
  if (spec.attachRearLed) {
    const ledScale = spec.targetSizeM / 0.35;
    const rearLedGeo = new THREE.BoxGeometry(0.042 * ledScale, 0.0065 * ledScale, 0.006 * ledScale);
    extraGeos.push(rearLedGeo);
    rearLedMat = new THREE.MeshBasicMaterial({ color: ACRO_LED_HDR.clone() });
    extraMats.push(rearLedMat);
    const rearLedMesh = new THREE.Mesh(rearLedGeo, rearLedMat);
    rearLedMesh.position.set(0, 0, tailZ);
    container.add(rearLedMesh);

    rearGlowLight = new THREE.PointLight(ACRO_LIGHT_HEX, 0.18 * Math.min(3, ledScale), 0.6 * ledScale, 2.0);
    rearGlowLight.position.set(0, 0.01 * ledScale, tailZ + 0.03 * ledScale);
    container.add(rearGlowLight);
  }

  // Jet Afterburner Flame Cones + Glow Light
  const abNozzles: Array<{
    outer: THREE.Mesh;
    inner: THREE.Mesh;
    outerMat: THREE.MeshBasicMaterial;
    innerMat: THREE.MeshBasicMaterial;
    light: THREE.PointLight;
    baseRadius: number;
  }> = [];

  if (spec.kind === 'jet' && spec.nozzles && spec.nozzles.length > 0) {
    const outerConeGeo = new THREE.ConeGeometry(1.0, 1.0, 18, 1, true);
    outerConeGeo.rotateX(Math.PI / 2); // Tip points to +Z (rear exhaust)
    outerConeGeo.translate(0, 0, 0.5);
    extraGeos.push(outerConeGeo);

    const innerConeGeo = new THREE.ConeGeometry(0.58, 0.85, 16, 1, true);
    innerConeGeo.rotateX(Math.PI / 2);
    innerConeGeo.translate(0, 0, 0.425);
    extraGeos.push(innerConeGeo);

    for (const nz of spec.nozzles) {
      const outerMat = new THREE.MeshBasicMaterial({
        color: 0xff6b1a,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const innerMat = new THREE.MeshBasicMaterial({
        color: 0xfff1c9,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      extraMats.push(outerMat, innerMat);

      const outer = new THREE.Mesh(outerConeGeo, outerMat);
      const inner = new THREE.Mesh(innerConeGeo, innerMat);
      outer.position.set(nz.x, nz.y, nz.z);
      inner.position.set(nz.x, nz.y, nz.z);
      outer.visible = false;
      inner.visible = false;
      customModelPivot.add(outer);
      customModelPivot.add(inner);

      const light = new THREE.PointLight(0xff8c3a, 0, 18, 1.4);
      light.position.set(nz.x, nz.y, nz.z + 1.4);
      customModelPivot.add(light);

      abNozzles.push({
        outer,
        inner,
        outerMat,
        innerMat,
        light,
        baseRadius: nz.radius,
      });
    }
  }

  // Wingtip contrails (world-space lines attached to effects scene)
  const contrails: ContrailTrack[] = [];
  let effectsScene: THREE.Scene | null = null;
  const tmpTipWorld = new THREE.Vector3();

  if (spec.kind === 'jet' && spec.wingtips) {
    for (const [tx, ty, tz] of spec.wingtips) {
      const positions = new Float32Array(MAX_TRAIL_POINTS * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setDrawRange(0, 0);
      extraGeos.push(geo);

      const mat = new THREE.LineBasicMaterial({
        color: 0xeef4ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      extraMats.push(mat);

      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      contrails.push({
        tipLocal: new THREE.Vector3(tx, ty, tz),
        positions,
        line,
        mat,
        count: 0,
        fade: 0,
      });
    }
  }

  const clearTrails = () => {
    for (const c of contrails) {
      c.count = 0;
      c.fade = 0;
      c.mat.opacity = 0;
      c.line.geometry.setDrawRange(0, 0);
    }
  };

  const setEffectsScene = (scene: THREE.Scene) => {
    if (effectsScene === scene) return;
    if (effectsScene) {
      for (const c of contrails) {
        effectsScene.remove(c.line);
      }
    }
    effectsScene = scene;
    for (const c of contrails) {
      effectsScene.add(c.line);
    }
  };

  const fpvAnchor = isCustom
    ? new THREE.Vector3(0, Math.max(0.032, topY + 0.008), 0.005)
    : new THREE.Vector3(spec.fpvAnchor[0], spec.fpvAnchor[1], spec.fpvAnchor[2]);

  let currentSpinRate = 0;
  let lastMode: FlightMode | null = null;
  let flickerPhase = 0;

  const setYawDeg = (deg: CustomDroneYawDeg) => {
    customModelPivot.rotation.y = THREE.MathUtils.degToRad(deg);
  };

  const update = (params: DroneModelUpdateParams) => {
    const dt = Math.min(Math.max(params.dt, 0), 0.1);
    const clampedThr = THREE.MathUtils.clamp(params.throttle, 0, 1);

    // 1. Propeller spin + radial blur disc
    if (spec.kind === 'quad' || spec.kind === 'pusher') {
      const targetRate = params.motorsArmed
        ? (spec.kind === 'quad' ? 32 + clampedThr * 145 : 22 + clampedThr * 95)
        : 0;
      currentSpinRate += (targetRate - currentSpinRate) * Math.min(1, dt * 12);

      for (const node of spinningNodes) {
        if (node.axis === 'z') {
          node.obj.rotation.z = (node.obj.rotation.z + node.dir * currentSpinRate * dt) % (Math.PI * 2);
        } else {
          node.obj.rotation.y = (node.obj.rotation.y + node.dir * currentSpinRate * dt) % (Math.PI * 2);
        }
      }

      const blurOpacity = params.motorsArmed
        ? THREE.MathUtils.clamp((clampedThr - 0.18) / 0.55, 0, 0.72)
        : 0;
      for (const mat of blurMats) {
        mat.opacity = blurOpacity;
      }
    }

    // 2. Jet Afterburner flame cones & dynamic glow
    if (abNozzles.length > 0) {
      flickerPhase += dt * 42;
      const ab = THREE.MathUtils.clamp(params.afterburner ?? 0, 0, 1);
      const active = params.motorsArmed && (clampedThr > 0.12 || ab > 0.02);
      const flicker = 0.92 + 0.08 * Math.sin(flickerPhase) * Math.cos(flickerPhase * 1.7);
      const flameLen = (0.35 + clampedThr * 1.15 + ab * 3.45) * flicker;
      const flameRad = (0.68 + clampedThr * 0.25 + ab * 0.38);

      for (const nz of abNozzles) {
        nz.outer.visible = active;
        nz.inner.visible = active;
        if (active) {
          nz.outer.scale.set(nz.baseRadius * flameRad, nz.baseRadius * flameRad, flameLen);
          nz.inner.scale.set(nz.baseRadius * flameRad * 0.92, nz.baseRadius * flameRad * 0.92, flameLen * 0.72);
          nz.outerMat.opacity = Math.min(0.88, 0.18 + clampedThr * 0.28 + ab * 0.55);
          nz.innerMat.opacity = Math.min(0.95, 0.15 + clampedThr * 0.25 + ab * 0.65);
          nz.outerMat.color.setHex(ab > 0.25 ? 0xff7b29 : 0x4ca6ff);
          nz.light.color.setHex(ab > 0.25 ? 0xff9142 : 0x7ab8ff);
          nz.light.intensity = (2.5 + clampedThr * 6 + ab * 24) * flicker;
        } else {
          nz.light.intensity = 0;
        }
      }
    }

    // 3. Wingtip contrails during high-G turns / high AoA
    if (contrails.length > 0 && effectsScene && params.worldPosition && params.worldQuaternion) {
      const gForce = params.gForce ?? 1;
      const aoaAbs = Math.abs(params.aoaDeg ?? 0);
      const emitting = dt > 0 && (gForce > 2.4 || aoaAbs > 11);

      for (const c of contrails) {
        if (emitting) {
          c.fade = Math.min(1, c.fade + dt * 6);
          tmpTipWorld.copy(c.tipLocal).applyQuaternion(params.worldQuaternion).add(params.worldPosition);

          if (c.count < MAX_TRAIL_POINTS) {
            const idx = c.count * 3;
            c.positions[idx] = tmpTipWorld.x;
            c.positions[idx + 1] = tmpTipWorld.y;
            c.positions[idx + 2] = tmpTipWorld.z;
            c.count += 1;
          } else {
            c.positions.copyWithin(0, 3);
            const idx = (MAX_TRAIL_POINTS - 1) * 3;
            c.positions[idx] = tmpTipWorld.x;
            c.positions[idx + 1] = tmpTipWorld.y;
            c.positions[idx + 2] = tmpTipWorld.z;
          }
          c.line.geometry.setDrawRange(0, c.count);
          (c.line.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
        } else {
          c.fade = Math.max(0, c.fade - dt * 1.4);
          if (c.fade <= 0.01 && c.count > 0) {
            c.count = 0;
            c.line.geometry.setDrawRange(0, 0);
          }
        }
        c.mat.opacity = c.fade * 0.48;
      }
    }

    // 4. Rear mode LED
    if (rearLedMat && rearGlowLight && params.flightMode !== lastMode) {
      lastMode = params.flightMode;
      if (params.flightMode === 'ACRO') {
        rearLedMat.color.copy(ACRO_LED_HDR);
        rearGlowLight.color.setHex(ACRO_LIGHT_HEX);
      } else {
        rearLedMat.color.copy(ANGLE_LED_HDR);
        rearGlowLight.color.setHex(ANGLE_LIGHT_HEX);
      }
    }
  };

  const dispose = () => {
    if (effectsScene) {
      for (const c of contrails) {
        effectsScene.remove(c.line);
      }
      effectsScene = null;
    }
    for (const g of extraGeos) g.dispose();
    for (const m of extraMats) m.dispose();
    for (const t of extraTextures) t.dispose();

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    loadedScene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.geometry && !disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !disposedMats.has(m)) {
          disposedMats.add(m);
          disposeMaterialAndTextures(m);
        }
      }
    });
    dracoLoader.dispose();
  };

  return {
    container,
    fpvAnchor,
    modelName: displayName,
    isCustom,
    aircraftId,
    chaseDistance: spec.chaseDistance,
    chaseHeight: spec.chaseHeight,
    update,
    setYawDeg,
    setEffectsScene,
    clearTrails,
    dispose,
  };
}

function createPbrSpecularGlossinessPlugin(parser: GLTFParser): GLTFLoaderPlugin {
  const name = 'KHR_materials_pbrSpecularGlossiness';

  return {
    name,
    extendMaterialParams(
      materialIndex: number,
      materialParams: { [key: string]: any }
    ): Promise<any> | null {
      const materialDef = parser.json.materials?.[materialIndex];
      const ext = materialDef?.extensions?.[name];
      if (!ext) return null;

      const pending: Array<Promise<unknown>> = [];

      if (Array.isArray(ext.diffuseFactor)) {
        const [r = 1, g = 1, b = 1, a = 1] = ext.diffuseFactor;
        materialParams.color = new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
        if (a < 1.0) {
          materialParams.opacity = a;
          materialParams.transparent = true;
        }
      }

      if (ext.diffuseTexture) {
        pending.push(
          parser.assignTexture(materialParams, 'map', ext.diffuseTexture, THREE.SRGBColorSpace)
        );
      }

      const glossinessFactor =
        typeof ext.glossinessFactor === 'number' ? ext.glossinessFactor : 1.0;
      materialParams.roughness = THREE.MathUtils.clamp(1 - glossinessFactor, 0, 1);

      if (ext.specularGlossinessTexture) {
        pending.push(
          parser.assignTexture(materialParams, 'roughnessMap', ext.specularGlossinessTexture)
        );
      }

      materialParams.metalness = 0.2;

      return Promise.all(pending).then(() => {
        if (materialParams.map instanceof THREE.Texture) {
          materialParams.map.colorSpace = THREE.SRGBColorSpace;
          materialParams.map.needsUpdate = true;
        }
      });
    },
  };
}

function createGltfLoaderPair(): { gltfLoader: GLTFLoader; dracoLoader: DRACOLoader } {
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(DRACO_DECODER_URL);
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  gltfLoader.register((parser) => createPbrSpecularGlossinessPlugin(parser));
  return { gltfLoader, dracoLoader };
}

/**
 * Safely probes /models/drone.glb without producing 404/HTML parse errors in Vite dev server;
 * falls back silently to the procedural 5" carbon-fiber X-frame if absent.
 */
async function loadAircraftRig(aircraftId: AircraftId): Promise<InternalRig> {
  const entry = AIRCRAFT_CATALOG[aircraftId] ?? AIRCRAFT_CATALOG.drone;
  try {
    const res = await fetch(entry.modelUrl, { method: 'GET' });
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (res.ok && !contentType.includes('text/html')) {
      const buf = await res.arrayBuffer();
      if (isValidGlbBuffer(buf)) {
        const { gltfLoader, dracoLoader } = createGltfLoaderPair();
        try {
          const gltf = await gltfLoader.parseAsync(buf, '');
          return buildNormalizedGltfAircraft(
            gltf.scene,
            `${aircraftId}.glb`,
            false,
            dracoLoader,
            aircraftId
          );
        } catch {
          dracoLoader.dispose();
        }
      }
    }
  } catch {
    // Missing or unreachable GLB -> silent fallback to procedural carbon X-frame
  }

  return buildProceduralCarbonQuad();
}

export async function createDroneModel(initialAircraftId: AircraftId = 'drone'): Promise<DroneModelHandle> {
  const root = new THREE.Group();
  root.name = 'FpvDroneRoot';

  let customYawDeg: CustomDroneYawDeg = 0;
  let effectsScene: THREE.Scene | null = null;
  let activeRig: InternalRig = await loadAircraftRig(initialAircraftId);
  activeRig.setYawDeg?.(customYawDeg);
  root.add(activeRig.container);

  const fpvCameraAnchor = activeRig.fpvAnchor.clone();

  const swapRig = (nextRig: InternalRig) => {
    root.remove(activeRig.container);
    activeRig.dispose();
    activeRig = nextRig;
    activeRig.setYawDeg?.(customYawDeg);
    if (effectsScene) {
      activeRig.setEffectsScene?.(effectsScene);
    }
    root.add(activeRig.container);
    fpvCameraAnchor.copy(activeRig.fpvAnchor);
    handle.isCustomModel = activeRig.isCustom;
    handle.modelName = activeRig.modelName;
    handle.aircraftId = activeRig.aircraftId;
    handle.chaseDistance = activeRig.chaseDistance;
    handle.chaseHeight = activeRig.chaseHeight;
  };

  const handle: DroneModelHandle = {
    root,
    fpvCameraAnchor,
    aircraftId: activeRig.aircraftId,
    chaseDistance: activeRig.chaseDistance,
    chaseHeight: activeRig.chaseHeight,
    isCustomModel: activeRig.isCustom,
    modelName: activeRig.modelName,
    update: (params: DroneModelUpdateParams) => {
      activeRig.update(params);
    },
    setCustomYawDeg: (deg: CustomDroneYawDeg) => {
      customYawDeg = deg;
      activeRig.setYawDeg?.(customYawDeg);
    },
    loadAircraft: async (id: AircraftId) => {
      if (handle.aircraftId === id && !handle.isCustomModel) {
        activeRig.clearTrails?.();
        return;
      }
      const nextRig = await loadAircraftRig(id);
      swapRig(nextRig);
    },
    setEffectsScene: (scene: THREE.Scene) => {
      effectsScene = scene;
      activeRig.setEffectsScene?.(scene);
    },
    clearTrails: () => {
      activeRig.clearTrails?.();
    },
    loadCustomFile: async (file: File) => {
      const ext = getFileExtension(file.name);
      if (ext !== '.glb' && ext !== '.gltf') {
        throw new Error(
          `Desteklenmeyen drone model formatı "${ext || file.name}". Lütfen .glb veya .gltf seçin.`
        );
      }

      const objectUrl = URL.createObjectURL(file);
      const { gltfLoader, dracoLoader } = createGltfLoaderPair();
      try {
        const gltf = await gltfLoader.loadAsync(objectUrl);
        const nextRig = buildNormalizedGltfAircraft(gltf.scene, file.name, true, dracoLoader, 'drone');
        swapRig(nextRig);
      } catch (err) {
        dracoLoader.dispose();
        throw err;
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    },
    resetToDefaultModel: async () => {
      const defaultRig = await loadAircraftRig('drone');
      swapRig(defaultRig);
    },
    dispose: () => {
      root.remove(activeRig.container);
      activeRig.dispose();
    },
  };

  return handle;
}
