import * as THREE from 'three';
import {
  PRESET_MAPS,
  type CityColliderBox,
  type GraphicsQuality,
  type LightingPreset,
  type MapBuildResult,
  type MapTargetZone,
  type MapVisualSettings,
  type PresetMapId,
} from './types';
import { buildMilitaryValleyMap } from './MilitaryValleyBuilder';

// Deterministic Mulberry32 PRNG
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seamless periodic 2D value noise over normalized UV coordinates [0..1].
 * Wraps cleanly at integer boundaries so tiled ground textures have zero seams.
 */
export function createTileableNoise2D(
  seed: number,
  period: number
): (u: number, v: number) => number {
  const p = Math.max(2, Math.floor(period));
  const rng = createRng(seed);
  const grid = new Float32Array(p * p);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = rng();
  }
  const wrap = (i: number) => ((i % p) + p) % p;
  return (u: number, v: number) => {
    const x = u * p;
    const y = v * p;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    let fx = x - ix;
    let fy = y - iy;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const x0 = wrap(ix);
    const x1 = wrap(ix + 1);
    const y0 = wrap(iy);
    const y1 = wrap(iy + 1);
    const a = grid[y0 * p + x0];
    const b = grid[y0 * p + x1];
    const c = grid[y1 * p + x0];
    const d = grid[y1 * p + x1];
    const ab = a + (b - a) * fx;
    const cd = c + (d - c) * fx;
    return ab + (cd - ab) * fy;
  };
}

interface BuildingTextureSet {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
}

export interface SkyPalette {
  zenith: THREE.Color;
  mid: THREE.Color;
  antiHorizon: THREE.Color;
  warmHorizon: THREE.Color;
  goldenHorizon: THREE.Color;
  fogColor: THREE.Color;
  sunDir: THREE.Vector3;
  sunDiscColor: THREE.Color;
  sunDiscScale: number;
  sunHaloStrength: number;
  starVisibility: number;
  cloudTint: THREE.Color;
  cloudShadowTint: THREE.Color;
  cloudOpacity: number;
  airglowStrength: number;
  sunLightColor: number;
  sunLightIntensity: number;
  allowShadows: boolean;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  ambientColor: number;
  ambientIntensity: number;
  fogDensityScale: number;
}

export interface MapAtmosphereHandle {
  fog: THREE.FogExp2;
  sunLight: THREE.DirectionalLight;
  skyMaterial: THREE.ShaderMaterial;
  applyVisualSettings: (opts: MapVisualSettings) => void;
  update: (dt: number, focusPos?: { x: number; y: number; z: number }) => void;
  dispose: () => void;
}

export function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D canvas context for procedural map textures.');
  }
  return [canvas, ctx];
}

