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
  sampleFootprintElevation,
} from './MapAssetHelper';
import {
  createMultiScaleGroundMaterial,
  createNightEmissiveInstancedMaterial,
  createPbrContainerMaterial,
} from './TacticalShaders';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates high-detail seamless tileable matte arid valley earth/sand-gravel/rock
 * albedo, bump, and roughness textures tuned so SİHA emerald/orange CCIP rings read cleanly
 * across all 4 lighting presets while delivering strong speed & scale cues at low altitude.
 */
function createAridValleyGroundTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rng = createRng(55019);
  const [colCanvas, colCtx] = createCanvas(size, size);
  const [bmpCanvas, bmpCtx] = createCanvas(size, size);
  const [rghCanvas, rghCtx] = createCanvas(size, size);

  const n4 = createTileableNoise2D(6101, 4);
  const n8 = createTileableNoise2D(7207, 8);
  const n16 = createTileableNoise2D(8311, 16);
  const n32 = createTileableNoise2D(9413, 32);
  const nSteppe = createTileableNoise2D(4051, 4);

  const colImg = colCtx.createImageData(size, size);
  const bmpImg = bmpCtx.createImageData(size, size);
  const rghImg = rghCtx.createImageData(size, size);
  const colData = colImg.data;
  const bmpData = bmpImg.data;
  const rghData = rghImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const o1 = n4(u, v);
      const o2 = n8(u, v);
      const o3 = n16(u, v);
      const o4 = n32(u, v);
      const fbm = o1 * 0.48 + o2 * 0.26 + o3 * 0.16 + o4 * 0.1;

      // Subtle ridged rock vein signal
      const ridge = 1 - Math.abs(o2 * 2 - 1);
      const ridgeSharp = ridge * ridge * (0.45 + 0.55 * o3);

      // Matte arid earth base (#87775f) blending dark rocky soil (#695c49),
      // warm ochre dust (#a18d70), and muted dry steppe soil (#746d55)
      let r = 135;
      let g = 119;
      let b = 95;

      const darkMix = 1 - smoothstep(0.22, 0.5, fbm);
      r += (105 - r) * darkMix * 0.9;
      g += (92 - g) * darkMix * 0.9;
      b += (73 - b) * darkMix * 0.9;

      const warmMix = smoothstep(0.48, 0.82, fbm);
      r += (161 - r) * warmMix * 0.88;
      g += (141 - g) * warmMix * 0.88;
      b += (112 - b) * warmMix * 0.88;

      const steppeMix = smoothstep(0.56, 0.86, nSteppe(u, v)) * (1 - darkMix * 0.4);
      r += (116 - r) * steppeMix * 0.45;
      g += (109 - g) * steppeMix * 0.45;
      b += (85 - b) * steppeMix * 0.45;

      // Subtle rocky strata/vein darkening
      const veinFactor = smoothstep(0.58, 0.92, ridgeSharp);
      r -= veinFactor * 14;
      g -= veinFactor * 13;
      b -= veinFactor * 11;

      // Fine high-frequency gravel/grit pixel noise
      const grain = (rng() - 0.5) * 32;
      const micro = (o4 - 0.5) * 18;
      const delta = grain + micro;

      const idx = (y * size + x) * 4;
      colData[idx] = clampByte(r + delta);
      colData[idx + 1] = clampByte(g + delta * 0.92);
      colData[idx + 2] = clampByte(b + delta * 0.82);
      colData[idx + 3] = 255;

      const bumpVal = clampByte(118 + (fbm - 0.5) * 86 + veinFactor * 26 + grain * 1.2);
      bmpData[idx] = bumpVal;
      bmpData[idx + 1] = bumpVal;
      bmpData[idx + 2] = bumpVal;
      bmpData[idx + 3] = 255;

      // Roughness kept strictly matte (205..248) so terrain never looks plastic
      const rghVal = clampByte(206 + (1 - veinFactor * 0.35) * 36 + (rng() - 0.5) * 12);
      rghData[idx] = rghVal;
      rghData[idx + 1] = rghVal;
      rghData[idx + 2] = rghVal;
      rghData[idx + 3] = 255;
    }
  }

  colCtx.putImageData(colImg, 0, 0);
  bmpCtx.putImageData(bmpImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);

  const forWrappedOffsets = (
    x: number,
    y: number,
    pad: number,
    draw: (ox: number, oy: number) => void
  ) => {
    const xOpts = [0];
    const yOpts = [0];
    if (x < pad) xOpts.push(size);
    else if (x > size - pad) xOpts.push(-size);
    if (y < pad) yOpts.push(size);
    else if (y > size - pad) yOpts.push(-size);
    for (let i = 0; i < xOpts.length; i++) {
      for (let j = 0; j < yOpts.length; j++) {
        draw(x + xOpts[i], y + yOpts[j]);
      }
    }
  };

  // Faint dry runoff / erosion striations and subtle wear patches
  for (let i = 0; i < 46; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 36 + rng() * 96;
    const width = 4 + rng() * 14;
    const angle = 0.28 + (rng() - 0.5) * 0.4;
    const darker = rng() < 0.55;
    const colStyle = darker ? 'rgba(84, 72, 56, 0.16)' : 'rgba(176, 156, 126, 0.12)';
    const bmpStyle = darker ? 'rgba(72, 72, 72, 0.16)' : 'rgba(175, 175, 175, 0.12)';
    forWrappedOffsets(x, y, len, (ox, oy) => {
      colCtx.save();
      colCtx.translate(ox, oy);
      colCtx.rotate(angle);
      colCtx.fillStyle = colStyle;
      colCtx.fillRect(-len * 0.5, -width * 0.5, len, width);
      colCtx.restore();

      bmpCtx.save();
      bmpCtx.translate(ox, oy);
      bmpCtx.rotate(angle);
      bmpCtx.fillStyle = bmpStyle;
      bmpCtx.fillRect(-len * 0.5, -width * 0.5, len, width);
      bmpCtx.restore();
    });
  }

  // Small flat stone patches (6..14px) for strong speed & altitude scale at low level
  for (let i = 0; i < 120; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const w = 6 + rng() * 8;
    const h = 4 + rng() * 7;
    const rot = rng() * Math.PI;
    const shade = 88 + Math.floor(rng() * 52);
    const colStyle = `rgba(${shade + 10}, ${shade + 2}, ${shade - 10}, 0.36)`;
    const bmpStyle = `rgba(${155 + Math.floor(rng() * 45)}, ${155 + Math.floor(rng() * 45)}, ${155 + Math.floor(rng() * 45)}, 0.35)`;
    forWrappedOffsets(x, y, 16, (ox, oy) => {
      colCtx.save();
      colCtx.translate(ox, oy);
      colCtx.rotate(rot);
      colCtx.fillStyle = 'rgba(58, 50, 38, 0.22)';
      colCtx.fillRect(-w * 0.5 + 1.2, -h * 0.5 + 1.2, w, h);
      colCtx.fillStyle = colStyle;
      colCtx.fillRect(-w * 0.5, -h * 0.5, w, h);
      colCtx.restore();

      bmpCtx.save();
      bmpCtx.translate(ox, oy);
      bmpCtx.rotate(rot);
      bmpCtx.fillStyle = bmpStyle;
      bmpCtx.fillRect(-w * 0.5, -h * 0.5, w, h);
      bmpCtx.restore();
    });
  }

  // Crisp gravel bits, pebbles, and shale chips (1.5..5px) with highlight + shadow pairs
  for (let i = 0; i < 3000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const s = 1.5 + rng() * 3.5;
    const tone = rng();
    const bodyCol =
      tone < 0.36
        ? 'rgba(78, 68, 54, 0.68)'
        : tone < 0.72
          ? 'rgba(116, 102, 82, 0.6)'
          : 'rgba(178, 160, 130, 0.58)';
    forWrappedOffsets(x, y, s + 2, (ox, oy) => {
      colCtx.fillStyle = 'rgba(46, 40, 32, 0.34)';
      colCtx.fillRect(ox + 0.9, oy + 0.9, s, s);
      colCtx.fillStyle = bodyCol;
      colCtx.fillRect(ox, oy, s, s);

      bmpCtx.fillStyle = 'rgba(58, 58, 58, 0.36)';
      bmpCtx.fillRect(ox + 0.9, oy + 0.9, s, s);
      bmpCtx.fillStyle = tone > 0.5 ? 'rgba(220, 220, 220, 0.65)' : 'rgba(172, 172, 172, 0.55)';
      bmpCtx.fillRect(ox, oy, s, s);
    });
  }

  const configureValleyTex = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(180, 180);
    tex.anisotropy = 8;
    if (isColor) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: configureValleyTex(colCanvas, true),
    bumpMap: configureValleyTex(bmpCanvas, false),
    roughnessMap: configureValleyTex(rghCanvas, false),
  };
}

