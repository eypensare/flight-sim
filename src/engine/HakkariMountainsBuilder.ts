import * as THREE from 'three';
import { uniform } from 'three/tsl';
import type { LightingPreset, MapBuildResult, MapTargetZone, MapVisualSettings } from './types';
import {
  configureTexture,
  createCanvas,
  createHelipadTextures,
  createMapAtmosphere,
  createRng,
  createTileableNoise2D,
  createTracker,
  finalizeProceduralResult,
  getNightEmissiveScale,
  populateInstancedMesh,
  type InstanceTransform,
} from './CityBuilder';
import {
  buildHeightfieldTrimesh,
  createGlbAssetPool,
  createInstancedMeshesFromGlb,
  placeHeroGlb,
  sampleFootprintElevation,
} from './MapAssetHelper';
import {
  createMultiScaleGroundMaterial,
  createNightEmissiveInstancedMaterial,
} from './TacticalShaders';

const MAP_SIZE = 4500;
const BASE_URL = import.meta.env.BASE_URL;

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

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

function ridgedFbm(x: number, z: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.52;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(x * freq, z * freq);
    const ridge = 1 - Math.abs(n * 2 - 1);
    sum += ridge * ridge * amp;
    norm += amp;
    freq *= 2.07;
    amp *= 0.48;
  }
  return sum / Math.max(1e-6, norm);
}

function softFbm(x: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, z * freq) * amp;
    norm += amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum / Math.max(1e-6, norm);
}

/**
 * Meandering Zap Canyon centerline X coordinate as a function of world Z.
 */
export function getHakkariCanyonCenterX(z: number): number {
  return 185 * Math.sin(z * 0.0022) + 80 * Math.sin(z * 0.0051 + 0.9);
}

const KALEKOL_CENTER = { x: 0, z: -35, y: 32 };
const RUNWAY_CENTER = { x: -380, z: 180, y: 14, halfW: 55, halfL: 625 };

const OUTPOST_SITES: ReadonlyArray<{ name: string; x: number; z: number; y: number; radius: number }> = [
  { name: 'Kuzeydoğu Gözetleme Mevzi', x: 340, z: -620, y: 95, radius: 34 },
  { name: 'Kuzeybatı Sırt Karakolu', x: -560, z: -480, y: 110, radius: 34 },
  { name: 'Doğu Yamaç Karakolu', x: 620, z: 260, y: 88, radius: 34 },
  { name: 'Zap Kanyon Kontrol Noktası', x: Math.round(getHakkariCanyonCenterX(-980)), z: -980, y: 10, radius: 36 },
];

/**
 * Deterministic high-resolution heightfield for the 4500m × 4500m Hakkari Mountains theater.
 * Features sharp ridged peaks (up to ~370m), deep meandering canyon trench-run corridor,
 * flattened Kalekol spur, jet runway valley plateau, and forward outpost spurs.
 */
export function sampleHakkariHeight(x: number, z: number): number {
  // Base dramatic alpine ridge system
  const macroRidge = ridgedFbm(x * 0.00058 + 7.4, z * 0.00058 - 3.9, 5);
  const mediumRidge = ridgedFbm(x * 0.00145 - 11.2, z * 0.00145 + 6.7, 4);
  const detail = softFbm(x * 0.0048 + 2.1, z * 0.0048 - 4.3, 3);

  // Outer range rises taller toward the perimeter to frame the entire 4.5 km basin
  const edgeDist = Math.hypot(x, z);
  const basinBowl = smoothstep(420, 1750, edgeDist);
  const rawPeak = (macroRidge * 0.68 + mediumRidge * 0.32) * (150 + basinBowl * 215) + detail * 28;
  let h = 16 + rawPeak;

  // Deep meandering N-S Zap Canyon trench-run corridor
  const cx = getHakkariCanyonCenterX(z);
  const dxCanyon = Math.abs(x - cx);
  const canyonFloorY = 7.0 + softFbm(x * 0.002, z * 0.002, 2) * 4.5;
  const canyonMask = 1 - smoothstep(58, 175, dxCanyon);
  if (canyonMask > 0) {
    // Steeper gorge profile near bridge crossing (z = -340) for dramatic arch span
    const gorgeTight = 1 - smoothstep(45, 130, dxCanyon);
    const blend = Math.max(canyonMask * 0.92, gorgeTight);
    h = h * (1 - blend) + canyonFloorY * blend;
  }

  // Localized gorge-abutment pinch around stone_bridge.glb (z = -340, width 92m -> ends at ±46m)
  // Keeps all 3 arches (|dx| < 33m) open at floor level while raising abutments cleanly to meet the deck ends.
  const bridgeZMask = 1 - smoothstep(14, 78, Math.abs(z + 340));
  if (bridgeZMask > 0 && dxCanyon > 33) {
    const abutmentMask = smoothstep(33, 45, dxCanyon) * (1 - smoothstep(66, 120, dxCanyon));
    const abutmentH = 28.5;
    h = Math.max(h, THREE.MathUtils.lerp(h, abutmentH, bridgeZMask * abutmentMask));
  }

  // East-West tributary canyons near z = -650 and z = +620
  for (const tz of [-650, 620]) {
    const tCurve = tz + Math.sin(x * 0.0026 + tz * 0.01) * 95;
    const tDist = Math.abs(z - tCurve);
    const tSpan = smoothstep(60, 180, Math.abs(x - getHakkariCanyonCenterX(tz)));
    const tMask = (1 - smoothstep(42, 135, tDist)) * (0.45 + 0.55 * tSpan);
    if (tMask > 0) {
      h = h * (1 - tMask * 0.85) + 14.0 * (tMask * 0.85);
    }
  }

  // Keep northern/southern fixed-wing jet approach corridor over x=0 safely below 82m
  const jetApproachMask =
    (1 - smoothstep(95, 240, Math.abs(x))) *
    (1 - smoothstep(1350, 1700, Math.abs(z + 200)));
  if (jetApproachMask > 0 && h > 76) {
    const capH = 76 + (h - 76) * 0.12;
    h = h * (1 - jetApproachMask) + capH * jetApproachMask;
  }

  // Keep area around world origin safe for Menu orbit camera (r=150, y=55)
  const originDist = Math.hypot(x, z);
  const camClearMask = 1 - smoothstep(145, 225, originDist);
  if (camClearMask > 0 && h > 34) {
    h = h * (1 - camClearMask) + 34 * camClearMask;
  }

  // Flatten Ana Kalekol main spur plateau (extended radius so helipad at z=18 & nearby trimesh vertices stay dead-flat)
  const kDist = Math.hypot(x - KALEKOL_CENTER.x, z - KALEKOL_CENTER.z);
  const kMask = 1 - smoothstep(82, 145, kDist);
  if (kMask > 0) {
    h = h * (1 - kMask) + KALEKOL_CENTER.y * kMask;
  }

  // Flatten Jet Runway valley plateau at (-380, 180)
  const rDx = Math.max(0, Math.abs(x - RUNWAY_CENTER.x) - RUNWAY_CENTER.halfW);
  const rDz = Math.max(0, Math.abs(z - RUNWAY_CENTER.z) - RUNWAY_CENTER.halfL);
  const rDist = Math.hypot(rDx, rDz);
  const rMask = 1 - smoothstep(0, 95, rDist);
  if (rMask > 0) {
    h = h * (1 - rMask) + RUNWAY_CENTER.y * rMask;
  }

  // Flatten side apron pad (54m × 175m centered at x=-328, z=360) so mountains never bury its east edge
  const aDx = Math.max(0, Math.abs(x - (RUNWAY_CENTER.x + 52)) - 34);
  const aDz = Math.max(0, Math.abs(z - (RUNWAY_CENTER.z + 180)) - 96);
  const aDist = Math.hypot(aDx, aDz);
  const aMask = 1 - smoothstep(0, 65, aDist);
  if (aMask > 0) {
    h = h * (1 - aMask) + RUNWAY_CENTER.y * aMask;
  }

  // Flatten Forward Bunker Outpost spurs
  for (const op of OUTPOST_SITES) {
    const oDist = Math.hypot(x - op.x, z - op.z);
    const oMask = 1 - smoothstep(op.radius, op.radius + 58, oDist);
    if (oMask > 0) {
      h = h * (1 - oMask) + op.y * oMask;
    }
  }

  // Gentle edge skirt transition so 4500m border blends smoothly into the outer ground skirt
  const borderDx = Math.max(0, Math.abs(x) - 2080);
  const borderDz = Math.max(0, Math.abs(z) - 2080);
  const borderDist = Math.hypot(borderDx, borderDz);
  if (borderDist > 0) {
    const t = smoothstep(0, 170, borderDist);
    h = h * (1 - t * 0.72) + 28 * (t * 0.72);
  }

  return Math.max(4, h);
}