export function configureTexture(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  isColor: boolean
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

export function computeFogDensity(fogSlider: number): number {
  return 0.0004 + THREE.MathUtils.clamp(fogSlider, 0, 1) * 0.0075;
}

export function getAtmospherePreset(preset: LightingPreset): SkyPalette {
  switch (preset) {
    case 'daylight':
      return {
        zenith: new THREE.Color('#1652b8'),
        mid: new THREE.Color('#448ce0'),
        antiHorizon: new THREE.Color('#98cbf5'),
        warmHorizon: new THREE.Color('#badfff'),
        goldenHorizon: new THREE.Color('#fff0c8'),
        fogColor: new THREE.Color(0x9cc4e8),
        sunDir: new THREE.Vector3(0.45, 0.82, 0.35).normalize(),
        sunDiscColor: new THREE.Color(2.1, 2.0, 1.78),
        sunDiscScale: 1.0,
        sunHaloStrength: 0.58,
        starVisibility: 0.0,
        cloudTint: new THREE.Color('#ffffff'),
        cloudShadowTint: new THREE.Color('#8ba8c8'),
        cloudOpacity: 0.36,
        airglowStrength: 0.0,
        sunLightColor: 0xfff8eb,
        sunLightIntensity: 2.8,
        allowShadows: true,
        hemiSkyColor: 0xcce8ff,
        hemiGroundColor: 0x6b7280,
        hemiIntensity: 1.35,
        ambientColor: 0xdbeafe,
        ambientIntensity: 0.35,
        fogDensityScale: 0.52,
      };
    case 'overcast':
      return {
        zenith: new THREE.Color('#6d7b8c'),
        mid: new THREE.Color('#8f9cab'),
        antiHorizon: new THREE.Color('#bec8d4'),
        warmHorizon: new THREE.Color('#c6cfd9'),
        goldenHorizon: new THREE.Color('#d9e0e8'),
        fogColor: new THREE.Color(0xaab5c2),
        sunDir: new THREE.Vector3(0.25, 0.88, 0.3).normalize(),
        sunDiscColor: new THREE.Color(1.0, 1.0, 1.0),
        sunDiscScale: 0.0,
        sunHaloStrength: 0.14,
        starVisibility: 0.0,
        cloudTint: new THREE.Color('#dce3eb'),
        cloudShadowTint: new THREE.Color('#7a8796'),
        cloudOpacity: 0.56,
        airglowStrength: 0.0,
        sunLightColor: 0xe8eef5,
        sunLightIntensity: 0.95,
        allowShadows: false,
        hemiSkyColor: 0xe2e8f0,
        hemiGroundColor: 0x94a3b8,
        hemiIntensity: 1.75,
        ambientColor: 0xcbd5e1,
        ambientIntensity: 0.55,
        fogDensityScale: 0.82,
      };
    case 'night':
      return {
        zenith: new THREE.Color('#020510'),
        mid: new THREE.Color('#061026'),
        antiHorizon: new THREE.Color('#0f1f3d'),
        warmHorizon: new THREE.Color('#14284c'),
        goldenHorizon: new THREE.Color('#2d4a7d'),
        fogColor: new THREE.Color(0x081122),
        sunDir: new THREE.Vector3(-0.4, 0.6, 0.62).normalize(),
        sunDiscColor: new THREE.Color(1.55, 1.72, 2.15),
        sunDiscScale: 0.82,
        sunHaloStrength: 0.34,
        starVisibility: 1.0,
        cloudTint: new THREE.Color('#27406b'),
        cloudShadowTint: new THREE.Color('#050a18'),
        cloudOpacity: 0.28,
        airglowStrength: 0.42,
        sunLightColor: 0x8cb4ff,
        sunLightIntensity: 0.88,
        allowShadows: true,
        hemiSkyColor: 0x263f70,
        hemiGroundColor: 0x0b1020,
        hemiIntensity: 0.58,
        ambientColor: 0x121c36,
        ambientIntensity: 0.22,
        fogDensityScale: 1.0,
      };
    case 'sunset':
    default:
      return {
        zenith: new THREE.Color('#070b1f'),
        mid: new THREE.Color('#21143a'),
        antiHorizon: new THREE.Color('#4a254d'),
        warmHorizon: new THREE.Color('#d9412e'),
        goldenHorizon: new THREE.Color('#ffa33c'),
        fogColor: new THREE.Color(0x2b1d36),
        sunDir: new THREE.Vector3(-0.36, 0.18, -0.915).normalize(),
        sunDiscColor: new THREE.Color(2.3, 1.48, 0.82),
        sunDiscScale: 1.0,
        sunHaloStrength: 1.15,
        starVisibility: 0.42,
        cloudTint: new THREE.Color('#ff9452'),
        cloudShadowTint: new THREE.Color('#2b193d'),
        cloudOpacity: 0.46,
        airglowStrength: 0.18,
        sunLightColor: 0xff8a3d,
        sunLightIntensity: 2.45,
        allowShadows: true,
        hemiSkyColor: 0x6b6bb0,
        hemiGroundColor: 0x5c3422,
        hemiIntensity: 0.98,
        ambientColor: 0x2d2042,
        ambientIntensity: 0.38,
        fogDensityScale: 1.0,
      };
  }
}

/**
 * Shared dynamic 4-mode procedural sky dome, exponential fog, and lighting rig.
 * Supports live switching between daylight, sunset, overcast, and night with zero geometry rebuilds.
 */
export function createMapAtmosphere(
  scene: THREE.Scene,
  root: THREE.Group,
  visual: MapVisualSettings
): MapAtmosphereHandle {
  const initialPalette = getAtmospherePreset(visual.lightingPreset);

  const fog = new THREE.FogExp2(
    initialPalette.fogColor.getHex(),
    computeFogDensity(visual.fogDensity) * initialPalette.fogDensityScale
  );
  scene.fog = fog;
  scene.background = initialPalette.fogColor.clone();

  const skyGeo = new THREE.SphereGeometry(12, 48, 32);
  const skyMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    uniforms: {
      uSunDir: { value: initialPalette.sunDir.clone() },
      uTime: { value: 0 },
      uZenith: { value: initialPalette.zenith.clone() },
      uMid: { value: initialPalette.mid.clone() },
      uAntiHorizon: { value: initialPalette.antiHorizon.clone() },
      uWarmHorizon: { value: initialPalette.warmHorizon.clone() },
      uGoldenHorizon: { value: initialPalette.goldenHorizon.clone() },
      uFogColor: { value: initialPalette.fogColor.clone() },
      uSunDiscColor: { value: initialPalette.sunDiscColor.clone() },
      uSunDiscScale: { value: initialPalette.sunDiscScale },
      uSunHaloStrength: { value: initialPalette.sunHaloStrength },
      uStarVisibility: { value: initialPalette.starVisibility },
      uCloudTint: { value: initialPalette.cloudTint.clone() },
      uCloudShadowTint: { value: initialPalette.cloudShadowTint.clone() },
      uCloudOpacity: { value: initialPalette.cloudOpacity },
      uAirglowStrength: { value: initialPalette.airglowStrength },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        mat4 viewNoTrans = mat4(mat3(viewMatrix));
        vec4 clip = projectionMatrix * viewNoTrans * vec4(position, 1.0);
        gl_Position = vec4(clip.xy, clip.w * 0.99998, clip.w);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uZenith;
      uniform vec3 uMid;
      uniform vec3 uAntiHorizon;
      uniform vec3 uWarmHorizon;
      uniform vec3 uGoldenHorizon;
      uniform vec3 uFogColor;
      uniform vec3 uSunDiscColor;
      uniform float uSunDiscScale;
      uniform float uSunHaloStrength;
      uniform float uStarVisibility;
      uniform vec3 uCloudTint;
      uniform vec3 uCloudShadowTint;
      uniform float uCloudOpacity;
      uniform float uAirglowStrength;
      varying vec3 vWorldDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float hgPhase(float cosTheta, float g) {
        float g2 = g * g;
        float denom = max(0.025, pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.0001), 1.5));
        return (1.0 - g2) / (12.56637 * denom);
      }

      vec3 starLayer(vec2 uv, float scale, float thresh, float minR, float maxR, float time) {
        vec2 gv = uv * scale;
        vec2 cell = floor(gv);
        vec2 local = fract(gv);
        float h = hash21(cell);
        if (h <= thresh) return vec3(0.0);
        vec2 jitter = vec2(hash21(cell + vec2(17.3, 4.1)), hash21(cell + vec2(9.7, 31.2))) * 0.64 + 0.18;
        float d = length(local - jitter);
        float mag = clamp((h - thresh) / (1.0 - thresh), 0.0, 1.0);
        float radius = mix(minR, maxR, mag);
        float core = 1.0 - smoothstep(0.0, radius, d);
        core = core * core;
        float twinkle = 0.62 + 0.38 * sin(time * (1.8 + fract(h * 91.7) * 3.8) + h * 120.0);
        vec3 col = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.86, 0.68), fract(h * 43.7));
        return col * core * twinkle * mix(0.55, 1.35, mag);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        vec3 sunDirN = normalize(uSunDir);
        float elev = dir.y;
        float elevPos = max(elev, 0.0);
        float sunDot = max(dot(dir, sunDirN), 0.0);

        vec3 horizDir = normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0001));
        vec3 sunHorizDir = normalize(vec3(sunDirN.x, 0.0, sunDirN.z) + vec3(0.0001));
        float sunAzRaw = dot(horizDir, sunHorizDir);
        float hemiAz = sunAzRaw * 0.5 + 0.5;
        float solarBand = pow(max(sunAzRaw, 0.0001), 2.2);
        float solarCore = pow(max(sunAzRaw, 0.0001), 4.8);

        // Smooth 360-degree anti-solar twilight purple/blue to warm amber-crimson solar horizon
        vec3 horizonBase = mix(uAntiHorizon, uWarmHorizon, smoothstep(0.18, 0.92, hemiAz) * 0.52 + solarBand * 0.48);
        horizonBase = mix(horizonBase, uGoldenHorizon, solarCore * 0.72);

        // Rayleigh optical horizon depth combined with smooth zenith progression
        float rayleighDepth = 1.0 - exp(-pow(max(elevPos, 0.0001), 0.88) * 3.7);
        float tHorizon = mix(smoothstep(0.0, 0.25, elevPos), rayleighDepth, 0.42);
        float tZenith = smoothstep(0.14, 0.76, elevPos);

        vec3 sky = mix(horizonBase, uMid, tHorizon);
        sky = mix(sky, uZenith, tZenith);

        // Subtle atmospheric horizon airglow (prominent on night & deep twilight)
        if (uAirglowStrength > 0.005) {
          float airglowArg = (elevPos - 0.065) / 0.095;
          float airglowBand = exp(-(airglowArg * airglowArg));
          vec3 airglowTint = mix(uAntiHorizon, uGoldenHorizon, 0.32 + solarBand * 0.28);
          sky += airglowTint * airglowBand * uAirglowStrength * 0.34;
        }

        // Enriched dual-lobe Henyey-Greenstein Mie forward scattering glow
        float mieBroad = hgPhase(sunDot, 0.62) * 0.48;
        float mieTight = hgPhase(sunDot, 0.88) * 0.14;
        float horizonOptical = 1.0 + (1.0 - smoothstep(0.0, 0.35, elevPos)) * 0.55;
        float halo = (
          pow(max(sunDot, 0.0001), 8.0) * 0.34 +
          pow(max(sunDot, 0.0001), 48.0) * 0.58 +
          (mieBroad + mieTight) * horizonOptical
        ) * uSunHaloStrength;
        vec3 scatterCol = mix(uWarmHorizon, uGoldenHorizon, 0.65);
        sky += scatterCol * halo * smoothstep(-0.10, 0.05, elev);

        if (uSunDiscScale > 0.01) {
          float sunDisc = smoothstep(0.9980, 0.99935, sunDot) * uSunDiscScale;
          float sunCorona = pow(max(sunDot, 0.0001), 160.0) * 0.32 * uSunDiscScale;
          sky += uSunDiscColor * (sunDisc + sunCorona) * smoothstep(-0.025, 0.025, elev);
        }

        // Multi-scale crisp pinpoint twinkling stars (rendered behind cloud silhouettes)
        if (elev > 0.09 && uStarVisibility > 0.01) {
          vec2 starUv = dir.xz / (elev + 0.42);
          float starVis = smoothstep(0.09, 0.42, elev) * (1.0 - pow(max(sunDot, 0.0001), 3.0) * 0.65) * uStarVisibility;
          vec3 stars = starLayer(starUv, 78.0, 0.991, 0.10, 0.18, uTime)
            + starLayer(starUv + vec2(3.7, -5.2), 165.0, 0.986, 0.16, 0.24, uTime) * 0.52;
          sky += stars * starVis;
        }

        // Warm rim-lit sunset clouds & moonlit high-altitude night silhouettes (mobile-friendly planar noise)
        if (elev > 0.01 && uCloudOpacity > 0.01) {
          vec2 cloudUv = dir.xz / (elev + 0.19) * 1.35 + vec2(uTime * 0.0038, uTime * 0.0011);
          float c1 = noise(cloudUv * 2.1);
          float c2 = noise(cloudUv * 4.5 + vec2(12.7, -8.3));
          float c3 = noise(cloudUv * 9.0 + vec2(-5.4, 21.1));
          float cloudRaw = c1 * 0.56 + c2 * 0.30 + c3 * 0.14;
          float cloud = smoothstep(0.49, 0.80, cloudRaw);
          float cloudBand = smoothstep(0.012, 0.11, elev) * (1.0 - smoothstep(0.30, 0.68, elev));

          // Single sun-offset tap approximates directional rim lighting without raymarching
          float cSun = noise((cloudUv + sunHorizDir.xz * 0.13) * 2.1);
          float rimDir = clamp((c1 - cSun) * 2.3 + 0.38, 0.0, 1.0);
          float forwardRim = pow(max(sunDot, 0.0001), 3.0) * 0.45 + pow(max(sunDot, 0.0001), 12.0) * 0.55;
          float edgeThin = 1.0 - smoothstep(0.56, 0.86, cloudRaw);
          vec3 cloudCol = mix(uCloudShadowTint, uCloudTint, clamp(rimDir * 0.72 + forwardRim * 0.42, 0.0, 1.0));
          cloudCol += uGoldenHorizon * forwardRim * edgeThin * uSunHaloStrength * 0.38;
          sky = mix(sky, cloudCol, cloud * cloudBand * uCloudOpacity);

          float cirrus = smoothstep(0.61, 0.88, noise(vec2(cloudUv.x * 5.2, cloudUv.y * 1.35) + vec2(31.4, -14.2)));
          float cirrusBand = smoothstep(0.08, 0.25, elev) * (1.0 - smoothstep(0.48, 0.84, elev));
          vec3 cirrusCol = mix(uCloudShadowTint, uCloudTint, 0.62 + forwardRim * 0.38);
          sky = mix(sky, cirrusCol, cirrus * cirrusBand * uCloudOpacity * 0.34);
        }

        // Seamless horizon aerial-perspective blend into uFogColor across elev = 0
        float horizonMist = exp(-elevPos * 15.0) * 0.48;
        vec3 mistColor = mix(uFogColor, horizonBase, 0.32);
        sky = mix(sky, mistColor, horizonMist * smoothstep(-0.02, 0.02, elev));

        float lowerBlend = 1.0 - smoothstep(-0.035, 0.055, elev);
        lowerBlend = lowerBlend * lowerBlend * (3.0 - 2.0 * lowerBlend);
        sky = mix(sky, uFogColor, lowerBlend);

        // Micro de-banding dither for silky twilight & night gradients
        sky += (hash21(gl_FragCoord.xy) - 0.5) / 255.0;

        gl_FragColor = vec4(max(sky, vec3(0.0)), 1.0);
      }
    `,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMaterial);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -1;
  root.add(skyMesh);

  const LIGHT_DIST = 950;
  const currentSunDir = initialPalette.sunDir.clone();

  const sunLight = new THREE.DirectionalLight(
    initialPalette.sunLightColor,
    initialPalette.sunLightIntensity
  );
  sunLight.position.copy(currentSunDir).multiplyScalar(LIGHT_DIST);
  sunLight.castShadow = visual.shadowsEnabled && initialPalette.allowShadows;
  sunLight.shadow.camera.left = -260;
  sunLight.shadow.camera.right = 260;
  sunLight.shadow.camera.top = 260;
  sunLight.shadow.camera.bottom = -260;
  sunLight.shadow.camera.near = 50;
  sunLight.shadow.camera.far = 2200;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.045;
  const initShadowSize = visual.quality === 'high' ? 2048 : 1024;
  sunLight.shadow.mapSize.set(initShadowSize, initShadowSize);
  root.add(sunLight);
  root.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(
    initialPalette.hemiSkyColor,
    initialPalette.hemiGroundColor,
    initialPalette.hemiIntensity
  );
  root.add(hemiLight);

  const ambientLight = new THREE.AmbientLight(
    initialPalette.ambientColor,
    initialPalette.ambientIntensity
  );
  root.add(ambientLight);

  let elapsed = 0;

  const applyVisualSettings = (opts: MapVisualSettings) => {
    const p = getAtmospherePreset(opts.lightingPreset);

    // Update sky shader uniforms live without rebuilding geometry
    (skyMaterial.uniforms.uSunDir.value as THREE.Vector3).copy(p.sunDir);
    (skyMaterial.uniforms.uZenith.value as THREE.Color).copy(p.zenith);
    (skyMaterial.uniforms.uMid.value as THREE.Color).copy(p.mid);
    (skyMaterial.uniforms.uAntiHorizon.value as THREE.Color).copy(p.antiHorizon);
    (skyMaterial.uniforms.uWarmHorizon.value as THREE.Color).copy(p.warmHorizon);
    (skyMaterial.uniforms.uGoldenHorizon.value as THREE.Color).copy(p.goldenHorizon);
    (skyMaterial.uniforms.uFogColor.value as THREE.Color).copy(p.fogColor);
    (skyMaterial.uniforms.uSunDiscColor.value as THREE.Color).copy(p.sunDiscColor);
    skyMaterial.uniforms.uSunDiscScale.value = p.sunDiscScale;
    skyMaterial.uniforms.uSunHaloStrength.value = p.sunHaloStrength;
    skyMaterial.uniforms.uStarVisibility.value = p.starVisibility;
    (skyMaterial.uniforms.uCloudTint.value as THREE.Color).copy(p.cloudTint);
    (skyMaterial.uniforms.uCloudShadowTint.value as THREE.Color).copy(p.cloudShadowTint);
    skyMaterial.uniforms.uCloudOpacity.value = p.cloudOpacity;
    skyMaterial.uniforms.uAirglowStrength.value = p.airglowStrength;

    // Update lights live
    currentSunDir.copy(p.sunDir);
    sunLight.color.setHex(p.sunLightColor);
    sunLight.intensity = p.sunLightIntensity;
    sunLight.position.copy(sunLight.target.position).addScaledVector(currentSunDir, LIGHT_DIST);
    sunLight.castShadow = opts.shadowsEnabled && p.allowShadows;

    hemiLight.color.setHex(p.hemiSkyColor);
    hemiLight.groundColor.setHex(p.hemiGroundColor);
    hemiLight.intensity = p.hemiIntensity;

    ambientLight.color.setHex(p.ambientColor);
    ambientLight.intensity = p.ambientIntensity;

    // Update fog & scene background live
    fog.color.copy(p.fogColor);
    fog.density = computeFogDensity(opts.fogDensity) * p.fogDensityScale;
    if (scene.background instanceof THREE.Color) {
      scene.background.copy(p.fogColor);
    } else {
      scene.background = p.fogColor.clone();
    }

    // Update shadow map resolution cleanly
    const mapSize = opts.quality === 'high' ? 2048 : 1024;
    if (sunLight.shadow.mapSize.x !== mapSize) {
      sunLight.shadow.mapSize.set(mapSize, mapSize);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
      sunLight.shadow.needsUpdate = true;
    }
  };

  let lastFx = NaN;
  let lastFy = NaN;
  let lastFz = NaN;

  const update = (dt: number, focusPos?: { x: number; y: number; z: number }) => {
    elapsed += dt;
    skyMaterial.uniforms.uTime.value = elapsed;

    // Quantize shadow focus to 8m steps so texels stay crisp without swimming
    const fx = focusPos ? Math.round(focusPos.x / 8) * 8 : 0;
    const fy = focusPos
      ? Math.round(THREE.MathUtils.clamp(focusPos.y * 0.5, 0, 180) / 8) * 8
      : 0;
    const fz = focusPos ? Math.round(focusPos.z / 8) * 8 : 0;
    if (fx !== lastFx || fy !== lastFy || fz !== lastFz) {
      lastFx = fx;
      lastFy = fy;
      lastFz = fz;
      sunLight.target.position.set(fx, fy, fz);
      sunLight.target.updateMatrixWorld();
      sunLight.position.set(fx, fy, fz).addScaledVector(currentSunDir, LIGHT_DIST);
    }
  };

  const dispose = () => {
    if (scene.fog === fog) {
      scene.fog = null;
    }
    if (sunLight.shadow.map) {
      sunLight.shadow.map.dispose();
      sunLight.shadow.map = null;
    }
    skyGeo.dispose();
    skyMaterial.dispose();
  };

  return {
    fog,
    sunLight,
    skyMaterial,
    applyVisualSettings,
    update,
    dispose,
  };
}

export function getDefaultDuskPalette(): SkyPalette {
  return getAtmospherePreset('sunset');
}

/**
 * Generates high-res procedural facade textures (albedo, emissive window grid, roughness, metalness)
 */
function createFacadeTextures(
  style: 'glass' | 'concrete' | 'industrial',
  seed: number,
  repeatX: number,
  repeatY: number
): BuildingTextureSet {
  const size = 512;
  const rng = createRng(seed);

  const [albCanvas, albCtx] = createCanvas(size, size);
  const [emiCanvas, emiCtx] = createCanvas(size, size);
  const [rghCanvas, rghCtx] = createCanvas(size, size);
  const [metCanvas, metCtx] = createCanvas(size, size);

  if (style === 'glass') {
    albCtx.fillStyle = '#131926';
    rghCtx.fillStyle = '#555555';
    metCtx.fillStyle = '#999999';
  } else if (style === 'industrial') {
    albCtx.fillStyle = '#1c222b';
    rghCtx.fillStyle = '#a8a8a8';
    metCtx.fillStyle = '#555555';
  } else {
    albCtx.fillStyle = '#22242e';
    rghCtx.fillStyle = '#d4d4d4';
    metCtx.fillStyle = '#202020';
  }
  albCtx.fillRect(0, 0, size, size);
  rghCtx.fillRect(0, 0, size, size);
  metCtx.fillRect(0, 0, size, size);

  emiCtx.fillStyle = '#000000';
  emiCtx.fillRect(0, 0, size, size);

  const cols = style === 'glass' ? 16 : style === 'industrial' ? 8 : 12;
  const rows = style === 'glass' ? 32 : style === 'industrial' ? 10 : 24;
  const cellW = size / cols;
  const cellH = size / rows;
  const padX = style === 'glass' ? 2.5 : style === 'industrial' ? 7 : 4.5;
  const padY = style === 'glass' ? 2.5 : style === 'industrial' ? 10 : 4.0;

  const floorLitChance: number[] = [];
  for (let r = 0; r < rows; r++) {
    const isMechanicalFloor = style === 'glass' && r % 11 === 0;
    if (isMechanicalFloor) {
      floorLitChance.push(0.03);
    } else if (style === 'industrial') {
      floorLitChance.push(r % 3 === 1 ? 0.55 : 0.1);
    } else {
      floorLitChance.push(rng() < 0.35 ? 0.08 : 0.38 + rng() * 0.45);
    }
  }

  // Horizontal structural ribs
  for (let r = 0; r < rows; r++) {
    const y = r * cellH;
    albCtx.fillStyle = style === 'glass' ? '#0d121d' : '#161b24';
    albCtx.fillRect(0, y, size, style === 'glass' ? 3 : 5);
    rghCtx.fillStyle = style === 'glass' ? '#888888' : '#e0e0e0';
    rghCtx.fillRect(0, y, size, style === 'glass' ? 3 : 5);
  }

  // Vertical mullions / ribs
  for (let c = 0; c < cols; c++) {
    const x = c * cellW;
    albCtx.fillStyle = style === 'glass' ? '#192233' : '#262d3a';
    albCtx.fillRect(x, 0, style === 'glass' ? 2.5 : 5, size);
  }

  const warmPal = ['#ffcf86', '#ffb963', '#ffe3b3', '#ffd699', '#f7b267'];
  const coolPal = ['#b8e4ff', '#d6f0ff', '#9bd4ff', '#e4f2ff'];
  const accentPal = ['#ff94b8', '#7ef2ff'];
  const indPal = ['#66e0ff', '#ffaa44', '#8cecff'];

  for (let r = 0; r < rows; r++) {
    const chance = floorLitChance[r];
    for (let c = 0; c < cols; c++) {
      const wx = c * cellW + padX;
      const wy = r * cellH + padY;
      const ww = cellW - padX * 2;
      const wh = cellH - padY * 2;

      rghCtx.fillStyle = style === 'glass' ? '#242424' : '#3a3a3a';
      rghCtx.fillRect(wx, wy, ww, wh);
      metCtx.fillStyle = style === 'glass' ? '#c8c8c8' : '#666666';
      metCtx.fillRect(wx, wy, ww, wh);

      if (rng() < chance) {
        let color: string;
        const roll = rng();
        if (style === 'industrial') {
          color = indPal[Math.floor(rng() * indPal.length)];
        } else if (style === 'glass') {
          color =
            roll < 0.52
              ? warmPal[Math.floor(rng() * warmPal.length)]
              : roll < 0.96
                ? coolPal[Math.floor(rng() * coolPal.length)]
                : accentPal[Math.floor(rng() * accentPal.length)];
        } else {
          color =
            roll < 0.78
              ? warmPal[Math.floor(rng() * warmPal.length)]
              : coolPal[Math.floor(rng() * coolPal.length)];
        }

        const grad = emiCtx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, color);
        grad.addColorStop(1, '#221d1a');
        emiCtx.globalAlpha = 0.62 + rng() * 0.38;
        emiCtx.fillStyle = grad;
        emiCtx.fillRect(wx, wy, ww, wh);
        emiCtx.globalAlpha = 1;

        albCtx.fillStyle = '#3b4252';
        albCtx.fillRect(wx, wy, ww, wh);
      } else {
        const shade = 16 + Math.floor(rng() * 14);
        albCtx.fillStyle = `rgb(${shade}, ${shade + 4}, ${shade + 12})`;
        albCtx.fillRect(wx, wy, ww, wh);
      }
    }
  }

  return {
    map: configureTexture(albCanvas, repeatX, repeatY, true),
    emissiveMap: configureTexture(emiCanvas, repeatX, repeatY, true),
    roughnessMap: configureTexture(rghCanvas, repeatX, repeatY, false),
    metalnessMap: configureTexture(metCanvas, repeatX, repeatY, false),
  };
}

function createAsphaltTextures(repeat = 24): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rng = createRng(9001);
  const [albCanvas, albCtx] = createCanvas(size, size);
  const [rghCanvas, rghCtx] = createCanvas(size, size);

  albCtx.fillStyle = '#141720';
  albCtx.fillRect(0, 0, size, size);
  rghCtx.fillStyle = '#707070';
  rghCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 14000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = 16 + Math.floor(rng() * 18);
    albCtx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 6})`;
    albCtx.fillRect(x, y, 2, 2);
  }

  for (let i = 0; i < 28; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const radius = 26 + rng() * 68;
    const grad = rghCtx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius);
    grad.addColorStop(0, 'rgba(26, 26, 26, 0.92)');
    grad.addColorStop(0.65, 'rgba(48, 48, 48, 0.55)');
    grad.addColorStop(1, 'rgba(112, 112, 112, 0)');
    rghCtx.fillStyle = grad;
    rghCtx.beginPath();
    rghCtx.arc(cx, cy, radius, 0, Math.PI * 2);
    rghCtx.fill();
  }

  return {
    map: configureTexture(albCanvas, repeat, repeat, true),
    roughnessMap: configureTexture(rghCanvas, repeat, repeat, false),
  };
}