/**
 * Deterministic continuous 2D value noise for smooth valley ridge geometry.
 */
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
  const ab = a + (b - a) * fx;
  const cd = c + (d - c) * fx;
  return ab + (cd - ab) * fz;
}

function valleyFbm(x: number, z: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    sum += amp * valueNoise2D(x * freq, z * freq);
    freq *= 2.02;
    amp *= 0.5;
  }
  return sum;
}

export function sampleValleyHeight(x: number, z: number): number {
  // Rounded-box distance outside the flat operational basin (|x|<=1250, z in [-1450, 1250])
  const dx = Math.max(0, Math.abs(x) - 1250);
  const dz = Math.max(0, Math.max(-1450 - z, z - 1250));
  const dist = Math.hypot(dx, dz);

  let perimeterH = 0;
  if (dist > 0 && dist < 920) {
    const rise = smoothstep(0, 380, dist);
    const taper = 1 - smoothstep(520, 920, dist);
    const ridgeNoise = valleyFbm(x * 0.0018 + 11.7, z * 0.0018 - 7.3);
    const detailRidge = 1 - Math.abs(valueNoise2D(x * 0.0042 + 3.1, z * 0.0042 + 5.9) * 2 - 1);
    const southScale = z > 900 ? 1 - 0.22 * smoothstep(900, 1400, z) : 1;
    const peak = (95 + ridgeNoise * 70 + detailRidge * 30) * southScale;
    perimeterH = rise * taper * peak;
  }

  // Smooth canyon ridge embankments flanking the Tactical Bridge gulch (z = -760)
  let canyonH = 0;
  const zDist = Math.abs(z + 760);
  if (zDist < 170) {
    const zBellRaw = 1 - smoothstep(0, 170, zDist);
    const zBell = zBellRaw * zBellRaw;
    const westMask = smoothstep(-130, -280, x);
    const eastMask = smoothstep(130, 280, x);
    const flankMask = Math.max(westMask, eastMask);
    if (flankMask > 0) {
      const canyonNoise = valleyFbm(x * 0.0045 - 4.2, z * 0.0045 + 8.6);
      canyonH = flankMask * zBell * (38 + 24 * canyonNoise);
    }
  }

  return Math.max(perimeterH, canyonH);
}

/**
 * Generates a faceted natural boulder geometry with flattened base so scattered
 * rock outcrops blend organically into the terrain instead of reading as sharp cubes.
 */
function createRockOutcropGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(0.65, 1);
  const pos = geo.getAttribute('position');
  const rng = createRng(seed);
  // Quantized vertex key displacement so shared vertices move consistently without cracks
  const offsetMap = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
    let scale = offsetMap.get(key);
    if (scale === undefined) {
      scale = 0.78 + rng() * 0.42;
      offsetMap.set(key, scale);
    }
    const nx = x * scale;
    const ny = Math.max(-0.22, y * (0.7 + (scale - 0.78) * 0.65));
    const nz = z * scale;
    pos.setXYZ(i, nx, ny, nz);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates a weathered military concrete / steel panel texture for hangars & bunkers
 */
function createMilitaryConcreteTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = createRng(88421);
  const [canvas, ctx] = createCanvas(size, size);

  ctx.fillStyle = '#73706a';
  ctx.fillRect(0, 0, size, size);

  // Panel seams
  ctx.strokeStyle = '#57544f';
  ctx.lineWidth = 2;
  for (let y = 0; y < size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  for (let x = 0; x < size; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }

  for (let i = 0; i < 4500; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 98 + Math.floor(rng() * 34);
    ctx.fillStyle = `rgb(${v}, ${v - 2}, ${v - 5})`;
    ctx.fillRect(x, y, 2, 2);
  }

  return configureTexture(canvas, 4, 2, true);
}

/**
 * Generates weathered dark military runway asphalt texture
 */
function createRunwayAsphaltTexture(): THREE.CanvasTexture {
  const size = 256;
  const rng = createRng(71234);
  const [canvas, ctx] = createCanvas(size, size);

  ctx.fillStyle = '#2b2e33';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 6000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 34 + Math.floor(rng() * 26);
    ctx.fillStyle = `rgb(${v}, ${v + 1}, ${v + 3})`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Subtle tire rubber streak along center
  ctx.fillStyle = 'rgba(18, 20, 24, 0.32)';
  ctx.fillRect(size * 0.38, 0, size * 0.24, size);

  return configureTexture(canvas, 2, 48, true);
}

/**
 * Builds the 4500m x 4500m "Askeri Operasyon Vadisi" (`military_valley`) procedural map.
 * Strict sharp-edged / flat-roofed architecture (ZERO domes, spheres, or arched hangars)
 * for crisp SİHA CCIP surface projection and thrilling FPV fly-through corridors.
 */
