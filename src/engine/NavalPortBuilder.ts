import * as THREE from 'three';
import type { Node } from 'three/webgpu';
import {
  Fn,
  abs,
  float,
  length,
  max,
  min,
  positionWorld,
  smoothstep as tslSmoothstep,
  uniform,
  vec2,
} from 'three/tsl';
import type { LightingPreset, MapBuildResult, MapTargetZone, MapVisualSettings, TrimeshColliderData } from './types';
import {
  configureTexture,
  createCanvas,
  createHelipadTextures,
  createMapAtmosphere,
  createRng,
  createTracker,
  finalizeProceduralResult,
  getAtmospherePreset,
  getNightEmissiveScale,
  populateInstancedMesh,
  type InstanceTransform,
} from './CityBuilder';
import {
  buildHeightfieldTrimesh,
  createGlbAssetPool,
  createInstancedMeshesFromGlb,
  placeHeroGlb,
} from './MapAssetHelper';
import {
  createMultiScaleGroundMaterial,
  createNightEmissiveInstancedMaterial,
  createNightLightPoolMaterial,
  createOceanNodeMaterial,
  createOceanUniformSet,
  updateOceanUniformSet,
} from './TacticalShaders';

const MAP_SIZE = 4500;
const PIER_Y = 3.2;
const BASE_URL = import.meta.env.BASE_URL;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function hash2D(ix: number, iz: number): number {
  const h = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return h - Math.floor(h);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

function fbm(x: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, z * freq) * amp;
    norm += amp;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / Math.max(1e-6, norm);
}

// Coastal headland & rocky offshore islands
const LIGHTHOUSE_ISLET = { x: 430, z: -340, radius: 74, topY: 15.5 };
const ISLAND_NORTH = { x: 1050, z: -680, radius: 245, peakY: 72 };
const ISLAND_SOUTH = { x: 920, z: 780, radius: 185, peakY: 54 };

function sampleIslandHeight(
  x: number,
  z: number,
  cx: number,
  cz: number,
  radius: number,
  peakY: number,
  flatTopRadius = 0,
  flatTopY = 0
): number {
  const d = Math.hypot(x - cx, z - cz);
  if (d > radius + 25) return -3.0;
  const n = fbm(x * 0.012 + 3.1, z * 0.012 - 5.4, 4);
  const shape = 1 - smoothstep(radius * 0.25, radius, d);
  let h = -3.0 + shape * (peakY * (0.68 + 0.52 * n) + 3.0);
  if (flatTopRadius > 0) {
    const capMask = 1 - smoothstep(flatTopRadius, flatTopRadius + 24, d);
    if (capMask > 0) {
      h = h * (1 - capMask) + flatTopY * capMask;
    }
  }
  return h;
}

function sampleCoastalHillHeight(x: number, z: number): number {
  if (x > -690) return -3.0;
  const inland = smoothstep(-690, -1040, x);
  const northSouthTaper = 1 - smoothstep(1450, 2220, Math.abs(z));
  const n = fbm(x * 0.0022 - 4.7, z * 0.0022 + 9.2, 4);
  const ridge = 1 - Math.abs(valueNoise2D(x * 0.0055, z * 0.0055) * 2 - 1);
  return -3.0 + inland * northSouthTaper * (48 + n * 68 + ridge * 24);
}

/**
 * Returns the surface elevation at (x, z) for the Naval Port map:
 * piers/apron (3.2m), coastal hills, offshore islands, or sea level (0m).
 */
export function sampleNavalSurfaceHeight(x: number, z: number): number {
  // Mainland apron
  if (x >= -680 && x <= -120 && z >= -820 && z <= 780) return PIER_Y;
  // Pier 1 (South Container Terminal)
  if (x >= -120 && x <= 160 && z >= 120 && z <= 290) return PIER_Y;
  // Pier 2 (Central Crane & Spawn Pier)
  if (x >= -120 && x <= 210 && z >= -90 && z <= 45) return PIER_Y;
  // Pier 3 (North Fuel Jetty)
  if (x >= -120 && x <= 180 && z >= -380 && z <= -250) return PIER_Y;

  const hIslet = sampleIslandHeight(
    x,
    z,
    LIGHTHOUSE_ISLET.x,
    LIGHTHOUSE_ISLET.z,
    LIGHTHOUSE_ISLET.radius,
    20,
    30,
    LIGHTHOUSE_ISLET.topY
  );
  const hN = sampleIslandHeight(x, z, ISLAND_NORTH.x, ISLAND_NORTH.z, ISLAND_NORTH.radius, ISLAND_NORTH.peakY);
  const hS = sampleIslandHeight(x, z, ISLAND_SOUTH.x, ISLAND_SOUTH.z, ISLAND_SOUTH.radius, ISLAND_SOUTH.peakY);
  const hCoast = sampleCoastalHillHeight(x, z);
  return Math.max(0, hIslet, hN, hS, hCoast);
}

function getOceanTint(preset: LightingPreset): number {
  switch (preset) {
    case 'daylight':
      return 0x0f4975;
    case 'overcast':
      return 0x243d4f;
    case 'night':
      return 0x051020;
    case 'sunset':
    default:
      return 0x102944;
  }
}

interface OceanAtmospherePreset {
  tint: number;
  skirtTint: THREE.Color;
  shaderOptions: {
    sunDir: THREE.Vector3;
    sheenColor: THREE.Color;
    sunColor: THREE.Color;
    sunSpecStrength: number;
    horizonColor: THREE.Color;
    zenithColor: THREE.Color;
    fresnelStrength: number;
  };
}