function createArenaGridTextures(repeat = 32): {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const size = 512;
  const [albCanvas, albCtx] = createCanvas(size, size);
  const [emiCanvas, emiCtx] = createCanvas(size, size);

  albCtx.fillStyle = '#121a24';
  albCtx.fillRect(0, 0, size, size);
  emiCtx.fillStyle = '#000000';
  emiCtx.fillRect(0, 0, size, size);

  // Subtle inner sub-grid
  albCtx.strokeStyle = '#1c2a3a';
  albCtx.lineWidth = 2;
  for (let i = 1; i < 4; i++) {
    const p = (size / 4) * i;
    albCtx.beginPath();
    albCtx.moveTo(p, 0);
    albCtx.lineTo(p, size);
    albCtx.moveTo(0, p);
    albCtx.lineTo(size, p);
    albCtx.stroke();
  }

  // Crisp glowing outer 10m grid border
  albCtx.strokeStyle = '#2dd4bf';
  albCtx.lineWidth = 4;
  albCtx.strokeRect(2, 2, size - 4, size - 4);

  emiCtx.strokeStyle = '#10b981';
  emiCtx.lineWidth = 3;
  emiCtx.strokeRect(2, 2, size - 4, size - 4);

  return {
    map: configureTexture(albCanvas, repeat, repeat, true),
    emissiveMap: configureTexture(emiCanvas, repeat, repeat, true),
  };
}

export function createHelipadTextures(accentHex = '#ff9d3b'): {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const size = 512;
  const [albCanvas, albCtx] = createCanvas(size, size);
  const [emiCanvas, emiCtx] = createCanvas(size, size);

  albCtx.fillStyle = '#181c28';
  albCtx.fillRect(0, 0, size, size);
  emiCtx.fillStyle = '#000000';
  emiCtx.fillRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;

  albCtx.strokeStyle = accentHex;
  albCtx.lineWidth = 10;
  albCtx.setLineDash([24, 16]);
  albCtx.beginPath();
  albCtx.arc(cx, cy, 215, 0, Math.PI * 2);
  albCtx.stroke();

  emiCtx.strokeStyle = accentHex;
  emiCtx.lineWidth = 8;
  emiCtx.setLineDash([24, 16]);
  emiCtx.beginPath();
  emiCtx.arc(cx, cy, 215, 0, Math.PI * 2);
  emiCtx.stroke();
  emiCtx.setLineDash([]);
  albCtx.setLineDash([]);

  albCtx.strokeStyle = '#4ad8ff';
  albCtx.lineWidth = 8;
  albCtx.beginPath();
  albCtx.arc(cx, cy, 155, 0, Math.PI * 2);
  albCtx.stroke();

  emiCtx.strokeStyle = '#38d2ff';
  emiCtx.lineWidth = 7;
  emiCtx.beginPath();
  emiCtx.arc(cx, cy, 155, 0, Math.PI * 2);
  emiCtx.stroke();

  const drawH = (ctx: CanvasRenderingContext2D, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(cx - 56, cy - 72, 22, 144);
    ctx.fillRect(cx + 34, cy - 72, 22, 144);
    ctx.fillRect(cx - 34, cy - 11, 68, 22);
  };
  drawH(albCtx, '#e8f4ff');
  drawH(emiCtx, '#7be0ff');

  const drawChevron = (ctx: CanvasRenderingContext2D, yOff: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 42, yOff + 22);
    ctx.lineTo(cx, yOff);
    ctx.lineTo(cx + 42, yOff + 22);
    ctx.stroke();
  };
  drawChevron(albCtx, 42, accentHex);
  drawChevron(emiCtx, 42, accentHex);

  const map = new THREE.CanvasTexture(albCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const emissiveMap = new THREE.CanvasTexture(emiCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.anisotropy = 4;
  emissiveMap.needsUpdate = true;

  return { map, emissiveMap };
}

export interface InstanceTransform {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  ry?: number;
  color?: THREE.Color;
}

export function populateInstancedMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
  items: InstanceTransform[],
  castShadow: boolean,
  receiveShadow: boolean
): THREE.InstancedMesh {
  const count = Math.max(items.length, 1);
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    dummy.position.set(it.x, it.y, it.z);
    dummy.rotation.set(0, it.ry ?? 0, 0);
    dummy.scale.set(it.sx, it.sy, it.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (it.color) {
      mesh.setColorAt(i, it.color);
    }
  }
  mesh.count = items.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
  mesh.computeBoundingSphere();
  return mesh;
}

interface GateSpec {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  ry: number;
  color: THREE.Color;
}

function appendGates(
  gates: GateSpec[],
  frameItems: InstanceTransform[],
  neonItems: InstanceTransform[],
  colliders: CityColliderBox[]
): void {
  for (const g of gates) {
    const postThick = 0.7;
    const halfW = g.width * 0.5;
    const totalPostH = g.y + g.height;
    const cosR = Math.cos(g.ry);
    const sinR = Math.sin(g.ry);

    const toWorld = (lx: number, ly: number): [number, number, number] => [
      g.x + lx * cosR,
      ly,
      g.z - lx * sinR,
    ];

    for (const side of [-1, 1]) {
      const [px, py, pz] = toWorld(side * (halfW + postThick * 0.5), totalPostH * 0.5);
      frameItems.push({
        x: px,
        y: py,
        z: pz,
        sx: postThick,
        sy: totalPostH,
        sz: postThick,
        ry: g.ry,
      });
      colliders.push({
        x: px,
        y: py,
        z: pz,
        hx: postThick * 0.5,
        hy: totalPostH * 0.5,
        hz: postThick * 0.5,
      });

      const [nx, ny, nz] = toWorld(side * (halfW - 0.05), g.y + g.height * 0.5);
      neonItems.push({
        x: nx,
        y: ny,
        z: nz,
        sx: 0.3,
        sy: g.height,
        sz: 0.3,
        ry: g.ry,
        color: g.color,
      });
    }

    const topBarY = g.y + g.height + postThick * 0.5;
    frameItems.push({
      x: g.x,
      y: topBarY,
      z: g.z,
      sx: g.width + postThick * 2,
      sy: postThick,
      sz: postThick,
      ry: g.ry,
    });

    const isAxisX = Math.abs(cosR) > 0.5;
    colliders.push({
      x: g.x,
      y: topBarY,
      z: g.z,
      hx: isAxisX ? (g.width + postThick * 2) * 0.5 : postThick * 0.5,
      hy: postThick * 0.5,
      hz: isAxisX ? postThick * 0.5 : (g.width + postThick * 2) * 0.5,
    });

    neonItems.push({
      x: g.x,
      y: g.y + g.height - 0.05,
      z: g.z,
      sx: g.width,
      sy: 0.3,
      sz: 0.3,
      ry: g.ry,
      color: g.color,
    });
    if (g.y > 1) {
      neonItems.push({
        x: g.x,
        y: g.y + 0.05,
        z: g.z,
        sx: g.width,
        sy: 0.3,
        sz: 0.3,
        ry: g.ry,
        color: g.color,
      });
    }
  }
}

export interface ResourceTracker {
  root: THREE.Group;
  boxColliders: CityColliderBox[];
  shadowCastersPrimary: THREE.InstancedMesh[];
  shadowCastersSecondary: THREE.InstancedMesh[];
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T;
  trackMat: <T extends THREE.Material>(m: T) => T;
  trackTex: <T extends THREE.Texture>(t: T) => T;
  disposeAll: () => void;
}

export function createTracker(scene: THREE.Scene, name: string): ResourceTracker {
  const root = new THREE.Group();
  root.name = name;
  scene.add(root);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  return {
    root,
    boxColliders: [],
    shadowCastersPrimary: [],
    shadowCastersSecondary: [],
    trackGeo: <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    },
    trackMat: <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    },
    trackTex: <T extends THREE.Texture>(t: T): T => {
      textures.push(t);
      return t;
    },
    disposeAll: () => {
      root.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          obj.dispose();
        }
      });
      scene.remove(root);
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}

export function finalizeProceduralResult(
  name: string,
  tracker: ResourceTracker,
  atmosphere: MapAtmosphereHandle,
  spawnPoint: { x: number; y: number; z: number },
  initialVisual: MapVisualSettings,
  beaconMesh: THREE.InstancedMesh | null,
  beaconPhases: number[],
  beaconColorBase: [number, number, number] = [2.8, 0.22, 0.22],
  onUpdate?: (dt: number) => void,
  targetZones?: MapTargetZone[]
): MapBuildResult {
  let currentVisual: MapVisualSettings = { ...initialVisual };
  let elapsed = 0;
  let beaconAccum = 0;
  const tmpColor = new THREE.Color();

  const applyShadowFlags = (opts: MapVisualSettings) => {
    const high = opts.quality === 'high';
    const cast = opts.shadowsEnabled;
    for (const m of tracker.shadowCastersPrimary) {
      m.castShadow = cast;
      m.receiveShadow = cast && high;
    }
    for (const m of tracker.shadowCastersSecondary) {
      m.castShadow = cast && high;
      m.receiveShadow = cast && high;
    }
  };

  applyShadowFlags(initialVisual);

  const setVisualSettings = (opts: MapVisualSettings) => {
    currentVisual = { ...opts };
    atmosphere.applyVisualSettings(opts);
    applyShadowFlags(opts);
  };

  const update = (dt: number, focusPos?: { x: number; y: number; z: number }) => {
    elapsed += dt;
    atmosphere.update(dt, focusPos);
    onUpdate?.(dt);

    if (beaconMesh && beaconPhases.length > 0) {
      beaconAccum += dt;
      const interval = currentVisual.quality === 'high' ? 0 : 0.08;
      if (beaconAccum >= interval) {
        beaconAccum = 0;
        for (let i = 0; i < beaconPhases.length; i++) {
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 2.8 + beaconPhases[i]);
          const sharp = Math.pow(pulse, 3.0);
          tmpColor.setRGB(
            0.18 + sharp * beaconColorBase[0],
            0.04 + sharp * beaconColorBase[1],
            0.04 + sharp * beaconColorBase[2]
          );
          beaconMesh.setColorAt(i, tmpColor);
        }
        if (beaconMesh.instanceColor) {
          beaconMesh.instanceColor.needsUpdate = true;
        }
      }
    }
  };

  const dispose = () => {
    atmosphere.dispose();
    tracker.disposeAll();
  };

  return {
    name,
    boxColliders: tracker.boxColliders,
    trimeshColliders: [],
    spawnPoint,
    targetZones,
    setVisualSettings,
    update,
    dispose,
  };
}

