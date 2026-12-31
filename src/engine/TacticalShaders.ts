import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  RenderPipeline,
  type Node,
  type NodeBuilder,
  type TextureNode,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  fog,
  fract,
  instanceColor,
  length,
  max,
  min,
  mix,
  mrt,
  normalView,
  normalWorldGeometry,
  normalize,
  output,
  pass,
  positionWorld,
  pow,
  reflect,
  renderOutput,
  screenSize,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  transformNormalByViewMatrix,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom, type default as BloomNode } from 'three/addons/tsl/display/BloomNode.js';
import { ao, type default as GTAONode } from 'three/addons/tsl/display/GTAONode.js';

export interface TacticalPostParams {
  distortion: number;
  vignette: number;
  flir: number;
  gLoad: number;
  heatHaze: number;
  heatNozzle0?: [number, number];
  heatNozzle1?: [number, number];
  heatNozzleCount?: number;
  heatAxis?: [number, number];
  heatRadius?: [number, number];
  time: number;
  highQuality: number;
  casStrength: number;
  motionBlur: number;
  bloomEnabled: boolean;
  bloomStrength: number;
  bloomThreshold: number;
  bloomRadius: number;
  aoEnabled: boolean;
  aoStrength: number;
  aoSamples: number;
}

export interface TacticalRenderPipelineHandle {
  pipeline: RenderPipeline;
  update: (params: Partial<TacticalPostParams>) => void;
  render: () => void;
  dispose: () => void;
}

const LUMA_WEIGHTS = vec3(0.299, 0.587, 0.114);

