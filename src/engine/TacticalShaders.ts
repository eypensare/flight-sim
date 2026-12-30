import * as THREE from 'three';

/**
 * Unified, mobile-safe post-processing shader replacing the legacy FPV lens shader.
 * All expensive paths are uniform-gated so inactive features cost ~0 GPU cycles.
 *
 * Includes:
 *  - FPV barrel lens distortion
 *  - Afterburner heat-haze multi-frequency convective shimmer (chase view jet wake zone)
 *  - Contrast-Adaptive Sharpening (5-tap cross CAS, HDR-safe, bypassed in FLIR or when 0)
 *  - Speed-dependent peripheral radial motion blur (center reticle stays tack-sharp)
 *  - Military WHOT FLIR thermal imaging with symmetric cross-gradient edge enhancement, AGC grain & scanlines
 *  - Physiological G-LOC tunnel vision / grey-out (positive G) & redout (negative G)
 *  - Optical vignette
 */
export const TacticalPostShader = {
  uniforms: {
    tDiffuse: { value: null },
    uDistortion: { value: 0.085 },
    uVignette: { value: 0.28 },
    uFlir: { value: 0.0 },
    uGLoad: { value: 0.0 },
    uHeatHaze: { value: 0.0 },
    uTime: { value: 0.0 },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uHighQuality: { value: 0.0 },
    uCasStrength: { value: 0.0 }, // float 0.0..1.0 — Contrast-Adaptive Sharpening (0 = off / bypassed, disabled when uFlir > 0.5)
    uMotionBlur: { value: 0.0 },  // float 0.0..1.0 — subtle radial speed-dependent motion blur (0 = off / bypassed, edge-weighted so center reticle stays crisp)
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uDistortion;
    uniform float uVignette;
    uniform float uFlir;
    uniform float uGLoad;
    uniform float uHeatHaze;
    uniform float uTime;
    uniform vec2 uTexelSize;
    uniform float uHighQuality;
    uniform float uCasStrength;
    uniform float uMotionBlur;
    varying vec2 vUv;

    float tacHash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 centered = vUv * 2.0 - 1.0;
      float r2 = dot(centered, centered);
      float dist = length(centered);
      vec2 warped = centered * (1.0 + uDistortion * r2);
      vec2 uv = (warped / (1.0 + uDistortion * 1.15)) * 0.5 + 0.5;

      // Afterburner heat-haze multi-frequency convective wake shimmer (zero extra texture fetches)
      if (uHeatHaze > 0.01) {
        float wakeSpread = 1.0 + max(0.0, 0.46 - vUv.y) * 1.45;
        vec2 plumeDelta = vec2((vUv.x - 0.5) / wakeSpread, (vUv.y - 0.43) * 1.38);
        float plumeMask = exp(-dot(plumeDelta, plumeDelta) * 13.5);
        float lowerWake = (1.0 - smoothstep(0.22, 0.68, vUv.y)) * smoothstep(0.02, 0.16, vUv.y);
        float mask = plumeMask * lowerWake * uHeatHaze;
        float w1 = sin(vUv.y * 138.0 - uTime * 30.0 + vUv.x * 29.0);
        float w2 = cos(vUv.x * 116.0 - uTime * 21.0 - vUv.y * 46.0);
        float w3 = sin((vUv.y * 235.0 + vUv.x * 74.0) - uTime * 41.0);
        vec2 shimmer = vec2(w1 * 0.58 + w3 * 0.42, (w2 * 0.68 - w3 * 0.32) * 0.56);
        uv += shimmer * (0.0044 * mask);
      }

      uv = clamp(uv, 0.001, 0.999);
      vec4 color = texture2D(tDiffuse, uv);
      const vec3 lumaWeights = vec3(0.299, 0.587, 0.114);

      // Contrast-Adaptive Sharpening (5-tap cross CAS, HDR-safe, bypassed when off or in FLIR)
      if (uCasStrength > 0.01 && uFlir < 0.5) {
        vec2 tx = uTexelSize;
        vec3 tapN = texture2D(tDiffuse, clamp(uv + vec2(0.0, -tx.y), 0.001, 0.999)).rgb;
        vec3 tapS = texture2D(tDiffuse, clamp(uv + vec2(0.0,  tx.y), 0.001, 0.999)).rgb;
        vec3 tapW = texture2D(tDiffuse, clamp(uv + vec2(-tx.x, 0.0), 0.001, 0.999)).rgb;
        vec3 tapE = texture2D(tDiffuse, clamp(uv + vec2( tx.x, 0.0), 0.001, 0.999)).rgb;
        vec3 tapC = color.rgb;

        float lC = dot(tapC, lumaWeights);
        float lN = dot(tapN, lumaWeights);
        float lS = dot(tapS, lumaWeights);
        float lW = dot(tapW, lumaWeights);
        float lE = dot(tapE, lumaWeights);

        float mnL = min(min(min(lW, lC), min(lE, lN)), lS);
        float mxL = max(max(max(lW, lC), max(lE, lN)), lS);

        // Reinhard-compressed bounds keep adaptive weight stable for both LDR and HDR linear buffers
        float mnT = mnL / (1.0 + max(mnL, 0.0));
        float mxT = mxL / (1.0 + max(mxL, 0.0));
        float amp = sqrt(clamp(min(mnT, 1.0 - mxT) / max(mxT, 0.0001), 0.0, 1.0));
        float w = amp * (-0.195) * clamp(uCasStrength, 0.0, 1.0);

        vec3 sharpened = (tapC + (tapN + tapS + tapW + tapE) * w) / (1.0 + 4.0 * w);
        vec3 mnRGB = min(min(min(tapW, tapC), min(tapE, tapN)), tapS);
        vec3 mxRGB = max(max(max(tapW, tapC), max(tapE, tapN)), tapS);
        color.rgb = max(clamp(sharpened, mnRGB * 0.90, mxRGB * 1.10), vec3(0.0));
      }

      // Speed-dependent peripheral radial motion blur (edge-weighted so center reticle stays tack-sharp)
      if (uMotionBlur > 0.01 && uFlir < 0.5) {
        float edgeWeight = smoothstep(0.18, 1.0, dist);
        if (edgeWeight > 0.001) {
          float mbStrength = clamp(uMotionBlur, 0.0, 1.0);
          vec2 radialStep = centered * (0.016 * mbStrength * edgeWeight);
          vec3 mb1 = texture2D(tDiffuse, clamp(uv - radialStep * 0.35, 0.001, 0.999)).rgb;
          vec3 mb2 = texture2D(tDiffuse, clamp(uv - radialStep * 0.72, 0.001, 0.999)).rgb;
          vec3 mb3 = texture2D(tDiffuse, clamp(uv - radialStep * 1.10, 0.001, 0.999)).rgb;
          vec3 radialAccum = color.rgb * 0.42 + mb1 * 0.26 + mb2 * 0.20 + mb3 * 0.12;
          color.rgb = mix(color.rgb, radialAccum, smoothstep(0.0, 0.28, edgeWeight));
        }
      }

      // Upgraded WHOT FLIR thermal imaging mode
      if (uFlir > 0.5) {
        float lumRaw = dot(color.rgb, lumaWeights);
        float lum = lumRaw / (1.0 + max(lumRaw, 0.0) * 0.38);

        // Symmetric 4-tap cross-gradient thermal edge sharpening (no directional halo bias)
        vec2 stepUv = uTexelSize * mix(1.0, 1.35, uHighQuality);
        float lumR = dot(texture2D(tDiffuse, clamp(uv + vec2( stepUv.x, 0.0), 0.001, 0.999)).rgb, lumaWeights);
        float lumL = dot(texture2D(tDiffuse, clamp(uv + vec2(-stepUv.x, 0.0), 0.001, 0.999)).rgb, lumaWeights);
        float lumU = dot(texture2D(tDiffuse, clamp(uv + vec2(0.0,  stepUv.y), 0.001, 0.999)).rgb, lumaWeights);
        float lumD = dot(texture2D(tDiffuse, clamp(uv + vec2(0.0, -stepUv.y), 0.001, 0.999)).rgb, lumaWeights);
        lumR /= (1.0 + max(lumR, 0.0) * 0.38);
        lumL /= (1.0 + max(lumL, 0.0) * 0.38);
        lumU /= (1.0 + max(lumU, 0.0) * 0.38);
        lumD /= (1.0 + max(lumD, 0.0) * 0.38);
        float edge = (lum - 0.25 * (lumR + lumL + lumU + lumD)) * 2.65;

        // Crisp thermal separation curve + bright hot-emitter emphasis
        float hot = smoothstep(0.04, 0.84, lum + edge * 0.72);
        hot = pow(max(hot, 0.0001), 0.84);
        hot = clamp(hot + smoothstep(0.68, 1.05, lumRaw) * 0.22, 0.0, 1.0);

        // Subtle AGC micro-grain and fine targeting-pod scanlines
        float scan = 0.962 + 0.038 * sin(vUv.y * 880.0 + uTime * 3.8);
        float grain = (tacHash12(floor(vUv * 460.0) + fract(uTime * 17.3)) - 0.5) * 0.038;
        float thermal = clamp((hot + grain) * scan, 0.0, 1.0);

        // Subtle military WHOT phosphor tint with deep cool shadow floor
        vec3 coldFloor = vec3(0.014, 0.024, 0.028);
        vec3 hotPhosphor = vec3(0.94, 1.0, 0.965);
        color.rgb = mix(coldFloor, hotPhosphor, thermal);
      }

      // Physiological G-LOC tunnel vision / grey-out (+) and redout (-)
      float absG = abs(uGLoad);
      if (absG > 0.01) {
        float pulse = 0.955 + 0.045 * sin(uTime * 5.4 + sin(uTime * 2.7) * 0.4);
        if (uGLoad > 0.0) {
          float strain = clamp(uGLoad, 0.0, 1.0);
          float luma = dot(color.rgb, lumaWeights);
          float desatMask = smoothstep(0.16, 1.10, dist) * strain * 0.90;
          color.rgb = mix(color.rgb, vec3(luma * 0.90), desatMask);

          float inner = mix(1.18, 0.32, strain) * pulse;
          float outer = inner + mix(0.54, 0.40, strain);
          float tunnel = 1.0 - smoothstep(inner, outer, dist);
          color.rgb *= mix(1.0 - strain * 0.93, 1.0, tunnel);
        } else {
          float redStrain = clamp(-uGLoad, 0.0, 1.0);
          float redMask = smoothstep(0.20, 1.22, dist) * redStrain * 0.76 * pulse;
          float coreFlush = redStrain * 0.14 * pulse;
          color.rgb = mix(color.rgb, vec3(0.52, 0.035, 0.025), clamp(redMask + coreFlush, 0.0, 0.86));
        }
      }

      // Optical vignette
      float vig = 1.0 - smoothstep(0.42, 1.38, dist);
      color.rgb *= mix(1.0 - uVignette, 1.0, vig);

      gl_FragColor = color;
    }
  `,
};

export interface OceanMaterialOptions {
  sunDir?: THREE.Vector3 | { value: THREE.Vector3 };
  sheenColor?: THREE.ColorRepresentation | { value: THREE.Color };
  sunColor?: THREE.ColorRepresentation | { value: THREE.Color };
  sunSpecStrength?: number | { value: number };
  horizonColor?: THREE.ColorRepresentation | { value: THREE.Color };
  fresnelStrength?: number | { value: number };
}

export interface OceanShaderHandle {
  uniforms: {
    uOceanTime: { value: number };
    uOceanSheen: { value: THREE.Color };
    uOceanSunDir: { value: THREE.Vector3 };
    uOceanSunColor: { value: THREE.Color };
    uOceanSunSpecStrength: { value: number };
    uOceanHorizonColor: { value: THREE.Color };
    uOceanFresnelStrength: { value: number };
  };
  update: (next: OceanMaterialOptions) => void;
}

function isUniformRef<T>(v: unknown): v is { value: T } {
  return typeof v === 'object' && v !== null && 'value' in v;
}

function toColorUniform(
  input: THREE.ColorRepresentation | { value: THREE.Color } | undefined,
  fallbackHex: THREE.ColorRepresentation
): { value: THREE.Color } {
  if (isUniformRef<THREE.Color>(input)) return input;
  return { value: new THREE.Color(input !== undefined ? input : fallbackHex) };
}

function toVec3Uniform(
  input: THREE.Vector3 | { value: THREE.Vector3 } | undefined,
  fallback: THREE.Vector3
): { value: THREE.Vector3 } {
  if (isUniformRef<THREE.Vector3>(input)) return input;
  return { value: (input ? input.clone() : fallback.clone()).normalize() };
}

function toNumberUniform(
  input: number | { value: number } | undefined,
  fallback: number
): { value: number } {
  if (isUniformRef<number>(input)) return input;
  return { value: input !== undefined ? input : fallback };
}

/**
 * Enhances a Three.js MeshStandardMaterial sea surface with lightweight multi-scale
 * animated wave normal ripples, subtle foam crests, Schlick Fresnel grazing sky/horizon
 * reflection, and directional GGX/Blinn-Phong sun/moon specular glitter across the water.
 * Uses zero extra render targets or textures for mobile GPU compatibility.
 */
export function enhanceOceanMaterial(
  material: THREE.MeshStandardMaterial,
  timeUniform: { value: number },
  sheenColorHex: THREE.ColorRepresentation = 0x9bd3f5,
  options?: OceanMaterialOptions
): OceanShaderHandle {
  const uniforms: OceanShaderHandle['uniforms'] = {
    uOceanTime: timeUniform,
    uOceanSheen: toColorUniform(options?.sheenColor, sheenColorHex),
    uOceanSunDir: toVec3Uniform(options?.sunDir, new THREE.Vector3(-0.35, 0.22, -0.9)),
    uOceanSunColor: toColorUniform(options?.sunColor, 0xffd7a8),
    uOceanSunSpecStrength: toNumberUniform(options?.sunSpecStrength, 0.9),
    uOceanHorizonColor: toColorUniform(options?.horizonColor, sheenColorHex),
    uOceanFresnelStrength: toNumberUniform(options?.fresnelStrength, 0.65),
  };

  material.customProgramCacheKey = () => 'tactical-ocean-v2';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOceanTime = uniforms.uOceanTime;
    shader.uniforms.uOceanSheen = uniforms.uOceanSheen;
    shader.uniforms.uOceanSunDir = uniforms.uOceanSunDir;
    shader.uniforms.uOceanSunColor = uniforms.uOceanSunColor;
    shader.uniforms.uOceanSunSpecStrength = uniforms.uOceanSunSpecStrength;
    shader.uniforms.uOceanHorizonColor = uniforms.uOceanHorizonColor;
    shader.uniforms.uOceanFresnelStrength = uniforms.uOceanFresnelStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vOceanWorldPos;
        `
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        #include <project_vertex>
        vOceanWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uOceanTime;
        uniform vec3 uOceanSheen;
        uniform vec3 uOceanSunDir;
        uniform vec3 uOceanSunColor;
        uniform float uOceanSunSpecStrength;
        uniform vec3 uOceanHorizonColor;
        uniform float uOceanFresnelStrength;
        varying vec3 vOceanWorldPos;
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
        #include <normal_fragment_maps>
        vec2 owPos = vOceanWorldPos.xz;
        vec3 oViewVecW = cameraPosition - vOceanWorldPos;
        float oCamDist = length( oViewVecW );
        vec3 oViewDirW = oViewVecW / max( oCamDist, 0.001 );
        float oDetailFade = 1.0 - smoothstep( 180.0, 1400.0, oCamDist );
        float oMidFade = 1.0 - smoothstep( 650.0, 3200.0, oCamDist );

        float oP1 = owPos.x * 0.022 + owPos.y * 0.015 + uOceanTime * 0.72;
        float oP2 = owPos.x * -0.016 + owPos.y * 0.029 - uOceanTime * 0.58;
        float oP3 = owPos.x * 0.068 - owPos.y * 0.044 + uOceanTime * 1.32;
        float oP4 = owPos.x * 0.145 + owPos.y * 0.118 - uOceanTime * 2.05;

        float oW1 = sin( oP1 );
        float oC1 = cos( oP1 );
        float oW2 = sin( oP2 );
        float oC2 = cos( oP2 );
        float oW3 = sin( oP3 );
        float oC3 = cos( oP3 );
        float oW4 = sin( oP4 );
        float oC4 = cos( oP4 );

        float oSlopeX = oC1 * 0.052 - oC2 * 0.036 + oC3 * 0.062 * oMidFade + oC4 * 0.046 * oDetailFade;
        float oSlopeZ = oC1 * 0.035 + oC2 * 0.054 - oC3 * 0.042 * oMidFade + oC4 * 0.038 * oDetailFade;
        vec3 oWorldNormal = normalize( vec3( -oSlopeX, 1.0, -oSlopeZ ) );

        float oWaveH = 0.5 + 0.5 * ( oW1 * 0.42 + oW2 * 0.30 + oW3 * 0.20 * oMidFade + oW4 * 0.08 * oDetailFade );
        float oCrest = smoothstep( 0.72, 0.97, oWaveH ) * ( 0.45 + 0.55 * oMidFade );
        float oFoamBreakup = smoothstep( 0.25, 0.85, 0.5 + 0.5 * sin( owPos.x * 0.24 - owPos.y * 0.19 + oW3 * 2.2 ) );
        float oFoam = oCrest * ( 0.35 + 0.65 * oFoamBreakup );

        diffuseColor.rgb = mix(
          diffuseColor.rgb * 0.92,
          diffuseColor.rgb * 1.24 + uOceanSheen * 0.09,
          smoothstep( 0.35, 0.82, oWaveH )
        );
        diffuseColor.rgb = mix(
          diffuseColor.rgb,
          mix( uOceanSheen, vec3( 0.92, 0.96, 1.0 ), 0.55 ),
          oFoam * 0.26
        );

        vec3 oViewSlope = mat3( viewMatrix ) * vec3( -oSlopeX * 0.45, 0.0, -oSlopeZ * 0.45 );
        normal = normalize( normal + oViewSlope );
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        float oNdotV = clamp( dot( oWorldNormal, oViewDirW ), 0.0, 1.0 );
        float oOm = 1.0 - oNdotV;
        float oOm2 = oOm * oOm;
        float oFresnel = 0.02 + 0.98 * ( oOm2 * oOm2 * oOm );
        vec3 oSkyRefl = mix( uOceanSheen, uOceanHorizonColor, oOm2 );
        outgoingLight = mix( outgoingLight, oSkyRefl, clamp( oFresnel * uOceanFresnelStrength, 0.0, 0.88 ) );

        vec3 oSunDir = normalize( uOceanSunDir );
        float oSunAbove = smoothstep( -0.02, 0.08, oSunDir.y );
        if ( uOceanSunSpecStrength > 0.001 && oSunAbove > 0.001 ) {
          vec3 oHalf = normalize( oSunDir + oViewDirW );
          float oNdotH = max( dot( oWorldNormal, oHalf ), 0.0 );
          float oNdotL = max( dot( oWorldNormal, oSunDir ), 0.0 );
          float oATight = 0.045;
          float oA2Tight = oATight * oATight;
          float oDTight = oNdotH * oNdotH * ( oA2Tight - 1.0 ) + 1.0;
          float oGgxTight = oA2Tight / max( 3.14159 * oDTight * oDTight, 0.0004 );
          float oBroadGlint = pow( max( oNdotH, 0.0001 ), 36.0 ) * 0.42;
          float oSparkleMask = 0.72 + 0.55 * smoothstep( 0.2, 0.95, oW4 * oW3 + 0.5 );
          float oSpecEnergy = ( min( oGgxTight * 0.032, 3.2 ) * oSparkleMask + oBroadGlint )
            * ( 0.25 + 0.75 * oFresnel )
            * ( 0.35 + 0.65 * oNdotL );
          float oDistSpecFade = 1.0 - smoothstep( 1600.0, 4200.0, oCamDist ) * 0.55;
          outgoingLight += uOceanSunColor * oSpecEnergy * uOceanSunSpecStrength * oSunAbove * oDistSpecFade;
        }
        #include <opaque_fragment>
        `
      );
  };
  material.needsUpdate = true;

  const update = (next: OceanMaterialOptions) => {
    if (next.sunDir !== undefined) {
      const v = isUniformRef<THREE.Vector3>(next.sunDir) ? next.sunDir.value : next.sunDir;
      uniforms.uOceanSunDir.value.copy(v).normalize();
    }
    if (next.sheenColor !== undefined) {
      const c = isUniformRef<THREE.Color>(next.sheenColor) ? next.sheenColor.value : next.sheenColor;
      uniforms.uOceanSheen.value.set(c);
    }
    if (next.sunColor !== undefined) {
      const c = isUniformRef<THREE.Color>(next.sunColor) ? next.sunColor.value : next.sunColor;
      uniforms.uOceanSunColor.value.set(c);
    }
    if (next.sunSpecStrength !== undefined) {
      uniforms.uOceanSunSpecStrength.value = isUniformRef<number>(next.sunSpecStrength)
        ? next.sunSpecStrength.value
        : next.sunSpecStrength;
    }
    if (next.horizonColor !== undefined) {
      const c = isUniformRef<THREE.Color>(next.horizonColor) ? next.horizonColor.value : next.horizonColor;
      uniforms.uOceanHorizonColor.value.set(c);
    }
    if (next.fresnelStrength !== undefined) {
      uniforms.uOceanFresnelStrength.value = isUniformRef<number>(next.fresnelStrength)
        ? next.fresnelStrength.value
        : next.fresnelStrength;
    }
  };

  return { uniforms, update };
}