// ============================================================================
// MAP 1: GECE ŞEHRİ (Metropolis)
// ============================================================================
function buildMap1NightCity(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): MapBuildResult {
  const rng = createRng(20260719);
  const tracker = createTracker(scene, 'ProceduralMap1_NightCity');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  const glassTex = createFacadeTextures('glass', 101, 2, 5);
  tracker.trackTex(glassTex.map);
  tracker.trackTex(glassTex.emissiveMap);
  tracker.trackTex(glassTex.roughnessMap);
  tracker.trackTex(glassTex.metalnessMap);

  const concreteTex = createFacadeTextures('concrete', 202, 2, 3);
  tracker.trackTex(concreteTex.map);
  tracker.trackTex(concreteTex.emissiveMap);
  tracker.trackTex(concreteTex.roughnessMap);
  tracker.trackTex(concreteTex.metalnessMap);

  const asphaltTex = createAsphaltTextures(88);
  tracker.trackTex(asphaltTex.map);
  tracker.trackTex(asphaltTex.roughnessMap);

  const helipadTex = createHelipadTextures('#ff9d3b');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);

  const glassSideMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: glassTex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: glassTex.emissiveMap,
      emissiveIntensity: 1.55,
      roughnessMap: glassTex.roughnessMap,
      roughness: 0.9,
      metalnessMap: glassTex.metalnessMap,
      metalness: 0.75,
    })
  );
  const concreteSideMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: concreteTex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: concreteTex.emissiveMap,
      emissiveIntensity: 1.35,
      roughnessMap: concreteTex.roughnessMap,
      roughness: 0.95,
      metalnessMap: concreteTex.metalnessMap,
      metalness: 0.3,
    })
  );
  const roofMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x161923, roughness: 0.82, metalness: 0.25 })
  );

  const skyscraperMats = [
    glassSideMat,
    glassSideMat,
    roofMat,
    roofMat,
    glassSideMat,
    glassSideMat,
  ];
  const midriseMats = [
    concreteSideMat,
    concreteSideMat,
    roofMat,
    roofMat,
    concreteSideMat,
    concreteSideMat,
  ];

  // Ground & horizon skirt (expanded for high-altitude / high-speed flight)
  const groundMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(2000, 2000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: asphaltTex.map,
        roughnessMap: asphaltTex.roughnessMap,
        roughness: 0.72,
        metalness: 0.22,
      })
    )
  );
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.receiveShadow = true;
  tracker.root.add(groundMesh);

  const skirtAsphaltTex = tracker.trackTex(asphaltTex.map.clone());
  skirtAsphaltTex.repeat.set(440, 440);
  skirtAsphaltTex.needsUpdate = true;
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(10000, 10000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: skirtAsphaltTex,
        color: 0x555c6e,
        roughness: 0.88,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = -0.15;
  tracker.root.add(skirtMesh);

  // Helipad launch plaza
  const helipadMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: helipadTex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: helipadTex.emissiveMap,
      emissiveIntensity: 1.6,
      roughness: 0.45,
      metalness: 0.3,
    })
  );
  const centralHelipad = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(24, 24)),
    helipadMat
  );
  centralHelipad.rotation.x = -Math.PI / 2;
  centralHelipad.position.set(0, 0.06, 0);
  centralHelipad.receiveShadow = true;
  tracker.root.add(centralHelipad);

  const spawnPad = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(14, 14)), helipadMat);
  spawnPad.rotation.x = -Math.PI / 2;
  spawnPad.position.set(0, 0.06, 30);
  spawnPad.receiveShadow = true;
  tracker.root.add(spawnPad);

  const positiveBlocks: Array<[number, number]> = [
    [16, 54],
    [68, 106],
    [120, 158],
    [172, 210],
    [224, 256],
  ];
  const blockIntervals: Array<[number, number]> = [
    ...positiveBlocks.map(([a, b]): [number, number] => [-b, -a]).reverse(),
    ...positiveBlocks,
  ];

  const skyscraperItems: InstanceTransform[] = [];
  const midriseItems: InstanceTransform[] = [];
  const crownItems: InstanceTransform[] = [];
  const spireItems: InstanceTransform[] = [];
  const sidewalkItems: InstanceTransform[] = [];
  const beaconPositions: THREE.Vector3[] = [];
  const neonTrimItems: InstanceTransform[] = [];

  const glassTints = [
    new THREE.Color(0x9cb4d4),
    new THREE.Color(0x8899b8),
    new THREE.Color(0xb4a498),
    new THREE.Color(0x7d92b0),
    new THREE.Color(0xa6b8cc),
  ];
  const concreteTints = [
    new THREE.Color(0xa8a4b0),
    new THREE.Color(0x9094a8),
    new THREE.Color(0xb8a69a),
    new THREE.Color(0x8a8e9c),
  ];
  const neonPalette = [
    new THREE.Color(0.35, 1.9, 2.4),
    new THREE.Color(2.4, 1.15, 0.35),
    new THREE.Color(2.2, 0.4, 1.35),
  ];

  for (const [bx0, bx1] of blockIntervals) {
    for (const [bz0, bz1] of blockIntervals) {
      const bw = bx1 - bx0;
      const bd = bz1 - bz0;
      const bcx = (bx0 + bx1) * 0.5;
      const bcz = (bz0 + bz1) * 0.5;
      const isPlazaCorner = Math.abs(bcx) < 40 && Math.abs(bcz) < 40;

      sidewalkItems.push({ x: bcx, y: 0.14, z: bcz, sx: bw, sy: 0.28, sz: bd });

      const distFromCenter = Math.hypot(bcx, bcz);
      const nearMainAvenue = Math.abs(bcx) < 58 || Math.abs(bcz) < 58;
      const splitX = bw >= 34 && rng() < 0.72 ? 2 : 1;
      const splitZ = bd >= 34 && rng() < 0.72 ? 2 : 1;
      const margin = 2.6;
      const alley = 3.2;
      const parcelW = (bw - margin * 2 - alley * (splitX - 1)) / splitX;
      const parcelD = (bd - margin * 2 - alley * (splitZ - 1)) / splitZ;

      for (let ix = 0; ix < splitX; ix++) {
        for (let iz = 0; iz < splitZ; iz++) {
          const px = bx0 + margin + parcelW * 0.5 + ix * (parcelW + alley);
          const pz = bz0 + margin + parcelD * 0.5 + iz * (parcelD + alley);
          if (isPlazaCorner && Math.hypot(px, pz) < 30) continue;
          if (distFromCenter > 70 && rng() < 0.08) continue;

          const width = parcelW * (0.78 + rng() * 0.2);
          const depth = parcelD * (0.78 + rng() * 0.2);
          const coreFactor = Math.max(0, 1 - distFromCenter / 245);
          const avenueBoost = nearMainAvenue ? 1.25 : 0.92;
          const isSkyscraper =
            (distFromCenter < 155 && rng() < 0.58 + coreFactor * 0.28) ||
            (nearMainAvenue && distFromCenter < 205 && rng() < 0.45);

          const height = isSkyscraper
            ? Math.max(46, Math.min(138, (48 + rng() * 78) * (0.65 + coreFactor * 0.55) * avenueBoost))
            : Math.max(15, Math.min(54, (16 + rng() * 34) * (0.75 + coreFactor * 0.4)));

          const baseY = 0.28;
          const cy = baseY + height * 0.5;
          const item: InstanceTransform = {
            x: px,
            y: cy,
            z: pz,
            sx: width,
            sy: height,
            sz: depth,
            color: isSkyscraper
              ? glassTints[Math.floor(rng() * glassTints.length)]
              : concreteTints[Math.floor(rng() * concreteTints.length)],
          };

          if (isSkyscraper) skyscraperItems.push(item);
          else midriseItems.push(item);

          tracker.boxColliders.push({
            x: px,
            y: cy,
            z: pz,
            hx: width * 0.5,
            hy: height * 0.5,
            hz: depth * 0.5,
          });

          let topY = baseY + height;
          if (rng() < (isSkyscraper ? 0.8 : 0.45)) {
            const cw = width * (0.52 + rng() * 0.24);
            const cd = depth * (0.52 + rng() * 0.24);
            const ch = isSkyscraper ? 6 + rng() * 14 : 3.2 + rng() * 4.5;
            const ccy = topY + ch * 0.5;
            crownItems.push({
              x: px,
              y: ccy,
              z: pz,
              sx: cw,
              sy: ch,
              sz: cd,
              color: glassTints[Math.floor(rng() * glassTints.length)],
            });
            tracker.boxColliders.push({
              x: px,
              y: ccy,
              z: pz,
              hx: cw * 0.5,
              hy: ch * 0.5,
              hz: cd * 0.5,
            });
            topY += ch;
          }

          if (isSkyscraper && topY > 62) {
            if (rng() < 0.55) {
              const spireH = 8 + rng() * 16;
              spireItems.push({ x: px, y: topY + spireH * 0.5, z: pz, sx: 1, sy: spireH, sz: 1 });
              tracker.boxColliders.push({ x: px, y: topY + spireH * 0.5, z: pz, hx: 0.45, hy: spireH * 0.5, hz: 0.45 });
              beaconPositions.push(new THREE.Vector3(px, topY + spireH + 0.5, pz));
            } else {
              beaconPositions.push(new THREE.Vector3(px, topY + 0.8, pz));
            }
          }

          if (isSkyscraper && nearMainAvenue && rng() < 0.42) {
            const neonCol = neonPalette[Math.floor(rng() * neonPalette.length)];
            const faceX = Math.abs(px) < Math.abs(pz);
            neonTrimItems.push({
              x: px,
              y: baseY + height - 0.8,
              z: pz + (faceX ? 0 : pz > 0 ? -depth * 0.5 - 0.12 : depth * 0.5 + 0.12),
              sx: faceX ? width + 0.24 : width * 0.85,
              sy: 0.45,
              sz: faceX ? depth + 0.24 : 0.3,
              color: neonCol,
            });
          }
        }
      }
    }
  }

  // Outer metropolitan ring (human-scale mid-rise & occasional towers out to ±900m)
  for (let ox = -880; ox <= 880; ox += 110) {
    for (let oz = -880; oz <= 880; oz += 110) {
      if (Math.abs(ox) <= 270 && Math.abs(oz) <= 270) continue;
      if (Math.abs(ox) < 42 || Math.abs(oz) < 42) continue;
      if (rng() < 0.18) continue;

      const bw = 62 + rng() * 18;
      const bd = 62 + rng() * 18;
      sidewalkItems.push({ x: ox, y: 0.14, z: oz, sx: bw, sy: 0.28, sz: bd });

      const px = ox + (rng() - 0.5) * 18;
      const pz = oz + (rng() - 0.5) * 18;
      const width = 22 + rng() * 18;
      const depth = 22 + rng() * 18;
      const isTall = rng() < 0.22;
      const height = isTall ? 42 + rng() * 48 : 14 + rng() * 28;
      const cy = 0.28 + height * 0.5;
      const item: InstanceTransform = {
        x: px,
        y: cy,
        z: pz,
        sx: width,
        sy: height,
        sz: depth,
        color: isTall
          ? glassTints[Math.floor(rng() * glassTints.length)]
          : concreteTints[Math.floor(rng() * concreteTints.length)],
      };
      if (isTall) {
        skyscraperItems.push(item);
        beaconPositions.push(new THREE.Vector3(px, 0.28 + height + 0.8, pz));
      } else {
        midriseItems.push(item);
      }
      tracker.boxColliders.push({
        x: px,
        y: cy,
        z: pz,
        hx: width * 0.5,
        hy: height * 0.5,
        hz: depth * 0.5,
      });
    }
  }

  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const spireGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.08, 0.42, 1, 6));
  const spireMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3b4459, roughness: 0.45, metalness: 0.8 })
  );
  const sidewalkMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x242836, roughness: 0.82, metalness: 0.12 })
  );

  const skyscraperMesh = populateInstancedMesh(unitBoxGeo, skyscraperMats, skyscraperItems, true, true);
  const midriseMesh = populateInstancedMesh(unitBoxGeo, midriseMats, midriseItems, true, true);
  const crownMesh = populateInstancedMesh(unitBoxGeo, skyscraperMats, crownItems, true, true);
  const spireMesh = populateInstancedMesh(spireGeo, spireMat, spireItems, false, false);
  const sidewalkMesh = populateInstancedMesh(unitBoxGeo, sidewalkMat, sidewalkItems, false, true);

  tracker.shadowCastersPrimary.push(skyscraperMesh);
  tracker.shadowCastersSecondary.push(midriseMesh, crownMesh);
  tracker.root.add(skyscraperMesh, midriseMesh, crownMesh, spireMesh, sidewalkMesh);

  // Road markings & crosswalks
  const markingItems: InstanceTransform[] = [];
  const dashColor = new THREE.Color(0xcfa563);
  const crosswalkColor = new THREE.Color(0xdbe3f0);
  for (let z = -244; z <= 244; z += 12) {
    if (Math.abs(z) < 22 || Math.abs(z - 30) < 9) continue;
    markingItems.push({ x: 0, y: 0.04, z, sx: 0.35, sy: 0.02, sz: 5.5, color: dashColor });
  }
  for (let x = -244; x <= 244; x += 12) {
    if (Math.abs(x) < 22) continue;
    markingItems.push({ x, y: 0.04, z: 0, sx: 5.5, sy: 0.02, sz: 0.35, color: dashColor });
  }
  for (const cz of [-165, -113, -61, 61, 113, 165]) {
    for (let s = -12; s <= 12; s += 3) {
      markingItems.push({ x: s, y: 0.04, z: cz - 8.5, sx: 1.2, sy: 0.02, sz: 3.6, color: crosswalkColor });
    }
  }
  const markingMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65 })),
    markingItems,
    false,
    true
  );
  tracker.root.add(markingMesh);

  // Streetlamps
  const poleItems: InstanceTransform[] = [];
  const armItems: InstanceTransform[] = [];
  const lampHeadItems: InstanceTransform[] = [];
  const addStreetLamp = (x: number, z: number, dx: number, dz: number) => {
    const poleH = 8.4;
    poleItems.push({ x, y: poleH * 0.5, z, sx: 1, sy: poleH, sz: 1 });
    tracker.boxColliders.push({ x, y: poleH * 0.5, z, hx: 0.22, hy: poleH * 0.5, hz: 0.22 });
    const armLen = 2.6;
    const rotY = Math.atan2(dx, dz);
    armItems.push({
      x: x + dx * armLen * 0.5,
      y: poleH - 0.25,
      z: z + dz * armLen * 0.5,
      sx: 0.18,
      sy: 0.16,
      sz: armLen,
      ry: rotY,
    });
    lampHeadItems.push({
      x: x + dx * armLen,
      y: poleH - 0.38,
      z: z + dz * armLen,
      sx: 0.55,
      sy: 0.24,
      sz: 1.15,
      ry: rotY,
    });
  };
  for (let z = -236; z <= 236; z += 26) {
    if (Math.abs(z) < 20) continue;
    addStreetLamp(-15.8, z, 1, 0);
    addStreetLamp(15.8, z, -1, 0);
  }
  for (let x = -236; x <= 236; x += 26) {
    if (Math.abs(x) < 20) continue;
    addStreetLamp(x, -15.8, 0, 1);
    addStreetLamp(x, 15.8, 0, -1);
  }
  for (const sCoord of [-113, -61, 61, 113]) {
    for (let p = -210; p <= 210; p += 44) {
      if (Math.abs(p) < 24) continue;
      addStreetLamp(p, sCoord - 6.8, 0, 1);
      addStreetLamp(sCoord + 6.8, p, -1, 0);
    }
  }

  const poleGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.11, 0.18, 1, 6));
  const poleMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x252b38, roughness: 0.5, metalness: 0.75 })
  );
  const lampHeadMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.7, 1.55, 0.55) })
  );
  tracker.root.add(
    populateInstancedMesh(poleGeo, poleMat, poleItems, false, false),
    populateInstancedMesh(unitBoxGeo, poleMat, armItems, false, false),
    populateInstancedMesh(unitBoxGeo, lampHeadMat, lampHeadItems, false, false)
  );

  // Neon trims & FPV gates
  const gateFrameItems: InstanceTransform[] = [];
  const gateNeonItems: InstanceTransform[] = [...neonTrimItems];
  appendGates(
    [
      { x: 0, y: 0, z: -32, width: 15, height: 14, ry: 0, color: new THREE.Color(0.25, 2.1, 2.7) },
      { x: 0, y: 8, z: -86, width: 15, height: 12, ry: 0, color: new THREE.Color(2.6, 1.15, 0.3) },
      { x: 0, y: 18, z: -142, width: 14, height: 11, ry: 0, color: new THREE.Color(2.3, 0.35, 1.65) },
      { x: 0, y: 6, z: -196, width: 15, height: 13, ry: 0, color: new THREE.Color(0.25, 2.1, 2.7) },
      { x: 48, y: 10, z: 0, width: 14, height: 11, ry: Math.PI / 2, color: new THREE.Color(2.6, 1.15, 0.3) },
      { x: -48, y: 14, z: 0, width: 14, height: 11, ry: Math.PI / 2, color: new THREE.Color(0.25, 2.1, 2.7) },
    ],
    gateFrameItems,
    gateNeonItems,
    tracker.boxColliders
  );
  tracker.root.add(
    populateInstancedMesh(
      unitBoxGeo,
      tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x1a1f2e, roughness: 0.4, metalness: 0.85 })),
      gateFrameItems,
      false,
      false
    ),
    populateInstancedMesh(
      unitBoxGeo,
      tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
      gateNeonItems,
      false,
      false
    )
  );

  // Rooftop beacons
  const beaconMesh = populateInstancedMesh(
    tracker.trackGeo(new THREE.SphereGeometry(0.65, 8, 8)),
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    beaconPositions.map((p) => ({ x: p.x, y: p.y, z: p.z, sx: 1, sy: 1, sz: 1, color: new THREE.Color(2.5, 0.15, 0.15) })),
    false,
    false
  );
  tracker.root.add(beaconMesh);
  const beaconPhases = beaconPositions.map(() => rng() * Math.PI * 2);

  return finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: 12, z: 30 },
    visual,
    beaconMesh,
    beaconPhases
  );
}