const tacHash12 = Fn(([pIn]: [Node<'vec2'>]) => {
  const p3 = fract(vec3(pIn.x, pIn.y, pIn.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
});

const tacIgn = Fn(([pIn]: [Node<'vec2'>]) => {
  return fract(float(52.9829189).mul(fract(dot(pIn, vec2(0.06711056, 0.00583715)))));
});

const evalNozzleMask = Fn(
  ([baseUv, centerUv, axis, radius, aspect]: [
    Node<'vec2'>,
    Node<'vec2'>,
    Node<'vec2'>,
    Node<'vec2'>,
    Node<'float'>,
  ]) => {
    const delta = vec2(baseUv.x.sub(centerUv.x).mul(aspect), baseUv.y.sub(centerUv.y));
    const along = dot(delta, axis);
    const perp = vec2(axis.y.negate(), axis.x);
    const across = dot(delta, perp);
    const spread = float(1.0).add(max(float(0.0), along.div(max(radius.y, float(0.001)))).mul(0.42));
    const nx = across.div(max(radius.x.mul(spread), float(0.002)));
    const ny = along.div(max(radius.y, float(0.002)));
    const d2 = nx.mul(nx).add(ny.mul(ny));
    return exp(d2.mul(-3.6))
      .mul(smoothstep(-1.05, -0.1, ny))
      .mul(float(1.0).sub(smoothstep(0.68, 1.32, d2)));
  }
);

/**
 * Safe view-space normal MRT node: uses full shading `normalView` on all meshes with
 * vertex normals and gracefully falls back to `(0, 0, 1)` on normal-less primitives
 * (lines, contrails, particles) so TSL never emits missing-attribute warnings.
 */
const safeNormalView = Fn((builder: NodeBuilder) => {
  if (!builder.geometry || !builder.geometry.hasAttribute('normal')) {
    return vec3(0.0, 0.0, 1.0);
  }
  return normalView;
})();

function getBloomTextureNode(bloomNode: BloomNode): TextureNode {
  const runtimeNode = bloomNode as unknown as {
    getTextureNode?: () => TextureNode;
    getTexture?: () => TextureNode;
  };
  if (typeof runtimeNode.getTextureNode === 'function') {
    return runtimeNode.getTextureNode();
  }
  return runtimeNode.getTexture!();
}

/**
 * Builds a single-pass TSL `RenderPipeline` compatible with both WebGPU (WGSL) and
 * WebGL 2 Fallback (GLSL 3.00):
 *  - Single scene pass with optional normal MRT for half-resolution GTAO contact shadows
 *  - Controlled high-threshold soft-knee HDR Bloom (sun never blows out into a yellow smear)
 *  - Contrast-Adaptive Sharpening (5-tap cross CAS, HDR-safe)
 *  - Speed-gated peripheral radial motion blur (zero stretch at low speed, crisp center reticle)
 *  - AgX tone mapping & output color transform via `renderOutput`
 *  - Military WHOT FLIR thermal imaging with symmetric 4-tap cross-gradient edge enhancement
 *  - Afterburner convective heat-haze shimmer
 *  - Physiological G-LOC (+G grey-out / tunnel vision and -G redout) — preserved in full
 *  - Optical vignette
 */
export function createTacticalRenderPipeline(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera
): TacticalRenderPipelineHandle {
  const uDistortion = uniform(0.0);
  const uVignette = uniform(0.12);
  const uFlir = uniform(0.0);
  const uGLoad = uniform(0.0);
  const uHeatHaze = uniform(0.0);
  const uHeatNozzle0 = uniform(new THREE.Vector2(0.5, 0.5));
  const uHeatNozzle1 = uniform(new THREE.Vector2(0.5, 0.5));
  const uHeatNozzleCount = uniform(0.0);
  const uHeatAxis = uniform(new THREE.Vector2(0.0, 1.0));
  const uHeatRadius = uniform(new THREE.Vector2(0.02, 0.055));
  const uTime = uniform(0.0);
  const uHighQuality = uniform(0.0);
  const uCasStrength = uniform(0.24);
  const uMotionBlur = uniform(0.0);
  const uAoStrength = uniform(0.68);

  const pipeline = new RenderPipeline(renderer);
  pipeline.outputColorTransform = false;

  let aoEnabled = true;
  let bloomEnabled = false;
  let bloomStrengthVal = 0.24;
  let bloomThresholdVal = 1.45;
  let bloomRadiusVal = 0.42;
  let aoSamplesVal = 10;

  let scenePass: ReturnType<typeof pass> | null = null;
  let aoPass: GTAONode | null = null;
  let bloomPass: BloomNode | null = null;

  const computeWarpedUv = Fn(([baseUv]: [Node<'vec2'>]) => {
    const centered = baseUv.mul(2.0).sub(1.0);
    const r2 = dot(centered, centered);
    const warped = centered.mul(float(1.0).add(uDistortion.mul(r2)));
    const outUv = warped
      .div(float(1.0).add(uDistortion.mul(1.15)))
      .mul(0.5)
      .add(0.5)
      .toVar();

    // 3D-projected narrow elliptical afterburner exhaust heat-haze shimmer
    If(uHeatHaze.greaterThan(0.01).and(uHeatNozzleCount.greaterThan(0.5)), () => {
      const aspect = screenSize.x.div(max(screenSize.y, float(1.0)));
      const axisN = normalize(uHeatAxis.add(vec2(0.0, 0.0001)));
      const maskTotal = evalNozzleMask(baseUv, uHeatNozzle0, axisN, uHeatRadius, aspect).toVar();
      If(uHeatNozzleCount.greaterThan(1.5), () => {
        maskTotal.addAssign(evalNozzleMask(baseUv, uHeatNozzle1, axisN, uHeatRadius, aspect));
      });
      const mask = clamp(maskTotal, float(0.0), float(1.0)).mul(uHeatHaze);
      const perp = vec2(axisN.y.negate(), axisN.x);
      const scaledUv = vec2(baseUv.x.mul(aspect), baseUv.y);
      const streamCoord = dot(scaledUv, axisN);
      const crossCoord = dot(scaledUv, perp);
      const w1 = sin(streamCoord.mul(360.0).sub(uTime.mul(48.0)).add(crossCoord.mul(95.0)));
      const w2 = cos(crossCoord.mul(290.0).sub(uTime.mul(37.0)).sub(streamCoord.mul(145.0)));
      const w3 = sin(streamCoord.mul(540.0).add(crossCoord.mul(165.0)).sub(uTime.mul(64.0)));
      const shimmerDir = perp
        .mul(w1.mul(0.62).add(w3.mul(0.38)))
        .add(axisN.mul(w2.mul(0.32).sub(w3.mul(0.18))));
      outUv.addAssign(vec2(shimmerDir.x.div(aspect), shimmerDir.y).mul(mask.mul(0.00165)));
    });

    return clamp(outUv, vec2(0.001, 0.001), vec2(0.999, 0.999));
  });

  const disposeActivePasses = () => {
    if (aoPass) {
      aoPass.dispose();
      aoPass = null;
    }
    if (bloomPass) {
      bloomPass.dispose();
      bloomPass = null;
    }
    if (scenePass) {
      scenePass.dispose();
      scenePass = null;
    }
  };

  const rebuildGraph = () => {
    disposeActivePasses();

    const nextScenePass = pass(scene, camera);
    if (aoEnabled) {
      nextScenePass.setMRT(
        mrt({
          output,
          normal: safeNormalView,
        })
      );
    }
    scenePass = nextScenePass;

    const scenePassColor = nextScenePass.getTextureNode('output');

    let aoTexNode: TextureNode | null = null;
    if (aoEnabled) {
      const scenePassNormal = nextScenePass.getTextureNode('normal');
      const scenePassDepth = nextScenePass.getTextureNode('depth');
      const nextAo = ao(scenePassDepth, scenePassNormal, camera);
      nextAo.resolutionScale = 0.5;
      nextAo.radius.value = 1.65;
      nextAo.thickness.value = 1.35;
      nextAo.scale.value = 1.15;
      nextAo.samples.value = aoSamplesVal;
      aoPass = nextAo;
      aoTexNode = nextAo.getTextureNode();
    }

    let bloomTexNode: TextureNode | null = null;
    if (bloomEnabled) {
      const nextBloom = bloom(
        scenePassColor,
        bloomStrengthVal,
        bloomRadiusVal,
        bloomThresholdVal
      );
      nextBloom.smoothWidth.value = 0.35;
      bloomPass = nextBloom;
      bloomTexNode = getBloomTextureNode(nextBloom);
    }

    // Stage 1: Linear HDR composite (warped scene + CAS + high-speed radial blur + half-res GTAO + controlled bloom)
    const hdrComposite = Fn(() => {
      const baseUv = uv();
      const centered = baseUv.mul(2.0).sub(1.0);
      const dist = length(centered);
      const sampleUv = computeWarpedUv(baseUv);
      const texel = vec2(1.0, 1.0).div(max(screenSize, vec2(1.0, 1.0)));

      const colorRgba = scenePassColor.sample(sampleUv).toVar();
      const rgb = colorRgba.rgb.toVar();

      // 5-tap cross Contrast-Adaptive Sharpening (HDR-safe, bypassed when off or in FLIR)
      If(uCasStrength.greaterThan(0.01).and(uFlir.lessThan(0.5)), () => {
        const uvN = clamp(sampleUv.add(vec2(0.0, texel.y.negate())), vec2(0.001, 0.001), vec2(0.999, 0.999));
        const uvS = clamp(sampleUv.add(vec2(0.0, texel.y)), vec2(0.001, 0.001), vec2(0.999, 0.999));
        const uvW = clamp(sampleUv.add(vec2(texel.x.negate(), 0.0)), vec2(0.001, 0.001), vec2(0.999, 0.999));
        const uvE = clamp(sampleUv.add(vec2(texel.x, 0.0)), vec2(0.001, 0.001), vec2(0.999, 0.999));

        const tapN = scenePassColor.sample(uvN).rgb;
        const tapS = scenePassColor.sample(uvS).rgb;
        const tapW = scenePassColor.sample(uvW).rgb;
        const tapE = scenePassColor.sample(uvE).rgb;
        const tapC = rgb;

        const lC = dot(tapC, LUMA_WEIGHTS);
        const lN = dot(tapN, LUMA_WEIGHTS);
        const lS = dot(tapS, LUMA_WEIGHTS);
        const lW = dot(tapW, LUMA_WEIGHTS);
        const lE = dot(tapE, LUMA_WEIGHTS);

        const mnL = min(min(min(lW, lC), min(lE, lN)), lS);
        const mxL = max(max(max(lW, lC), max(lE, lN)), lS);

        const mnT = mnL.div(float(1.0).add(max(mnL, float(0.0))));
        const mxT = mxL.div(float(1.0).add(max(mxL, float(0.0))));
        const amp = sqrt(clamp(min(mnT, float(1.0).sub(mxT)).div(max(mxT, float(0.0001))), float(0.0), float(1.0)));
        const w = amp.mul(-0.195).mul(clamp(uCasStrength, float(0.0), float(1.0)));

        const sharpened = tapC
          .add(tapN.add(tapS).add(tapW).add(tapE).mul(w))
          .div(float(1.0).add(w.mul(4.0)));
        const mnRGB = min(min(min(tapW, tapC), min(tapE, tapN)), tapS);
        const mxRGB = max(max(max(tapW, tapC), max(tapE, tapN)), tapS);
        rgb.assign(max(clamp(sharpened, mnRGB.mul(0.9), mxRGB.mul(1.1)), vec3(0.0, 0.0, 0.0)));
      });

      // High-speed peripheral radial motion blur (edge-weighted; center HUD & aircraft stay crisp)
      If(uMotionBlur.greaterThan(0.01).and(uFlir.lessThan(0.5)), () => {
        const edgeWeight = smoothstep(0.32, 1.0, dist);
        If(edgeWeight.greaterThan(0.001), () => {
          const mbStrength = clamp(uMotionBlur, float(0.0), float(1.0));
          const radialStep = centered.mul(mbStrength.mul(edgeWeight).mul(0.011));
          const mb1 = scenePassColor.sample(
            clamp(sampleUv.sub(radialStep.mul(0.35)), vec2(0.001, 0.001), vec2(0.999, 0.999))
          ).rgb;
          const mb2 = scenePassColor.sample(
            clamp(sampleUv.sub(radialStep.mul(0.72)), vec2(0.001, 0.001), vec2(0.999, 0.999))
          ).rgb;
          const mb3 = scenePassColor.sample(
            clamp(sampleUv.sub(radialStep.mul(1.1)), vec2(0.001, 0.001), vec2(0.999, 0.999))
          ).rgb;
          const radialAccum = rgb
            .mul(0.46)
            .add(mb1.mul(0.25))
            .add(mb2.mul(0.18))
            .add(mb3.mul(0.11));
          rgb.assign(mix(rgb, radialAccum, smoothstep(0.0, 0.35, edgeWeight)));
        });
      });

      // Half-resolution GTAO contact shadow modulation with 5-tap edge-preserving cross filter
      if (aoTexNode) {
        const aoStep = texel.mul(2.0);
        const aoC = aoTexNode.sample(sampleUv).r;
        const aoN = aoTexNode.sample(clamp(sampleUv.add(vec2(0.0, aoStep.y.negate())), vec2(0.001, 0.001), vec2(0.999, 0.999))).r;
        const aoS = aoTexNode.sample(clamp(sampleUv.add(vec2(0.0, aoStep.y)), vec2(0.001, 0.001), vec2(0.999, 0.999))).r;
        const aoW = aoTexNode.sample(clamp(sampleUv.add(vec2(aoStep.x.negate(), 0.0)), vec2(0.001, 0.001), vec2(0.999, 0.999))).r;
        const aoE = aoTexNode.sample(clamp(sampleUv.add(vec2(aoStep.x, 0.0)), vec2(0.001, 0.001), vec2(0.999, 0.999))).r;

        const wN = float(1.0).div(float(1.0).add(abs(aoN.sub(aoC)).mul(6.0)));
        const wS = float(1.0).div(float(1.0).add(abs(aoS.sub(aoC)).mul(6.0)));
        const wW = float(1.0).div(float(1.0).add(abs(aoW.sub(aoC)).mul(6.0)));
        const wE = float(1.0).div(float(1.0).add(abs(aoE.sub(aoC)).mul(6.0)));
        const wSum = float(1.5).add(wN).add(wS).add(wW).add(wE);
        const aoSmooth = clamp(
          aoC.mul(1.5).add(aoN.mul(wN)).add(aoS.mul(wS)).add(aoW.mul(wW)).add(aoE.mul(wE)).div(wSum),
          float(0.0),
          float(1.0)
        );

        // Protect bright emissive lights, explosions, and sky sun core from AO darkening
        const hdrLuma = dot(rgb, LUMA_WEIGHTS);
        const emissiveProtect = smoothstep(1.0, 2.4, hdrLuma);
        const aoMod = mix(float(1.0), aoSmooth, uAoStrength.mul(float(1.0).sub(emissiveProtect)));
        const aoApplied = mix(aoMod, float(1.0), step(0.5, uFlir));
        rgb.mulAssign(aoApplied);
      }

      // Controlled high-threshold soft-knee HDR Bloom (suppressed in FLIR)
      if (bloomTexNode) {
        const bloomSample = bloomTexNode.sample(sampleUv).rgb;
        const bloomWeight = float(1.0).sub(step(0.5, uFlir));
        rgb.addAssign(bloomSample.mul(bloomWeight));
      }

      return vec4(max(rgb, vec3(0.0, 0.0, 0.0)), float(1.0));
    })();

    // Stage 2: AgX tone mapping + exposure + output color space transform
    const tonemapped = renderOutput(hdrComposite);

    // Stage 3: Display-space tactical overlays (WHOT FLIR, G-LOC blackout/redout, optical vignette)
    const finalComposite = Fn(() => {
      const baseUv = uv();
      const centered = baseUv.mul(2.0).sub(1.0);
      const dist = length(centered);
      const sampleUv = computeWarpedUv(baseUv);
      const texel = vec2(1.0, 1.0).div(max(screenSize, vec2(1.0, 1.0)));

      const outRgb = tonemapped.rgb.toVar();

      // Upgraded military WHOT FLIR thermal imaging (reads linear HDR scene luminance directly)
      If(uFlir.greaterThan(0.5), () => {
        const rawRgb = scenePassColor.sample(sampleUv).rgb;
        const lumRaw = dot(rawRgb, LUMA_WEIGHTS);
        const lum = lumRaw.div(float(1.0).add(max(lumRaw, float(0.0)).mul(0.38)));

        const stepUv = texel.mul(mix(float(1.0), float(1.35), uHighQuality));
        const rawR = scenePassColor.sample(clamp(sampleUv.add(vec2(stepUv.x, 0.0)), vec2(0.001, 0.001), vec2(0.999, 0.999))).rgb;
        const rawL = scenePassColor.sample(clamp(sampleUv.sub(vec2(stepUv.x, 0.0)), vec2(0.001, 0.001), vec2(0.999, 0.999))).rgb;
        const rawU = scenePassColor.sample(clamp(sampleUv.add(vec2(0.0, stepUv.y)), vec2(0.001, 0.001), vec2(0.999, 0.999))).rgb;
        const rawD = scenePassColor.sample(clamp(sampleUv.sub(vec2(0.0, stepUv.y)), vec2(0.001, 0.001), vec2(0.999, 0.999))).rgb;

        const lumR0 = dot(rawR, LUMA_WEIGHTS);
        const lumL0 = dot(rawL, LUMA_WEIGHTS);
        const lumU0 = dot(rawU, LUMA_WEIGHTS);
        const lumD0 = dot(rawD, LUMA_WEIGHTS);

        const lumR = lumR0.div(float(1.0).add(max(lumR0, float(0.0)).mul(0.38)));
        const lumL = lumL0.div(float(1.0).add(max(lumL0, float(0.0)).mul(0.38)));
        const lumU = lumU0.div(float(1.0).add(max(lumU0, float(0.0)).mul(0.38)));
        const lumD = lumD0.div(float(1.0).add(max(lumD0, float(0.0)).mul(0.38)));

        const edge = lum.sub(lumR.add(lumL).add(lumU).add(lumD).mul(0.25)).mul(2.65);

        const hot0 = smoothstep(0.04, 0.84, lum.add(edge.mul(0.72)));
        const hot1 = pow(max(hot0, float(0.0001)), float(0.84));
        const hot = clamp(hot1.add(smoothstep(0.68, 1.05, lumRaw).mul(0.22)), float(0.0), float(1.0));

        const scan = float(0.962).add(sin(baseUv.y.mul(880.0).add(uTime.mul(3.8))).mul(0.038));
        const grainSeed = floor(baseUv.mul(460.0)).add(fract(uTime.mul(17.3)));
        const grain = tacHash12(grainSeed).sub(0.5).mul(0.038);
        const thermal = clamp(hot.add(grain).mul(scan), float(0.0), float(1.0));

        const coldFloor = vec3(0.035, 0.055, 0.062);
        const hotPhosphor = vec3(0.94, 0.99, 0.96);
        outRgb.assign(mix(coldFloor, hotPhosphor, thermal));
      });

      // Physiological G-LOC tunnel vision / grey-out (+G) and redout (-G) — preserved in full
      const absG = abs(uGLoad);
      If(absG.greaterThan(0.01), () => {
        const pulse = float(0.955).add(
          sin(uTime.mul(5.4).add(sin(uTime.mul(2.7)).mul(0.4))).mul(0.045)
        );
        If(uGLoad.greaterThan(0.0), () => {
          const strain = clamp(uGLoad, float(0.0), float(1.0));
          const luma = dot(outRgb, LUMA_WEIGHTS);
          const desatMask = smoothstep(0.16, 1.1, dist).mul(strain).mul(0.9);
          outRgb.assign(mix(outRgb, vec3(luma.mul(0.9), luma.mul(0.9), luma.mul(0.9)), desatMask));

          const inner = mix(float(1.18), float(0.32), strain).mul(pulse);
          const outer = inner.add(mix(float(0.54), float(0.4), strain));
          const tunnel = float(1.0).sub(smoothstep(inner, outer, dist));
          outRgb.mulAssign(mix(float(1.0).sub(strain.mul(0.93)), float(1.0), tunnel));
        }).Else(() => {
          const redStrain = clamp(uGLoad.negate(), float(0.0), float(1.0));
          const redMask = smoothstep(0.2, 1.22, dist).mul(redStrain).mul(0.76).mul(pulse);
          const coreFlush = redStrain.mul(0.14).mul(pulse);
          outRgb.assign(
            mix(
              outRgb,
              vec3(0.62, 0.055, 0.042),
              clamp(redMask.add(coreFlush), float(0.0), float(0.86))
            )
          );
        });
      });

      // Optical vignette
      const vig = float(1.0).sub(smoothstep(0.42, 1.38, dist));
      outRgb.mulAssign(mix(float(1.0).sub(uVignette), float(1.0), vig));

      // Triangular-PDF Interleaved Gradient Noise RGB dithering (eliminates 8-bit sky/fog/night banding)
      const px = floor(baseUv.mul(screenSize));
      const triR = tacIgn(px).sub(tacIgn(px.add(vec2(1.7, 3.1))));
      const triG = tacIgn(px.add(vec2(5.3, 1.9))).sub(tacIgn(px.add(vec2(7.1, 4.7))));
      const triB = tacIgn(px.add(vec2(2.9, 6.7))).sub(tacIgn(px.add(vec2(4.3, 9.1))));
      outRgb.addAssign(vec3(triR, triG, triB).mul(0.9 / 255.0));

      return vec4(clamp(outRgb, vec3(0.0, 0.0, 0.0), vec3(1.0, 1.0, 1.0)), float(1.0));
    })();

    pipeline.outputNode = finalComposite;
    pipeline.needsUpdate = true;
  };

  rebuildGraph();

  const update = (params: Partial<TacticalPostParams>) => {
    if (params.distortion !== undefined) uDistortion.value = params.distortion;
    if (params.vignette !== undefined) uVignette.value = params.vignette;
    if (params.flir !== undefined) uFlir.value = params.flir;
    if (params.gLoad !== undefined) uGLoad.value = params.gLoad;
    if (params.heatHaze !== undefined) uHeatHaze.value = params.heatHaze;
    if (params.heatNozzle0 !== undefined) {
      uHeatNozzle0.value.set(params.heatNozzle0[0], params.heatNozzle0[1]);
    }
    if (params.heatNozzle1 !== undefined) {
      uHeatNozzle1.value.set(params.heatNozzle1[0], params.heatNozzle1[1]);
    }
    if (params.heatNozzleCount !== undefined) {
      uHeatNozzleCount.value = params.heatNozzleCount;
    }
    if (params.heatAxis !== undefined) {
      uHeatAxis.value.set(params.heatAxis[0], params.heatAxis[1]);
    }
    if (params.heatRadius !== undefined) {
      uHeatRadius.value.set(params.heatRadius[0], params.heatRadius[1]);
    }
    if (params.time !== undefined) uTime.value = params.time;
    if (params.highQuality !== undefined) uHighQuality.value = params.highQuality;
    if (params.casStrength !== undefined) uCasStrength.value = params.casStrength;
    if (params.motionBlur !== undefined) uMotionBlur.value = params.motionBlur;
    if (params.aoStrength !== undefined) uAoStrength.value = params.aoStrength;

    let needsRebuild = false;

    if (params.aoEnabled !== undefined && params.aoEnabled !== aoEnabled) {
      aoEnabled = params.aoEnabled;
      needsRebuild = true;
    }
    if (params.bloomEnabled !== undefined && params.bloomEnabled !== bloomEnabled) {
      bloomEnabled = params.bloomEnabled;
      needsRebuild = true;
    }
    if (params.bloomStrength !== undefined) {
      bloomStrengthVal = params.bloomStrength;
      if (bloomPass) bloomPass.strength.value = bloomStrengthVal;
    }
    if (params.bloomThreshold !== undefined) {
      bloomThresholdVal = params.bloomThreshold;
      if (bloomPass) bloomPass.threshold.value = bloomThresholdVal;
    }
    if (params.bloomRadius !== undefined) {
      bloomRadiusVal = params.bloomRadius;
      if (bloomPass) bloomPass.radius.value = bloomRadiusVal;
    }
    if (params.aoSamples !== undefined) {
      aoSamplesVal = params.aoSamples;
      if (aoPass) aoPass.samples.value = aoSamplesVal;
    }

    if (needsRebuild) {
      rebuildGraph();
    }
  };

  const render = () => {
    pipeline.render();
  };

  const dispose = () => {
    disposeActivePasses();
    pipeline.dispose();
  };

  return {
    pipeline,
    update,
    render,
    dispose,
  };
}

// ============================================================================
// TSL Ocean Surface Material (MeshStandardNodeMaterial — WebGPU + WebGL 2)
// ============================================================================

export interface OceanMaterialOptions {
  sunDir?: THREE.Vector3 | { value: THREE.Vector3 };
  sheenColor?: THREE.ColorRepresentation | { value: THREE.Color };
  sunColor?: THREE.ColorRepresentation | { value: THREE.Color };
  sunSpecStrength?: number | { value: number };
  horizonColor?: THREE.ColorRepresentation | { value: THREE.Color };
  zenithColor?: THREE.ColorRepresentation | { value: THREE.Color };
  fresnelStrength?: number | { value: number };
}

export interface OceanUniformSet {
  uTime: UniformNode<'float'>;
  uSheen: UniformNode<'color'>;
  uSunDir: UniformNode<'vec3'>;
  uSunColor: UniformNode<'color'>;
  uSunSpecStrength: UniformNode<'float'>;
  uHorizonColor: UniformNode<'color'>;
  uZenithColor: UniformNode<'color'>;
  uFresnelStrength: UniformNode<'float'>;
}

export interface OceanMaterialHandle {
  material: MeshStandardNodeMaterial;
  uniforms: OceanUniformSet;
  setBaseColor: (colorHex: THREE.ColorRepresentation) => void;
  update: (next: OceanMaterialOptions) => void;
}

function isUniformRef<T>(v: unknown): v is { value: T } {
  return typeof v === 'object' && v !== null && 'value' in v;
}

function resolveColor(
  input: THREE.ColorRepresentation | { value: THREE.Color } | undefined,
  fallbackHex: THREE.ColorRepresentation
): THREE.Color {
  if (isUniformRef<THREE.Color>(input)) return input.value.clone();
  return new THREE.Color(input !== undefined ? input : fallbackHex);
}

function resolveVec3(
  input: THREE.Vector3 | { value: THREE.Vector3 } | undefined,
  fallback: THREE.Vector3
): THREE.Vector3 {
  if (isUniformRef<THREE.Vector3>(input)) return input.value.clone().normalize();
  return (input ? input.clone() : fallback.clone()).normalize();
}

function resolveNumber(
  input: number | { value: number } | undefined,
  fallback: number
): number {
  if (isUniformRef<number>(input)) return input.value;
  return input !== undefined ? input : fallback;
}

export function createOceanUniformSet(
  sheenColorHex: THREE.ColorRepresentation = 0x9bd3f5,
  options?: OceanMaterialOptions
): OceanUniformSet {
  return {
    uTime: uniform(0.0),
    uSheen: uniform(resolveColor(options?.sheenColor, sheenColorHex)),
    uSunDir: uniform(resolveVec3(options?.sunDir, new THREE.Vector3(-0.35, 0.22, -0.9))),
    uSunColor: uniform(resolveColor(options?.sunColor, 0xffd7a8)),
    uSunSpecStrength: uniform(resolveNumber(options?.sunSpecStrength, 0.95)),
    uHorizonColor: uniform(resolveColor(options?.horizonColor, sheenColorHex)),
    uZenithColor: uniform(resolveColor(options?.zenithColor, 0x164a8a)),
    uFresnelStrength: uniform(resolveNumber(options?.fresnelStrength, 0.68)),
  };
}

export function updateOceanUniformSet(
  uniforms: OceanUniformSet,
  next: OceanMaterialOptions
): void {
  if (next.sunDir !== undefined) {
    const v = isUniformRef<THREE.Vector3>(next.sunDir) ? next.sunDir.value : next.sunDir;
    uniforms.uSunDir.value.copy(v).normalize();
  }
  if (next.sheenColor !== undefined) {
    const c = isUniformRef<THREE.Color>(next.sheenColor) ? next.sheenColor.value : next.sheenColor;
    uniforms.uSheen.value.set(c);
  }
  if (next.sunColor !== undefined) {
    const c = isUniformRef<THREE.Color>(next.sunColor) ? next.sunColor.value : next.sunColor;
    uniforms.uSunColor.value.set(c);
  }
  if (next.sunSpecStrength !== undefined) {
    uniforms.uSunSpecStrength.value = isUniformRef<number>(next.sunSpecStrength)
      ? next.sunSpecStrength.value
      : next.sunSpecStrength;
  }
  if (next.horizonColor !== undefined) {
    const c = isUniformRef<THREE.Color>(next.horizonColor) ? next.horizonColor.value : next.horizonColor;
    uniforms.uHorizonColor.value.set(c);
  }
  if (next.zenithColor !== undefined) {
    const c = isUniformRef<THREE.Color>(next.zenithColor) ? next.zenithColor.value : next.zenithColor;
    uniforms.uZenithColor.value.set(c);
  }
  if (next.fresnelStrength !== undefined) {
    uniforms.uFresnelStrength.value = isUniformRef<number>(next.fresnelStrength)
      ? next.fresnelStrength.value
      : next.fresnelStrength;
  }
}

const oceanValueNoise = Fn(([pIn]: [Node<'vec2'>]) => {
  const i = floor(pIn);
  const f0 = fract(pIn);
  const f = f0.mul(f0).mul(vec2(3.0, 3.0).sub(f0.mul(2.0)));
  const a = tacHash12(i);
  const b = tacHash12(i.add(vec2(1.0, 0.0)));
  const c = tacHash12(i.add(vec2(0.0, 1.0)));
  const d = tacHash12(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
});

/**
 * Returns vec3(noiseValue, dNoise/dx, dNoise/dy) analytically with zero extra finite-difference taps.
 */
const oceanNoiseGrad = Fn(([pIn]: [Node<'vec2'>]) => {
  const i = floor(pIn);
  const f0 = fract(pIn);
  const f = f0.mul(f0).mul(vec2(3.0, 3.0).sub(f0.mul(2.0)));
  const df = f0.mul(vec2(1.0, 1.0).sub(f0)).mul(6.0);
  const a = tacHash12(i);
  const b = tacHash12(i.add(vec2(1.0, 0.0)));
  const c = tacHash12(i.add(vec2(0.0, 1.0)));
  const d = tacHash12(i.add(vec2(1.0, 1.0)));
  const k1 = b.sub(a);
  const k2 = c.sub(a);
  const k3 = a.sub(b).sub(c).add(d);
  const val = a.add(k1.mul(f.x)).add(k2.mul(f.y)).add(k3.mul(f.x).mul(f.y));
  const gx = df.x.mul(k1.add(k3.mul(f.y)));
  const gy = df.y.mul(k2.add(k3.mul(f.x)));
  return vec3(val, gx, gy);
});

/**
 * Builds a pure TSL `MeshStandardNodeMaterial` for realistic ocean water (WebGPU & WebGL 2):
 *  - 6-layer non-collinear domain-warped exponential-sine waves (18°, 73°, 141°, 228°, 293°, 341°)
 *  - Cross-rotated 2-octave FBM wind ripple normal synthesis with distance-based LOD smoothing
 *  - Crest whitecap foam + optional SDF shoreline/hull foam mask
 *  - Schlick Fresnel reflection of sky zenith/mid/horizon gradient via reflection vector
 *  - Dual-lobe GGX micro-glint + broad solar/lunar sparkle path
 */
export function createOceanNodeMaterial(params: {
  baseColor: THREE.ColorRepresentation;
  roughness?: number;
  metalness?: number;
  envMapIntensity?: number;
  sharedUniforms?: OceanUniformSet;
  sheenColor?: THREE.ColorRepresentation;
  options?: OceanMaterialOptions;
  shoreFoamMaskNode?: Node<'float'>;
}): OceanMaterialHandle {
  const uniforms =
    params.sharedUniforms ??
    createOceanUniformSet(params.sheenColor ?? 0x9bd3f5, params.options);

  const uBaseColor = uniform(new THREE.Color(params.baseColor));
  const baseRoughness = params.roughness ?? 0.14;
  const shoreFoamMaskNode = params.shoreFoamMaskNode ?? null;

  const material = new MeshStandardNodeMaterial({
    color: params.baseColor,
    roughness: baseRoughness,
    metalness: params.metalness ?? 0.18,
    envMapIntensity: params.envMapIntensity ?? 1.45,
  });

  // Shared domain-warped multi-directional wave evaluation (fragment stage)
  const computeWaveState = () => {
    const owPos = positionWorld.xz;
    const viewVecW = cameraPosition.sub(positionWorld);
    const camDist = length(viewVecW);
    const viewDirW = viewVecW.div(max(camDist, float(0.001)));

    // Distance LOD fades to eliminate horizon aliasing & moiré
    const microFade = float(1.0).sub(smoothstep(45.0, 420.0, camDist));
    const detailFade = float(1.0).sub(smoothstep(140.0, 1150.0, camDist));
    const midFade = float(1.0).sub(smoothstep(450.0, 2600.0, camDist));
    const macroFade = float(1.0).sub(smoothstep(1400.0, 5200.0, camDist).mul(0.72));

    const t = uniforms.uTime;

    // 2-octave domain warp breaks any infinitely repeating crest lines
    const warpA = oceanValueNoise(owPos.mul(0.0075).add(vec2(t.mul(0.03), t.mul(-0.021))));
    const warpB = oceanValueNoise(
      owPos.mul(0.016).add(vec2(13.7, -7.4)).sub(vec2(t.mul(0.042), t.mul(0.028)))
    );
    const warp = warpA.sub(0.5).mul(2.1).add(warpB.sub(0.5).mul(0.85));

    // 6 prime/non-collinear wave directions: 18°, 73°, 141°, 228°, 293°, 341°
    const p1 = owPos.x.mul(0.9511).add(owPos.y.mul(0.309)).mul(0.058).add(t.mul(0.78)).add(warp.mul(0.65));
    const e1 = exp(sin(p1).sub(1.0));
    const d1 = e1.mul(cos(p1)).mul(0.095).mul(macroFade);

    const p2 = owPos.x.mul(0.2924).add(owPos.y.mul(0.9563)).mul(0.097).add(t.mul(0.96)).add(warp.mul(0.82)).add(1.37);
    const e2 = exp(sin(p2).sub(1.0));
    const d2 = e2.mul(cos(p2)).mul(0.082).mul(macroFade);

    const p3 = owPos.x.mul(-0.7771).add(owPos.y.mul(0.6293)).mul(0.195).add(t.mul(1.32)).add(warp.mul(1.05)).add(e1.mul(0.55)).add(2.71);
    const e3 = exp(sin(p3).sub(1.0));
    const d3 = e3.mul(cos(p3)).mul(0.088).mul(midFade);

    const p4 = owPos.x.mul(-0.6691).add(owPos.y.mul(-0.7431)).mul(0.345).add(t.mul(1.74)).sub(warp.mul(0.92)).add(e2.mul(0.45)).add(0.94);
    const e4 = exp(sin(p4).sub(1.0));
    const d4 = e4.mul(cos(p4)).mul(0.072).mul(midFade);

    const p5 = owPos.x.mul(0.3907).add(owPos.y.mul(-0.9205)).mul(0.78).add(t.mul(2.38)).add(warpB.mul(1.6)).add(e3.mul(0.35)).add(4.12);
    const e5 = exp(sin(p5).sub(1.0));
    const d5 = e5.mul(cos(p5)).mul(0.058).mul(detailFade);

    const p6 = owPos.x.mul(0.9455).add(owPos.y.mul(-0.3256)).mul(1.68).add(t.mul(3.15)).sub(warpB.mul(1.3)).add(e4.mul(0.28)).add(5.05);
    const e6 = exp(sin(p6).sub(1.0));
    const d6 = e6.mul(cos(p6)).mul(0.044).mul(microFade);

    // Cross-rotated 2-octave FBM wind ripple normal gradients (37° and 127°)
    const r37 = vec2(
      owPos.x.mul(0.7986).sub(owPos.y.mul(0.6018)),
      owPos.x.mul(0.6018).add(owPos.y.mul(0.7986))
    );
    const r127 = vec2(
      owPos.x.mul(-0.6018).sub(owPos.y.mul(0.7986)),
      owPos.x.mul(0.7986).sub(owPos.y.mul(0.6018))
    );
    const nMid = oceanNoiseGrad(r37.mul(0.13).add(vec2(t.mul(0.22), t.mul(-0.14))));
    const nFine = oceanNoiseGrad(r127.mul(0.36).add(vec2(t.mul(-0.34), t.mul(0.27))));

    const nMidGx = nMid.y.mul(0.7986).add(nMid.z.mul(0.6018)).mul(0.095).mul(detailFade);
    const nMidGz = nMid.y.mul(-0.6018).add(nMid.z.mul(0.7986)).mul(0.095).mul(detailFade);
    const nFineGx = nFine.y.mul(-0.6018).add(nFine.z.mul(0.7986)).mul(0.072).mul(microFade);
    const nFineGz = nFine.y.mul(-0.7986).add(nFine.z.mul(-0.6018)).mul(0.072).mul(microFade);

    const slopeX = d1.mul(0.9511)
      .add(d2.mul(0.2924))
      .add(d3.mul(-0.7771))
      .add(d4.mul(-0.6691))
      .add(d5.mul(0.3907))
      .add(d6.mul(0.9455))
      .add(nMidGx)
      .add(nFineGx);

    const slopeZ = d1.mul(0.309)
      .add(d2.mul(0.9563))
      .add(d3.mul(0.6293))
      .add(d4.mul(-0.7431))
      .add(d5.mul(-0.9205))
      .add(d6.mul(-0.3256))
      .add(nMidGz)
      .add(nFineGz);

    const worldNormal = normalize(vec3(slopeX.negate(), float(1.0), slopeZ.negate()));

    const waveH = clamp(
      e1.mul(0.3)
        .add(e2.mul(0.25))
        .add(e3.mul(0.2).mul(midFade))
        .add(e4.mul(0.13).mul(midFade))
        .add(e5.mul(0.07).mul(detailFade))
        .add(nMid.x.mul(0.18).mul(detailFade))
        .add(nFine.x.mul(0.08).mul(microFade)),
      float(0.0),
      float(1.0)
    );

    // Broken open-water whitecap crest foam
    const laceNoise = oceanValueNoise(
      r127.mul(0.19).add(vec2(warpA.mul(2.4), t.mul(0.36)))
    );
    const fineLace = oceanValueNoise(
      r37.mul(0.55).sub(vec2(t.mul(0.45), warpB.mul(2.0)))
    );
    const crestMask = smoothstep(0.66, 0.94, waveH).mul(float(0.38).add(midFade.mul(0.62)));
    const crestFoam = crestMask.mul(smoothstep(0.28, 0.82, laceNoise.mul(0.65).add(fineLace.mul(0.35))));

    // Crisp shoreline / pier / warship hull foam contrast
    const foam = crestFoam.toVar();
    if (shoreFoamMaskNode) {
      const shoreBreakup = smoothstep(
        0.16,
        0.78,
        laceNoise.mul(0.55).add(fineLace.mul(0.45)).add(shoreFoamMaskNode.mul(0.38))
      );
      const shoreSurge = float(0.76).add(sin(t.mul(1.85).add(warpB.mul(5.2))).mul(0.24));
      const shoreFoam = shoreFoamMaskNode.mul(shoreBreakup).mul(shoreSurge);
      foam.assign(clamp(max(crestFoam, shoreFoam.mul(1.18)), float(0.0), float(1.0)));
    }

    return {
      camDist,
      viewDirW,
      worldNormal,
      waveH,
      foam,
      sparkleNoise: nFine.x,
      midNoise: nMid.x,
      detailFade,
    };
  };

  // Multi-directional animated normal ripple (transformed cleanly from world space into view space)
  material.normalNode = Fn(() => {
    const { worldNormal } = computeWaveState();
    return normalize(transformNormalByViewMatrix(worldNormal, cameraViewMatrix));
  })();

  // Albedo: deep ocean trough + luminous sunlit wave crest + high-contrast whitecap/shore foam
  material.colorNode = Fn(() => {
    const { waveH, foam } = computeWaveState();
    const deepTint = uBaseColor.mul(0.74);
    const crestTint = uBaseColor.mul(1.38).add(uniforms.uSheen.mul(0.11));
    const shaded = mix(deepTint, crestTint, smoothstep(0.26, 0.84, waveH));
    const foamCol = mix(uniforms.uSheen, vec3(0.95, 0.98, 1.0), float(0.68));
    return mix(shaded, foamCol, foam.mul(0.68));
  })();

  // Glossy liquid troughs transitioning to matte frothy foam + distance roughness softening
  material.roughnessNode = Fn(() => {
    const { camDist, foam, waveH } = computeWaveState();
    const distRgh = smoothstep(450.0, 3400.0, camDist).mul(0.14);
    const waveRgh = float(baseRoughness).add(smoothstep(0.2, 0.88, waveH).mul(0.05)).add(distRgh);
    return clamp(mix(waveRgh, float(0.74), foam.mul(0.8)), float(0.055), float(0.84));
  })();

  // Schlick Fresnel sky zenith/mid/horizon reflection + backlit SSS + dual-lobe GGX solar/lunar glints
  material.emissiveNode = Fn(() => {
    const { camDist, viewDirW, worldNormal, waveH, foam, sparkleNoise, midNoise, detailFade } =
      computeWaveState();

    const ndotv = clamp(dot(worldNormal, viewDirW), float(0.0), float(1.0));
    const om = float(1.0).sub(ndotv);
    const om2 = om.mul(om);
    const fresnel = float(0.02).add(om2.mul(om2).mul(om).mul(0.98));

    // Reflect view vector across wave normal for realistic sky gradient reflection
    const reflDir = reflect(viewDirW.negate(), worldNormal);
    const reflElev = clamp(reflDir.y, float(0.0), float(1.0));
    const upperSky = mix(uniforms.uSheen, uniforms.uZenithColor, smoothstep(0.18, 0.72, reflElev));
    const skyRefl = mix(uniforms.uHorizonColor, upperSky, smoothstep(0.0, 0.34, reflElev));
    const reflEnergy = skyRefl.mul(
      clamp(fresnel.mul(uniforms.uFresnelStrength).mul(0.86), float(0.0), float(0.84))
        .mul(float(1.0).sub(foam.mul(0.58)))
    );

    // Subtle sunlit subsurface scattering through thin wave crests
    const sunDir = normalize(uniforms.uSunDir);
    const sunAbove = smoothstep(-0.02, 0.08, sunDir.y);
    const backlit = pow(clamp(dot(viewDirW, sunDir.negate()), float(0.0), float(1.0)), float(3.2));
    const sss = uBaseColor.rgb
      .add(vec3(0.03, 0.16, 0.17))
      .mul(backlit)
      .mul(smoothstep(0.42, 0.9, waveH))
      .mul(sunAbove)
      .mul(0.28);

    // Dual-lobe GGX micro-glint + medium wave glint + broad solar/lunar ribbon
    const halfVec = normalize(sunDir.add(viewDirW));
    const ndoth = max(dot(worldNormal, halfVec), float(0.0));
    const ndotl = max(dot(worldNormal, sunDir), float(0.0));

    const aMicro = float(0.026);
    const a2Micro = aMicro.mul(aMicro);
    const dMicro = ndoth.mul(ndoth).mul(a2Micro.sub(1.0)).add(1.0);
    const ggxMicro = a2Micro.div(max(dMicro.mul(dMicro).mul(3.14159), float(0.0002)));

    const aMid = float(0.088);
    const a2Mid = aMid.mul(aMid);
    const dMid = ndoth.mul(ndoth).mul(a2Mid.sub(1.0)).add(1.0);
    const ggxMid = a2Mid.div(max(dMid.mul(dMid).mul(3.14159), float(0.0004)));

    const broadGlint = pow(max(ndoth, float(0.0001)), float(28.0)).mul(0.32);
    const sparkleMask = float(0.52).add(
      smoothstep(0.32, 0.92, sparkleNoise.mul(0.62).add(midNoise.mul(0.38))).mul(1.05).mul(float(0.35).add(detailFade.mul(0.65)))
    );
    const specEnergy = min(ggxMicro.mul(0.024), float(3.4))
      .mul(sparkleMask)
      .add(min(ggxMid.mul(0.045), float(1.4)))
      .add(broadGlint)
      .mul(float(0.22).add(fresnel.mul(0.78)))
      .mul(float(0.3).add(ndotl.mul(0.7)))
      .mul(float(1.0).sub(foam.mul(0.62)));
    const distSpecFade = float(1.0).sub(smoothstep(1800.0, 4800.0, camDist).mul(0.5));

    const sunGlitter = uniforms.uSunColor.mul(
      specEnergy.mul(uniforms.uSunSpecStrength).mul(sunAbove).mul(distSpecFade)
    );

    return reflEnergy.add(sss).add(sunGlitter);
  })();

  return {
    material,
    uniforms,
    setBaseColor: (colorHex: THREE.ColorRepresentation) => {
      uBaseColor.value.set(colorHex);
      material.color.set(colorHex);
    },
    update: (next: OceanMaterialOptions) => {
      updateOceanUniformSet(uniforms, next);
    },
  };
}

// ============================================================================
// TSL Height-Aware Atmospheric Fog Node (WebGPU + WebGL 2)
// ============================================================================

export interface AtmosphericFogOptions {
  color: THREE.Color;
  sunColor: THREE.Color;
  sunDir: THREE.Vector3;
  density: number;
  startDist: number;
  heightFalloff: number;
  heightWeight: number;
  mistHeight: number;
  mistStrength: number;
  maxOpacity: number;
  sunScatter: number;
}

export interface AtmosphericFogHandle {
  fogNode: Node<'vec4'>;
  update: (opts: Partial<AtmosphericFogOptions>) => void;
}

export function createAtmosphericFogNode(
  initial: AtmosphericFogOptions
): AtmosphericFogHandle {
  const uFogColor = uniform(initial.color.clone());
  const uSunColor = uniform(initial.sunColor.clone());
  const uSunDir = uniform(initial.sunDir.clone().normalize());
  const uDensity = uniform(initial.density);
  const uStartDist = uniform(initial.startDist);
  const uHeightFalloff = uniform(initial.heightFalloff);
  const uHeightWeight = uniform(initial.heightWeight);
  const uMistHeight = uniform(initial.mistHeight);
  const uMistStrength = uniform(initial.mistStrength);
  const uMaxOpacity = uniform(initial.maxOpacity);
  const uSunScatter = uniform(initial.sunScatter);

  const fogFactor = Fn(() => {
    const viewVec = positionWorld.sub(cameraPosition);
    const dist = length(viewVec);
    const rayDir = viewVec.div(max(dist, float(0.001)));
    const effDist = max(dist.sub(uStartDist), float(0.0));
    const rayAvgY = max(float(0.0), mix(cameraPosition.y, positionWorld.y, float(0.62)));
    const altAtten = mix(float(1.0), exp(rayAvgY.negate().mul(uHeightFalloff)), uHeightWeight);
    const lowMist = exp(max(positionWorld.y, float(0.0)).negate().div(max(uMistHeight, float(1.0)))).mul(uMistStrength);
    const downClarity = mix(float(0.55), float(1.0), smoothstep(-0.7, -0.04, rayDir.y));
    const opticalDepth = effDist.mul(uDensity).mul(altAtten.add(lowMist)).mul(downClarity);
    const densityCurve = float(1.0).sub(exp(opticalDepth.mul(opticalDepth).negate().sub(opticalDepth.mul(0.12))));
    return min(clamp(densityCurve, float(0.0), float(1.0)), uMaxOpacity);
  })();

  const fogColorNode = Fn(() => {
    const viewVec = positionWorld.sub(cameraPosition);
    const dist = length(viewVec);
    const rayDir = viewVec.div(max(dist, float(0.001)));
    const sunAmt = pow(max(dot(rayDir, normalize(uSunDir)), float(0.0)), float(4.5))
      .mul(uSunScatter)
      .mul(smoothstep(-0.15, 0.15, rayDir.y));
    return mix(uFogColor, uSunColor, clamp(sunAmt, float(0.0), float(0.55)));
  })();

  const fogNode = fog(fogColorNode, fogFactor);

  return {
    fogNode,
    update: (opts: Partial<AtmosphericFogOptions>) => {
      if (opts.color !== undefined) uFogColor.value.copy(opts.color);
      if (opts.sunColor !== undefined) uSunColor.value.copy(opts.sunColor);
      if (opts.sunDir !== undefined) uSunDir.value.copy(opts.sunDir).normalize();
      if (opts.density !== undefined) uDensity.value = opts.density;
      if (opts.startDist !== undefined) uStartDist.value = opts.startDist;
      if (opts.heightFalloff !== undefined) uHeightFalloff.value = opts.heightFalloff;
      if (opts.heightWeight !== undefined) uHeightWeight.value = opts.heightWeight;
      if (opts.mistHeight !== undefined) uMistHeight.value = opts.mistHeight;
      if (opts.mistStrength !== undefined) uMistStrength.value = opts.mistStrength;
      if (opts.maxOpacity !== undefined) uMaxOpacity.value = opts.maxOpacity;
      if (opts.sunScatter !== undefined) uSunScatter.value = opts.sunScatter;
    },
  };
}

// ============================================================================
// Shared Cached PBR Texture Set Loader (WebGPU + WebGL 2)
// ============================================================================

export type PbrTextureSetId = 'concrete' | 'asphalt' | 'desert' | 'container' | 'industrial_metal';

export interface PbrTextureSet {
  id: PbrTextureSetId;
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
  uAlbedoReady: UniformNode<'float'>;
  uNormalReady: UniformNode<'float'>;
  uRoughnessReady: UniformNode<'float'>;
}

const pbrTextureCache = new Map<PbrTextureSetId, PbrTextureSet>();
let sharedPbrLoader: THREE.TextureLoader | null = null;

function configurePbrTexture(tex: THREE.Texture, isColor: boolean): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  // Never set needsUpdate=true while tex.image is null/undefined (Three.js r188 WebGPURenderer
  // crashes on `image.complete` when texture.version > 0 and image === null).
  if (tex.image != null) {
    tex.needsUpdate = true;
  }
  return tex;
}

/**
 * Lazily loads and caches a seamless 1024x1024 PBR texture set from `public/textures/pbr/`.
 * Do NOT pass these shared textures to per-map disposers so map switches reuse GPU allocations.
 */
export function getPbrTextureSet(id: PbrTextureSetId): PbrTextureSet {
  const cached = pbrTextureCache.get(id);
  if (cached) return cached;

  if (!sharedPbrLoader) {
    sharedPbrLoader = new THREE.TextureLoader();
  }

  const base = `${import.meta.env.BASE_URL}textures/pbr/${id}`;
  const uAlbedoReady = uniform(0.0);
  const uNormalReady = uniform(0.0);
  const uRoughnessReady = uniform(0.0);

  const albedo = configurePbrTexture(
    sharedPbrLoader.load(`${base}_albedo.webp`, () => {
      uAlbedoReady.value = 1.0;
    }),
    true
  );
  const normal = configurePbrTexture(
    sharedPbrLoader.load(`${base}_normal.webp`, () => {
      uNormalReady.value = 1.0;
    }),
    false
  );
  const roughness = configurePbrTexture(
    sharedPbrLoader.load(`${base}_roughness.webp`, () => {
      uRoughnessReady.value = 1.0;
    }),
    false
  );

  const set: PbrTextureSet = {
    id,
    albedo,
    normal,
    roughness,
    uAlbedoReady,
    uNormalReady,
    uRoughnessReady,
  };
  pbrTextureCache.set(id, set);
  return set;
}

/**
 * Updates anisotropy on every cached shared PBR texture (clamped to 1..8).
 */
export function applyPbrCacheAnisotropy(maxAniso: number): void {
  const target = Math.max(1, Math.min(8, Math.floor(maxAniso)));
  for (const set of pbrTextureCache.values()) {
    for (const tex of [set.albedo, set.normal, set.roughness]) {
      if (tex.anisotropy !== target) {
        tex.anisotropy = target;
        if (tex.image != null) {
          tex.needsUpdate = true;
        }
      }
    }
  }
}

// ============================================================================
// TSL Multi-Scale Procedural Ground & Concrete Material (WebGPU + WebGL 2)
// ============================================================================

export type GroundArchetype =
  | 'desert'
  | 'arid_valley'
  | 'alpine_rock'
  | 'port_concrete'
  | 'runway_asphalt';

export interface MultiScaleGroundOptions {
  archetype: GroundArchetype;
  baseColor?: THREE.ColorRepresentation;
  map?: THREE.Texture;
  baseRepeat?: number;
  roughness?: number;
  metalness?: number;
  vertexColors?: boolean;
  preserveMapUv?: boolean;
  pbrSet?: PbrTextureSetId;
  pbrTileSizeM?: number;
  pbrNormalScale?: number;
  pbrAlbedoBlend?: number;
  polygonOffset?: boolean;
  polygonOffsetFactor?: number;
  polygonOffsetUnits?: number;
}

function defaultPbrSetForArchetype(archetype: GroundArchetype): PbrTextureSetId {
  switch (archetype) {
    case 'port_concrete':
      return 'concrete';
    case 'runway_asphalt':
      return 'asphalt';
    case 'desert':
    case 'arid_valley':
    case 'alpine_rock':
    default:
      return 'desert';
  }
}

export function createMultiScaleGroundMaterial(
  options: MultiScaleGroundOptions
): MeshStandardNodeMaterial {
  const { archetype, map, preserveMapUv = false, vertexColors = false } = options;
  const pbrSetId = options.pbrSet ?? defaultPbrSetForArchetype(archetype);
  const pbr = getPbrTextureSet(pbrSetId);

  const pbrTileSize =
    options.pbrTileSizeM ??
    (archetype === 'port_concrete'
      ? 14.0
      : archetype === 'runway_asphalt'
        ? 12.0
        : archetype === 'alpine_rock'
          ? 20.0
          : 18.0);
  const pbrNormalGain =
    options.pbrNormalScale ??
    (archetype === 'port_concrete'
      ? 0.85
      : archetype === 'runway_asphalt'
        ? 0.72
        : archetype === 'alpine_rock'
          ? 1.05
          : 0.92);
  const pbrAlbedoBlend =
    options.pbrAlbedoBlend ??
    (archetype === 'alpine_rock'
      ? 0.38
      : archetype === 'arid_valley'
        ? 0.62
        : 0.85);

  const defaultColor =
    options.baseColor !== undefined
      ? options.baseColor
      : map
        ? 0xffffff
        : archetype === 'desert'
          ? 0xd6ba8a
          : archetype === 'arid_valley'
            ? 0x9c8b70
            : archetype === 'alpine_rock'
              ? 0xbdb9b2
              : archetype === 'runway_asphalt'
                ? 0xffffff
                : 0x8b9096;
  const baseRgh =
    options.roughness ??
    (archetype === 'desert' || archetype === 'arid_valley' || archetype === 'alpine_rock'
      ? 0.95
      : archetype === 'runway_asphalt'
        ? 0.84
        : 0.86);

  const uBaseColor = uniform(new THREE.Color(defaultColor));
  const uvScaleBase =
    options.baseRepeat !== undefined
      ? 1.0 / Math.max(options.baseRepeat, 0.5)
      : archetype === 'port_concrete'
        ? 1.0 / 28.0
        : archetype === 'desert'
          ? 1.0 / 32.0
          : 1.0 / 42.0;
  const pbrScale = 1.0 / Math.max(pbrTileSize, 1.0);
  const isRectilinear = archetype === 'port_concrete' || archetype === 'runway_asphalt';

  const material = new MeshStandardNodeMaterial({
    color: defaultColor,
    roughness: baseRgh,
    metalness:
      options.metalness ??
      (archetype === 'port_concrete' ? 0.06 : archetype === 'runway_asphalt' ? 0.08 : 0.02),
    vertexColors,
    polygonOffset: options.polygonOffset ?? false,
    polygonOffsetFactor: options.polygonOffsetFactor ?? 0,
    polygonOffsetUnits: options.polygonOffsetUnits ?? 0,
  });

  const evalDetail = () => {
    const wp = positionWorld.xz;
    const camDist = length(cameraPosition.sub(positionWorld));
    const nearFade = float(1.0).sub(smoothstep(22.0, 240.0, camDist));
    const midFade = float(1.0).sub(smoothstep(140.0, 1100.0, camDist));
    const pbrNormFade = float(1.0).sub(smoothstep(220.0, 1400.0, camDist).mul(0.82));

    // Macro domain-warped variation (breaks tiling across hundreds of meters)
    const m1 = oceanNoiseGrad(wp.mul(0.0085).add(vec2(3.1, -5.7)));
    const m2 = oceanNoiseGrad(wp.mul(0.028).add(vec2(m1.x.mul(1.8), -9.2)));
    const macro = m1.x.mul(0.62).add(m2.x.mul(0.38));

    // Fine world-space gravel/sand/asphalt grain (sharp at 10m-150m altitude)
    const fMid = oceanNoiseGrad(wp.mul(0.42).add(vec2(17.3, 4.9)));
    const fNear = oceanNoiseGrad(wp.mul(1.75).add(vec2(-8.1, 21.6)));
    const fUltra = oceanNoiseGrad(wp.mul(2.65).add(vec2(29.4, -14.2)));

    // Dual-scale PBR UV coordinates (rectilinear for concrete/runway, 37°-rotated for terrain)
    const pbrUv0 = wp.mul(pbrScale);
    const pbrUv1 = isRectilinear
      ? archetype === 'port_concrete'
        ? wp.mul(pbrScale / 3.1).add(vec2(0.41, 0.27))
        : vec2(wp.x.mul(pbrScale / 2.3), wp.y.mul(pbrScale / 2.9)).add(vec2(0.33, 0.61))
      : vec2(
          wp.x.mul(0.7986).sub(wp.y.mul(0.6018)),
          wp.x.mul(0.6018).add(wp.y.mul(0.7986))
        )
          .mul(pbrScale / 2.55)
          .add(vec2(0.37, 0.71));
    const blendMask = smoothstep(0.26, 0.74, macro);
    const macroBlendWeight = isRectilinear ? blendMask.mul(0.42) : blendMask;

    // Wind streaks / strata / concrete wear patches
    let streakVal: Node<'float'>;
    let patchColorLow: Node<'vec3'>;
    let patchColorHigh: Node<'vec3'>;
    let normalGain = 0.2;
    let rghMin = 0.84;
    let rghMax = 0.98;
    let microWeight = 0.1;

    if (archetype === 'desert') {
      const rippleUv = vec2(
        wp.x.mul(0.065).add(wp.y.mul(0.022)).add(m1.x.mul(3.4)),
        wp.y.mul(0.04)
      );
      streakVal = sin(rippleUv.x.mul(6.28318)).mul(0.5).add(0.5);
      patchColorLow = vec3(0.78, 0.72, 0.64);
      patchColorHigh = vec3(1.16, 1.11, 1.03);
      normalGain = 0.22;
      rghMin = 0.84;
      rghMax = 0.98;
      microWeight = 0.12;
    } else if (archetype === 'arid_valley') {
      const strataUv = positionWorld.y.mul(0.22).add(m1.x.mul(3.2));
      streakVal = sin(strataUv).mul(0.5).add(0.5);
      patchColorLow = vec3(0.78, 0.75, 0.70);
      patchColorHigh = vec3(1.14, 1.09, 1.0);
      normalGain = 0.22;
      rghMin = 0.84;
      rghMax = 0.98;
      microWeight = 0.11;
    } else if (archetype === 'alpine_rock') {
      const strataUv = positionWorld.y.mul(0.18).add(m2.x.mul(2.8));
      streakVal = sin(strataUv).mul(0.5).add(0.5);
      patchColorLow = vec3(0.78, 0.77, 0.75);
      patchColorHigh = vec3(1.12, 1.11, 1.08);
      normalGain = 0.26;
      rghMin = 0.82;
      rghMax = 0.98;
      microWeight = 0.12;
    } else if (archetype === 'runway_asphalt') {
      streakVal = oceanValueNoise(vec2(wp.x.mul(0.09), wp.y.mul(0.014)).add(vec2(4.2, -1.7)));
      patchColorLow = vec3(0.84, 0.85, 0.86);
      patchColorHigh = vec3(1.14, 1.13, 1.11);
      normalGain = 0.12;
      rghMin = 0.54;
      rghMax = 0.92;
      microWeight = 0.09;
    } else {
      // port_concrete: weathered damp/oily patches + salt efflorescence + crisp slab joints
      streakVal = oceanValueNoise(wp.mul(0.055).add(vec2(11.3, -6.4)));
      patchColorLow = vec3(0.76, 0.78, 0.80);
      patchColorHigh = vec3(1.18, 1.16, 1.14);
      normalGain = 0.14;
      rghMin = 0.50;
      rghMax = 0.94;
      microWeight = 0.10;
    }

    const grainFine = fNear.x.mul(0.6).add(fUltra.x.mul(0.4)).sub(0.5).mul(nearFade);
    const grainMid = fMid.x.sub(0.5).mul(midFade);

    const slopeX = m2.y
      .mul(0.18)
      .add(fMid.y.mul(0.4).mul(midFade))
      .add(fNear.y.mul(0.52).mul(nearFade))
      .add(fUltra.y.mul(0.24).mul(nearFade))
      .mul(normalGain);
    const slopeZ = m2.z
      .mul(0.18)
      .add(fMid.z.mul(0.4).mul(midFade))
      .add(fNear.z.mul(0.52).mul(nearFade))
      .add(fUltra.z.mul(0.24).mul(nearFade))
      .mul(normalGain);

    return {
      wp,
      macro,
      pbrUv0,
      pbrUv1,
      macroBlendWeight,
      pbrNormFade,
      streakVal,
      patchColorLow,
      patchColorHigh,
      grainFine,
      grainMid,
      slopeX,
      slopeZ,
      rghMin,
      rghMax,
      microWeight,
      m2Val: m2.x,
    };
  };

  material.colorNode = Fn(() => {
    const {
      wp,
      macro,
      pbrUv0,
      pbrUv1,
      macroBlendWeight,
      streakVal,
      patchColorLow,
      patchColorHigh,
      grainFine,
      grainMid,
      microWeight,
    } = evalDetail();

    const p0 = texture(pbr.albedo, pbrUv0).rgb;
    const p1 = texture(pbr.albedo, pbrUv1).rgb;
    const pbrAlb = mix(p0, p1, macroBlendWeight);

    const baseSample = vec3(1.0, 1.0, 1.0).toVar();
    if (map && preserveMapUv) {
      // Runway / painted-overlay mode: preserve markings/stripes while injecting crisp PBR grain
      const mapCol = texture(map, uv()).rgb;
      const pbrRef = archetype === 'runway_asphalt' ? float(0.39) : archetype === 'port_concrete' ? float(0.28) : float(0.66);
      const pbrLuma = dot(pbrAlb, LUMA_WEIGHTS);
      const detailMod = clamp(pbrLuma.div(pbrRef), float(0.62), float(1.42));
      const modulated = mapCol.mul(mix(float(1.0), detailMod, pbr.uAlbedoReady.mul(0.75)));
      baseSample.assign(modulated);
    } else if (map) {
      // Optional legacy canvas map blended softly with dual-scale PBR albedo
      const uv0 = wp.mul(uvScaleBase);
      const rotUv = vec2(
        wp.x.mul(0.7986).sub(wp.y.mul(0.6018)),
        wp.x.mul(0.6018).add(wp.y.mul(0.7986))
      )
        .mul(uvScaleBase * 0.39)
        .add(vec2(0.37, 0.71));
      const legacySample = mix(
        texture(map, uv0).rgb,
        texture(map, rotUv).rgb,
        smoothstep(0.28, 0.72, macro)
      );
      baseSample.assign(mix(legacySample, pbrAlb, pbr.uAlbedoReady.mul(pbrAlbedoBlend)));
    } else {
      baseSample.assign(mix(vec3(1.0, 1.0, 1.0), pbrAlb, pbr.uAlbedoReady.mul(pbrAlbedoBlend)));
    }

    const patchTint = mix(
      patchColorLow,
      patchColorHigh,
      clamp(macro.mul(0.72).add(streakVal.mul(0.28)), float(0.0), float(1.0))
    );
    const grainFactor = float(1.0)
      .add(grainMid.mul(microWeight * 1.15))
      .add(grainFine.mul(microWeight * 1.55));
    return max(uBaseColor.rgb.mul(baseSample).mul(patchTint).mul(grainFactor), vec3(0.0, 0.0, 0.0));
  })();

  material.normalNode = Fn(() => {
    const { pbrUv0, pbrUv1, macroBlendWeight, pbrNormFade, slopeX, slopeZ } = evalDetail();

    // Sample dual-scale OpenGL tangent-space normal maps
    const tn0 = texture(pbr.normal, pbrUv0).xyz.mul(2.0).sub(1.0);
    const tn1Raw = texture(pbr.normal, pbrUv1).xyz.mul(2.0).sub(1.0);
    // Rotate secondary normal XY back by -37° for terrain so lighting direction stays physically consistent
    const tn1XY = isRectilinear
      ? tn1Raw.xy
      : vec2(
          tn1Raw.x.mul(0.7986).add(tn1Raw.y.mul(0.6018)),
          tn1Raw.x.mul(-0.6018).add(tn1Raw.y.mul(0.7986))
        );
    const nxy = mix(tn0.xy, tn1XY, macroBlendWeight);
    // Only apply XZ-projected PBR normal to predominantly upward-facing surfaces (keeps pier sidewalls clean)
    const upMask = smoothstep(0.25, 0.75, abs(normalWorldGeometry.y));
    const nWeight = pbr.uNormalReady.mul(pbrNormFade).mul(upMask).mul(pbrNormalGain);

    const totalSlopeX = slopeX.add(nxy.x.mul(nWeight));
    const totalSlopeZ = slopeZ.sub(nxy.y.mul(nWeight));
    const nW = normalize(
      normalWorldGeometry.add(vec3(totalSlopeX.negate(), float(0.0), totalSlopeZ.negate()))
    );
    return normalize(transformNormalByViewMatrix(nW, cameraViewMatrix));
  })();

  material.roughnessNode = Fn(() => {
    const { pbrUv0, pbrUv1, macroBlendWeight, macro, m2Val, grainFine, rghMin, rghMax } =
      evalDetail();
    const procRgh = mix(
      float(rghMin),
      float(rghMax),
      clamp(macro.mul(0.6).add(m2Val.mul(0.4)), float(0.0), float(1.0))
    ).add(grainFine.mul(0.08));
    const pbrRgh = mix(
      texture(pbr.roughness, pbrUv0).r,
      texture(pbr.roughness, pbrUv1).r,
      macroBlendWeight
    );
    const blended = mix(procRgh, mix(float(rghMin), float(rghMax), pbrRgh), pbr.uRoughnessReady.mul(0.88));
    return clamp(blended, float(rghMin), float(rghMax));
  })();

  return material;
}

// ============================================================================
// TSL Triplanar PBR Corrugated Shipping Container Material (WebGPU + WebGL 2)
// ============================================================================

export interface PbrContainerMaterialOptions {
  tileSizeM?: number;
  roughness?: number;
  metalness?: number;
  normalScale?: number;
}

/**
 * Pure TSL world-space triplanar corrugated steel material for shipping containers.
 * Keeps vertical trapezoidal ribs crisp and unstretched across boxes/GLBs of any size
 * while preserving per-instance `instanceColor` tinting.
 */
export function createPbrContainerMaterial(
  options?: PbrContainerMaterialOptions
): MeshStandardNodeMaterial {
  const pbr = getPbrTextureSet('container');
  const tileSize = options?.tileSizeM ?? 2.8;
  const invTile = 1.0 / Math.max(tileSize, 0.5);
  const baseRoughness = options?.roughness ?? 0.58;
  const normalScale = options?.normalScale ?? 1.15;

  const material = new MeshStandardNodeMaterial({
    color: 0xffffff,
    roughness: baseRoughness,
    metalness: options?.metalness ?? 0.42,
  });

  const evalTriplanar = () => {
    const wp = positionWorld;
    const nW = normalize(normalWorldGeometry);
    const absN = abs(nW);
    const wPow = pow(absN, vec3(6.0));
    const wSum = max(wPow.x.add(wPow.y).add(wPow.z), float(0.0001));
    const w = wPow.div(wSum);

    // Strictly vertical ribs along Y on X-facing & Z-facing walls, flat aligned UVs on roof
    const uvX = vec2(wp.z.mul(invTile), wp.y.mul(invTile));
    const uvY = vec2(wp.x.mul(invTile), wp.z.mul(invTile));
    const uvZ = vec2(wp.x.mul(invTile), wp.y.mul(invTile));

    const camDist = length(cameraPosition.sub(wp));
    const normFade = float(1.0).sub(smoothstep(120.0, 750.0, camDist).mul(0.85));

    return { nW, w, uvX, uvY, uvZ, normFade };
  };

  material.colorNode = Fn(() => {
    const { w, uvX, uvY, uvZ } = evalTriplanar();
    const cx = texture(pbr.albedo, uvX).rgb;
    const cy = texture(pbr.albedo, uvY).rgb;
    const cz = texture(pbr.albedo, uvZ).rgb;
    const triAlb = cx.mul(w.x).add(cy.mul(w.y)).add(cz.mul(w.z));
    return mix(vec3(1.0, 1.0, 1.0), triAlb, pbr.uAlbedoReady);
  })();

  material.normalNode = Fn(() => {
    const { nW, w, uvX, uvY, uvZ, normFade } = evalTriplanar();
    const tx = texture(pbr.normal, uvX).xyz.mul(2.0).sub(1.0);
    const ty = texture(pbr.normal, uvY).xyz.mul(2.0).sub(1.0);
    const tz = texture(pbr.normal, uvZ).xyz.mul(2.0).sub(1.0);

    const signX = nW.x.greaterThanEqual(0.0).select(float(1.0), float(-1.0));
    const signZ = nW.z.greaterThanEqual(0.0).select(float(1.0), float(-1.0));

    const pX = vec3(float(0.0), tx.y, tx.x.mul(signX));
    const pY = vec3(ty.x, float(0.0), ty.y.negate());
    const pZ = vec3(tz.x.mul(signZ), tz.y, float(0.0));

    const perturb = pX.mul(w.x).add(pY.mul(w.y)).add(pZ.mul(w.z));
    const weight = pbr.uNormalReady.mul(normFade).mul(normalScale);
    const worldNormal = normalize(nW.add(perturb.mul(weight)));
    return normalize(transformNormalByViewMatrix(worldNormal, cameraViewMatrix));
  })();

  material.roughnessNode = Fn(() => {
    const { w, uvX, uvY, uvZ } = evalTriplanar();
    const rx = texture(pbr.roughness, uvX).r;
    const ry = texture(pbr.roughness, uvY).r;
    const rz = texture(pbr.roughness, uvZ).r;
    const triRgh = rx.mul(w.x).add(ry.mul(w.y)).add(rz.mul(w.z));
    const mapped = mix(float(0.38), float(0.86), triRgh);
    return clamp(mix(float(baseRoughness), mapped, pbr.uRoughnessReady), float(0.32), float(0.92));
  })();

  return material;
}

// ============================================================================
// TSL Triplanar PBR Rusty Industrial Steel Material (WebGPU + WebGL 2)
// ============================================================================

export interface IndustrialMetalMaterialOptions {
  baseColor?: THREE.ColorRepresentation;
  tileSizeM?: number;
  roughness?: number;
  metalness?: number;
  normalScale?: number;
}

/**
 * Pure TSL world-space triplanar material backed by Poly Haven's CC0 `industrial_metal`
 * PBR texture set. Ideal for quay walls, fuel farm bunds, pipe racks, and port steelwork.
 */
export function createIndustrialMetalMaterial(
  options?: IndustrialMetalMaterialOptions
): MeshStandardNodeMaterial {
  const pbr = getPbrTextureSet('industrial_metal');
  const tileSize = options?.tileSizeM ?? 4.0;
  const invTile = 1.0 / Math.max(tileSize, 0.5);
  const baseRoughness = options?.roughness ?? 0.62;
  const normalScale = options?.normalScale ?? 1.05;
  const uTint = uniform(new THREE.Color(options?.baseColor ?? 0xffffff));

  const material = new MeshStandardNodeMaterial({
    color: options?.baseColor ?? 0xffffff,
    roughness: baseRoughness,
    metalness: options?.metalness ?? 0.58,
  });

  const evalTriplanar = () => {
    const wp = positionWorld;
    const nW = normalize(normalWorldGeometry);
    const absN = abs(nW);
    const wPow = pow(absN, vec3(6.0));
    const wSum = max(wPow.x.add(wPow.y).add(wPow.z), float(0.0001));
    const w = wPow.div(wSum);

    const uvX = vec2(wp.z.mul(invTile), wp.y.mul(invTile));
    const uvY = vec2(wp.x.mul(invTile), wp.z.mul(invTile));
    const uvZ = vec2(wp.x.mul(invTile), wp.y.mul(invTile));

    const camDist = length(cameraPosition.sub(wp));
    const normFade = float(1.0).sub(smoothstep(140.0, 900.0, camDist).mul(0.85));

    return { nW, w, uvX, uvY, uvZ, normFade };
  };

  material.colorNode = Fn(() => {
    const { w, uvX, uvY, uvZ } = evalTriplanar();
    const cx = texture(pbr.albedo, uvX).rgb;
    const cy = texture(pbr.albedo, uvY).rgb;
    const cz = texture(pbr.albedo, uvZ).rgb;
    const triAlb = cx.mul(w.x).add(cy.mul(w.y)).add(cz.mul(w.z));
    return uTint.rgb.mul(mix(vec3(1.0, 1.0, 1.0), triAlb, pbr.uAlbedoReady));
  })();

  material.normalNode = Fn(() => {
    const { nW, w, uvX, uvY, uvZ, normFade } = evalTriplanar();
    const tx = texture(pbr.normal, uvX).xyz.mul(2.0).sub(1.0);
    const ty = texture(pbr.normal, uvY).xyz.mul(2.0).sub(1.0);
    const tz = texture(pbr.normal, uvZ).xyz.mul(2.0).sub(1.0);

    const signX = nW.x.greaterThanEqual(0.0).select(float(1.0), float(-1.0));
    const signZ = nW.z.greaterThanEqual(0.0).select(float(1.0), float(-1.0));

    const pX = vec3(float(0.0), tx.y, tx.x.mul(signX));
    const pY = vec3(ty.x, float(0.0), ty.y.negate());
    const pZ = vec3(tz.x.mul(signZ), tz.y, float(0.0));

    const perturb = pX.mul(w.x).add(pY.mul(w.y)).add(pZ.mul(w.z));
    const weight = pbr.uNormalReady.mul(normFade).mul(normalScale);
    const worldNormal = normalize(nW.add(perturb.mul(weight)));
    return normalize(transformNormalByViewMatrix(worldNormal, cameraViewMatrix));
  })();

  material.roughnessNode = Fn(() => {
    const { w, uvX, uvY, uvZ } = evalTriplanar();
    const rx = texture(pbr.roughness, uvX).r;
    const ry = texture(pbr.roughness, uvY).r;
    const rz = texture(pbr.roughness, uvZ).r;
    const triRgh = rx.mul(w.x).add(ry.mul(w.y)).add(rz.mul(w.z));
    const mapped = mix(float(0.36), float(0.92), triRgh);
    return clamp(mix(float(baseRoughness), mapped, pbr.uRoughnessReady), float(0.30), float(0.94));
  })();

  return material;
}

// ============================================================================
// TSL Night HDR Emissive & Light Pool Materials (0 PointLights)
// ============================================================================

export function createNightEmissiveInstancedMaterial(
  uNightScale: UniformNode<'float'>
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({
    color: 0x1a2028,
    roughness: 0.42,
    metalness: 0.35,
  });
  mat.emissiveNode = instanceColor.mul(uNightScale);
  return mat;
}

export function createNightLightPoolMaterial(
  uNightScale: UniformNode<'float'>
): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    color: 0xffffff,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: true,
  });
  const radial = pow(max(float(0.0), float(1.0).sub(length(uv().mul(2.0).sub(1.0)))), float(2.3));
  mat.colorNode = instanceColor.mul(radial).mul(uNightScale).mul(0.38);
  mat.opacityNode = radial.mul(uNightScale);
  return mat;
}