function getOceanAtmospherePreset(preset: LightingPreset): OceanAtmospherePreset {
  const p = getAtmospherePreset(preset);
  const tint = getOceanTint(preset);
  const baseColor = new THREE.Color(tint);

  switch (preset) {
    case 'daylight': {
      const horizonColor = p.fogColor.clone().lerp(p.antiHorizon, 0.45);
      return {
        tint,
        skirtTint: baseColor.clone().lerp(horizonColor, 0.14),
        shaderOptions: {
          sunDir: p.sunDir.clone(),
          sheenColor: p.antiHorizon.clone().lerp(p.mid, 0.35),
          sunColor: new THREE.Color(p.sunLightColor).lerp(p.goldenHorizon, 0.35),
          sunSpecStrength: 1.38,
          horizonColor,
          zenithColor: p.zenith.clone(),
          fresnelStrength: 0.78,
        },
      };
    }
    case 'overcast': {
      const horizonColor = p.fogColor.clone().lerp(p.antiHorizon, 0.38);
      return {
        tint,
        skirtTint: baseColor.clone().lerp(horizonColor, 0.18),
        shaderOptions: {
          sunDir: p.sunDir.clone(),
          sheenColor: p.mid.clone().lerp(p.antiHorizon, 0.5),
          sunColor: new THREE.Color(p.sunLightColor),
          sunSpecStrength: 0.24,
          horizonColor,
          zenithColor: p.zenith.clone(),
          fresnelStrength: 0.68,
        },
      };
    }
    case 'night': {
      const horizonColor = p.fogColor.clone().lerp(p.antiHorizon, 0.42);
      return {
        tint,
        skirtTint: baseColor.clone().lerp(horizonColor, 0.16),
        shaderOptions: {
          sunDir: p.sunDir.clone(),
          sheenColor: p.mid.clone().lerp(p.goldenHorizon, 0.35),
          sunColor: new THREE.Color(p.sunLightColor).lerp(p.goldenHorizon, 0.25),
          sunSpecStrength: 0.96,
          horizonColor,
          zenithColor: p.zenith.clone(),
          fresnelStrength: 0.74,
        },
      };
    }
    case 'sunset':
    default: {
      const horizonColor = p.fogColor.clone().lerp(p.warmHorizon, 0.32);
      return {
        tint,
        skirtTint: baseColor.clone().lerp(horizonColor, 0.16),
        shaderOptions: {
          sunDir: p.sunDir.clone(),
          sheenColor: p.antiHorizon.clone().lerp(p.warmHorizon, 0.45),
          sunColor: p.goldenHorizon.clone().lerp(new THREE.Color(p.sunLightColor), 0.45),
          sunSpecStrength: 1.72,
          horizonColor,
          zenithColor: p.zenith.clone(),
          fresnelStrength: 0.84,
        },
      };
    }
  }
}

const WARSHIP_SPECS: ReadonlyArray<{ x: number; z: number; rotY: number; moving: boolean }> = [
  { x: 75, z: -122, rotY: Math.PI / 2, moving: false },
  { x: 85, z: 78, rotY: Math.PI / 2, moving: false },
  { x: 560, z: -40, rotY: 0, moving: true },
  { x: 780, z: -460, rotY: 0, moving: true },
  { x: 680, z: 440, rotY: 0, moving: true },
];

/**
 * Builds a pure TSL 2D SDF mask for ocean foam hugging piers, mainland coast, islands, and warships.
 */
function buildNavalShoreFoamMask() {
  const sdBox = (
    p: Node<'vec2'>,
    cx: number,
    cz: number,
    hx: number,
    hz: number
  ) => {
    const q = abs(p.sub(vec2(cx, cz))).sub(vec2(hx, hz));
    return length(max(q, vec2(0.0, 0.0))).add(min(max(q.x, q.y), float(0.0)));
  };

  return Fn(() => {
    const p = positionWorld.xz;
    // Mainland apron & 3 piers
    const dMain = sdBox(p, -400, -20, 280, 800);
    const dPier1 = sdBox(p, 20, 205, 140, 85);
    const dPier2 = sdBox(p, 45, -22.5, 165, 67.5);
    const dPier3 = sdBox(p, 30, -315, 150, 65);
    const dCoast = max(p.x.sub(-690.0), float(0.0));

    // Offshore islands
    const dIslet = length(p.sub(vec2(LIGHTHOUSE_ISLET.x, LIGHTHOUSE_ISLET.z))).sub(
      LIGHTHOUSE_ISLET.radius * 0.86
    );
    const dNorth = length(p.sub(vec2(ISLAND_NORTH.x, ISLAND_NORTH.z))).sub(
      ISLAND_NORTH.radius * 0.88
    );
    const dSouth = length(p.sub(vec2(ISLAND_SOUTH.x, ISLAND_SOUTH.z))).sub(
      ISLAND_SOUTH.radius * 0.88
    );

    let d = min(min(dMain, dPier1), min(dPier2, dPier3));
    d = min(d, dCoast);
    d = min(d, min(dIslet, min(dNorth, dSouth)));

    // 5 warships (oriented box SDF)
    for (const ws of WARSHIP_SPECS) {
      const isEW = Math.abs(Math.sin(ws.rotY)) > 0.5;
      const dShip = sdBox(p, ws.x, ws.z, isEW ? 60 : 8.8, isEW ? 8.8 : 60);
      d = min(d, dShip);
    }

    return float(1.0).sub(tslSmoothstep(0.0, 9.0, max(d, float(0.0))));
  })();
}

function createDockConcreteTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = createRng(55213);
  const [canvas, ctx] = createCanvas(size, size);
  ctx.fillStyle = '#6c7075';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#53565b';
  ctx.lineWidth = 2;
  for (let i = 0; i < size; i += 64) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(size, i); ctx.stroke();
  }
  for (let i = 0; i < 4000; i++) {
    const v = 90 + Math.floor(rng() * 38);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 2})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  return configureTexture(canvas, 18, 22, true);
}

function createRunwayTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = createRng(88211);
  const [canvas, ctx] = createCanvas(size, size);
  ctx.fillStyle = '#292d33';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 5500; i++) {
    const v = 32 + Math.floor(rng() * 28);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  ctx.fillStyle = 'rgba(15,17,20,0.34)';
  ctx.fillRect(size * 0.37, 0, size * 0.26, size);
  return configureTexture(canvas, 2, 42, true);
}

function buildVertexColoredTerrain(
  width: number,
  depth: number,
  segX: number,
  segZ: number,
  offsetX: number,
  offsetZ: number,
  sampler: (wx: number, wz: number) => number
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);
  geo.translate(offsetX, 0, offsetZ);

  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, sampler(pos.getX(i), pos.getZ(i)));
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();

  const norm = geo.getAttribute('normal');
  const colors = new Float32Array(pos.count * 3);
  const colWet = new THREE.Color(0x4b473e);
  const colSand = new THREE.Color(0xa99b7c);
  const colRock = new THREE.Color(0x6e6a65);
  const colScrub = new THREE.Color(0x4d603d);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const slope = Math.max(0, 1 - norm.getY(i));
    tmp.copy(colWet);
    tmp.lerp(colSand, smoothstep(0.2, 2.2, y));
    tmp.lerp(colRock, Math.min(1, Math.max(smoothstep(3.5, 11, y) * 0.75, smoothstep(0.18, 0.38, slope))));
    const grassMask = smoothstep(8, 20, y) * (1 - smoothstep(0.18, 0.42, slope));
    tmp.lerp(colScrub, grassMask * 0.78);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Builds the 4500m × 4500m "Askeri Liman & Deniz Üssü" tactical naval port map with Draco GLB assets,
 * fly-through gantry cranes, container freestyle labyrinth, warships, fuel farm, coastal runway, and islands.
 */