// ============================================================================
// MAP 2: AÇIK ALAN ANTRENMAN (Open Training Arena)
// ============================================================================
function buildMap2TrainingArena(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): MapBuildResult {
  const rng = createRng(774123);
  const tracker = createTracker(scene, 'ProceduralMap2_TrainingArena');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  const gridTex = createArenaGridTextures(126);
  tracker.trackTex(gridTex.map);
  tracker.trackTex(gridTex.emissiveMap);

  const helipadTex = createHelipadTextures('#10b981');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);

  // Illuminated tactical ground grid (expanded for jet/SİHA speed & altitude)
  const groundMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(2200, 2200)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: gridTex.map,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: gridTex.emissiveMap,
        emissiveIntensity: 0.55,
        roughness: 0.65,
        metalness: 0.25,
      })
    )
  );
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.receiveShadow = true;
  tracker.root.add(groundMesh);

  const skirtGridTex = tracker.trackTex(gridTex.map.clone());
  skirtGridTex.repeat.set(572, 572);
  skirtGridTex.needsUpdate = true;
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(10000, 10000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: skirtGridTex,
        color: 0x4a6070,
        roughness: 0.9,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = -0.15;
  tracker.root.add(skirtMesh);

  // Spawn helipad
  const spawnPad = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(18, 18)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: helipadTex.map,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: helipadTex.emissiveMap,
        emissiveIntensity: 1.5,
        roughness: 0.45,
      })
    )
  );
  spawnPad.rotation.x = -Math.PI / 2;
  spawnPad.position.set(0, 0.06, 40);
  spawnPad.receiveShadow = true;
  tracker.root.add(spawnPad);

  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const pylonGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.45, 0.75, 1, 8));

  // 1. Wide forgiving FPV practice gates in an open circuit
  const gateFrameItems: InstanceTransform[] = [];
  const gateNeonItems: InstanceTransform[] = [];
  const emeraldNeon = new THREE.Color(0.25, 2.35, 1.5);
  const cyanNeon = new THREE.Color(0.3, 2.0, 2.6);
  const amberNeon = new THREE.Color(2.5, 1.45, 0.3);

  appendGates(
    [
      { x: 0, y: 0, z: 0, width: 20, height: 14, ry: 0, color: emeraldNeon },
      { x: 0, y: 6, z: -55, width: 20, height: 14, ry: 0, color: cyanNeon },
      { x: 18, y: 14, z: -115, width: 19, height: 13, ry: -0.25, color: amberNeon },
      { x: 70, y: 8, z: -145, width: 20, height: 14, ry: Math.PI / 2, color: emeraldNeon },
      { x: 115, y: 4, z: -95, width: 20, height: 14, ry: Math.PI, color: cyanNeon },
      { x: 115, y: 16, z: -30, width: 18, height: 13, ry: Math.PI, color: amberNeon },
      { x: 95, y: 6, z: 35, width: 20, height: 14, ry: Math.PI * 0.75, color: emeraldNeon },
      { x: -65, y: 10, z: -40, width: 18, height: 13, ry: 0, color: cyanNeon },
      { x: -65, y: 20, z: -105, width: 18, height: 13, ry: 0, color: amberNeon },
      { x: -35, y: 0, z: -165, width: 22, height: 15, ry: Math.PI / 2, color: emeraldNeon },
      // Wide high-altitude outer gates for jet / SİHA circuits
      { x: 0, y: 38, z: -380, width: 42, height: 28, ry: 0, color: cyanNeon },
      { x: 360, y: 42, z: -260, width: 42, height: 28, ry: Math.PI / 3, color: amberNeon },
      { x: 480, y: 34, z: 120, width: 42, height: 28, ry: Math.PI / 2, color: emeraldNeon },
      { x: 180, y: 46, z: 480, width: 44, height: 30, ry: Math.PI * 0.85, color: cyanNeon },
      { x: -420, y: 40, z: 220, width: 42, height: 28, ry: -Math.PI / 2, color: amberNeon },
      { x: -460, y: 44, z: -320, width: 44, height: 30, ry: -Math.PI / 4, color: emeraldNeon },
    ],
    gateFrameItems,
    gateNeonItems,
    tracker.boxColliders
  );

  // 2. Slalom pylons on the west training lane
  const pylonItems: InstanceTransform[] = [];
  const pylonRingItems: InstanceTransform[] = [];
  for (let i = 0; i < 12; i++) {
    const pz = 20 - i * 18;
    const px = -42 + (i % 2 === 0 ? -9 : 9);
    const ph = 18 + (i % 3) * 4;
    pylonItems.push({ x: px, y: ph * 0.5, z: pz, sx: 1, sy: ph, sz: 1, color: new THREE.Color(0x2d3b4e) });
    tracker.boxColliders.push({ x: px, y: ph * 0.5, z: pz, hx: 0.75, hy: ph * 0.5, hz: 0.75 });
    pylonRingItems.push({
      x: px,
      y: ph - 1.2,
      z: pz,
      sx: 1.5,
      sy: 0.65,
      sz: 1.5,
      color: i % 2 === 0 ? emeraldNeon : cyanNeon,
    });
  }

  // 3. Shipping-container style low freestyle obstacles (east & south zones)
  const containerItems: InstanceTransform[] = [];
  const containerColors = [
    new THREE.Color(0x2b6cb0),
    new THREE.Color(0xb85038),
    new THREE.Color(0x2f855a),
    new THREE.Color(0x8c6d2f),
    new THREE.Color(0x4a5568),
  ];
  const containerCoords: Array<[number, number, number]> = [
    [45, -18, 0],
    [58, -32, Math.PI / 2],
    [42, -55, 0],
    [68, -72, 0],
    [50, -92, Math.PI / 2],
    [76, 12, 0],
    [46, 26, Math.PI / 2],
    [-95, 10, 0],
    [-108, -24, Math.PI / 2],
    [-98, -68, 0],
    [-112, -112, Math.PI / 2],
    [15, -155, 0],
    [-12, -135, Math.PI / 2],
  ];
  for (const [cx, cz, ry] of containerCoords) {
    const stack = rng() < 0.45 ? 2 : 1;
    const len = 12;
    const wid = 3.2;
    const hgt = 3.2;
    for (let s = 0; s < stack; s++) {
      const cy = hgt * 0.5 + s * hgt;
      const col = containerColors[Math.floor(rng() * containerColors.length)];
      containerItems.push({ x: cx, y: cy, z: cz, sx: len, sy: hgt, sz: wid, ry, color: col });
      const isRot = Math.abs(Math.sin(ry)) > 0.5;
      tracker.boxColliders.push({
        x: cx,
        y: cy,
        z: cz,
        hx: (isRot ? wid : len) * 0.5,
        hy: hgt * 0.5,
        hz: (isRot ? len : wid) * 0.5,
      });
    }
  }

  // 4. Perimeter arena stadium floodlight towers
  const towerItems: InstanceTransform[] = [];
  const floodHeadItems: InstanceTransform[] = [];
  const beaconPositions: THREE.Vector3[] = [];
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    const r = 195;
    const tx = Math.cos(angle) * r;
    const tz = Math.sin(angle) * r;
    const th = 36;
    towerItems.push({ x: tx, y: th * 0.5, z: tz, sx: 2.2, sy: th, sz: 2.2 });
    tracker.boxColliders.push({ x: tx, y: th * 0.5, z: tz, hx: 1.1, hy: th * 0.5, hz: 1.1 });
    floodHeadItems.push({
      x: tx,
      y: th + 1.2,
      z: tz,
      sx: 5.5,
      sy: 2.0,
      sz: 1.6,
      ry: -angle + Math.PI / 2,
      color: new THREE.Color(2.4, 2.3, 2.0),
    });
    beaconPositions.push(new THREE.Vector3(tx, th + 3.2, tz));
  }
  // Outer ring of stadium floodlight towers (r = 720m) framing the wider airspace
  for (let i = 0; i < 20; i++) {
    const angle = (i / 20) * Math.PI * 2;
    const r = 720;
    const tx = Math.cos(angle) * r;
    const tz = Math.sin(angle) * r;
    const th = 58;
    towerItems.push({ x: tx, y: th * 0.5, z: tz, sx: 2.8, sy: th, sz: 2.8 });
    tracker.boxColliders.push({ x: tx, y: th * 0.5, z: tz, hx: 1.4, hy: th * 0.5, hz: 1.4 });
    floodHeadItems.push({
      x: tx,
      y: th + 1.4,
      z: tz,
      sx: 7.0,
      sy: 2.2,
      sz: 1.8,
      ry: -angle + Math.PI / 2,
      color: new THREE.Color(2.4, 2.3, 2.0),
    });
    beaconPositions.push(new THREE.Vector3(tx, th + 3.6, tz));
  }

  const containerMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.35 })),
    containerItems,
    true,
    true
  );
  const pylonMesh = populateInstancedMesh(
    pylonGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.6 })),
    pylonItems,
    true,
    false
  );
  const towerMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x263142, roughness: 0.5, metalness: 0.75 })),
    towerItems,
    false,
    false
  );
  const gateFrameMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x1b2534, roughness: 0.4, metalness: 0.8 })),
    gateFrameItems,
    false,
    false
  );
  const neonAllMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    [...gateNeonItems, ...pylonRingItems, ...floodHeadItems],
    false,
    false
  );
  const beaconMesh = populateInstancedMesh(
    tracker.trackGeo(new THREE.SphereGeometry(0.75, 8, 8)),
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    beaconPositions.map((p) => ({ x: p.x, y: p.y, z: p.z, sx: 1, sy: 1, sz: 1, color: new THREE.Color(2.5, 0.2, 0.2) })),
    false,
    false
  );

  tracker.shadowCastersPrimary.push(containerMesh);
  tracker.shadowCastersSecondary.push(pylonMesh);
  tracker.root.add(containerMesh, pylonMesh, towerMesh, gateFrameMesh, neonAllMesh, beaconMesh);

  return finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: 10, z: 40 },
    visual,
    beaconMesh,
    beaconPositions.map(() => rng() * Math.PI * 2)
  );
}

// ============================================================================
// MAP 3: DAR KORİDORLAR (Industrial Technical Corridors & Skybridges)
// ============================================================================
function buildMap3IndustrialCorridors(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): MapBuildResult {
  const rng = createRng(330981);
  const tracker = createTracker(scene, 'ProceduralMap3_IndustrialCorridors');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  const indTex = createFacadeTextures('industrial', 303, 2, 2);
  tracker.trackTex(indTex.map);
  tracker.trackTex(indTex.emissiveMap);
  tracker.trackTex(indTex.roughnessMap);
  tracker.trackTex(indTex.metalnessMap);

  const asphaltTex = createAsphaltTextures(88);
  tracker.trackTex(asphaltTex.map);
  tracker.trackTex(asphaltTex.roughnessMap);

  const helipadTex = createHelipadTextures('#38bdf8');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);

  const groundMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(2000, 2000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: asphaltTex.map,
        roughnessMap: asphaltTex.roughnessMap,
        roughness: 0.65,
        metalness: 0.28,
      })
    )
  );
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.receiveShadow = true;
  tracker.root.add(groundMesh);

  const skirtIndTex = tracker.trackTex(asphaltTex.map.clone());
  skirtIndTex.repeat.set(440, 440);
  skirtIndTex.needsUpdate = true;
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(10000, 10000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: skirtIndTex,
        color: 0x4c5462,
        roughness: 0.9,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = -0.15;
  tracker.root.add(skirtMesh);

  const spawnPad = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(12, 12)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: helipadTex.map,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: helipadTex.emissiveMap,
        emissiveIntensity: 1.5,
        roughness: 0.5,
      })
    )
  );
  spawnPad.rotation.x = -Math.PI / 2;
  spawnPad.position.set(0, 0.06, 36);
  spawnPad.receiveShadow = true;
  tracker.root.add(spawnPad);

  const indSideMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: indTex.map,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: indTex.emissiveMap,
      emissiveIntensity: 1.45,
      roughnessMap: indTex.roughnessMap,
      roughness: 0.85,
      metalnessMap: indTex.metalnessMap,
      metalness: 0.55,
    })
  );
  const roofMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x171d26, roughness: 0.85, metalness: 0.35 })
  );
  const warehouseMats = [indSideMat, indSideMat, roofMat, roofMat, indSideMat, indSideMat];

  const warehouseItems: InstanceTransform[] = [];
  const bridgeItems: InstanceTransform[] = [];
  const siloItems: InstanceTransform[] = [];
  const neonStripItems: InstanceTransform[] = [];
  const beaconPositions: THREE.Vector3[] = [];

  const whTints = [
    new THREE.Color(0x8d9aa8),
    new THREE.Color(0x7c8a99),
    new THREE.Color(0x9a8f85),
    new THREE.Color(0x6d7d8f),
  ];

  // Tight parallel industrial corridors:
  // Corridors at x = 0, ±38, ±76, ±114 (width = 14m each -> buildings occupy ±[7..31], ±[45..69], ±[83..107], ±[121..145])
  const xBands: Array<[number, number]> = [
    [-145, -121],
    [-107, -83],
    [-69, -45],
    [-31, -7],
    [7, 31],
    [45, 69],
    [83, 107],
    [121, 145],
  ];
  // Cross alleys every 50m (warehouse length 38m, alley 12m)
  const zBands: Array<[number, number]> = [
    [-190, -152],
    [-140, -102],
    [-90, -52],
    [-40, -2],
    [10, 48],
    [60, 98],
    [110, 148],
  ];

  for (const [x0, x1] of xBands) {
    for (const [z0, z1] of zBands) {
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;
      const w = x1 - x0;
      const d = z1 - z0;

      // Leave a small opening right around spawn pad at (0, 36)
      if (Math.abs(cx) < 22 && Math.abs(cz - 36) < 16) {
        // Still build slightly setback warehouses so corridor feels framed
      }

      const h = 22 + rng() * 18;
      warehouseItems.push({
        x: cx,
        y: h * 0.5,
        z: cz,
        sx: w,
        sy: h,
        sz: d,
        color: whTints[Math.floor(rng() * whTints.length)],
      });
      tracker.boxColliders.push({ x: cx, y: h * 0.5, z: cz, hx: w * 0.5, hy: h * 0.5, hz: d * 0.5 });

      // Rooftop industrial silos/stacks on outer rows
      if (rng() < 0.35) {
        const sh = 12 + rng() * 16;
        siloItems.push({ x: cx, y: h + sh * 0.5, z: cz, sx: 2.2, sy: sh, sz: 2.2 });
        tracker.boxColliders.push({ x: cx, y: h + sh * 0.5, z: cz, hx: 2.2, hy: sh * 0.5, hz: 2.2 });
        beaconPositions.push(new THREE.Vector3(cx, h + sh + 0.7, cz));
      }
    }
  }

  // Outer industrial district ring (human-scale warehouses & silos out to ±860m)
  for (let ox = -840; ox <= 840; ox += 120) {
    for (let oz = -840; oz <= 840; oz += 120) {
      if (Math.abs(ox) <= 180 && Math.abs(oz) <= 220) continue;
      if (Math.abs(ox) < 40) continue;
      if (rng() < 0.22) continue;

      const cx = ox + (rng() - 0.5) * 20;
      const cz = oz + (rng() - 0.5) * 20;
      const w = 32 + rng() * 24;
      const d = 28 + rng() * 24;
      const h = 14 + rng() * 20;
      warehouseItems.push({
        x: cx,
        y: h * 0.5,
        z: cz,
        sx: w,
        sy: h,
        sz: d,
        color: whTints[Math.floor(rng() * whTints.length)],
      });
      tracker.boxColliders.push({ x: cx, y: h * 0.5, z: cz, hx: w * 0.5, hy: h * 0.5, hz: d * 0.5 });

      if (rng() < 0.3) {
        const sh = 14 + rng() * 18;
        siloItems.push({ x: cx, y: h + sh * 0.5, z: cz, sx: 2.4, sy: sh, sz: 2.4 });
        tracker.boxColliders.push({ x: cx, y: h + sh * 0.5, z: cz, hx: 2.4, hy: sh * 0.5, hz: 2.4 });
        beaconPositions.push(new THREE.Vector3(cx, h + sh + 0.7, cz));
      }
    }
  }

  // Overhead skybridges & enclosed tunnel spans across the narrow corridors!
  const cyanGuide = new THREE.Color(0.2, 2.0, 2.7);
  const amberGuide = new THREE.Color(2.6, 1.3, 0.25);

  const skybridges: Array<{ x: number; y: number; z: number; spanX: number; depthZ: number; thickY: number }> = [
    { x: 0, y: 12.5, z: -12, spanX: 16, depthZ: 10, thickY: 3.4 },
    { x: 0, y: 15.5, z: -64, spanX: 16, depthZ: 14, thickY: 3.8 },
    { x: 0, y: 11.5, z: -116, spanX: 16, depthZ: 12, thickY: 3.4 },
    { x: 0, y: 14.0, z: -168, spanX: 16, depthZ: 10, thickY: 3.6 },
    { x: 38, y: 13.0, z: -26, spanX: 16, depthZ: 10, thickY: 3.4 },
    { x: 38, y: 11.0, z: -78, spanX: 16, depthZ: 12, thickY: 3.4 },
    { x: 38, y: 15.0, z: -130, spanX: 16, depthZ: 10, thickY: 3.4 },
    { x: -38, y: 12.0, z: -26, spanX: 16, depthZ: 10, thickY: 3.4 },
    { x: -38, y: 14.5, z: -78, spanX: 16, depthZ: 12, thickY: 3.6 },
    { x: -38, y: 11.5, z: -130, spanX: 16, depthZ: 10, thickY: 3.4 },
    { x: 0, y: 13.5, z: 76, spanX: 16, depthZ: 10, thickY: 3.4 },
  ];

  for (let i = 0; i < skybridges.length; i++) {
    const b = skybridges[i];
    bridgeItems.push({
      x: b.x,
      y: b.y,
      z: b.z,
      sx: b.spanX,
      sy: b.thickY,
      sz: b.depthZ,
      color: new THREE.Color(0x3a4659),
    });
    tracker.boxColliders.push({
      x: b.x,
      y: b.y,
      z: b.z,
      hx: b.spanX * 0.5,
      hy: b.thickY * 0.5,
      hz: b.depthZ * 0.5,
    });

    // Glowing guide strips on front/back lower edges of each skybridge
    const col = i % 2 === 0 ? cyanGuide : amberGuide;
    neonStripItems.push(
      { x: b.x, y: b.y - b.thickY * 0.5 - 0.15, z: b.z + b.depthZ * 0.5, sx: b.spanX - 2, sy: 0.26, sz: 0.26, color: col },
      { x: b.x, y: b.y - b.thickY * 0.5 - 0.15, z: b.z - b.depthZ * 0.5, sx: b.spanX - 2, sy: 0.26, sz: 0.26, color: col }
    );
  }

  // Tight technical precision gates tucked in the corridors
  const gateFrameItems: InstanceTransform[] = [];
  const gateNeonItems: InstanceTransform[] = [...neonStripItems];
  appendGates(
    [
      { x: 0, y: 1, z: -38, width: 10.5, height: 8.5, ry: 0, color: cyanGuide },
      { x: 0, y: 1, z: -92, width: 10.5, height: 8.5, ry: 0, color: amberGuide },
      { x: 0, y: 1, z: -144, width: 10.5, height: 8.5, ry: 0, color: cyanGuide },
      { x: 38, y: 1, z: -50, width: 10.5, height: 8.5, ry: 0, color: amberGuide },
      { x: -38, y: 1, z: -50, width: 10.5, height: 8.5, ry: 0, color: cyanGuide },
      { x: 19, y: 2, z: 4, width: 10, height: 8.5, ry: Math.PI / 2, color: amberGuide },
    ],
    gateFrameItems,
    gateNeonItems,
    tracker.boxColliders
  );

  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const siloGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.9, 1.0, 1, 10));

  const warehouseMesh = populateInstancedMesh(unitBoxGeo, warehouseMats, warehouseItems, true, true);
  const bridgeMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.65 })),
    bridgeItems,
    true,
    true
  );
  const siloMesh = populateInstancedMesh(
    siloGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x384352, roughness: 0.55, metalness: 0.7 })),
    siloItems,
    false,
    false
  );
  const gateFrameMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x1b222e, roughness: 0.45, metalness: 0.8 })),
    gateFrameItems,
    false,
    false
  );
  const neonMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    gateNeonItems,
    false,
    false
  );
  const beaconMesh = populateInstancedMesh(
    tracker.trackGeo(new THREE.SphereGeometry(0.65, 8, 8)),
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    beaconPositions.map((p) => ({ x: p.x, y: p.y, z: p.z, sx: 1, sy: 1, sz: 1, color: new THREE.Color(2.6, 1.0, 0.15) })),
    false,
    false
  );

  tracker.shadowCastersPrimary.push(warehouseMesh, bridgeMesh);
  tracker.root.add(warehouseMesh, bridgeMesh, siloMesh, gateFrameMesh, neonMesh, beaconMesh);

  return finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: 7, z: 36 },
    visual,
    beaconMesh,
    beaconPositions.map(() => rng() * Math.PI * 2),
    [2.6, 1.1, 0.15]
  );
}