export function buildMilitaryValleyMap(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): MapBuildResult {
  const rng = createRng(20261225);
  const tracker = createTracker(scene, 'ProceduralMap_MilitaryValley');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  // Widen directional light shadow frustum slightly to cover the airbase & depot cleanly
  atmosphere.sunLight.shadow.camera.left = -280;
  atmosphere.sunLight.shadow.camera.right = 280;
  atmosphere.sunLight.shadow.camera.top = 280;
  atmosphere.sunLight.shadow.camera.bottom = -280;
  atmosphere.sunLight.shadow.camera.far = 2200;
  atmosphere.sunLight.shadow.camera.updateProjectionMatrix();

  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const rockOutcropGeo = tracker.trackGeo(createRockOutcropGeometry(99317));

  // Shared procedural textures
  const valleyGroundTex = createAridValleyGroundTextures();
  tracker.trackTex(valleyGroundTex.map);
  tracker.trackTex(valleyGroundTex.bumpMap);
  tracker.trackTex(valleyGroundTex.roughnessMap);
  const concreteTex = tracker.trackTex(createMilitaryConcreteTexture());
  const runwayTex = tracker.trackTex(createRunwayAsphaltTexture());
  const helipadTex = createHelipadTextures('#f59e0b');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);

  // Shared materials
  const concreteMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: concreteTex,
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.08,
    })
  );
  const steelMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.45,
    })
  );
  const rockMapTex = tracker.trackTex(valleyGroundTex.map.clone());
  rockMapTex.repeat.set(2, 2);
  rockMapTex.needsUpdate = true;
  const rockBumpTex = tracker.trackTex(valleyGroundTex.bumpMap.clone());
  rockBumpTex.repeat.set(2, 2);
  rockBumpTex.needsUpdate = true;
  const terrainRockMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: rockMapTex,
      bumpMap: rockBumpTex,
      bumpScale: 0.35,
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.03,
    })
  );
  const darkGlassMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x162230,
      roughness: 0.22,
      metalness: 0.72,
    })
  );
  const markingMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.8,
      metalness: 0.05,
    })
  );
  const hdrLightMat = tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const uNightLightScale = uniform(getNightEmissiveScale(visual.lightingPreset));
  const nightEmissiveMat = tracker.trackMat(
    createNightEmissiveInstancedMaterial(uNightLightScale)
  );
  const shrubMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x5c6648, roughness: 0.95, metalness: 0.02 })
  );

  // Instance buckets
  const concreteItems: InstanceTransform[] = [];
  const steelItems: InstanceTransform[] = [];
  const containerItems: InstanceTransform[] = [];
  const rockItems: InstanceTransform[] = [];
  const glassItems: InstanceTransform[] = [];
  const markingItems: InstanceTransform[] = [];
  const staticLightItems: InstanceTransform[] = [];
  const beaconItems: InstanceTransform[] = [];
  const shrubItems: InstanceTransform[] = [];

  const addBoxCollider = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    tracker.boxColliders.push({
      x,
      y,
      z,
      hx: sx * 0.5,
      hy: sy * 0.5,
      hz: sz * 0.5,
    });
  };

  // =========================================================================
  // 1. TERRAIN (4500m x 4500m smooth heightfield) & SEAMLESS OUTER SKIRT
  // =========================================================================
  const terrainGeo = tracker.trackGeo(new THREE.PlaneGeometry(4500, 4500, 180, 180));
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.getAttribute('position');
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    posAttr.setY(i, sampleValleyHeight(vx, vz));
  }
  posAttr.needsUpdate = true;
  terrainGeo.computeVertexNormals();

  // Vertex tinting blends flat operational basin cleanly into foothills, dry gulch, and rocky slopes
  const normAttr = terrainGeo.getAttribute('normal');
  const colors = new Float32Array(posAttr.count * 3);
  const baseCol = new THREE.Color(1, 1, 1);
  const gulchCol = new THREE.Color(0.76, 0.72, 0.67);
  const foothillCol = new THREE.Color(1.04, 0.96, 0.86);
  const ridgeRockCol = new THREE.Color(0.84, 0.77, 0.68);
  const slateStrataCol = new THREE.Color(0.68, 0.64, 0.58);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const slope = Math.max(0, 1 - normAttr.getY(i));

    tmpCol.copy(baseCol);

    if (vy < 0.3) {
      // Organic dry canyon gulch darkening along z = -760
      const gz = Math.abs(vz + 760);
      const gx = Math.abs(vx);
      if (gz < 95 && gx < 320) {
        const gMask =
          (1 - smoothstep(28, 95, gz)) *
          (1 - smoothstep(180, 320, gx)) *
          (1 - smoothstep(0.0, 0.3, vy));
        tmpCol.lerp(gulchCol, gMask);
      }
    } else {
      // Smooth transition from dusty ochre foothills to weathered sandstone/slate slopes
      const foothillMix = smoothstep(0.4, 28, vy);
      tmpCol.lerp(foothillCol, foothillMix * 0.55);

      const elevRock = smoothstep(24, 115, vy);
      const slopeRock = smoothstep(0.16, 0.42, slope);
      const rockMix = Math.min(1, Math.max(elevRock * 0.75, slopeRock));
      tmpCol.lerp(ridgeRockCol, rockMix);

      const strata = 0.5 + 0.5 * Math.sin(vy * 0.2 + valueNoise2D(vx * 0.006, vz * 0.006) * 2.8);
      tmpCol.lerp(slateStrataCol, strata * rockMix * 0.55);
    }

    colors[i * 3] = tmpCol.r;
    colors[i * 3 + 1] = tmpCol.g;
    colors[i * 3 + 2] = tmpCol.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const terrainMesh = new THREE.Mesh(
    terrainGeo,
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'arid_valley',
        pbrSet: 'desert',
        pbrTileSizeM: 18,
        baseColor: 0x9e8c72,
        roughness: 0.95,
        metalness: 0.03,
        vertexColors: true,
      })
    )
  );
  terrainMesh.receiveShadow = true;
  tracker.root.add(terrainMesh);

  // Seamless outer ground skirt (dual-scale PBR TSL arid valley)
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(13500, 13500)),
    tracker.trackMat(
      createMultiScaleGroundMaterial({
        archetype: 'arid_valley',
        pbrSet: 'desert',
        pbrTileSizeM: 22,
        baseColor: 0x9e8c72,
        roughness: 0.96,
        metalness: 0.02,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = -0.25;
  tracker.root.add(skirtMesh);

  const mesaTints = [
    new THREE.Color(0x8a785f),
    new THREE.Color(0x7c6c56),
    new THREE.Color(0x968368),
    new THREE.Color(0x6f614d),
  ];

  // Exact continuous Rapier trimesh collider for the valley perimeter mountains & canyon embankments
  const terrainTrimesh = buildHeightfieldTrimesh(4500, 4500, 112, 112, sampleValleyHeight);

  // =========================================================================
  // 2. ZONE 1: ANA HAVA ÜSSÜ (Main Airbase, jet-length 1100m runway)
  // =========================================================================
  const runwayMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(42, 1100)),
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
  runwayMesh.position.set(0, 0.05, 70);
  runwayMesh.receiveShadow = true;
  tracker.root.add(runwayMesh);

  // Concrete West & East hangar aprons + connecting taxiways
  const apronMat = tracker.trackMat(
    createMultiScaleGroundMaterial({
      archetype: 'port_concrete',
      pbrSet: 'concrete',
      pbrTileSizeM: 14,
      baseColor: 0x827f78,
      roughness: 0.88,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  const addFlatRoad = (x: number, z: number, w: number, d: number, y = 0.03) => {
    const m = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(w, d)), apronMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.receiveShadow = true;
    tracker.root.add(m);
  };
  addFlatRoad(-118, 70, 96, 420, 0.03); // West apron
  addFlatRoad(118, 70, 96, 420, 0.03); // East apron
  addFlatRoad(-56, 360, 74, 28, 0.032); // West south taxiway
  addFlatRoad(56, 360, 74, 28, 0.032); // East south taxiway
  addFlatRoad(-56, 70, 74, 24, 0.032); // West mid taxiway
  addFlatRoad(56, 70, 74, 24, 0.032); // East mid taxiway
  addFlatRoad(-56, -240, 74, 26, 0.032); // West north taxiway
  addFlatRoad(56, -240, 74, 26, 0.032); // East north taxiway
  addFlatRoad(360, -40, 420, 22, 0.032); // Access road to Fuel & Munitions Depot

  // Runway markings: white threshold piano keys & dashed centerline
  const whiteMark = new THREE.Color(0xe6e4de);
  const yellowMark = new THREE.Color(0xd9a938);
  for (const tz of [604, -464]) {
    for (let sx = -16; sx <= 16; sx += 4) {
      if (Math.abs(sx) < 2) continue;
      markingItems.push({ x: sx, y: 0.08, z: tz, sx: 1.6, sy: 0.02, sz: 16, color: whiteMark });
    }
  }
  for (let z = -444; z <= 586; z += 22) {
    markingItems.push({ x: 0, y: 0.08, z, sx: 0.65, sy: 0.02, sz: 11, color: whiteMark });
  }
  // Runway edge solid lines
  for (const ex of [-19.6, 19.6]) {
    markingItems.push({ x: ex, y: 0.08, z: 70, sx: 0.5, sy: 0.02, sz: 1088, color: yellowMark });
  }

  // Night-mode HDR runway edge lights (sharp small prismatic fixtures)
  const amberLight = new THREE.Color(2.8, 1.6, 0.35);
  const greenLight = new THREE.Color(0.35, 2.9, 0.9);
  const redLight = new THREE.Color(3.1, 0.24, 0.16);
  const winGlow = new THREE.Color(1.4, 2.2, 2.5);
  const cyanLight = new THREE.Color(0.35, 2.0, 2.6);
  for (let z = -472; z <= 612; z += 34) {
    const isEnd = z <= -456 || z >= 596;
    const col = isEnd ? greenLight : amberLight;
    staticLightItems.push(
      { x: -22.5, y: 0.45, z, sx: 0.55, sy: 0.55, sz: 0.55, color: col },
      { x: 22.5, y: 0.45, z, sx: 0.55, sy: 0.55, sz: 0.55, color: col }
    );
  }
  for (const tz of [-480, 620]) {
    const dir = tz < 0 ? -1 : 1;
    for (let sx = -16; sx <= 16; sx += 4) {
      staticLightItems.push({ x: sx, y: 0.4, z: tz, sx: 0.65, sy: 0.55, sz: 0.65, color: greenLight });
    }
    for (let stepIdx = 1; stepIdx <= 4; stepIdx++) {
      staticLightItems.push({ x: 0, y: 0.48, z: tz + dir * stepIdx * 20, sx: 4.0, sy: 0.5, sz: 0.65, color: redLight });
    }
  }

  // 3 Flat Concrete Helipads (main spawn pad + 2 apron pads + 1 FOB pad added later)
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
  const addHelipad = (x: number, z: number, size: number) => {
    const pad = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(size, size)), helipadMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(x, 0.065, z);
    pad.receiveShadow = true;
    tracker.root.add(pad);
  };
  addHelipad(0, 580, 22); // Main Runway/Helipad Spawn
  addHelipad(-98, 360, 20);
  addHelipad(98, 360, 20);

  // 6 Open-Ended Fly-Through Rectangular Flat-Roofed Steel Hangars (human/aircraft scale preserved)
  // Built from 3 separate colliders: Left Wall, Right Wall, Flat Roof Slab (100% open interior!)
  const hangarWallColor = new THREE.Color(0x555c63);
  const hangarRoofColor = new THREE.Color(0x6b6a64);
  const addFlyThroughHangar = (cx: number, cz: number, w = 26, h = 11.5, d = 38) => {
    const wallThick = 1.4;
    const roofThick = 1.2;
    const leftX = cx - (w * 0.5 - wallThick * 0.5);
    const rightX = cx + (w * 0.5 - wallThick * 0.5);

    // Left Wall
    steelItems.push({ x: leftX, y: h * 0.5, z: cz, sx: wallThick, sy: h, sz: d, color: hangarWallColor });
    addBoxCollider(leftX, h * 0.5, cz, wallThick, h, d);

    // Right Wall
    steelItems.push({ x: rightX, y: h * 0.5, z: cz, sx: wallThick, sy: h, sz: d, color: hangarWallColor });
    addBoxCollider(rightX, h * 0.5, cz, wallThick, h, d);

    // Flat Solid Roof Slab (CCIP & rooftop targets sit cleanly here)
    const roofY = h + roofThick * 0.5;
    concreteItems.push({
      x: cx,
      y: roofY,
      z: cz,
      sx: w + 1.4,
      sy: roofThick,
      sz: d + 0.8,
      color: hangarRoofColor,
    });
    addBoxCollider(cx, roofY, cz, w + 1.4, roofThick, d + 0.8);

    // Exterior buttress ribs along walls (visual detail only)
    for (let rz = -d * 0.42; rz <= d * 0.42; rz += d * 0.28) {
      steelItems.push(
        { x: leftX - 0.8, y: h * 0.5, z: cz + rz, sx: 0.7, sy: h, sz: 0.9, color: new THREE.Color(0x3f454c) },
        { x: rightX + 0.8, y: h * 0.5, z: cz + rz, sx: 0.7, sy: h, sz: 0.9, color: new THREE.Color(0x3f454c) }
      );
    }

    // Interior ceiling guide lights & portal edge strips
    staticLightItems.push(
      { x: cx, y: h - 0.25, z: cz - d * 0.3, sx: 5.5, sy: 0.25, sz: 0.45, color: amberLight },
      { x: cx, y: h - 0.25, z: cz, sx: 5.5, sy: 0.25, sz: 0.45, color: amberLight },
      { x: cx, y: h - 0.25, z: cz + d * 0.3, sx: 5.5, sy: 0.25, sz: 0.45, color: amberLight }
    );
  };

  addFlyThroughHangar(-118, 210);
  addFlyThroughHangar(-118, 70);
  addFlyThroughHangar(-118, -70);
  addFlyThroughHangar(118, 210);
  addFlyThroughHangar(118, 70);
  addFlyThroughHangar(118, -70);

  // Sharp-Edged Flat-Roofed Air Traffic Control (ATC) Tower at (-68, 0, 290)
  const atcX = -68;
  const atcZ = 290;
  const concLight = new THREE.Color(0x9a958b);
  const concMid = new THREE.Color(0x827e75);
  const concDark = new THREE.Color(0x636059);

  // ATC Base
  concreteItems.push({ x: atcX, y: 3.5, z: atcZ, sx: 14, sy: 7, sz: 14, color: concMid });
  addBoxCollider(atcX, 3.5, atcZ, 14, 7, 14);
  // ATC Shaft
  concreteItems.push({ x: atcX, y: 15, z: atcZ, sx: 7.5, sy: 16, sz: 7.5, color: concLight });
  addBoxCollider(atcX, 15, atcZ, 7.5, 16, 7.5);
  // ATC Cantilevered Glass Control Cab + night emissive window bands
  glassItems.push({ x: atcX, y: 25.2, z: atcZ, sx: 12.2, sy: 3.6, sz: 12.2 });
  staticLightItems.push(
    { x: atcX, y: 25.2, z: atcZ + 6.18, sx: 10.6, sy: 1.5, sz: 0.2, color: winGlow },
    { x: atcX, y: 25.2, z: atcZ - 6.18, sx: 10.6, sy: 1.5, sz: 0.2, color: winGlow },
    { x: atcX + 6.18, y: 25.2, z: atcZ, sx: 0.2, sy: 1.5, sz: 10.6, color: winGlow },
    { x: atcX - 6.18, y: 25.2, z: atcZ, sx: 0.2, sy: 1.5, sz: 10.6, color: winGlow }
  );
  // ATC Flat Roof Cap
  concreteItems.push({ x: atcX, y: 27.6, z: atcZ, sx: 13.4, sy: 1.2, sz: 13.4, color: concDark });
  addBoxCollider(atcX, 25.6, atcZ, 13.4, 5.2, 13.4);
  // ATC Rooftop Beacon
  beaconItems.push({ x: atcX, y: 28.8, z: atcZ, sx: 0.85, sy: 0.85, sz: 0.85 });

  // =========================================================================
  // 3. ZONE 2: YAKIT & MÜHİMMAT ALANI (East Flank, x: +620, z: -40)
  // =========================================================================
  addFlatRoad(620, -40, 180, 180, 0.03);

  // 4 Reinforced Flat-Roofed Rectangular Munitions Bunkers
  const bunkerSpecs: ReadonlyArray<[number, number, number, number, number]> = [
    [575, -92, 24, 7.2, 15],
    [665, -92, 24, 7.2, 15],
    [575, 16, 22, 6.8, 16],
    [665, 16, 22, 6.8, 16],
  ];
  for (const [bx, bz, bw, bh, bd] of bunkerSpecs) {
    concreteItems.push({ x: bx, y: bh * 0.5, z: bz, sx: bw, sy: bh, sz: bd, color: concMid });
    addBoxCollider(bx, bh * 0.5, bz, bw, bh, bd);
    // Flat roof parapet lip
    concreteItems.push({ x: bx, y: bh + 0.3, z: bz, sx: bw + 0.6, sy: 0.6, sz: bd + 0.6, color: concDark });
    // Blast door accent
    steelItems.push({ x: bx, y: 2.6, z: bz + (bz < -40 ? bd * 0.5 + 0.15 : -bd * 0.5 - 0.15), sx: 6.5, sy: 5.2, sz: 0.35, color: new THREE.Color(0x3a3f45) });
  }

  // Stacked Shipping Containers (InstancedMesh + boxColliders)
  const containerPalette = [
    new THREE.Color(0x4e5c45), // olive drab
    new THREE.Color(0x9a845e), // desert tan
    new THREE.Color(0x4a5560), // slate steel
    new THREE.Color(0x7c4a38), // rust oxide
  ];
  const containerSlots: ReadonlyArray<[number, number, number, number]> = [
    [594, -40, 12, 3.2],
    [609, -40, 12, 3.2],
    [624, -40, 12, 3.2],
    [639, -40, 12, 3.2],
    [654, -40, 12, 3.2],
    [620, -58, 12, 3.2],
    [620, -22, 12, 3.2],
    [562, -26, 3.2, 12],
    [562, -56, 3.2, 12],
  ];
  for (const [cx, cz, sx, sz] of containerSlots) {
    const stack = rng() < 0.55 ? 2 : 1;
    const h = 3.2;
    for (let s = 0; s < stack; s++) {
      const cy = h * 0.5 + s * h;
      containerItems.push({
        x: cx,
        y: cy,
        z: cz,
        sx,
        sy: h,
        sz,
        color: containerPalette[Math.floor(rng() * containerPalette.length)],
      });
      addBoxCollider(cx, cy, cz, sx, h, sz);
    }
  }

  // Concrete T-Wall Blast Barriers framing the Munitions Depot perimeter
  const addTWallLine = (x0: number, z0: number, x1: number, z1: number, segLen = 9) => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.floor(len / segLen));
    const isAlongX = Math.abs(dx) >= Math.abs(dz);
    const sx = isAlongX ? len / steps - 0.35 : 1.1;
    const sz = isAlongX ? 1.1 : len / steps - 0.35;
    for (let i = 0; i < steps; i++) {
      const frac = (i + 0.5) / steps;
      const wx = x0 + dx * frac;
      const wz = z0 + dz * frac;
      concreteItems.push({ x: wx, y: 1.9, z: wz, sx, sy: 3.8, sz, color: concLight });
      addBoxCollider(wx, 1.9, wz, sx, 3.8, sz);
    }
  };
  addTWallLine(525, -135, 715, -135);
  addTWallLine(525, 55, 715, 55);
  addTWallLine(715, -135, 715, 55);
  addTWallLine(525, -135, 525, -56);
  addTWallLine(525, -24, 525, 55);

  // 2 Square Flat-Roofed Guard Watchtowers
  const addWatchtower = (wx: number, wz: number) => {
    concreteItems.push({ x: wx, y: 6.5, z: wz, sx: 4.8, sy: 13, sz: 4.8, color: concMid });
    addBoxCollider(wx, 6.5, wz, 4.8, 13, 4.8);
    glassItems.push({ x: wx, y: 14.3, z: wz, sx: 6.8, sy: 2.4, sz: 6.8 });
    staticLightItems.push(
      { x: wx, y: 14.3, z: wz + 3.48, sx: 5.6, sy: 0.95, sz: 0.16, color: winGlow },
      { x: wx, y: 14.3, z: wz - 3.48, sx: 5.6, sy: 0.95, sz: 0.16, color: winGlow },
      { x: wx + 3.48, y: 14.3, z: wz, sx: 0.16, sy: 0.95, sz: 5.6, color: winGlow },
      { x: wx - 3.48, y: 14.3, z: wz, sx: 0.16, sy: 0.95, sz: 5.6, color: winGlow }
    );
    concreteItems.push({ x: wx, y: 16.0, z: wz, sx: 7.6, sy: 1.0, sz: 7.6, color: concDark });
    addBoxCollider(wx, 14.7, wz, 7.6, 3.6, 7.6);
    beaconItems.push({ x: wx, y: 17.0, z: wz, sx: 0.7, sy: 0.7, sz: 0.7 });
  };
  addWatchtower(536, -124);
  addWatchtower(704, 44);

  // =========================================================================
  // 4. ZONE 3: TAKTİK KÖPRÜ & KONVOY YOLU (North, x: 0, z: -760)
  // =========================================================================
  // Straight military convoy road from runway north end to FOB
  addFlatRoad(0, -580, 22, 200, 0.032);
  addFlatRoad(0, -980, 22, 300, 0.032);
  for (let z = -1115; z <= -845; z += 18) {
    markingItems.push({ x: 0, y: 0.055, z, sx: 0.45, sy: 0.02, sz: 8.5, color: yellowMark });
  }
  for (let z = -665; z <= -495; z += 18) {
    markingItems.push({ x: 0, y: 0.055, z, sx: 0.45, sy: 0.02, sz: 8.5, color: yellowMark });
  }

  // Sharp-Edged Flat-Deck Concrete/Steel Military Bridge at (0, z = -760)
  // Elevated flat deck at y = 13.0..14.4m; open span underneath for FPV & low-altitude fly-throughs!
  const bridgeZ = -760;
  const bridgeLen = 140;
  const bridgeW = 24;
  const deckBottomY = 12.4;
  const deckThick = 1.6;
  const deckCenterY = deckBottomY + deckThick * 0.5; // 13.2m (top at 14.0m)

  // Elevated Flat Bridge Deck Slab (solid for CCIP & top targets)
  concreteItems.push({
    x: 0,
    y: deckCenterY,
    z: bridgeZ,
    sx: bridgeW,
    sy: deckThick,
    sz: bridgeLen,
    color: concMid,
  });
  addBoxCollider(0, deckCenterY, bridgeZ, bridgeW, deckThick, bridgeLen);

  // Bridge Top Road Markings & Side Guardrails
  for (const gx of [-11.4, 11.4]) {
    concreteItems.push({
      x: gx,
      y: deckBottomY + deckThick + 0.65,
      z: bridgeZ,
      sx: 1.1,
      sy: 1.3,
      sz: bridgeLen,
      color: concDark,
    });
    addBoxCollider(gx, deckBottomY + deckThick + 0.65, bridgeZ, 1.1, 1.3, bridgeLen);
  }
  for (let bz = bridgeZ - 58; bz <= bridgeZ + 58; bz += 16) {
    markingItems.push({ x: 0, y: deckBottomY + deckThick + 0.04, z: bz, sx: 0.5, sy: 0.03, sz: 8, color: yellowMark });
    staticLightItems.push(
      { x: -11.4, y: deckBottomY + deckThick + 1.55, z: bz, sx: 0.5, sy: 0.5, sz: 0.5, color: amberLight },
      { x: 11.4, y: deckBottomY + deckThick + 1.55, z: bz, sx: 0.5, sy: 0.5, sz: 0.5, color: amberLight }
    );
  }

  // Bridge Support Piers (space underneath center is 100% open for FPV dives/fly-throughs!)
  const pierZCoords = [-724, -796];
  for (const pz of pierZCoords) {
    for (const px of [-9.4, 9.4]) {
      concreteItems.push({
        x: px,
        y: deckBottomY * 0.5,
        z: pz,
        sx: 3.4,
        sy: deckBottomY,
        sz: 4.4,
        color: concDark,
      });
      addBoxCollider(px, deckBottomY * 0.5, pz, 3.4, deckBottomY, 4.4);
    }
  }

  // Stepped solid concrete abutment approaches at South and North ends of the bridge
  for (const dir of [1, -1]) {
    for (let step = 0; step < 3; step++) {
      const sh = deckBottomY * (1 - step * 0.3);
      const sz = 10;
      const pz = bridgeZ + dir * (bridgeLen * 0.5 + 5 + step * 10);
      concreteItems.push({ x: 0, y: sh * 0.5, z: pz, sx: bridgeW - 2, sy: sh, sz, color: concMid });
      addBoxCollider(0, sh * 0.5, pz, bridgeW - 2, sh, sz);
    }
  }

  // =========================================================================
  // 5. ZONE 4: İLERİ KARAKOL (FOB) & RADAR KULESİ (Far North, x: 0, z: -1210)
  // =========================================================================
  addFlatRoad(0, -1210, 180, 150, 0.03);
  addHelipad(0, -1158, 20);

  // Flat-Roofed 2-Tier Concrete Command HQ
  concreteItems.push({ x: 0, y: 4.75, z: -1222, sx: 36, sy: 9.5, sz: 22, color: concMid });
  addBoxCollider(0, 4.75, -1222, 36, 9.5, 22);
  concreteItems.push({ x: 0, y: 11.75, z: -1224, sx: 16, sy: 4.5, sz: 12, color: concLight });
  addBoxCollider(0, 11.75, -1224, 16, 4.5, 12);
  glassItems.push({ x: 0, y: 11.8, z: -1215.9, sx: 12, sy: 2.2, sz: 0.3 });
  staticLightItems.push({ x: 0, y: 11.8, z: -1215.65, sx: 10.8, sy: 1.0, sz: 0.16, color: winGlow });

  // 4 Flat-Roofed Rectangular Supply Sheds / Barracks
  const fobSheds: ReadonlyArray<[number, number]> = [
    [-54, -1182],
    [-54, -1236],
    [54, -1182],
    [54, -1236],
  ];
  for (const [sx, sz] of fobSheds) {
    steelItems.push({ x: sx, y: 3.4, z: sz, sx: 20, sy: 6.8, sz: 13, color: hangarWallColor });
    addBoxCollider(sx, 3.4, sz, 20, 6.8, 13);
    concreteItems.push({ x: sx, y: 7.1, z: sz, sx: 20.6, sy: 0.6, sz: 13.6, color: concDark });
  }

  // Defensive Concrete T-Wall Perimeter around FOB
  addTWallLine(-92, -1285, 92, -1285);
  addTWallLine(-92, -1285, -92, -1135);
  addTWallLine(92, -1285, 92, -1135);
  addTWallLine(-92, -1135, -16, -1135);
  addTWallLine(16, -1135, 92, -1135);
  addWatchtower(-82, -1146);
  addWatchtower(82, -1274);

  // Sharp-Edged Rectangular Lattice Comms / Phased-Array Radar Tower (NO DOME!)
  const radX = 56;
  const radZ = -1268;
  concreteItems.push({ x: radX, y: 2.0, z: radZ, sx: 8.5, sy: 4.0, sz: 8.5, color: concDark });
  addBoxCollider(radX, 2.0, radZ, 8.5, 4.0, 8.5);
  steelItems.push({ x: radX, y: 15.0, z: radZ, sx: 4.6, sy: 22.0, sz: 4.6, color: new THREE.Color(0x4b525c) });
  addBoxCollider(radX, 15.0, radZ, 4.6, 22.0, 4.6);
  concreteItems.push({ x: radX, y: 26.6, z: radZ, sx: 7.4, sy: 1.2, sz: 7.4, color: concLight });
  addBoxCollider(radX, 26.6, radZ, 7.4, 1.2, 7.4);

  // Animated Flat Rectangular Phased-Array Radar Panel on top of the tower
  const radarRotor = new THREE.Group();
  radarRotor.position.set(radX, 27.2, radZ);
  const mast = new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry(1.1, 2.6, 1.1)), steelMat);
  mast.position.y = 1.3;
  const arrayPanel = new THREE.Mesh(
    tracker.trackGeo(new THREE.BoxGeometry(8.2, 3.2, 0.85)),
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x3b444f, roughness: 0.45, metalness: 0.65 }))
  );
  arrayPanel.position.set(0, 3.2, 0);
  arrayPanel.rotation.x = -0.18;
  arrayPanel.castShadow = true;
  const arrayGlow = new THREE.Mesh(
    tracker.trackGeo(new THREE.BoxGeometry(7.2, 0.35, 0.92)),
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: cyanLight }))
  );
  arrayGlow.position.set(0, 3.2, 0);
  arrayGlow.rotation.x = -0.18;
  radarRotor.add(mast, arrayPanel, arrayGlow);
  tracker.root.add(radarRotor);

  beaconItems.push({ x: radX, y: 32.6, z: radZ, sx: 0.85, sy: 0.85, sz: 0.85 });

  // =========================================================================
  // 6. SCATTERED ANGULAR ROCK OUTCROPS & ARID SHRUBS FOR DEPTH REFERENCE
  // =========================================================================
  for (let i = 0; i < 180; i++) {
    const rx = (rng() - 0.5) * 3100;
    const rz = (rng() - 0.5) * 3100;
    // Keep runway, aprons, munitions depot, access road, convoy road, bridge, and FOB clear
    if (Math.abs(rx) < 185 && rz > -1310 && rz < 660) continue;
    if (rx > 500 && rx < 740 && rz > -160 && rz < 80) continue;
    if (rx > 150 && rx < 520 && rz > -80 && rz < 0) continue;

    const rw = 5 + rng() * 14;
    const rd = 5 + rng() * 14;
    const rh = 2.5 + rng() * 8.5;
    const rotY = rng() * Math.PI * 2;
    const fp = sampleFootprintElevation(rx, rz, rw * 0.52, rd * 0.52, rotY, sampleValleyHeight);
    if (fp.spanY > rh * 0.9) continue;

    // createRockOutcropGeometry extends down to -0.22*rh, so seating at fp.minY + 0.14*rh embeds it -0.08*rh into the downhill slope
    const baseY = fp.minY + rh * 0.14;
    rockItems.push({
      x: rx,
      y: baseY,
      z: rz,
      sx: rw,
      sy: rh,
      sz: rd,
      ry: rotY,
      color: mesaTints[Math.floor(rng() * mesaTints.length)],
    });
    const rotW = Math.abs(Math.cos(rotY)) * rw * 0.85 + Math.abs(Math.sin(rotY)) * rd * 0.85;
    const rotD = Math.abs(Math.sin(rotY)) * rw * 0.85 + Math.abs(Math.cos(rotY)) * rd * 0.85;
    addBoxCollider(rx, baseY + rh * 0.19, rz, rotW, rh * 0.72, rotD);
  }

  for (let i = 0; i < 320; i++) {
    const sx = (rng() - 0.5) * 3200;
    const sz = (rng() - 0.5) * 3200;
    if (Math.abs(sx) < 185 && sz > -1310 && sz < 660) continue;
    if (sx > 500 && sx < 740 && sz > -160 && sz < 80) continue;
    if (sx > 150 && sx < 520 && sz > -80 && sz < 0) continue;
    const szScale = 1.2 + rng() * 2.2;
    const fp = sampleFootprintElevation(sx, sz, szScale * 0.5, szScale * 0.5, 0, sampleValleyHeight);
    if (fp.spanY > 0.85) continue;
    shrubItems.push({
      x: sx,
      y: fp.minY + 0.4,
      z: sz,
      sx: szScale,
      sy: 0.9,
      sz: szScale,
      ry: rng() * Math.PI,
    });
  }

  // =========================================================================
  // 7. INSTANCED MESHES & OPERATIONAL TARGET ZONES
  // =========================================================================
  const concreteMesh = populateInstancedMesh(unitBoxGeo, concreteMat, concreteItems, true, true);
  const steelMesh = populateInstancedMesh(unitBoxGeo, steelMat, steelItems, true, true);
  const containerMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(createPbrContainerMaterial({ tileSizeM: 2.8, metalness: 0.4, normalScale: 1.1 })),
    containerItems,
    true,
    true
  );
  const rockMesh = populateInstancedMesh(rockOutcropGeo, terrainRockMat, rockItems, true, true);
  const glassMesh = populateInstancedMesh(unitBoxGeo, darkGlassMat, glassItems, false, true);
  const markingMesh = populateInstancedMesh(unitBoxGeo, markingMat, markingItems, false, true);
  const staticLightMesh = populateInstancedMesh(unitBoxGeo, nightEmissiveMat, staticLightItems, false, false);
  const shrubMesh = populateInstancedMesh(unitBoxGeo, shrubMat, shrubItems, false, true);
  const beaconMesh = populateInstancedMesh(
    unitBoxGeo,
    hdrLightMat,
    beaconItems.map((b) => ({ ...b, color: new THREE.Color(2.8, 0.22, 0.16) })),
    false,
    false
  );

  tracker.shadowCastersPrimary.push(concreteMesh, steelMesh, containerMesh);
  tracker.shadowCastersSecondary.push(rockMesh);
  tracker.root.add(
    concreteMesh,
    steelMesh,
    containerMesh,
    rockMesh,
    glassMesh,
    markingMesh,
    staticLightMesh,
    shrubMesh,
    beaconMesh
  );

  const targetZones: MapTargetZone[] = [
    { name: 'Pist Kenarı', x: 0, z: 70, radius: 220, sampleHeight: sampleValleyHeight },
    { name: 'Mühimmat Alanı', x: 620, z: -40, radius: 150, sampleHeight: sampleValleyHeight },
    { name: 'Köprü Yolu', x: 0, z: -760, radius: 160, sampleHeight: sampleValleyHeight },
    { name: 'İleri Karakol', x: 0, z: -1210, radius: 160, sampleHeight: sampleValleyHeight },
  ];

  const baseResult = finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: 12, z: 580 },
    visual,
    beaconMesh,
    beaconItems.map(() => rng() * Math.PI * 2),
    [2.8, 0.22, 0.16],
    (dt) => {
      radarRotor.rotation.y += dt * 1.1;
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
    },
  };
}