/**
 * Generates seamless tileable rocky alpine terrain PBR textures (map, bumpMap, roughnessMap).
 */
function createHakkariTerrainTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rng = createRng(44109);
  const [colCanvas, colCtx] = createCanvas(size, size);
  const [bmpCanvas, bmpCtx] = createCanvas(size, size);
  const [rghCanvas, rghCtx] = createCanvas(size, size);

  const n4 = createTileableNoise2D(1013, 4);
  const n8 = createTileableNoise2D(2029, 8);
  const n16 = createTileableNoise2D(3041, 16);
  const n32 = createTileableNoise2D(4079, 32);

  const colImg = colCtx.createImageData(size, size);
  const bmpImg = bmpCtx.createImageData(size, size);
  const rghImg = rghCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const o1 = n4(u, v);
      const o2 = n8(u, v);
      const o3 = n16(u, v);
      const o4 = n32(u, v);
      const fbm = o1 * 0.45 + o2 * 0.27 + o3 * 0.17 + o4 * 0.11;
      const crack = 1 - Math.abs(o2 * 2 - 1);
      const strata = crack * crack * (0.5 + 0.5 * o3);

      // Neutral light-mid shale base so terrain vertex colors control elevation/slope hues richly
      let lum = 192 + (fbm - 0.5) * 62 - strata * 26 + (rng() - 0.5) * 24;
      lum = Math.max(105, Math.min(242, lum));

      const idx = (y * size + x) * 4;
      colImg.data[idx] = clampByte(lum + 3);
      colImg.data[idx + 1] = clampByte(lum);
      colImg.data[idx + 2] = clampByte(lum - 4);
      colImg.data[idx + 3] = 255;

      const bump = clampByte(120 + (fbm - 0.5) * 90 + strata * 34 + (rng() - 0.5) * 22);
      bmpImg.data[idx] = bump;
      bmpImg.data[idx + 1] = bump;
      bmpImg.data[idx + 2] = bump;
      bmpImg.data[idx + 3] = 255;

      // Strictly matte rock/soil roughness (212..250)
      const rgh = clampByte(216 + (1 - strata * 0.35) * 26 + (rng() - 0.5) * 14);
      rghImg.data[idx] = rgh;
      rghImg.data[idx + 1] = rgh;
      rghImg.data[idx + 2] = rgh;
      rghImg.data[idx + 3] = 255;
    }
  }

  colCtx.putImageData(colImg, 0, 0);
  bmpCtx.putImageData(bmpImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);

  // Subtle pebbles & shale chips for low-altitude FPV speed cues
  for (let i = 0; i < 2400; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const ps = 1.5 + rng() * 3.5;
    const shade = 110 + Math.floor(rng() * 115);
    colCtx.fillStyle = `rgba(${shade}, ${shade - 3}, ${shade - 6}, 0.45)`;
    colCtx.fillRect(px, py, ps, ps);
    bmpCtx.fillStyle = shade > 165 ? 'rgba(220,220,220,0.55)' : 'rgba(70,70,70,0.45)';
    bmpCtx.fillRect(px, py, ps, ps);
  }

  const wrap = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(140, 140);
    tex.anisotropy = 8;
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: wrap(colCanvas, true),
    bumpMap: wrap(bmpCanvas, false),
    roughnessMap: wrap(rghCanvas, false),
  };
}

function createRunwayAsphaltTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = createRng(99123);
  const [canvas, ctx] = createCanvas(size, size);
  ctx.fillStyle = '#2c2f34';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 5500; i++) {
    const v = 35 + Math.floor(rng() * 28);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 2})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  ctx.fillStyle = 'rgba(18,20,22,0.3)';
  ctx.fillRect(size * 0.37, 0, size * 0.26, size);
  return configureTexture(canvas, 2, 34, true);
}

function createMountainRoadTexture(): THREE.CanvasTexture {
  const size = 128;
  const rng = createRng(77115);
  const [canvas, ctx] = createCanvas(size, size);
  ctx.fillStyle = '#4e4841';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 2000; i++) {
    const v = 64 + Math.floor(rng() * 34);
    ctx.fillStyle = `rgb(${v},${v - 4},${v - 10})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  // Subtle wheel tracks
  ctx.fillStyle = 'rgba(42,38,34,0.32)';
  ctx.fillRect(size * 0.2, 0, size * 0.16, size);
  ctx.fillRect(size * 0.64, 0, size * 0.16, size);
  return configureTexture(canvas, 1, 1, true);
}

function createProceduralRockGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(0.65, 1);
  const pos = geo.getAttribute('position');
  const rng = createRng(seed);
  const cache = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
    let s = cache.get(k);
    if (s === undefined) {
      s = 0.72 + rng() * 0.56;
      cache.set(k, s);
    }
    pos.setXYZ(i, x * s, Math.max(-0.18, y * s * 0.85), z * s);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a ribbon road mesh hugging the sampled terrain along a polyline of (x, z) points.
 */
function buildTerrainRibbon(
  points: Array<[number, number]>,
  width: number,
  heightOffset: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let accumDist = 0;

  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    const [px, pz] = i > 0 ? points[i - 1] : points[i];
    const [nx, nz] = i < points.length - 1 ? points[i + 1] : points[i];
    if (i > 0) {
      accumDist += Math.hypot(x - px, z - pz);
    }
    let tx = nx - px;
    let tz = nz - pz;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const rx = -tz * (width * 0.5);
    const rz = tx * (width * 0.5);

    const lx = x - rx;
    const lz = z - rz;
    const rxp = x + rx;
    const rzp = z + rz;
    const ly = sampleHakkariHeight(lx, lz) + heightOffset;
    const ry = sampleHakkariHeight(rxp, rzp) + heightOffset;

    positions.push(lx, ly, lz, rxp, ry, rzp);
    uvs.push(0, accumDist * 0.04, 1, accumDist * 0.04);

    if (i < points.length - 1) {
      const base = i * 2;
      indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the 4500m × 4500m "Hakkari Dağları" tactical mountain map with Draco GLB assets
 * and seamless procedural fallbacks.
 */
export async function buildHakkariMountainsMap(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): Promise<MapBuildResult> {
  const rng = createRng(20261228);
  const tracker = createTracker(scene, 'ProceduralMap_HakkariMountains');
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

  const addBoxCollider = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    tracker.boxColliders.push({ x, y, z, hx: sx * 0.5, hy: sy * 0.5, hz: sz * 0.5 });
  };

  // Load all 9 Hakkari Draco GLB assets in parallel (missing assets safely return null)
  const [
    kalekolGlb,
    radarGlb,
    bridgeGlb,
    bunkerGlb,
    cliff01Glb,
    cliff02Glb,
    flagpoleGlb,
    barriersGlb,
    treesGlb,
  ] = await Promise.all([
    glbPool.load(`${BASE_URL}models/hakkari/kalekol_main.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/radar_tower.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/stone_bridge.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/bunker_outpost.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/cliff_rock_01.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/cliff_rock_02.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/flagpole_tr.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/prop_barriers.glb`),
    glbPool.load(`${BASE_URL}models/hakkari/prop_trees.glb`),
  ]);

  // =========================================================================
  // 1. TERRAIN (4500m × 4500m) + VERTEX COLORS + OUTER SKIRT + RAPIER TRIMESH
  // =========================================================================
  const terrainTex = createHakkariTerrainTextures();
  tracker.trackTex(terrainTex.map);
  tracker.trackTex(terrainTex.bumpMap);
  tracker.trackTex(terrainTex.roughnessMap);

  const terrainGeo = tracker.trackGeo(new THREE.PlaneGeometry(MAP_SIZE, MAP_SIZE, 224, 224));
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.getAttribute('position');
  for (let i = 0; i < posAttr.count; i++) {
    posAttr.setY(i, sampleHakkariHeight(posAttr.getX(i), posAttr.getZ(i)));
  }
  posAttr.needsUpdate = true;
  terrainGeo.computeVertexNormals();

  const normAttr = terrainGeo.getAttribute('normal');
  const vertColors = new Float32Array(posAttr.count * 3);
  const colValley = new THREE.Color(0x52483b); // dark canyon soil & river gravel
  const colSteppe = new THREE.Color(0x7c7457); // Anatolian dry highland steppe
  const colRock = new THREE.Color(0x6c655e); // steep grey-brown rock face
  const colDarkSlate = new THREE.Color(0x4f4b48); // cliff strata bands
  const colSnow = new THREE.Color(0xeef3f8); // snow-capped peaks
  const tmpCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const slope = Math.max(0, 1 - normAttr.getY(i));

    // Blend valley -> steppe -> rocky high mountain
    tmpCol.copy(colValley);
    tmpCol.lerp(colSteppe, smoothstep(14, 58, vy));

    const rockByHeight = smoothstep(75, 165, vy);
    const rockBySlope = smoothstep(0.16, 0.36, slope);
    const rockMix = Math.min(1, Math.max(rockByHeight * 0.85, rockBySlope));
    tmpCol.lerp(colRock, rockMix);

    const strata = 0.5 + 0.5 * Math.sin(vy * 0.16 + valueNoise2D(vx * 0.006, vz * 0.006) * 3.0);
    tmpCol.lerp(colDarkSlate, strata * rockMix * 0.38);

    // Snow peaks above 168m, clinging harder on flatter ridges
    const snowHeight = smoothstep(168, 245, vy);
    const snowSlope = 1 - smoothstep(0.28, 0.55, slope);
    const snowMix = Math.min(1, snowHeight * (0.35 + 0.65 * snowSlope));
    tmpCol.lerp(colSnow, snowMix);

    vertColors[i * 3] = tmpCol.r;
    vertColors[i * 3 + 1] = tmpCol.g;
    vertColors[i * 3 + 2] = tmpCol.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(vertColors, 3));

  const terrainMesh = new THREE.Mesh(
    terrainGeo,
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'alpine_rock',
        pbrSet: 'desert',
        pbrTileSizeM: 20,
        pbrAlbedoBlend: 0.36,
        pbrNormalScale: 1.15,
        roughness: 0.95,
        metalness: 0.02,
        vertexColors: true,
      })
    )
  );
  terrainMesh.receiveShadow = true;
  tracker.root.add(terrainMesh);

  // Seamless outer ground skirt (14 km × 14 km) extending cleanly into horizon fog
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(14000, 14000)),
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'alpine_rock',
        pbrSet: 'desert',
        pbrTileSizeM: 24,
        pbrAlbedoBlend: 0.36,
        pbrNormalScale: 1.0,
        baseColor: 0x676158,
        roughness: 0.97,
        metalness: 0.01,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = 4;
  tracker.root.add(skirtMesh);

  // Rapier terrain trimesh collider
  const terrainTrimesh = buildHeightfieldTrimesh(MAP_SIZE, MAP_SIZE, 112, 112, sampleHakkariHeight);

  // Shared fallback materials
  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const concreteMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x807c75, roughness: 0.88, metalness: 0.08 })
  );
  const darkMetalMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3b424b, roughness: 0.55, metalness: 0.55 })
  );
  const hdrLightMat = tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const uNightLightScale = uniform(getNightEmissiveScale(visual.lightingPreset));
  const nightEmissiveMat = tracker.trackMat(
    createNightEmissiveInstancedMaterial(uNightLightScale)
  );
  const beaconPositions: THREE.Vector3[] = [];
  const staticLightItems: InstanceTransform[] = [];
  const markingItems: InstanceTransform[] = [];

  // =========================================================================
  // 2. WINDING CANYON ROAD, JET RUNWAY & KALEKOL HELIPAD
  // =========================================================================
  const roadTex = tracker.trackTex(createMountainRoadTexture());
  const canyonRoadPts: Array<[number, number]> = [];
  for (let z = 1150; z >= -1400; z -= 42) {
    canyonRoadPts.push([getHakkariCanyonCenterX(z), z]);
  }
  const canyonRoadGeo = tracker.trackGeo(buildTerrainRibbon(canyonRoadPts, 13.5, 0.28));
  const canyonRoadMesh = new THREE.Mesh(
    canyonRoadGeo,
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: roadTex,
        roughness: 0.92,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    )
  );
  canyonRoadMesh.receiveShadow = true;
  tracker.root.add(canyonRoadMesh);

  // Access spur road connecting Kalekol plateau to valley road
  const spurPts: Array<[number, number]> = [];
  const kRoadEndZ = -35;
  const kRoadEndX = getHakkariCanyonCenterX(kRoadEndZ);
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    spurPts.push([
      THREE.MathUtils.lerp(KALEKOL_CENTER.x, kRoadEndX, t),
      THREE.MathUtils.lerp(KALEKOL_CENTER.z + 25, kRoadEndZ, t),
    ]);
  }
  const spurRoadMesh = new THREE.Mesh(
    tracker.trackGeo(buildTerrainRibbon(spurPts, 10, 0.26)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: roadTex,
        roughness: 0.92,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    )
  );
  spurRoadMesh.receiveShadow = true;
  tracker.root.add(spurRoadMesh);

  // 1150m × 44m Valley Jet Runway at (-380, 14.08, 180)
  const runwayLen = 1150;
  const runwayW = 44;
  const runwayTex = tracker.trackTex(createRunwayAsphaltTexture());
  const runwayMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(runwayW, runwayLen)),
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'runway_asphalt',
        pbrSet: 'asphalt',
        map: runwayTex,
        preserveMapUv: true,
        pbrTileSizeM: 12,
        roughness: 0.84,
        metalness: 0.08,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    )
  );
  runwayMesh.rotation.x = -Math.PI / 2;
  runwayMesh.position.set(RUNWAY_CENTER.x, RUNWAY_CENTER.y + 0.14, RUNWAY_CENTER.z);
  runwayMesh.receiveShadow = true;
  tracker.root.add(runwayMesh);

  // Runway apron pad beside the strip
  const apronMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(54, 175)),
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'port_concrete',
        pbrSet: 'concrete',
        pbrTileSizeM: 14,
        baseColor: 0x7c7a74,
        roughness: 0.88,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    )
  );
  apronMesh.rotation.x = -Math.PI / 2;
  apronMesh.position.set(RUNWAY_CENTER.x + 52, RUNWAY_CENTER.y + 0.11, RUNWAY_CENTER.z + 180);
  apronMesh.receiveShadow = true;
  tracker.root.add(apronMesh);

  const whiteMark = new THREE.Color(0xe6e4de);
  const yellowMark = new THREE.Color(0xdca834);
  const amberLight = new THREE.Color(2.8, 1.6, 0.35);
  const greenLight = new THREE.Color(0.35, 2.9, 0.9);
  const redLight = new THREE.Color(3.1, 0.24, 0.16);
  const rY = RUNWAY_CENTER.y + 0.18;
  for (const tz of [RUNWAY_CENTER.z - runwayLen * 0.5 + 24, RUNWAY_CENTER.z + runwayLen * 0.5 - 24]) {
    for (let sx = -16; sx <= 16; sx += 4) {
      if (Math.abs(sx) < 2) continue;
      markingItems.push({ x: RUNWAY_CENTER.x + sx, y: rY, z: tz, sx: 1.8, sy: 0.04, sz: 18, color: whiteMark });
    }
  }
  for (let z = RUNWAY_CENTER.z - runwayLen * 0.5 + 60; z <= RUNWAY_CENTER.z + runwayLen * 0.5 - 60; z += 36) {
    markingItems.push({ x: RUNWAY_CENTER.x, y: rY, z, sx: 0.7, sy: 0.04, sz: 18, color: whiteMark });
  }
  for (const ex of [-runwayW * 0.5 + 1.4, runwayW * 0.5 - 1.4]) {
    markingItems.push({
      x: RUNWAY_CENTER.x + ex,
      y: rY,
      z: RUNWAY_CENTER.z,
      sx: 0.55,
      sy: 0.04,
      sz: runwayLen - 16,
      color: yellowMark,
    });
  }
  for (let z = RUNWAY_CENTER.z - runwayLen * 0.5; z <= RUNWAY_CENTER.z + runwayLen * 0.5; z += 48) {
    const isEnd = Math.abs(z - RUNWAY_CENTER.z) > runwayLen * 0.5 - 52;
    const col = isEnd ? greenLight : amberLight;
    staticLightItems.push(
      { x: RUNWAY_CENTER.x - runwayW * 0.5 - 2.4, y: RUNWAY_CENTER.y + 0.65, z, sx: 0.7, sy: 0.7, sz: 0.7, color: col },
      { x: RUNWAY_CENTER.x + runwayW * 0.5 + 2.4, y: RUNWAY_CENTER.y + 0.65, z, sx: 0.7, sy: 0.7, sz: 0.7, color: col }
    );
  }
  for (const tz of [RUNWAY_CENTER.z - runwayLen * 0.5, RUNWAY_CENTER.z + runwayLen * 0.5]) {
    const dir = tz < RUNWAY_CENTER.z ? -1 : 1;
    for (let sx = -16; sx <= 16; sx += 4) {
      staticLightItems.push({ x: RUNWAY_CENTER.x + sx, y: RUNWAY_CENTER.y + 0.5, z: tz, sx: 0.7, sy: 0.55, sz: 0.7, color: greenLight });
    }
    for (let stepIdx = 1; stepIdx <= 4; stepIdx++) {
      staticLightItems.push({ x: RUNWAY_CENTER.x, y: RUNWAY_CENTER.y + 0.58, z: tz + dir * stepIdx * 20, sx: 4.2, sy: 0.55, sz: 0.7, color: redLight });
    }
  }

  // Kalekol Helipad (FPV/SİHA spawn)
  const helipadTex = createHelipadTextures('#f59e0b');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);
  const getHelipadEmissive = (preset: LightingPreset) =>
    preset === 'night' ? 2.05 : preset === 'sunset' ? 1.4 : preset === 'overcast' ? 0.45 : 0.22;
  const helipadMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: helipadTex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: helipadTex.emissiveMap,
      emissiveIntensity: getHelipadEmissive(visual.lightingPreset),
      roughness: 0.6,
      metalness: 0.15,
    })
  );
  const helipadMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(24, 24)),
    helipadMat
  );
  helipadMesh.rotation.x = -Math.PI / 2;
  helipadMesh.position.set(0, KALEKOL_CENTER.y + 0.14, 18);
  helipadMesh.receiveShadow = true;
  tracker.root.add(helipadMesh);
  for (const offset of [-8, 0, 8]) {
    staticLightItems.push(
      { x: offset, y: KALEKOL_CENTER.y + 0.42, z: 6, sx: 0.6, sy: 0.5, sz: 0.6, color: greenLight },
      { x: offset, y: KALEKOL_CENTER.y + 0.42, z: 30, sx: 0.6, sy: 0.5, sz: 0.6, color: greenLight },
      { x: -12, y: KALEKOL_CENTER.y + 0.42, z: 18 + offset, sx: 0.6, sy: 0.5, sz: 0.6, color: greenLight },
      { x: 12, y: KALEKOL_CENTER.y + 0.42, z: 18 + offset, sx: 0.6, sy: 0.5, sz: 0.6, color: greenLight }
    );
  }
  // Flat solid collider matching exact helipadMesh top (32.14m) so the 4.8cm-tall drone never sinks into the pad
  addBoxCollider(0, KALEKOL_CENTER.y + 0.04, 18, 24, 0.2, 24);

  // =========================================================================
  // 3. ANA KALEKOL ÜSSÜ, RADAR TOWERS & TURKISH FLAGPOLE
  // =========================================================================
  if (kalekolGlb) {
    // Ground_gameasset inside kalekol_main.glb sits at local y = +2.11m; seat base at -2.04m so courtyard sits flush at +7cm
    const kBaseY = KALEKOL_CENTER.y - 2.04;
    placeHeroGlb(
      kalekolGlb,
      { x: KALEKOL_CENTER.x, y: kBaseY, z: -45 },
      0,
      1.0,
      tracker.root,
      heroMeshes,
      visual.shadowsEnabled,
      true
    );
    // Perimeter fence walls matching Fence_gameasset (open south entrance gate)
    addBoxCollider(-30.5, kBaseY + 6.0, -45, 1.5, 8.5, 61);
    addBoxCollider(30.5, kBaseY + 6.0, -45, 1.5, 8.5, 61);
    addBoxCollider(0, kBaseY + 6.0, -75.5, 61, 8.5, 1.5);
    addBoxCollider(-18.5, kBaseY + 6.0, -14.6, 23, 8.5, 1.5);
    addBoxCollider(15.0, kBaseY + 6.0, -14.6, 31, 8.5, 1.5);
    // Interior structure colliders matched to GLB sub-mesh bounds (relative to 0, kBaseY, -45)
    addBoxCollider(-22.6, kBaseY + 11.5, -20.0, 14.5, 23.0, 11.2); // Guardtower1
    addBoxCollider(24.1, kBaseY + 11.7, -20.2, 9.0, 19.6, 8.6);   // Guardtower2
    addBoxCollider(-3.6, kBaseY + 5.7, -17.8, 6.7, 7.2, 6.7);     // Entrance
    addBoxCollider(19.5, kBaseY + 8.0, -64.3, 20.8, 12.0, 20.8);  // Hangar
    addBoxCollider(-23.1, kBaseY + 6.1, -64.5, 11.6, 11.3, 19.9); // Tent
    addBoxCollider(1.8, kBaseY + 7.7, -64.7, 13.0, 11.6, 13.0);   // Crate1..4 stack
  } else {
    // Procedural fallback compound
    const pad = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(58, 0.8, 56)), concreteMat);
    pad.position.set(0, KALEKOL_CENTER.y + 0.4, -45);
    pad.receiveShadow = true;
    tracker.root.add(pad);
    const keep = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(22, 10, 18)), concreteMat);
    keep.position.set(0, KALEKOL_CENTER.y + 5.5, -52);
    keep.castShadow = visual.shadowsEnabled;
    keep.receiveShadow = true;
    tracker.root.add(keep);
    addBoxCollider(-29, KALEKOL_CENTER.y + 4.5, -45, 2.5, 9, 58);
    addBoxCollider(29, KALEKOL_CENTER.y + 4.5, -45, 2.5, 9, 58);
    addBoxCollider(0, KALEKOL_CENTER.y + 4.5, -74, 58, 9, 2.5);
    addBoxCollider(0, KALEKOL_CENTER.y + 5.5, -52, 22, 10, 18);
  }

  // Radar Towers (Kalekol ridge + Northeast Outpost ridge)
  const radarSites: ReadonlyArray<[number, number, number]> = [
    [38, KALEKOL_CENTER.y, -62],
    [355, 95, -605],
  ];
  const fallbackRadarRotors: THREE.Group[] = [];
  for (const [rx, ry, rz] of radarSites) {
    if (radarGlb) {
      placeHeroGlb(radarGlb, { x: rx, y: ry, z: rz }, Math.PI * 0.2, 1.0, tracker.root, heroMeshes, visual.shadowsEnabled, true);
    } else {
      const base = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(7, 18, 7)), concreteMat);
      base.position.set(rx, ry + 9, rz);
      tracker.root.add(base);
      const rotor = new THREE.Group();
      rotor.position.set(rx, ry + 21, rz);
      const dish = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(9, 3.2, 0.9)), darkMetalMat);
      rotor.add(dish);
      tracker.root.add(rotor);
      fallbackRadarRotors.push(rotor);
    }
    addBoxCollider(rx, ry + 14, rz, 11.5, 28, 11.0);
    beaconPositions.push(new THREE.Vector3(rx, ry + 29.2, rz));
  }

  // Turkish Flagpole on Kalekol overlooking the canyon
  if (flagpoleGlb) {
    placeHeroGlb(
      flagpoleGlb,
      { x: -24, y: KALEKOL_CENTER.y, z: -8 },
      -0.4,
      1.0,
      tracker.root,
      heroMeshes,
      visual.shadowsEnabled,
      true
    );
  } else {
    const pole = new THREE.Mesh(tracker.trackGeo(new THREE.CylinderGeometry(0.18, 0.28, 22, 8)), darkMetalMat);
    pole.position.set(-24, KALEKOL_CENTER.y + 11, -8);
    const flagMat = tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xd91f26, side: THREE.DoubleSide }));
    const flag = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(6.5, 4.2)), flagMat);
    flag.position.set(-20.6, KALEKOL_CENTER.y + 19.6, -8);
    tracker.root.add(pole, flag);
  }
  addBoxCollider(-24, KALEKOL_CENTER.y + 11, -8, 1.1, 22, 1.1);

  // =========================================================================
  // 4. STONE ARCH BRIDGE (z = -340, ALL 3 ARCHES OPEN FOR FPV FLY-THROUGH!)
  // =========================================================================
  const bridgeZ = -340;
  const bridgeX = getHakkariCanyonCenterX(bridgeZ);
  const bridgeBaseY = Math.max(5.5, sampleHakkariHeight(bridgeX, bridgeZ) - 1.5);
  if (bridgeGlb) {
    placeHeroGlb(
      bridgeGlb,
      { x: bridgeX, y: bridgeBaseY, z: bridgeZ },
      0,
      1.0,
      tracker.root,
      heroMeshes,
      visual.shadowsEnabled,
      true
    );
  } else {
    const deck = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(92, 4.2, 19.5)), concreteMat);
    deck.position.set(bridgeX, bridgeBaseY + 20.8, bridgeZ);
    tracker.root.add(deck);
    for (const px of [-41, -15.5, 15.5, 41]) {
      const pW = Math.abs(px) > 30 ? 10 : 5.5;
      const pier = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(pW, 19, 19.5)), concreteMat);
      pier.position.set(bridgeX + px, bridgeBaseY + 9.5, bridgeZ);
      tracker.root.add(pier);
    }
  }
  // Exact split colliders for stone_bridge.glb (92m X × 19.7m Z × 23.17m Y)
  addBoxCollider(bridgeX - 41, bridgeBaseY + 9.5, bridgeZ, 10, 19, 19.7);
  addBoxCollider(bridgeX + 41, bridgeBaseY + 9.5, bridgeZ, 10, 19, 19.7);
  addBoxCollider(bridgeX - 15.5, bridgeBaseY + 9.5, bridgeZ, 5.5, 19, 19.7);
  addBoxCollider(bridgeX + 15.5, bridgeBaseY + 9.5, bridgeZ, 5.5, 19, 19.7);
  addBoxCollider(bridgeX, bridgeBaseY + 20.8, bridgeZ, 92, 4.6, 19.7);

  // =========================================================================
  // 5. FORWARD BUNKER OUTPOSTS (4 SITES)
  // =========================================================================
  const bunkerItems: InstanceTransform[] = [];
  for (const op of OUTPOST_SITES) {
    const rot = Math.atan2(KALEKOL_CENTER.x - op.x, KALEKOL_CENTER.z - op.z);
    if (bunkerGlb) {
      placeHeroGlb(
        bunkerGlb,
        { x: op.x, y: op.y - 0.8, z: op.z },
        rot,
        1.0,
        tracker.root,
        heroMeshes,
        visual.shadowsEnabled,
        true
      );
    } else {
      bunkerItems.push({ x: op.x, y: op.y + 3.2, z: op.z, sx: 14, sy: 6.4, sz: 12, ry: rot });
    }
    addBoxCollider(op.x, op.y + 7.7, op.z, 17.0, 16.2, 16.0);
    beaconPositions.push(new THREE.Vector3(op.x, op.y + 16.2, op.z));
  }
  if (!bunkerGlb && bunkerItems.length > 0) {
    const fallbackBunkers = populateInstancedMesh(unitBoxGeo, concreteMat, bunkerItems, true, true);
    tracker.shadowCastersPrimary.push(fallbackBunkers);
    tracker.root.add(fallbackBunkers);
  }

  // =========================================================================
  // 6. INSTANCED CLIFF ROCKS, BARRIERS & MOUNTAIN TREES
  // =========================================================================
  const cliff01Items: InstanceTransform[] = [];
  const cliff02Items: InstanceTransform[] = [];
  const isClearZone = (x: number, z: number, pad = 26): boolean => {
    if (Math.hypot(x - KALEKOL_CENTER.x, z - KALEKOL_CENTER.z) < 76 + pad) return false;
    if (Math.abs(x - RUNWAY_CENTER.x) < RUNWAY_CENTER.halfW + 38 + pad && Math.abs(z - RUNWAY_CENTER.z) < RUNWAY_CENTER.halfL + 40 + pad) return false;
    if (Math.abs(x - bridgeX) < 62 && Math.abs(z - bridgeZ) < 42) return false;
    if (Math.abs(x - getHakkariCanyonCenterX(z)) < 48 + pad * 0.6) return false;
    for (const op of OUTPOST_SITES) {
      if (Math.hypot(x - op.x, z - op.z) < op.radius + pad * 0.5) return false;
    }
    return true;
  };

  for (let attempt = 0; attempt < 420 && cliff01Items.length + cliff02Items.length < 80; attempt++) {
    const angle = rng() * Math.PI * 2;
    const dist = 160 + rng() * 1450;
    const rx = Math.cos(angle) * dist;
    const rz = Math.sin(angle) * dist;
    if (!isClearZone(rx, rz, 28)) continue;
    const scale = 0.75 + rng() * 1.15;
    const rotY = rng() * Math.PI * 2;
    const isType1 = cliff01Items.length <= cliff02Items.length;
    const halfW = (isType1 ? 15.5 : 18.0) * scale * 0.82;
    const halfD = (isType1 ? 7.95 : 5.87) * scale * 0.82;
    const fp = sampleFootprintElevation(rx, rz, halfW, halfD, rotY, sampleHakkariHeight);
    if (fp.spanY > (isType1 ? 14 : 7.5) * scale) continue;

    const baseY = fp.minY - 1.2;
    const rawH = isType1 ? 32 : 12.8;
    const sy = scale * (0.9 + rng() * 0.35) + (fp.centerY - fp.minY) / rawH;
    const item: InstanceTransform = {
      x: rx,
      y: baseY,
      z: rz,
      sx: scale,
      sy,
      sz: scale,
      ry: rotY,
    };
    if (isType1) cliff01Items.push(item);
    else cliff02Items.push(item);

    const w = (isType1 ? 27 : 32) * scale;
    const d = (isType1 ? 14 : 10.5) * scale;
    const h = (isType1 ? 30 : 12) * sy;
    const rotW = Math.abs(Math.cos(rotY)) * w + Math.abs(Math.sin(rotY)) * d;
    const rotD = Math.abs(Math.sin(rotY)) * w + Math.abs(Math.cos(rotY)) * d;
    addBoxCollider(rx, baseY + h * 0.48, rz, rotW, h, rotD);
  }

  const fallbackRockGeo = tracker.trackGeo(createProceduralRockGeometry(6619));
  const fallbackRockMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x6e665c, roughness: 0.95, metalness: 0.02 })
  );
  const addCliffBatch = (tpl: THREE.Group | null, items: InstanceTransform[]) => {
    if (items.length === 0) return;
    if (tpl) {
      const meshes = createInstancedMeshesFromGlb(tpl, items, visual.shadowsEnabled, true);
      for (const m of meshes) {
        dynamicInstancedMeshes.push(m);
        tracker.root.add(m);
      }
    } else {
      const m = populateInstancedMesh(fallbackRockGeo, fallbackRockMat, items.map((it) => ({
        ...it,
        y: it.y + 4,
        sx: (it.sx ?? 1) * 18,
        sy: (it.sy ?? 1) * 12,
        sz: (it.sz ?? 1) * 14,
      })), true, true);
      tracker.shadowCastersSecondary.push(m);
      tracker.root.add(m);
    }
  };
  addCliffBatch(cliff01Glb, cliff01Items);
  addCliffBatch(cliff02Glb, cliff02Items);

  // Defensive barriers around Kalekol helipad, runway apron & outpost entrances
  const barrierItems: InstanceTransform[] = [];
  const addBarrier = (bx: number, by: number, bz: number, ry: number) => {
    barrierItems.push({ x: bx, y: by, z: bz, sx: 1, sy: 1, sz: 1, ry });
    const bw = Math.abs(Math.cos(ry)) * 6.8 + Math.abs(Math.sin(ry)) * 1.1;
    const bd = Math.abs(Math.sin(ry)) * 6.8 + Math.abs(Math.cos(ry)) * 1.1;
    addBoxCollider(bx, by + 1.1, bz, bw, 2.2, bd);
  };
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    if (Math.abs(Math.sin(a)) < 0.3) continue;
    const bx = Math.cos(a) * 20;
    const bz = 18 + Math.sin(a) * 20;
    addBarrier(bx, KALEKOL_CENTER.y, bz, -a + Math.PI * 0.5);
  }
  for (let i = 0; i < 8; i++) {
    const bx = RUNWAY_CENTER.x + 28;
    const bz = RUNWAY_CENTER.z + 110 + i * 16;
    addBarrier(bx, RUNWAY_CENTER.y, bz, Math.PI * 0.5);
  }
  for (const op of OUTPOST_SITES) {
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + 0.4;
      const bx = op.x + Math.cos(a) * 16;
      const bz = op.z + Math.sin(a) * 16;
      addBarrier(bx, op.y, bz, -a + Math.PI * 0.5);
    }
  }
  if (barriersGlb) {
    const meshes = createInstancedMeshesFromGlb(barriersGlb, barrierItems, visual.shadowsEnabled, true);
    for (const m of meshes) {
      dynamicInstancedMeshes.push(m);
      tracker.root.add(m);
    }
  } else {
    const m = populateInstancedMesh(unitBoxGeo, concreteMat, barrierItems.map((it) => ({
      ...it, y: it.y + 1.0, sx: 6.0, sy: 2.0, sz: 1.4,
    })), true, true);
    tracker.root.add(m);
  }

  // Hardy mountain conifer trees along valley banks & mid slopes (10m..125m)
  const treeItems: InstanceTransform[] = [];
  for (let attempt = 0; attempt < 1400 && treeItems.length < 185; attempt++) {
    const tx = (rng() - 0.5) * 3200;
    const tz = (rng() - 0.5) * 3200;
    if (!isClearZone(tx, tz, 18)) continue;
    const sc = 0.8 + rng() * 0.85;
    const fp = sampleFootprintElevation(tx, tz, 3.1 * sc, 3.1 * sc, 0, sampleHakkariHeight);
    if (fp.centerY < 10 || fp.centerY > 125) continue;
    if (fp.spanY > 2.2 * sc) continue;
    const baseY = fp.minY - 0.35;
    treeItems.push({ x: tx, y: baseY, z: tz, sx: sc, sy: sc, sz: sc, ry: rng() * Math.PI * 2 });
    addBoxCollider(tx, baseY + 4.0 * sc, tz, 2.4 * sc, 7.6 * sc, 2.4 * sc);
  }
  if (treesGlb) {
    const meshes = createInstancedMeshesFromGlb(treesGlb, treeItems, false, true);
    for (const m of meshes) {
      dynamicInstancedMeshes.push(m);
      tracker.root.add(m);
    }
  } else {
    const coneGeo = tracker.trackGeo(new THREE.ConeGeometry(2.6, 8.5, 6));
    const pineMat = tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x3b4d32, roughness: 0.94 }));
    const m = populateInstancedMesh(coneGeo, pineMat, treeItems.map((it) => ({ ...it, y: it.y + 4.2 })), false, true);
    tracker.root.add(m);
  }

  // Markings, static runway lights, and red obstacle beacons
  const markingMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 })),
    markingItems,
    false,
    true
  );
  const staticLightMesh = populateInstancedMesh(unitBoxGeo, nightEmissiveMat, staticLightItems, false, false);
  const beaconMesh = populateInstancedMesh(
    unitBoxGeo,
    hdrLightMat,
    beaconPositions.map((p) => ({ x: p.x, y: p.y, z: p.z, sx: 1.0, sy: 1.0, sz: 1.0, color: new THREE.Color(2.8, 0.2, 0.16) })),
    false,
    false
  );
  tracker.root.add(markingMesh, staticLightMesh, beaconMesh);

  const targetZones: MapTargetZone[] = [
    { name: 'Zap Taş Köprüsü', x: bridgeX, z: bridgeZ, radius: 95, sampleHeight: sampleHakkariHeight },
    { name: 'Kuzeydoğu Radar Tepesi', x: 340, z: -620, radius: 90, sampleHeight: sampleHakkariHeight },
    { name: 'Kuzeybatı Sırt Karakolu', x: -560, z: -480, radius: 95, sampleHeight: sampleHakkariHeight },
    { name: 'Doğu Yamaç Karakolu', x: 620, z: 260, radius: 95, sampleHeight: sampleHakkariHeight },
    { name: 'Vadi Jet Pisti', x: RUNWAY_CENTER.x, z: RUNWAY_CENTER.z, radius: 130, sampleHeight: sampleHakkariHeight },
    { name: 'Kuzey Kanyon Konvoyu', x: Math.round(getHakkariCanyonCenterX(-980)), z: -980, radius: 105, sampleHeight: sampleHakkariHeight },
  ];

  const baseResult = finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: KALEKOL_CENTER.y + 4, z: 18 },
    visual,
    beaconMesh,
    beaconPositions.map(() => rng() * Math.PI * 2),
    [2.8, 0.2, 0.16],
    (dt) => {
      for (const r of fallbackRadarRotors) {
        r.rotation.y += dt * 1.1;
      }
    },
    targetZones
  );

  return {
    ...baseResult,
    trimeshColliders: [terrainTrimesh],
    setVisualSettings: (opts: MapVisualSettings) => {
      baseResult.setVisualSettings(opts);
      uNightLightScale.value = getNightEmissiveScale(opts.lightingPreset);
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