// ============================================================================
// MAP 4: GÜN BATIMI KULELERİ (Crimson Sunset Megatowers & Dive Rings)
// ============================================================================
function buildMap4SunsetTowers(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): MapBuildResult {
  const rng = createRng(994411);
  const tracker = createTracker(scene, 'ProceduralMap4_SunsetTowers');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  const glassTex = createFacadeTextures('glass', 404, 2, 7);
  tracker.trackTex(glassTex.map);
  tracker.trackTex(glassTex.emissiveMap);
  tracker.trackTex(glassTex.roughnessMap);
  tracker.trackTex(glassTex.metalnessMap);

  const asphaltTex = createAsphaltTextures(96);
  tracker.trackTex(asphaltTex.map);
  tracker.trackTex(asphaltTex.roughnessMap);

  const groundMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(2200, 2200)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: asphaltTex.map,
        roughnessMap: asphaltTex.roughnessMap,
        roughness: 0.55,
        metalness: 0.3,
      })
    )
  );
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.receiveShadow = true;
  tracker.root.add(groundMesh);

  const skirtSunsetTex = tracker.trackTex(asphaltTex.map.clone());
  skirtSunsetTex.repeat.set(436, 436);
  skirtSunsetTex.needsUpdate = true;
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(10000, 10000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: skirtSunsetTex,
        color: 0x5a4654,
        roughness: 0.88,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = -0.15;
  tracker.root.add(skirtMesh);

  const glassSideMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: glassTex.map,
      emissive: new THREE.Color(0xffe0cc),
      emissiveMap: glassTex.emissiveMap,
      emissiveIntensity: 1.65,
      roughnessMap: glassTex.roughnessMap,
      roughness: 0.8,
      metalnessMap: glassTex.metalnessMap,
      metalness: 0.82,
    })
  );
  const roofMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1b121b, roughness: 0.78, metalness: 0.3 })
  );
  const towerMats = [glassSideMat, glassSideMat, roofMat, roofMat, glassSideMat, glassSideMat];

  const towerItems: InstanceTransform[] = [];
  const crownItems: InstanceTransform[] = [];
  const spireItems: InstanceTransform[] = [];
  const bridgeItems: InstanceTransform[] = [];
  const neonItems: InstanceTransform[] = [];
  const beaconPositions: THREE.Vector3[] = [];

  const roseTints = [
    new THREE.Color(0xc298a4),
    new THREE.Color(0x9a88a8),
    new THREE.Color(0xc4a08a),
    new THREE.Color(0x887d9e),
  ];

  // Super-tall slender megatowers spaced generously (56m pitch) for powerloops & vertical dives
  const gridCoords = [-168, -112, -56, 0, 56, 112, 168];
  const towerTopMap = new Map<string, number>();

  for (const gx of gridCoords) {
    for (const gz of gridCoords) {
      // Keep central spawn canyon at x = 0, z >= 0 open!
      if (gx === 0 && gz >= 0) continue;
      if (gx === 0 && gz === -56) continue;

      const dist = Math.hypot(gx, gz);
      const jx = gx + (rng() - 0.5) * 8;
      const jz = gz + (rng() - 0.5) * 8;
      const w = 16 + rng() * 11;
      const d = 16 + rng() * 11;
      const height = Math.max(85, Math.min(215, 210 - dist * 0.42 + (rng() - 0.5) * 45));

      towerItems.push({
        x: jx,
        y: height * 0.5,
        z: jz,
        sx: w,
        sy: height,
        sz: d,
        color: roseTints[Math.floor(rng() * roseTints.length)],
      });
      tracker.boxColliders.push({ x: jx, y: height * 0.5, z: jz, hx: w * 0.5, hy: height * 0.5, hz: d * 0.5 });

      const cw = w * 0.62;
      const cd = d * 0.62;
      const ch = 12 + rng() * 18;
      crownItems.push({
        x: jx,
        y: height + ch * 0.5,
        z: jz,
        sx: cw,
        sy: ch,
        sz: cd,
        color: roseTints[Math.floor(rng() * roseTints.length)],
      });
      tracker.boxColliders.push({
        x: jx,
        y: height + ch * 0.5,
        z: jz,
        hx: cw * 0.5,
        hy: ch * 0.5,
        hz: cd * 0.5,
      });

      const spireH = 16 + rng() * 24;
      const topY = height + ch;
      spireItems.push({ x: jx, y: topY + spireH * 0.5, z: jz, sx: 1, sy: spireH, sz: 1 });
      tracker.boxColliders.push({ x: jx, y: topY + spireH * 0.5, z: jz, hx: 0.55, hy: spireH * 0.5, hz: 0.55 });
      beaconPositions.push(new THREE.Vector3(jx, topY + spireH + 0.6, jz));
      towerTopMap.set(`${gx},${gz}`, height);

      // Vertical glowing sunset-rose edge trim on core towers
      if (dist < 140) {
        const trimCol =
          rng() < 0.5 ? new THREE.Color(2.6, 0.55, 0.85) : new THREE.Color(2.7, 1.25, 0.35);
        neonItems.push({
          x: jx,
          y: height - 1.2,
          z: jz,
          sx: w + 0.35,
          sy: 0.6,
          sz: d + 0.35,
          color: trimCol,
        });
      }
    }
  }

  // Outer skyline ring (slender human-scale towers from 240m to 920m)
  for (let i = 0; i < 64; i++) {
    const angle = (i / 64) * Math.PI * 2 + (rng() - 0.5) * 0.08;
    const dist = 260 + rng() * 640;
    const jx = Math.cos(angle) * dist;
    const jz = Math.sin(angle) * dist;
    if (Math.abs(jx) < 45 && jz >= -20) continue;

    const w = 16 + rng() * 12;
    const d = 16 + rng() * 12;
    const height = 55 + rng() * 100;
    towerItems.push({
      x: jx,
      y: height * 0.5,
      z: jz,
      sx: w,
      sy: height,
      sz: d,
      color: roseTints[Math.floor(rng() * roseTints.length)],
    });
    tracker.boxColliders.push({ x: jx, y: height * 0.5, z: jz, hx: w * 0.5, hy: height * 0.5, hz: d * 0.5 });

    const cw = w * 0.62;
    const cd = d * 0.62;
    const ch = 10 + rng() * 14;
    crownItems.push({
      x: jx,
      y: height + ch * 0.5,
      z: jz,
      sx: cw,
      sy: ch,
      sz: cd,
      color: roseTints[Math.floor(rng() * roseTints.length)],
    });
    tracker.boxColliders.push({ x: jx, y: height + ch * 0.5, z: jz, hx: cw * 0.5, hy: ch * 0.5, hz: cd * 0.5 });

    const spireH = 14 + rng() * 20;
    const topY = height + ch;
    spireItems.push({ x: jx, y: topY + spireH * 0.5, z: jz, sx: 1, sy: spireH, sz: 1 });
    tracker.boxColliders.push({ x: jx, y: topY + spireH * 0.5, z: jz, hx: 0.55, hy: spireH * 0.5, hz: 0.55 });
    beaconPositions.push(new THREE.Vector3(jx, topY + spireH + 0.6, jz));
  }

  // Dramatic high-altitude skybridges connecting megatower pairs across the central canyon
  const crimsonNeon = new THREE.Color(2.8, 0.45, 0.7);
  const goldNeon = new THREE.Color(2.8, 1.45, 0.3);
  const skybridgeSpecs: Array<{ x: number; y: number; z: number; sx: number; sz: number }> = [
    { x: 0, y: 42, z: -28, sx: 98, sz: 7.5 },
    { x: 0, y: 76, z: -28, sx: 98, sz: 6.5 },
    { x: 0, y: 58, z: -84, sx: 98, sz: 7.5 },
    { x: 0, y: 104, z: -84, sx: 98, sz: 6.5 },
    { x: 0, y: 88, z: -140, sx: 98, sz: 7.0 },
    { x: -56, y: 65, z: -28, sx: 7.5, sz: 52 },
    { x: 56, y: 65, z: -28, sx: 7.5, sz: 52 },
    { x: -56, y: 95, z: -84, sx: 7.5, sz: 52 },
    { x: 56, y: 95, z: -84, sx: 7.5, sz: 52 },
  ];

  for (let i = 0; i < skybridgeSpecs.length; i++) {
    const b = skybridgeSpecs[i];
    const thick = 3.8;
    bridgeItems.push({ x: b.x, y: b.y, z: b.z, sx: b.sx, sy: thick, sz: b.sz, color: new THREE.Color(0x2d2030) });
    tracker.boxColliders.push({ x: b.x, y: b.y, z: b.z, hx: b.sx * 0.5, hy: thick * 0.5, hz: b.sz * 0.5 });

    const c = i % 2 === 0 ? goldNeon : crimsonNeon;
    neonItems.push({
      x: b.x,
      y: b.y - thick * 0.5 - 0.15,
      z: b.z,
      sx: b.sx * 0.96,
      sy: 0.35,
      sz: b.sz + 0.3,
      color: c,
    });
  }

  // Horizontal glowing vertical-dive rings (square neon frames floating beside towers for epic dives!)
  const diveRings: Array<{ x: number; y: number; z: number; size: number; color: THREE.Color }> = [
    { x: 0, y: 24, z: -56, size: 18, color: goldNeon },
    { x: 0, y: 62, z: -56, size: 18, color: crimsonNeon },
    { x: 0, y: 102, z: -56, size: 18, color: goldNeon },
    { x: -28, y: 48, z: -112, size: 16, color: crimsonNeon },
    { x: 28, y: 84, z: -112, size: 16, color: goldNeon },
    { x: 0, y: 132, z: -112, size: 20, color: crimsonNeon },
  ];
  for (const r of diveRings) {
    const half = r.size * 0.5;
    const bar = 0.45;
    neonItems.push(
      { x: r.x, y: r.y, z: r.z - half, sx: r.size, sy: bar, sz: bar, color: r.color },
      { x: r.x, y: r.y, z: r.z + half, sx: r.size, sy: bar, sz: bar, color: r.color },
      { x: r.x - half, y: r.y, z: r.z, sx: bar, sy: bar, sz: r.size, color: r.color },
      { x: r.x + half, y: r.y, z: r.z, sx: bar, sy: bar, sz: r.size, color: r.color }
    );
  }

  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const spireGeo = tracker.trackGeo(new THREE.CylinderGeometry(0.1, 0.55, 1, 6));

  const towerMesh = populateInstancedMesh(unitBoxGeo, towerMats, towerItems, true, true);
  const crownMesh = populateInstancedMesh(unitBoxGeo, towerMats, crownItems, true, true);
  const bridgeMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.7 })),
    bridgeItems,
    true,
    true
  );
  const spireMesh = populateInstancedMesh(
    spireGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0x453447, roughness: 0.4, metalness: 0.8 })),
    spireItems,
    false,
    false
  );
  const neonMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    neonItems,
    false,
    false
  );
  const beaconMesh = populateInstancedMesh(
    tracker.trackGeo(new THREE.SphereGeometry(0.85, 8, 8)),
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    beaconPositions.map((p) => ({ x: p.x, y: p.y, z: p.z, sx: 1, sy: 1, sz: 1, color: new THREE.Color(2.9, 0.2, 0.25) })),
    false,
    false
  );

  tracker.shadowCastersPrimary.push(towerMesh, bridgeMesh);
  tracker.shadowCastersSecondary.push(crownMesh);
  tracker.root.add(towerMesh, crownMesh, bridgeMesh, spireMesh, neonMesh, beaconMesh);

  return finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: 42, z: 65 },
    visual,
    beaconMesh,
    beaconPositions.map(() => rng() * Math.PI * 2)
  );
}