export async function buildNavalPortMap(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): Promise<MapBuildResult> {
  const rng = createRng(20261229);
  const tracker = createTracker(scene, 'ProceduralMap_NavalPort');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  atmosphere.sunLight.shadow.camera.left = -320;
  atmosphere.sunLight.shadow.camera.right = 320;
  atmosphere.sunLight.shadow.camera.top = 320;
  atmosphere.sunLight.shadow.camera.bottom = -320;
  atmosphere.sunLight.shadow.camera.far = 2200;
  atmosphere.sunLight.shadow.camera.updateProjectionMatrix();

  const glbPool = createGlbAssetPool();
  const heroMeshes: THREE.Mesh[] = [];
  const dynamicInstancedMeshes: THREE.InstancedMesh[] = [];
  const trimeshColliders: TrimeshColliderData[] = [];

  const addBoxCollider = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    tracker.boxColliders.push({ x, y, z, hx: sx * 0.5, hy: sy * 0.5, hz: sz * 0.5 });
  };

  // Load all 6 Naval Draco GLB assets in parallel
  const [craneGlb, warshipGlb, fuelSiloGlb, warehouseGlb, lighthouseGlb, containerGlb] = await Promise.all([
    glbPool.load(`${BASE_URL}models/naval/port_crane.glb`),
    glbPool.load(`${BASE_URL}models/naval/warship.glb`),
    glbPool.load(`${BASE_URL}models/naval/fuel_silo.glb`),
    glbPool.load(`${BASE_URL}models/naval/warehouse_port.glb`),
    glbPool.load(`${BASE_URL}models/naval/lighthouse.glb`),
    glbPool.load(`${BASE_URL}models/naval/shipping_containers.glb`),
  ]);

  // =========================================================================
  // 1. SEA SURFACE (4500m × 4500m) + 16KM INFINITE OCEAN SKIRT (PURE TSL)
  // =========================================================================
  const initialOcean = getOceanAtmospherePreset(visual.lightingPreset);
  const oceanUniforms = createOceanUniformSet(
    initialOcean.shaderOptions.sheenColor,
    initialOcean.shaderOptions
  );

  const seaHandle = createOceanNodeMaterial({
    baseColor: initialOcean.tint,
    roughness: 0.13,
    metalness: 0.18,
    envMapIntensity: 1.6,
    sharedUniforms: oceanUniforms,
    shoreFoamMaskNode: buildNavalShoreFoamMask(),
  });
  const seaMat = tracker.trackMat(seaHandle.material);
  const seaMesh = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(MAP_SIZE, MAP_SIZE)), seaMat);
  seaMesh.rotation.x = -Math.PI / 2;
  seaMesh.position.y = 0;
  seaMesh.receiveShadow = true;
  tracker.root.add(seaMesh);

  const seaSkirtHandle = createOceanNodeMaterial({
    baseColor: initialOcean.skirtTint,
    roughness: 0.22,
    metalness: 0.16,
    envMapIntensity: 1.35,
    sharedUniforms: oceanUniforms,
  });
  const seaSkirtMat = tracker.trackMat(seaSkirtHandle.material);
  const seaSkirt = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(16000, 16000)), seaSkirtMat);
  seaSkirt.rotation.x = -Math.PI / 2;
  seaSkirt.position.y = -0.06;
  tracker.root.add(seaSkirt);

  // Full 4500m × 4500m sea floor slab collider (extends beyond PhysicsWorld's ±1600m default slab)
  addBoxCollider(0, -0.6, 0, MAP_SIZE, 1.2, MAP_SIZE);

  // Shared materials (dual-scale TSL concrete & alpine rock)
  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const dockTex = tracker.trackTex(createDockConcreteTexture());
  const dockMat = tracker.trackMat(
    createMultiScaleGroundMaterial({
      archetype: 'port_concrete',
      map: dockTex,
      baseRepeat: 12,
      roughness: 0.84,
      metalness: 0.06,
    })
  );
  const seawallMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x4b4e52, roughness: 0.92, metalness: 0.05 })
  );
  const darkSteelMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3a434e, roughness: 0.52, metalness: 0.62 })
  );
  const darkGlassMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x162230, roughness: 0.2, metalness: 0.76 })
  );
  const hdrLightMat = tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const uNightLightScale = uniform(getNightEmissiveScale(visual.lightingPreset));
  const nightEmissiveMat = tracker.trackMat(
    createNightEmissiveInstancedMaterial(uNightLightScale)
  );
  const lightPoolMat = tracker.trackMat(createNightLightPoolMaterial(uNightLightScale));
  const islandMat = tracker.trackMat(
    createMultiScaleGroundMaterial({
      archetype: 'alpine_rock',
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
    })
  );

  const beaconPositions: THREE.Vector3[] = [];
  const staticLightItems: InstanceTransform[] = [];
  const lightPoleItems: InstanceTransform[] = [];
  const lightPoolItems: InstanceTransform[] = [];
  const markingItems: InstanceTransform[] = [];

  // =========================================================================
  // 2. CONCRETE PORT MAINLAND, 3 NAVAL PIERS & COASTAL JET RUNWAY
  // =========================================================================
  const addPierSlab = (x0: number, x1: number, z0: number, z1: number) => {
    const w = x1 - x0;
    const d = z1 - z0;
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const h = PIER_Y + 1.0; // sits from y = -1.0 to +3.2m
    const slab = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(w, h, d)), dockMat);
    slab.position.set(cx, PIER_Y - h * 0.5, cz);
    slab.receiveShadow = true;
    tracker.root.add(slab);
    addBoxCollider(cx, PIER_Y - h * 0.5, cz, w, h, d);

    // Subtle yellow safety curb edge stripe on seawall tops
    const curbMatColor = new THREE.Color(0xd9a938);
    markingItems.push({ x: x1 - 0.6, y: PIER_Y + 0.05, z: cz, sx: 1.0, sy: 0.06, sz: d, color: curbMatColor });
    markingItems.push({ x: cx, y: PIER_Y + 0.05, z: z0 + 0.6, sx: w, sy: 0.06, sz: 1.0, color: curbMatColor });
    markingItems.push({ x: cx, y: PIER_Y + 0.05, z: z1 - 0.6, sx: w, sy: 0.06, sz: 1.0, color: curbMatColor });
  };

  addPierSlab(-680, -120, -820, 780); // Mainland port apron
  addPierSlab(-120, 160, 120, 290); // Pier 1: South Container Terminal
  addPierSlab(-120, 210, -90, 45); // Pier 2: Central Naval & Crane Pier
  addPierSlab(-120, 180, -380, -250); // Pier 3: North Fuel Jetty

  // Coastal Jet Runway (1400m × 44m at x = -560) — dual-scale TSL asphalt
  const runwayX = -560;
  const runwayZ = -20;
  const runwayLen = 1400;
  const runwayW = 44;
  const runwayTex = tracker.trackTex(createRunwayTexture());
  const runwayMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(runwayW, runwayLen)),
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'runway_asphalt',
        map: runwayTex,
        preserveMapUv: true,
        roughness: 0.82,
        metalness: 0.08,
      })
    )
  );
  runwayMesh.rotation.x = -Math.PI / 2;
  runwayMesh.position.set(runwayX, PIER_Y + 0.08, runwayZ);
  runwayMesh.receiveShadow = true;
  tracker.root.add(runwayMesh);

  const whiteMark = new THREE.Color(0xe6e4de);
  const yellowMark = new THREE.Color(0xdca834);
  const whiteRunwayLight = new THREE.Color(2.6, 2.55, 2.35);
  const amberLight = new THREE.Color(2.9, 1.65, 0.35);
  const sodiumLight = new THREE.Color(3.2, 1.85, 0.45);
  const sodiumPoolCol = new THREE.Color(1.0, 0.62, 0.22);
  const greenLight = new THREE.Color(0.35, 3.0, 0.95);
  const redLight = new THREE.Color(3.2, 0.25, 0.18);
  const cyanWinLight = new THREE.Color(1.2, 2.2, 2.5);
  const warmWorkLight = new THREE.Color(2.6, 1.75, 0.65);

  for (const tz of [runwayZ - runwayLen * 0.5 + 24, runwayZ + runwayLen * 0.5 - 24]) {
    for (let sx = -16; sx <= 16; sx += 4) {
      if (Math.abs(sx) < 2) continue;
      markingItems.push({ x: runwayX + sx, y: PIER_Y + 0.11, z: tz, sx: 1.8, sy: 0.03, sz: 18, color: whiteMark });
    }
  }
  for (let z = runwayZ - runwayLen * 0.5 + 60; z <= runwayZ + runwayLen * 0.5 - 60; z += 40) {
    markingItems.push({ x: runwayX, y: PIER_Y + 0.11, z, sx: 0.7, sy: 0.03, sz: 18, color: whiteMark });
  }
  for (const ex of [-runwayW * 0.5 + 1.4, runwayW * 0.5 - 1.4]) {
    markingItems.push({ x: runwayX + ex, y: PIER_Y + 0.11, z: runwayZ, sx: 0.55, sy: 0.03, sz: runwayLen - 16, color: yellowMark });
  }
  // Runway edge white/amber lights (last 300m warning zone in amber)
  for (let z = runwayZ - runwayLen * 0.5; z <= runwayZ + runwayLen * 0.5; z += 50) {
    const isWarn = Math.abs(z - runwayZ) > runwayLen * 0.5 - 300;
    const col = isWarn ? amberLight : whiteRunwayLight;
    staticLightItems.push(
      { x: runwayX - runwayW * 0.5 - 2.4, y: PIER_Y + 0.55, z, sx: 0.72, sy: 0.72, sz: 0.72, color: col },
      { x: runwayX + runwayW * 0.5 + 2.4, y: PIER_Y + 0.55, z, sx: 0.72, sy: 0.72, sz: 0.72, color: col }
    );
  }
  // Threshold green bars & red approach lines at both ends
  for (const tz of [runwayZ - runwayLen * 0.5, runwayZ + runwayLen * 0.5]) {
    for (let sx = -20; sx <= 20; sx += 5) {
      staticLightItems.push({ x: runwayX + sx, y: PIER_Y + 0.48, z: tz, sx: 0.75, sy: 0.6, sz: 0.75, color: greenLight });
    }
    const dir = tz < runwayZ ? -1 : 1;
    for (let d = 18; d <= 90; d += 18) {
      const az = tz + dir * d;
      staticLightItems.push({ x: runwayX, y: PIER_Y + 0.55, z: az, sx: 4.8, sy: 0.55, sz: 0.72, color: redLight });
    }
  }

  // Sharp-Edged Port Control Tower (x = -468, z = 45) with HDR glowing night windows
  const towerX = -468;
  const towerZ = 45;
  const towerBase = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(12, 7, 12)), seawallMat);
  towerBase.position.set(towerX, PIER_Y + 3.5, towerZ);
  towerBase.receiveShadow = true;
  const towerShaft = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(6.8, 18, 6.8)), seawallMat);
  towerShaft.position.set(towerX, PIER_Y + 16, towerZ);
  towerShaft.receiveShadow = true;
  const towerCab = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(11.6, 4.2, 11.6)), darkGlassMat);
  towerCab.position.set(towerX, PIER_Y + 27.1, towerZ);
  const towerRoof = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(12.8, 1.2, 12.8)), darkSteelMat);
  towerRoof.position.set(towerX, PIER_Y + 29.8, towerZ);
  tracker.root.add(towerBase, towerShaft, towerCab, towerRoof);
  heroMeshes.push(towerBase, towerShaft, towerCab, towerRoof);
  addBoxCollider(towerX, PIER_Y + 3.5, towerZ, 12, 7, 12);
  addBoxCollider(towerX, PIER_Y + 16, towerZ, 6.8, 18, 6.8);
  addBoxCollider(towerX, PIER_Y + 27.6, towerZ, 12.8, 5.4, 12.8);
  beaconPositions.push(new THREE.Vector3(towerX, PIER_Y + 31.2, towerZ));
  staticLightItems.push(
    { x: towerX, y: PIER_Y + 27.1, z: towerZ + 5.9, sx: 10.2, sy: 1.7, sz: 0.22, color: cyanWinLight },
    { x: towerX, y: PIER_Y + 27.1, z: towerZ - 5.9, sx: 10.2, sy: 1.7, sz: 0.22, color: cyanWinLight },
    { x: towerX + 5.9, y: PIER_Y + 27.1, z: towerZ, sx: 0.22, sy: 1.7, sz: 10.2, color: cyanWinLight },
    { x: towerX - 5.9, y: PIER_Y + 27.1, z: towerZ, sx: 0.22, sy: 1.7, sz: 10.2, color: cyanWinLight },
    { x: towerX, y: PIER_Y + 16, z: towerZ + 3.5, sx: 2.2, sy: 1.1, sz: 0.2, color: warmWorkLight },
    { x: towerX, y: PIER_Y + 20, z: towerZ + 3.5, sx: 2.2, sy: 1.1, sz: 0.2, color: warmWorkLight }
  );

  // Pier sodium floodlight poles & ground additive light pools (zero PointLight cost!)
  const addFloodlightPole = (px: number, pz: number, poolSize = 20) => {
    lightPoleItems.push({ x: px, y: PIER_Y + 7.0, z: pz, sx: 0.55, sy: 14.0, sz: 0.55 });
    staticLightItems.push({ x: px, y: PIER_Y + 14.25, z: pz, sx: 2.4, sy: 0.55, sz: 1.2, color: sodiumLight });
    lightPoolItems.push({ x: px, y: PIER_Y + 0.09, z: pz, sx: poolSize, sy: 1, sz: poolSize, color: sodiumPoolCol });
  };
  for (let z = -740; z <= 720; z += 95) {
    addFloodlightPole(-126, z, 24);
  }
  for (const px of [-90, -20, 50, 120]) {
    addFloodlightPole(px, 126, 18);
    addFloodlightPole(px, 284, 18);
    addFloodlightPole(px, 40, 18);
    addFloodlightPole(px, -372, 18);
  }

  // Central Spawn Helipad on Pier 2 at (0, 3.28, 22)
  const helipadTex = createHelipadTextures('#0ea5e9');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);
  const getHelipadEmissive = (preset: LightingPreset) =>
    preset === 'night' ? 2.1 : preset === 'sunset' ? 1.45 : preset === 'overcast' ? 0.45 : 0.25;
  const helipadMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: helipadTex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: helipadTex.emissiveMap,
      emissiveIntensity: getHelipadEmissive(visual.lightingPreset),
      roughness: 0.55,
    })
  );
  const helipadMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(24, 24)),
    helipadMat
  );
  helipadMesh.rotation.x = -Math.PI / 2;
  helipadMesh.position.set(0, PIER_Y + 0.09, 22);
  helipadMesh.receiveShadow = true;
  tracker.root.add(helipadMesh);
  // 12 green/cyan perimeter HDR lights around Pier 2 spawn helipad
  for (const offset of [-8, 0, 8]) {
    staticLightItems.push(
      { x: offset, y: PIER_Y + 0.42, z: 10, sx: 0.65, sy: 0.5, sz: 0.65, color: greenLight },
      { x: offset, y: PIER_Y + 0.42, z: 34, sx: 0.65, sy: 0.5, sz: 0.65, color: greenLight },
      { x: -12, y: PIER_Y + 0.42, z: 22 + offset, sx: 0.65, sy: 0.5, sz: 0.65, color: cyanWinLight },
      { x: 12, y: PIER_Y + 0.42, z: 22 + offset, sx: 0.65, sy: 0.5, sz: 0.65, color: cyanWinLight }
    );
  }

  // =========================================================================
  // 3. COASTAL RIDGE & ROCKY OFFSHORE ISLANDS (+ RAPIER TRIMESHES)
  // =========================================================================
  const coastGeo = tracker.trackGeo(
    buildVertexColoredTerrain(1600, 4500, 42, 96, -1480, 0, sampleCoastalHillHeight)
  );
  const coastMesh = new THREE.Mesh(coastGeo, islandMat);
  coastMesh.receiveShadow = true;
  tracker.root.add(coastMesh);
  trimeshColliders.push(buildHeightfieldTrimesh(1600, 4500, 28, 56, sampleCoastalHillHeight, -1480, 0));

  const addIsland = (cx: number, cz: number, radius: number, peakY: number, flatTopR = 0, flatTopY = 0) => {
    const span = radius * 2.3;
    const sampler = (wx: number, wz: number) =>
      sampleIslandHeight(wx, wz, cx, cz, radius, peakY, flatTopR, flatTopY);
    const geo = tracker.trackGeo(buildVertexColoredTerrain(span, span, 36, 36, cx, cz, sampler));
    const mesh = new THREE.Mesh(geo, islandMat);
    mesh.receiveShadow = true;
    tracker.root.add(mesh);
    trimeshColliders.push(buildHeightfieldTrimesh(span, span, 22, 22, sampler, cx, cz));
  };

  addIsland(LIGHTHOUSE_ISLET.x, LIGHTHOUSE_ISLET.z, LIGHTHOUSE_ISLET.radius, 20, 30, LIGHTHOUSE_ISLET.topY);
  addIsland(ISLAND_NORTH.x, ISLAND_NORTH.z, ISLAND_NORTH.radius, ISLAND_NORTH.peakY);
  addIsland(ISLAND_SOUTH.x, ISLAND_SOUTH.z, ISLAND_SOUTH.radius, ISLAND_SOUTH.peakY);

  // =========================================================================
  // 4. PORT GANTRY CRANES (7 FLY-THROUGH CRANES WITH SPLIT COLLIDERS)
  // =========================================================================
  const cranePlacements: ReadonlyArray<{ x: number; z: number; rotY: number }> = [
    // Pier 2 thrilling 250m multi-crane fly-through tunnel!
    { x: -40, z: -62, rotY: 0 },
    { x: 35, z: -62, rotY: 0 },
    { x: 110, z: -62, rotY: 0 },
    { x: 175, z: -62, rotY: 0 },
    // Pier 1 quay cranes
    { x: -20, z: 145, rotY: 0 },
    { x: 55, z: 145, rotY: 0 },
    { x: 130, z: 145, rotY: 0 },
  ];
  const fallbackCraneMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd99b26, roughness: 0.55, metalness: 0.45 })
  );
  for (const cp of cranePlacements) {
    if (craneGlb) {
      placeHeroGlb(craneGlb, { x: cp.x, y: PIER_Y, z: cp.z }, cp.rotY, 1.0, tracker.root, heroMeshes, visual.shadowsEnabled, true);
    } else {
      const legA = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(11.5, 22, 3.2)), fallbackCraneMat);
      legA.position.set(cp.x, PIER_Y + 11, cp.z - 17);
      const legB = legA.clone();
      legB.position.set(cp.x, PIER_Y + 11, cp.z + 17);
      const beam = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(11, 5.5, 36.5)), fallbackCraneMat);
      beam.position.set(cp.x, PIER_Y + 24.5, cp.z);
      tracker.root.add(legA, legB, beam);
    }
    // Split colliders matching port_crane.glb (13.44m X × 36.43m Z × 28m Y, open portal Y=0..20m!)
    if (Math.abs(Math.sin(cp.rotY)) < 0.5) {
      addBoxCollider(cp.x, PIER_Y + 11, cp.z - 17.0, 12.5, 22, 3.6);
      addBoxCollider(cp.x, PIER_Y + 11, cp.z + 17.0, 12.5, 22, 3.6);
      addBoxCollider(cp.x, PIER_Y + 24.5, cp.z, 11.0, 7.0, 36.5);
    } else {
      addBoxCollider(cp.x - 17.0, PIER_Y + 11, cp.z, 3.6, 22, 12.5);
      addBoxCollider(cp.x + 17.0, PIER_Y + 11, cp.z, 3.6, 22, 12.5);
      addBoxCollider(cp.x, PIER_Y + 24.5, cp.z, 36.5, 7.0, 11.0);
    }
    beaconPositions.push(new THREE.Vector3(cp.x, PIER_Y + 28.6, cp.z));
    // Steady aviation obstruction warning lamps at gantry boom ends + warm under-portal worklights
    staticLightItems.push(
      { x: cp.x, y: PIER_Y + 26.8, z: cp.z - 17.2, sx: 0.85, sy: 0.85, sz: 0.85, color: redLight },
      { x: cp.x, y: PIER_Y + 26.8, z: cp.z + 17.2, sx: 0.85, sy: 0.85, sz: 0.85, color: redLight },
      { x: cp.x, y: PIER_Y + 20.6, z: cp.z, sx: 8.5, sy: 0.4, sz: 1.2, color: warmWorkLight }
    );
  }

  // =========================================================================
  // 5. WARSHIPS / FRIGATES (2 DOCKED + 3 OFFSHORE, CARDINAL ORIENTATIONS)
  // =========================================================================
  const warshipSpecs = WARSHIP_SPECS;
  const wakeMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({ color: 0xdbeafe, transparent: true, opacity: 0.36, depthWrite: false })
  );
  const wakeMeshes: THREE.Mesh[] = [];
  const fallbackHullMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x56606b, roughness: 0.58, metalness: 0.35 })
  );
  const bridgeWinLight = new THREE.Color(2.2, 1.7, 0.9);
  const mastWhiteLight = new THREE.Color(2.5, 2.6, 2.8);
  for (const ws of warshipSpecs) {
    if (warshipGlb) {
      placeHeroGlb(warshipGlb, { x: ws.x, y: 0, z: ws.z }, ws.rotY, 1.0, tracker.root, heroMeshes, visual.shadowsEnabled, true);
    } else {
      const grp = new THREE.Group();
      grp.position.set(ws.x, 0, ws.z);
      grp.rotation.y = ws.rotY;
      const hull = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(17, 9, 120)), fallbackHullMat);
      hull.position.y = 4.5;
      const bridge = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(11, 18, 32)), fallbackHullMat);
      bridge.position.set(0, 17, -6);
      grp.add(hull, bridge);
      tracker.root.add(grp);
    }

    const isEW = Math.abs(Math.sin(ws.rotY)) > 0.5;
    addBoxCollider(ws.x, 5.0, ws.z, isEW ? 122 : 17.5, 10, isEW ? 17.5 : 122);
    addBoxCollider(ws.x, 19.0, ws.z, isEW ? 38 : 13.0, 18, isEW ? 13.0 : 38);

    if (ws.moving) {
      const wake = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(24, 150)), wakeMat);
      wake.rotation.x = -Math.PI / 2;
      wake.rotation.z = isEW ? Math.PI / 2 : 0;
      wake.position.set(ws.x, 0.14, ws.z + 115);
      tracker.root.add(wake);
      wakeMeshes.push(wake);
    }
    beaconPositions.push(new THREE.Vector3(ws.x, 38.5, ws.z));

    // Oriented ship bridge windows, port/starboard nav lamps, masthead lamp & stern helipad ring lights
    const cosR = Math.cos(ws.rotY);
    const sinR = Math.sin(ws.rotY);
    const pushShipLight = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, color: THREE.Color) => {
      staticLightItems.push({
        x: ws.x + lx * cosR + lz * sinR,
        y: ly,
        z: ws.z - lx * sinR + lz * cosR,
        sx,
        sy,
        sz,
        ry: ws.rotY,
        color,
      });
    };
    pushShipLight(0, 18.2, -22.2, 8.8, 1.35, 0.45, bridgeWinLight);
    pushShipLight(-6.8, 18.2, -8, 0.45, 1.35, 16.0, bridgeWinLight);
    pushShipLight(6.8, 18.2, -8, 0.45, 1.35, 16.0, bridgeWinLight);
    pushShipLight(-8.6, 10.6, -12, 0.85, 0.85, 0.85, redLight);
    pushShipLight(8.6, 10.6, -12, 0.85, 0.85, 0.85, greenLight);
    pushShipLight(0, 34.2, -6, 0.9, 0.9, 0.9, mastWhiteLight);
    for (const hz of [36, 44, 52]) {
      pushShipLight(-6.2, 9.6, hz, 0.65, 0.55, 0.65, greenLight);
      pushShipLight(6.2, 9.6, hz, 0.65, 0.55, 0.65, greenLight);
    }
    pushShipLight(-3.0, 9.6, 54, 0.65, 0.55, 0.65, amberLight);
    pushShipLight(3.0, 9.6, 54, 0.65, 0.55, 0.65, amberLight);
  }

  // =========================================================================
  // 6. FUEL SILO FARM & PIPE RACKS (MAINLAND + PIER 3)
  // =========================================================================
  const siloCoords: ReadonlyArray<[number, number]> = [
    // Mainland Fuel Farm (7 silos)
    [-345, -460], [-290, -460], [-235, -460],
    [-345, -405], [-290, -405], [-235, -405],
    [-290, -350],
    // Pier 3 Fuel Jetty (3 silos)
    [20, -315], [75, -315], [130, -315],
  ];
  const siloItems: InstanceTransform[] = siloCoords.map(([x, z], i) => ({
    x,
    y: PIER_Y,
    z,
    sx: 1,
    sy: 1,
    sz: 1,
    ry: (i % 4) * (Math.PI * 0.5),
  }));
  if (fuelSiloGlb) {
    const meshes = createInstancedMeshesFromGlb(fuelSiloGlb, siloItems, visual.shadowsEnabled, true);
    for (const m of meshes) {
      dynamicInstancedMeshes.push(m);
      tracker.root.add(m);
    }
  } else {
    const cylGeo = tracker.trackGeo(new THREE.CylinderGeometry(9.5, 9.5, 16, 18));
    const tankMat = tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xc2c6cc, roughness: 0.55, metalness: 0.45 }));
    const m = populateInstancedMesh(cylGeo, tankMat, siloItems.map((it) => ({ ...it, y: PIER_Y + 8 })), true, true);
    tracker.shadowCastersPrimary.push(m);
    tracker.root.add(m);
  }
  for (const [x, z] of siloCoords) {
    addBoxCollider(x, PIER_Y + 8.3, z, 19.5, 16.6, 19.5);
  }
  // Connecting elevated fuel pipe rack between Mainland Fuel Farm and Pier 3
  const pipeRack = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(360, 1.4, 2.2)), darkSteelMat);
  pipeRack.position.set(-55, PIER_Y + 2.8, -338);
  tracker.root.add(pipeRack);
  addBoxCollider(-55, PIER_Y + 2.8, -338, 360, 1.8, 2.5);

  // Low concrete bund perimeter around mainland fuel farm
  const bundWalls: ReadonlyArray<[number, number, number, number]> = [
    [-290, -488, 172, 2.0],
    [-290, -328, 172, 2.0],
    [-376, -408, 2.0, 160],
    [-204, -408, 2.0, 160],
  ];
  for (const [bx, bz, bw, bd] of bundWalls) {
    const wall = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(bw, 2.6, bd)), seawallMat);
    wall.position.set(bx, PIER_Y + 1.3, bz);
    tracker.root.add(wall);
    addBoxCollider(bx, PIER_Y + 1.3, bz, bw, 2.6, bd);
  }

  // =========================================================================
  // 7. PORT LOGISTICS WAREHOUSES (5 ALONG MAINLAND QUAY)
  // =========================================================================
  const warehouseZs = [-240, -100, 40, 185, 330];
  for (const wz of warehouseZs) {
    if (warehouseGlb) {
      placeHeroGlb(
        warehouseGlb,
        { x: -235, y: PIER_Y, z: wz },
        0,
        1.0,
        tracker.root,
        heroMeshes,
        visual.shadowsEnabled,
        true
      );
    } else {
      const box = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(42, 16, 58)), seawallMat);
      box.position.set(-235, PIER_Y + 8, wz);
      tracker.root.add(box);
    }
    addBoxCollider(-235, PIER_Y + 8.5, wz, 42, 17, 58);
    // Loading bay sodium lamps & ground light pool facing the quay
    staticLightItems.push({ x: -213, y: PIER_Y + 12.2, z: wz, sx: 0.6, sy: 0.75, sz: 5.5, color: sodiumLight });
    lightPoolItems.push({ x: -206, y: PIER_Y + 0.09, z: wz, sx: 18, sy: 1, sz: 18, color: sodiumPoolCol });
  }

  // =========================================================================
  // 8. LIGHTHOUSE + ROTATING GOLDEN LIGHT BEAM ON HEADLAND ISLET
  // =========================================================================
  const lhX = LIGHTHOUSE_ISLET.x;
  const lhZ = LIGHTHOUSE_ISLET.z;
  const lhY = LIGHTHOUSE_ISLET.topY;
  if (lighthouseGlb) {
    placeHeroGlb(lighthouseGlb, { x: lhX, y: lhY - 0.6, z: lhZ }, 0, 1.0, tracker.root, heroMeshes, visual.shadowsEnabled, true);
    // Tower + Keeper's house colliders aligned with lighthouse.glb sub-meshes
    addBoxCollider(lhX - 3.3, lhY + 17, lhZ + 0.4, 11, 34, 11);
    addBoxCollider(lhX + 8.5, lhY + 10.5, lhZ + 0.9, 19.5, 15.5, 17.0);
  } else {
    const lhMat = tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xeae6df, roughness: 0.7 }));
    const tower = new THREE.Mesh(tracker.trackGeo(new THREE.CylinderGeometry(2.6, 5.2, 34, 14)), lhMat);
    tower.position.set(lhX, lhY + 17, lhZ);
    tracker.root.add(tower);
    addBoxCollider(lhX, lhY + 17, lhZ, 12, 34, 12);
  }
  const lanternX = lighthouseGlb ? lhX - 3.2 : lhX;
  const lanternZ = lighthouseGlb ? lhZ + 0.6 : lhZ;
  const lanternY = lighthouseGlb ? lhY + 33.4 : lhY + 31.5;
  beaconPositions.push(new THREE.Vector3(lanternX, lhY + 35.8, lanternZ));
  staticLightItems.push({
    x: lanternX,
    y: lanternY,
    z: lanternZ,
    sx: 1.8,
    sy: 2.4,
    sz: 1.8,
    color: new THREE.Color(3.6, 2.6, 1.0),
  });

  // Rotating volumetric lighthouse light cones
  const beamGroup = new THREE.Group();
  beamGroup.position.set(lanternX, lanternY, lanternZ);
  const beamGeo = tracker.trackGeo(new THREE.ConeGeometry(16, 220, 16, 1, true));
  beamGeo.rotateX(Math.PI / 2);
  beamGeo.translate(0, 0, 110);
  const beamMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffe4a1,
      transparent: true,
      opacity: visual.lightingPreset === 'night' ? 0.26 : 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const beamA = new THREE.Mesh(beamGeo, beamMat);
  const beamB = new THREE.Mesh(beamGeo, beamMat);
  beamB.rotation.y = Math.PI;
  beamGroup.add(beamA, beamB);
  beamGroup.visible = visual.lightingPreset === 'night' || visual.lightingPreset === 'sunset';
  tracker.root.add(beamGroup);

  // =========================================================================
  // 9. SHIPPING CONTAINER FPV FREESTYLE & KAMIKAZE LABYRINTH (140+ INSTANCES)
  // =========================================================================
  const containerPalette = [
    new THREE.Color(0xc24134), // cargo red
    new THREE.Color(0x1f4e79), // maritime navy
    new THREE.Color(0x2d7d63), // seafoam green
    new THREE.Color(0xd18a2c), // ochre yellow
    new THREE.Color(0x4b5563), // steel slate
    new THREE.Color(0x9a4e36), // weathered rust
    new THREE.Color(0x2b6cb0), // cobalt blue
  ];
  const containerItems: InstanceTransform[] = [];
  const C_LEN = 12.2;
  const C_WID = 2.6;
  const C_HGT = 2.9;

  const pushContainer = (x: number, stackLevel: number, z: number, ry: number) => {
    const baseY = PIER_Y + stackLevel * C_HGT;
    containerItems.push({
      x,
      y: baseY,
      z,
      sx: 1,
      sy: 1,
      sz: 1,
      ry,
      color: containerPalette[Math.floor(rng() * containerPalette.length)],
    });
    const rot90 = Math.abs(Math.sin(ry)) > 0.5;
    addBoxCollider(
      x,
      baseY + C_HGT * 0.5,
      z,
      rot90 ? C_WID : C_LEN,
      C_HGT,
      rot90 ? C_LEN : C_WID
    );
  };

  // Pier 1 Container Labyrinth (east-west rows with slalom gaps & bridged arches)
  for (let row = 0; row < 6; row++) {
    const rz = 176 + row * 18.5;
    for (let col = 0; col < 10; col++) {
      const rx = -88 + col * 24.5;
      // Leave rhythmic freestyle slalom gaps
      if ((row + col) % 4 === 1 && row > 0 && row < 5) continue;
      const stack = 1 + Math.floor(rng() * 3);
      for (let s = 0; s < stack; s++) {
        pushContainer(rx, s, rz, 0);
      }
    }
  }
  // Overhead bridged container arches on Pier 1 (elevated at level 2 for diving underneath!)
  for (const ax of [-50, 22, 96]) {
    pushContainer(ax, 2, 204, Math.PI / 2);
    pushContainer(ax + 12, 2, 240, Math.PI / 2);
  }

  // Mainland Container Yard (south of warehouses, structured maze)
  for (let row = 0; row < 7; row++) {
    const rz = 262 + row * 24;
    for (let col = 0; col < 7; col++) {
      const rx = -380 + col * 28;
      if ((row * 3 + col) % 5 === 2) continue;
      const ry = (row + col) % 3 === 0 ? Math.PI / 2 : 0;
      const stack = 1 + (rng() < 0.6 ? 1 : 0) + (rng() < 0.3 ? 1 : 0);
      for (let s = 0; s < stack; s++) {
        pushContainer(rx, s, rz, ry);
      }
    }
  }

  if (containerGlb) {
    const meshes = createInstancedMeshesFromGlb(containerGlb, containerItems, visual.shadowsEnabled, true, true, glbPool);
    for (const m of meshes) {
      dynamicInstancedMeshes.push(m);
      tracker.root.add(m);
    }
  } else {
    const fallbackContMat = tracker.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.32 })
    );
    const m = populateInstancedMesh(
      unitBoxGeo,
      fallbackContMat,
      containerItems.map((it) => {
        const rot90 = Math.abs(Math.sin(it.ry ?? 0)) > 0.5;
        return {
          ...it,
          y: it.y + C_HGT * 0.5,
          sx: rot90 ? C_WID : C_LEN,
          sy: C_HGT,
          sz: rot90 ? C_LEN : C_WID,
        };
      }),
      true,
      true
    );
    tracker.shadowCastersPrimary.push(m);
    tracker.root.add(m);
  }

  // Markings, floodlight poles, additive ground light pools, preset-gated HDR lights & beacons
  const markingMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 })),
    markingItems,
    false,
    true
  );
  const lightPoleMesh = populateInstancedMesh(unitBoxGeo, darkSteelMat, lightPoleItems, false, true);
  const poolGeo = tracker.trackGeo(new THREE.PlaneGeometry(1, 1));
  poolGeo.rotateX(-Math.PI / 2);
  const lightPoolMesh = populateInstancedMesh(poolGeo, lightPoolMat, lightPoolItems, false, false);
  lightPoolMesh.visible = visual.lightingPreset === 'night' || visual.lightingPreset === 'sunset';
  const staticLightMesh = populateInstancedMesh(unitBoxGeo, nightEmissiveMat, staticLightItems, false, false);
  const beaconMesh = populateInstancedMesh(
    unitBoxGeo,
    hdrLightMat,
    beaconPositions.map((p) => ({ x: p.x, y: p.y, z: p.z, sx: 1.0, sy: 1.0, sz: 1.0, color: new THREE.Color(2.8, 0.2, 0.16) })),
    false,
    false
  );
  tracker.root.add(markingMesh, lightPoleMesh, lightPoolMesh, staticLightMesh, beaconMesh);

  const targetZones: MapTargetZone[] = [
    {
      name: 'Liman Yakıt Çiftliği',
      x: -285,
      z: -410,
      radius: 105,
      sampleHeight: sampleNavalSurfaceHeight,
      surface: 'ground',
      variantHint: 'depot',
    },
    {
      name: 'Konteyner Labirenti',
      x: 30,
      z: 225,
      radius: 115,
      sampleHeight: sampleNavalSurfaceHeight,
      surface: 'ground',
    },
    {
      name: 'Rıhtım Deniz Görevi',
      x: 110,
      z: -155,
      radius: 75,
      elevationY: 0,
      surface: 'water',
      variantHint: 'vessel',
    },
    {
      name: 'Açık Deniz Fırkateyni (Merkez)',
      x: 560,
      z: -40,
      radius: 115,
      elevationY: 0,
      surface: 'water',
      variantHint: 'vessel',
    },
    {
      name: 'Açık Deniz Fırkateyni (Kuzey)',
      x: 780,
      z: -460,
      radius: 115,
      elevationY: 0,
      surface: 'water',
      variantHint: 'vessel',
    },
    {
      name: 'Liman Depo Sahası',
      x: -235,
      z: -30,
      radius: 120,
      sampleHeight: sampleNavalSurfaceHeight,
      surface: 'ground',
    },
  ];

  let waveTime = 0;
  const baseResult = finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: PIER_Y + 8.8, z: 22 },
    visual,
    beaconMesh,
    beaconPositions.map(() => rng() * Math.PI * 2),
    [2.8, 0.2, 0.16],
    (dt) => {
      waveTime += dt;
      oceanUniforms.uTime.value = waveTime;
      beamGroup.rotation.y += dt * 0.42;
      const wakePulse = 0.28 + 0.12 * Math.sin(waveTime * 2.1);
      wakeMat.opacity = wakePulse;
      void wakeMeshes;
    },
    targetZones
  );

  return {
    ...baseResult,
    trimeshColliders,
    setVisualSettings: (opts: MapVisualSettings) => {
      baseResult.setVisualSettings(opts);
      const nextOcean = getOceanAtmospherePreset(opts.lightingPreset);
      seaHandle.setBaseColor(nextOcean.tint);
      seaSkirtHandle.setBaseColor(nextOcean.skirtTint);
      updateOceanUniformSet(oceanUniforms, nextOcean.shaderOptions);
      const showBeam = opts.lightingPreset === 'night' || opts.lightingPreset === 'sunset';
      beamGroup.visible = showBeam;
      beamMat.opacity = opts.lightingPreset === 'night' ? 0.26 : 0.16;
      uNightLightScale.value = getNightEmissiveScale(opts.lightingPreset);
      lightPoolMesh.visible = showBeam;
      helipadMat.emissiveIntensity = getHelipadEmissive(opts.lightingPreset);
      const cast = opts.shadowsEnabled;
      for (const m of heroMeshes) {
        m.castShadow = cast;
        m.receiveShadow = true;
      }
      for (const m of dynamicInstancedMeshes) {
        m.castShadow = cast;
        m.receiveShadow = true;
      }
    },
    dispose: () => {
      baseResult.dispose();
      glbPool.dispose();
    },
  };
}