// ============================================================================
// MAP 5: SAVAŞ ALANI / ÇÖL ÜSSÜ (Desert Military Base)
// ============================================================================
function createDesertSandTextures(repeat = 160): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const rng = createRng(90512);
  const [colCanvas, colCtx] = createCanvas(size, size);
  const [bmpCanvas, bmpCtx] = createCanvas(size, size);
  const [rghCanvas, rghCtx] = createCanvas(size, size);

  const n4 = createTileableNoise2D(1103, 4);
  const n8 = createTileableNoise2D(2207, 8);
  const n16 = createTileableNoise2D(3313, 16);
  const n32 = createTileableNoise2D(4421, 32);
  const nMask = createTileableNoise2D(5531, 4);

  const colImg = colCtx.createImageData(size, size);
  const bmpImg = bmpCtx.createImageData(size, size);
  const rghImg = rghCtx.createImageData(size, size);
  const colData = colImg.data;
  const bmpData = bmpImg.data;
  const rghData = rghImg.data;

  const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
  const smoothstep01 = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const o1 = n4(u, v);
      const o2 = n8(u, v);
      const o3 = n16(u, v);
      const o4 = n32(u, v);
      const fbm = o1 * 0.5 + o2 * 0.25 + o3 * 0.15 + o4 * 0.1;

      // Broad tonal shift across warm sand (#c7a776), compacted hardpan (#ab8a5b),
      // sun-bleached silt (#d5bc8f), and darker rocky dust (#93764e)
      let r = 171;
      let g = 138;
      let b = 91;

      const darkMix = 1 - smoothstep01(0.22, 0.48, fbm);
      r += (147 - r) * darkMix * 0.85;
      g += (118 - g) * darkMix * 0.85;
      b += (78 - b) * darkMix * 0.85;

      const warmMix = smoothstep01(0.42, 0.68, fbm);
      r += (199 - r) * warmMix;
      g += (167 - g) * warmMix;
      b += (118 - b) * warmMix;

      const siltMix = smoothstep01(0.66, 0.9, fbm);
      r += (213 - r) * siltMix * 0.8;
      g += (188 - g) * siltMix * 0.8;
      b += (143 - b) * siltMix * 0.8;

      // Domain-warped seamless wind ripples fading out over compacted hardpan patches
      const ripplePhase = (u * 14 + v * 4 + fbm * 1.35) * Math.PI * 2;
      const rippleRaw = Math.sin(ripplePhase);
      const rippleMask = smoothstep01(0.32, 0.72, nMask(u, v) * 0.7 + o2 * 0.3);
      const ripple = rippleRaw * rippleMask;

      r += ripple * 11;
      g += ripple * 9.5;
      b += ripple * 7;

      // Fine high-frequency sand grit for low-altitude speed perception
      const grain = (rng() - 0.5) * 26;
      const micro = (o4 - 0.5) * 16;
      const totalDelta = grain + micro;

      const idx = (y * size + x) * 4;
      colData[idx] = clampByte(r + totalDelta);
      colData[idx + 1] = clampByte(g + totalDelta * 0.92);
      colData[idx + 2] = clampByte(b + totalDelta * 0.78);
      colData[idx + 3] = 255;

      const bumpVal = clampByte(120 + (fbm - 0.5) * 78 + ripple * 28 + grain * 1.15);
      bmpData[idx] = bumpVal;
      bmpData[idx + 1] = bumpVal;
      bmpData[idx + 2] = bumpVal;
      bmpData[idx + 3] = 255;

      // Matte loose sand (236..248) vs firmer wind-scoured hardpan (212..228)
      const rghVal = clampByte(214 + (fbm * 0.6 + rippleMask * 0.4) * 32 + (rng() - 0.5) * 10);
      rghData[idx] = rghVal;
      rghData[idx + 1] = rghVal;
      rghData[idx + 2] = rghVal;
      rghData[idx + 3] = 255;
    }
  }

  colCtx.putImageData(colImg, 0, 0);
  bmpCtx.putImageData(bmpImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);

  // Toroidal wrap-around helper for seamless 2D overlay strokes and pebbles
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

  // Subtle wind-erosion streaks & faint dusty wear tracks
  for (let i = 0; i < 42; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 32 + rng() * 90;
    const width = 4 + rng() * 14;
    const angle = -0.22 + (rng() - 0.5) * 0.25;
    const dark = rng() < 0.52;
    const colStyle = dark ? 'rgba(130, 102, 66, 0.14)' : 'rgba(222, 198, 152, 0.12)';
    const bmpStyle = dark ? 'rgba(85, 85, 85, 0.12)' : 'rgba(170, 170, 170, 0.12)';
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

  // Gravel / pebble details with subtle shadow + highlight pairs on color and bump maps
  for (let i = 0; i < 2400; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const s = 1.5 + rng() * 3.0;
    const shade = rng();
    const bodyCol =
      shade < 0.35
        ? 'rgba(104, 82, 54, 0.62)'
        : shade < 0.7
          ? 'rgba(146, 118, 79, 0.58)'
          : 'rgba(214, 188, 146, 0.55)';
    forWrappedOffsets(x, y, s + 2, (ox, oy) => {
      colCtx.fillStyle = 'rgba(72, 56, 36, 0.28)';
      colCtx.fillRect(ox + 0.8, oy + 0.8, s, s);
      colCtx.fillStyle = bodyCol;
      colCtx.fillRect(ox, oy, s, s);

      bmpCtx.fillStyle = 'rgba(65, 65, 65, 0.32)';
      bmpCtx.fillRect(ox + 0.8, oy + 0.8, s, s);
      bmpCtx.fillStyle = shade > 0.5 ? 'rgba(215, 215, 215, 0.6)' : 'rgba(175, 175, 175, 0.5)';
      bmpCtx.fillRect(ox, oy, s, s);
    });
  }

  const configureDesertTex = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.anisotropy = 8;
    if (isColor) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: configureDesertTex(colCanvas, true),
    bumpMap: configureDesertTex(bmpCanvas, false),
    roughnessMap: configureDesertTex(rghCanvas, false),
  };
}

function createDesertRunwayTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Weathered dusty asphalt base
    ctx.fillStyle = '#3b3935';
    ctx.fillRect(0, 0, w, h);

    // Sandy dirt shoulders blended into runway edges
    const leftGrad = ctx.createLinearGradient(0, 0, 34, 0);
    leftGrad.addColorStop(0, 'rgba(184, 152, 106, 0.92)');
    leftGrad.addColorStop(1, 'rgba(184, 152, 106, 0)');
    ctx.fillStyle = leftGrad;
    ctx.fillRect(0, 0, 34, h);

    const rightGrad = ctx.createLinearGradient(w - 34, 0, w, 0);
    rightGrad.addColorStop(0, 'rgba(184, 152, 106, 0)');
    rightGrad.addColorStop(1, 'rgba(184, 152, 106, 0.92)');
    ctx.fillStyle = rightGrad;
    ctx.fillRect(w - 34, 0, 34, h);

    // Tire marks & sand patches
    const rng = createRng(44109);
    for (let i = 0; i < 1600; i++) {
      const px = 20 + rng() * (w - 40);
      const py = rng() * h;
      ctx.fillStyle =
        rng() > 0.55 ? 'rgba(180, 150, 108, 0.12)' : 'rgba(22, 21, 19, 0.16)';
      ctx.fillRect(px, py, 2 + rng() * 6, 4 + rng() * 14);
    }

    // Side runway edge stripes
    ctx.fillStyle = 'rgba(232, 224, 206, 0.62)';
    ctx.fillRect(28, 16, 4, h - 32);
    ctx.fillRect(w - 32, 16, 4, h - 32);

    // Dashed centerline
    ctx.fillStyle = 'rgba(236, 228, 210, 0.72)';
    for (let y = 78; y < h - 78; y += 56) {
      ctx.fillRect(w / 2 - 3, y, 6, 30);
    }

    // Runway threshold piano keys (both ends)
    ctx.fillStyle = 'rgba(238, 232, 216, 0.75)';
    for (const startY of [20, h - 62]) {
      for (let i = 0; i < 6; i++) {
        const kx = 44 + i * 28;
        ctx.fillRect(kx, startY, 14, 42);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function buildMap5DesertBase(
  scene: THREE.Scene,
  mapName: string,
  visual: MapVisualSettings
): MapBuildResult {
  const rng = createRng(558821);
  const tracker = createTracker(scene, 'ProceduralMap5_DesertBase');
  const atmosphere = createMapAtmosphere(scene, tracker.root, visual);

  const sandTextures = createDesertSandTextures(160);
  tracker.trackTex(sandTextures.map);
  tracker.trackTex(sandTextures.bumpMap);
  tracker.trackTex(sandTextures.roughnessMap);
  const runwayTex = tracker.trackTex(createDesertRunwayTexture());
  const helipadTex = createHelipadTextures('#f59e0b');
  tracker.trackTex(helipadTex.map);
  tracker.trackTex(helipadTex.emissiveMap);

  // Open desert ground plane (4000m x 4000m, y = 0)
  const groundMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: sandTextures.map,
      bumpMap: sandTextures.bumpMap,
      bumpScale: 0.48,
      roughnessMap: sandTextures.roughnessMap,
      roughness: 0.96,
      metalness: 0.02,
    })
  );
  const groundMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(4000, 4000)),
    groundMat
  );
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.receiveShadow = true;
  tracker.root.add(groundMesh);

  const skirtSandTex = tracker.trackTex(sandTextures.map.clone());
  skirtSandTex.repeat.set(480, 480);
  skirtSandTex.needsUpdate = true;
  const skirtMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(12000, 12000)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: skirtSandTex,
        roughness: 0.96,
        metalness: 0.0,
      })
    )
  );
  skirtMesh.rotation.x = -Math.PI / 2;
  skirtMesh.position.y = -0.15;
  tracker.root.add(skirtMesh);

  // Dirt/asphalt jet-length airstrip running north-south through base center (z: -500..+480)
  const runwayMesh = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(38, 980)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: runwayTex,
        roughness: 0.86,
        metalness: 0.05,
      })
    )
  );
  runwayMesh.rotation.x = -Math.PI / 2;
  runwayMesh.position.set(0, 0.04, -10);
  runwayMesh.receiveShadow = true;
  tracker.root.add(runwayMesh);

  // Concrete taxiway aprons connecting runway to expanded hangars, tower, fuel depot & radar
  const apronMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x7b756a, roughness: 0.9, metalness: 0.05 })
  );
  const apronSpecs: Array<[number, number, number, number]> = [
    [-98, -60, 64, 420],  // West hangar apron
    [102, -60, 64, 280],  // East hangar apron
    [-48, 120, 62, 22],   // West south taxiway
    [-48, -60, 62, 22],   // West mid taxiway
    [-48, -240, 62, 22],  // West north taxiway
    [50, 40, 62, 22],     // East south taxiway
    [50, -160, 62, 22],   // East north taxiway
    [76, 260, 32, 32],    // Watchtower pad
    [182, -220, 140, 20], // Fuel depot access road
    [-168, -300, 160, 18], // Radar outpost access road
  ];
  for (const [ax, az, aw, ad] of apronSpecs) {
    const apron = new THREE.Mesh(tracker.trackGeo(new THREE.PlaneGeometry(aw, ad)), apronMat);
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(ax, 0.03, az);
    apron.receiveShadow = true;
    tracker.root.add(apron);
  }

  // Military helipad at spawn
  const spawnPad = new THREE.Mesh(
    tracker.trackGeo(new THREE.PlaneGeometry(18, 18)),
    tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: helipadTex.map,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: helipadTex.emissiveMap,
        emissiveIntensity: 0.85,
        roughness: 0.65,
      })
    )
  );
  spawnPad.rotation.x = -Math.PI / 2;
  spawnPad.position.set(0, 0.07, 455);
  spawnPad.receiveShadow = true;
  tracker.root.add(spawnPad);

  const unitBoxGeo = tracker.trackGeo(new THREE.BoxGeometry(1, 1, 1));
  const concreteItems: InstanceTransform[] = [];
  const steelItems: InstanceTransform[] = [];
  const containerItems: InstanceTransform[] = [];
  const darkTrimItems: InstanceTransform[] = [];
  const beaconPositions: THREE.Vector3[] = [];

  const addBoxStructure = (
    bucket: InstanceTransform[],
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    color: THREE.Color,
    registerCollider = true
  ) => {
    bucket.push({ x, y, z, sx, sy, sz, color });
    if (registerCollider) {
      tracker.boxColliders.push({ x, y, z, hx: sx * 0.5, hy: sy * 0.5, hz: sz * 0.5 });
    }
  };

  // 1. FIVE MILITARY AIRCRAFT HANGARS (human/aircraft scale preserved, spread along 980m strip)
  const hangarSpecs: Array<{ x: number; z: number; w: number; h: number; d: number; doorSide: 1 | -1 }> = [
    { x: -98, z: 120, w: 22, h: 9.2, d: 28, doorSide: 1 },
    { x: -98, z: -60, w: 22, h: 9.2, d: 28, doorSide: 1 },
    { x: -98, z: -240, w: 22, h: 9.2, d: 28, doorSide: 1 },
    { x: 102, z: 40, w: 24, h: 9.8, d: 30, doorSide: -1 },
    { x: 102, z: -160, w: 24, h: 9.8, d: 30, doorSide: -1 },
  ];

  for (const h of hangarSpecs) {
    // Main hangar body
    addBoxStructure(
      steelItems,
      h.x,
      h.h * 0.5,
      h.z,
      h.w,
      h.h,
      h.d,
      new THREE.Color(0x9b8c73),
      true
    );
    // Stepped upper roof truss cap (flat roof deck)
    const capH = 1.6;
    addBoxStructure(
      steelItems,
      h.x,
      h.h + capH * 0.5,
      h.z,
      h.w * 0.78,
      capH,
      h.d * 0.94,
      new THREE.Color(0x7c7260),
      true
    );
    // Recessed dark hangar bay door facing the runway
    darkTrimItems.push({
      x: h.x + h.doorSide * (h.w * 0.5 + 0.08),
      y: h.h * 0.38,
      z: h.z,
      sx: 0.25,
      sy: h.h * 0.72,
      sz: h.d * 0.62,
      color: new THREE.Color(0x1f2328),
    });
    // Concrete side buttresses
    for (const dz of [-h.d * 0.36, 0, h.d * 0.36]) {
      concreteItems.push({
        x: h.x - h.doorSide * (h.w * 0.5 + 0.35),
        y: h.h * 0.3,
        z: h.z + dz,
        sx: 0.9,
        sy: h.h * 0.6,
        sz: 1.4,
        color: new THREE.Color(0xa69880),
      });
    }
    beaconPositions.push(new THREE.Vector3(h.x, h.h + capH + 0.55, h.z));
  }

  // 2. WATCHTOWER / CONTROL TOWER (Gözetleme Kulesi — x: 76, z: 260)
  const wtX = 76;
  const wtZ = 260;
  // Concrete base bunker
  addBoxStructure(concreteItems, wtX, 2.5, wtZ, 8.2, 5.0, 8.2, new THREE.Color(0x9e917b), true);
  // Central support shaft
  addBoxStructure(concreteItems, wtX, 10.0, wtZ, 4.8, 10.0, 4.8, new THREE.Color(0x8e826e), true);
  // Observation cab deck (wide 8.6 x 8.6 roof at y = 18.8m)
  addBoxStructure(steelItems, wtX, 16.9, wtZ, 8.6, 3.8, 8.6, new THREE.Color(0x7d7463), true);
  // Wrap-around dark tinted observation glass band
  darkTrimItems.push({
    x: wtX,
    y: 17.1,
    z: wtZ,
    sx: 8.82,
    sy: 1.55,
    sz: 8.82,
    color: new THREE.Color(0x182430),
  });
  // Roof parapet trim + beacon
  concreteItems.push({
    x: wtX,
    y: 19.0,
    z: wtZ,
    sx: 8.9,
    sy: 0.45,
    sz: 8.9,
    color: new THREE.Color(0xa89b84),
  });
  beaconPositions.push(new THREE.Vector3(wtX + 3.4, 19.8, wtZ + 3.4));

  // 3. RADAR TOWER (Radar Kulesi — x: -240, z: -340) with animated spinning dish
  const rtX = -240;
  const rtZ = -340;
  // Armored radar bunker plinth (10.5 x 10.5, h = 6m)
  addBoxStructure(concreteItems, rtX, 3.0, rtZ, 10.5, 6.0, 10.5, new THREE.Color(0x938773), true);
  // Radar mast pedestal
  addBoxStructure(steelItems, rtX, 9.5, rtZ, 4.4, 7.0, 4.4, new THREE.Color(0x5e6258), true);
  // Top radar platform deck (6.8 x 6.8 at y = 13.6m)
  addBoxStructure(steelItems, rtX, 13.3, rtZ, 6.8, 0.6, 6.8, new THREE.Color(0x6d7066), true);
  beaconPositions.push(new THREE.Vector3(rtX, 18.4, rtZ));

  // Animated rotating military radar dish assembly
  const radarRotor = new THREE.Group();
  radarRotor.position.set(rtX, 15.2, rtZ);
  const radarSteelMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc4b9a3, roughness: 0.48, metalness: 0.62 })
  );
  const radarDarkMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3a3e38, roughness: 0.55, metalness: 0.72 })
  );
  const radarMast = new THREE.Mesh(
    tracker.trackGeo(new THREE.CylinderGeometry(0.45, 0.65, 2.8, 8)),
    radarDarkMat
  );
  radarMast.position.y = -0.3;
  const dishMain = new THREE.Mesh(
    tracker.trackGeo(new THREE.BoxGeometry(8.2, 2.3, 0.35)),
    radarSteelMat
  );
  dishMain.position.set(0, 1.0, 0);
  dishMain.castShadow = true;
  const dishWingL = new THREE.Mesh(
    tracker.trackGeo(new THREE.BoxGeometry(1.4, 2.1, 0.32)),
    radarSteelMat
  );
  dishWingL.position.set(-4.5, 1.0, 0.45);
  dishWingL.rotation.y = 0.55;
  const dishWingR = new THREE.Mesh(
    tracker.trackGeo(new THREE.BoxGeometry(1.4, 2.1, 0.32)),
    radarSteelMat
  );
  dishWingR.position.set(4.5, 1.0, 0.45);
  dishWingR.rotation.y = -0.55;
  const dishFeed = new THREE.Mesh(
    tracker.trackGeo(new THREE.BoxGeometry(0.5, 0.5, 1.8)),
    radarDarkMat
  );
  dishFeed.position.set(0, 1.0, 1.05);
  radarRotor.add(radarMast, dishMain, dishWingL, dishWingR, dishFeed);
  tracker.root.add(radarRotor);

  // 4. COMMAND & AMMO BUNKERS + FUEL DEPOT
  // Command bunker (East-South)
  addBoxStructure(concreteItems, 150, 2.6, 140, 14, 5.2, 11, new THREE.Color(0xa0917a), true);
  // Communications shelter (West-North)
  addBoxStructure(concreteItems, -190, 2.4, -190, 12, 4.8, 10, new THREE.Color(0x988b76), true);
  // Secondary ammo bunker (East-Mid)
  addBoxStructure(concreteItems, 190, 2.8, -40, 16, 5.6, 12, new THREE.Color(0x928570), true);

  // Fuel depot tanks on concrete pad (East-North)
  const fuelPadX = 260;
  const fuelPadZ = -280;
  addBoxStructure(concreteItems, fuelPadX, 0.35, fuelPadZ, 38, 0.7, 22, new THREE.Color(0x887f72), true);
  const tankGeo = tracker.trackGeo(new THREE.CylinderGeometry(3.2, 3.2, 11, 14));
  const tankMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({ color: 0xb7aa92, roughness: 0.55, metalness: 0.45 })
  );
  for (const dx of [-8.5, 8.5]) {
    for (const dz of [-4.8, 4.8]) {
      const tank = new THREE.Mesh(tankGeo, tankMat);
      tank.rotation.z = Math.PI / 2;
      tank.position.set(fuelPadX + dx, 3.9, fuelPadZ + dz);
      tank.castShadow = true;
      tank.receiveShadow = true;
      tracker.root.add(tank);
      tracker.boxColliders.push({
        x: fuelPadX + dx,
        y: 3.9,
        z: fuelPadZ + dz,
        hx: 5.5,
        hy: 3.2,
        hz: 3.2,
      });
    }
  }

  // 5. SHIPPING CONTAINERS & CONCRETE BLAST / TRENCH WALLS (Siper Duvarları)
  const containerPalette = [
    new THREE.Color(0x5b6349), // olive drab
    new THREE.Color(0xa68d65), // desert tan
    new THREE.Color(0x8c4a35), // weathered rust
    new THREE.Color(0x4b555f), // tactical slate
  ];
  const containerPlacements: Array<{ x: number; z: number; w: number; d: number; stacked?: boolean }> = [
    { x: 64, z: -260, w: 3.0, d: 8.5, stacked: true },
    { x: 69, z: -260, w: 3.0, d: 8.5 },
    { x: -66, z: 220, w: 8.5, d: 3.0, stacked: true },
    { x: -66, z: 225, w: 8.5, d: 3.0 },
    { x: 142, z: 80, w: 3.0, d: 8.5 },
    { x: -145, z: -120, w: 3.0, d: 8.5, stacked: true },
    { x: 152, z: -120, w: 8.5, d: 3.0 },
    { x: -158, z: 40, w: 3.0, d: 9.0, stacked: true },
    { x: 162, z: -200, w: 9.0, d: 3.0 },
    { x: -158, z: -290, w: 3.0, d: 9.0, stacked: true },
    { x: 218, z: -240, w: 8.5, d: 3.0 },
    { x: 224, z: -246, w: 8.5, d: 3.0, stacked: true },
    { x: -210, z: -320, w: 3.0, d: 8.5 },
    { x: 120, z: 220, w: 8.5, d: 3.0, stacked: true },
    { x: -135, z: 160, w: 3.0, d: 8.5 },
    { x: 168, z: 195, w: 8.5, d: 3.0 },
  ];
  for (let i = 0; i < containerPlacements.length; i++) {
    const c = containerPlacements[i];
    const ch = 2.9;
    addBoxStructure(
      containerItems,
      c.x,
      ch * 0.5,
      c.z,
      c.w,
      ch,
      c.d,
      containerPalette[i % containerPalette.length],
      true
    );
    if (c.stacked) {
      addBoxStructure(
        containerItems,
        c.x,
        ch * 1.5,
        c.z,
        c.w,
        ch,
        c.d,
        containerPalette[(i + 1) % containerPalette.length],
        true
      );
    }
  }

  // Perimeter & compound concrete blast walls (T-walls — open north/south runway approaches)
  const wallColor = new THREE.Color(0xb0a28a);
  const blastWalls: Array<[number, number, number, number, number]> = [
    // [x, z, sx, sy, sz]
    [-185, -15, 1.4, 3.6, 750], // West perimeter wall (z: -390..+360)
    [185, -15, 1.4, 3.6, 750],  // East perimeter wall (z: -390..+360)
    [-125, -390, 120, 3.6, 1.4], // North-West wall
    [125, -390, 120, 3.6, 1.4],  // North-East wall
    [-125, 360, 120, 3.2, 1.4],  // South-West compound wall
    [125, 360, 120, 3.2, 1.4],   // South-East compound wall
    // Inner tactical cover walls (siperler)
    [62, -70, 1.2, 2.8, 18],
    [-62, 15, 1.2, 2.8, 18],
    [118, 165, 18, 2.6, 1.2],
    [-122, -165, 18, 2.6, 1.2],
    [142, -90, 1.2, 2.8, 18],
  ];
  for (const [wx, wz, wsx, wsy, wsz] of blastWalls) {
    addBoxStructure(concreteItems, wx, wsy * 0.5, wz, wsx, wsy, wsz, wallColor, true);
  }

  // 6. WIDE ROLLING DESERT SAND DUNES (28 dunes across 350m..1650m as a single InstancedMesh)
  const duneSandMap = tracker.trackTex(sandTextures.map.clone());
  duneSandMap.repeat.set(3, 3);
  duneSandMap.needsUpdate = true;
  const duneSandBump = tracker.trackTex(sandTextures.bumpMap.clone());
  duneSandBump.repeat.set(3, 3);
  duneSandBump.needsUpdate = true;
  const duneMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      map: duneSandMap,
      bumpMap: duneSandBump,
      bumpScale: 0.4,
      color: 0xd9bc8c,
      roughness: 0.96,
      metalness: 0.0,
    })
  );
  const duneGeo = tracker.trackGeo(new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5));
  const duneItems: InstanceTransform[] = [];
  const duneCount = 28;
  for (let i = 0; i < duneCount; i++) {
    const angle = (i / duneCount) * Math.PI * 2 + (rng() - 0.5) * 0.14;
    const dist = 460 + rng() * 1160;
    const dx = Math.cos(angle) * dist;
    const dz = Math.sin(angle) * dist;
    // Keep runway approach corridor clear
    if (Math.abs(dx) < 160 && dz > -900 && dz < 900) continue;
    if (Math.abs(dx) < 140) continue;

    const rx = 85 + rng() * 145;
    const ry = 18 + rng() * 38;
    const rz = 75 + rng() * 140;
    duneItems.push({
      x: dx,
      y: -0.6,
      z: dz,
      sx: rx,
      sy: ry,
      sz: rz,
      ry: rng() * Math.PI,
    });

    const coreH = Math.max(4, ry * 0.65);
    tracker.boxColliders.push({
      x: dx,
      y: coreH * 0.5,
      z: dz,
      hx: rx * 0.58,
      hy: coreH * 0.5,
      hz: rz * 0.58,
    });
  }
  const duneMesh = populateInstancedMesh(duneGeo, duneMat, duneItems, true, true);
  tracker.root.add(duneMesh);

  // Instantiate batched structures
  const concreteMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.05 })),
    concreteItems,
    true,
    true
  );
  const steelMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.68, metalness: 0.35 })),
    steelItems,
    true,
    true
  );
  const containerMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0.3 })),
    containerItems,
    true,
    true
  );
  const darkTrimMesh = populateInstancedMesh(
    unitBoxGeo,
    tracker.trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.5 })),
    darkTrimItems,
    false,
    true
  );
  const beaconMesh = populateInstancedMesh(
    tracker.trackGeo(new THREE.SphereGeometry(0.52, 8, 8)),
    tracker.trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff })),
    beaconPositions.map((p) => ({
      x: p.x,
      y: p.y,
      z: p.z,
      sx: 1,
      sy: 1,
      sz: 1,
      color: new THREE.Color(2.6, 0.25, 0.15),
    })),
    false,
    false
  );

  tracker.shadowCastersPrimary.push(steelMesh, concreteMesh, containerMesh);
  tracker.root.add(concreteMesh, steelMesh, containerMesh, darkTrimMesh, beaconMesh);

  return finalizeProceduralResult(
    mapName,
    tracker,
    atmosphere,
    { x: 0, y: 12, z: 455 },
    visual,
    beaconMesh,
    beaconPositions.map(() => rng() * Math.PI * 2),
    [2.6, 0.25, 0.15],
    (dt) => {
      radarRotor.rotation.y += dt * 1.15;
    }
  );
}

// ============================================================================
// PUBLIC EXPORTS
// ============================================================================
export function buildProceduralMap(
  scene: THREE.Scene,
  presetId: PresetMapId,
  visual: MapVisualSettings
): MapBuildResult {
  const info = PRESET_MAPS.find((m) => m.id === presetId);
  const mapName = info?.name ?? 'Gece Şehri';

  switch (presetId) {
    case 'map2':
      return buildMap2TrainingArena(scene, mapName, visual);
    case 'map3':
      return buildMap3IndustrialCorridors(scene, mapName, visual);
    case 'map4':
      return buildMap4SunsetTowers(scene, mapName, visual);
    case 'desert_base':
      return buildMap5DesertBase(scene, mapName, visual);
    case 'military_valley':
      return buildMilitaryValleyMap(scene, mapName, visual);
    case 'map1':
    default:
      return buildMap1NightCity(scene, mapName, visual);
  }
}

/**
 * Legacy wrapper preserved for backwards compatibility
 */
export function buildCity(scene: THREE.Scene, quality: GraphicsQuality): MapBuildResult {
  return buildProceduralMap(scene, 'map1', {
    quality,
    shadowsEnabled: true,
    fogDensity: 0.45,
    drawDistance: 650,
    lightingPreset: 'sunset',
    exposure: 1.15,
  });
}
