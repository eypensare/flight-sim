import * as THREE from 'three';

/**
 * Unified, mobile-safe post-processing shader replacing the legacy FPV lens shader.
 * All expensive paths are uniform-gated so inactive features cost ~0 GPU cycles.
 *
 * Includes:
 *  - FPV barrel lens distortion
 *  - Afterburner heat-haze micro-refraction wave (chase view jet wake zone)
 *  - Military WHOT FLIR thermal imaging with edge enhancement, AGC grain & scanlines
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
    varying vec2 vUv;

    float tacHash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 centered = vUv * 2.0 - 1.0;
      float r2 = dot(centered, centered);
      vec2 warped = centered * (1.0 + uDistortion * r2);
      vec2 uv = (warped / (1.0 + uDistortion * 1.15)) * 0.5 + 0.5;

      // Afterburner heat-haze micro-refraction wave (zero extra texture fetches)
      if (uHeatHaze > 0.01) {
        vec2 plumeDelta = vec2(vUv.x - 0.5, (vUv.y - 0.44) * 1.35);
        float plumeMask = exp(-dot(plumeDelta, plumeDelta) * 14.0);
        float lowerWake = smoothstep(0.68, 0.25, vUv.y);
        float mask = plumeMask * lowerWake * uHeatHaze;
        float w1 = sin(vUv.y * 145.0 - uTime * 28.0 + vUv.x * 32.0);
        float w2 = cos(vUv.x * 110.0 - uTime * 19.0 - vUv.y * 42.0);
        uv += vec2(w1, w2 * 0.55) * (0.0042 * mask);
      }

      uv = clamp(uv, 0.001, 0.999);
      vec4 color = texture2D(tDiffuse, uv);

      // Upgraded WHOT FLIR thermal imaging mode
      if (uFlir > 0.5) {
        float lum = dot(color.rgb, vec3(0.299, 0.587, 0.114));

        // Fast 2-tap cross-gradient thermal edge sharpening
        vec2 stepUv = uTexelSize * mix(1.0, 1.35, uHighQuality);
        float lumR = dot(texture2D(tDiffuse, clamp(uv + vec2(stepUv.x, 0.0), 0.001, 0.999)).rgb, vec3(0.299, 0.587, 0.114));
        float lumU = dot(texture2D(tDiffuse, clamp(uv + vec2(0.0, stepUv.y), 0.001, 0.999)).rgb, vec3(0.299, 0.587, 0.114));
        float edge = (lum - 0.5 * (lumR + lumU)) * 2.1;

        float hot = smoothstep(0.05, 0.86, lum + edge * 0.65);
        hot = pow(clamp(hot, 0.0, 1.0), 0.82);

        // Emphasize bright thermal emitters / explosions / hot silhouettes
        hot = clamp(hot + smoothstep(0.72, 1.0, lum) * 0.18, 0.0, 1.0);

        float scan = 0.955 + 0.045 * sin(vUv.y * 860.0 + uTime * 4.0);
        float grain = (tacHash12(floor(vUv * 420.0) + fract(uTime * 17.3)) - 0.5) * 0.045;
        float thermal = clamp((hot + grain) * scan, 0.0, 1.0);

        // Subtle phosphor WHOT tint
        color.rgb = vec3(thermal * 0.95, thermal * 1.0, thermal * 0.97);
      }

      // Physiological G-LOC tunnel vision / grey-out (+) and redout (-)
      float absG = abs(uGLoad);
      if (absG > 0.01) {
        float dist = length(centered);
        float pulse = 0.96 + 0.04 * sin(uTime * 5.2);
        if (uGLoad > 0.0) {
          float strain = clamp(uGLoad, 0.0, 1.0);
          float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
          float desatMask = smoothstep(0.18, 1.12, dist) * strain * 0.88;
          color.rgb = mix(color.rgb, vec3(luma * 0.92), desatMask);

          float inner = mix(1.18, 0.34, strain) * pulse;
          float outer = inner + mix(0.55, 0.42, strain);
          float tunnel = smoothstep(outer, inner, dist);
          color.rgb *= mix(1.0 - strain * 0.92, 1.0, tunnel);
        } else {
          float redStrain = clamp(-uGLoad, 0.0, 1.0);
          float redMask = smoothstep(0.22, 1.25, dist) * redStrain * 0.72 * pulse;
          color.rgb = mix(color.rgb, vec3(0.48, 0.04, 0.03), redMask);
        }
      }

      // Optical vignette
      float vig = smoothstep(1.38, 0.42, length(centered));
      color.rgb *= mix(1.0 - uVignette, 1.0, vig);

      gl_FragColor = color;
    }
  `,
};

/**
 * Enhances a Three.js MeshStandardMaterial sea surface with lightweight animated
 * dual-wave normal micro-ripples, subtle foam crests, and Schlick Fresnel grazing sheen.
 * Uses zero extra render targets or textures for mobile GPU compatibility.
 */
export function enhanceOceanMaterial(
  material: THREE.MeshStandardMaterial,
  timeUniform: { value: number },
  sheenColorHex = 0x9bd3f5
): void {
  const sheenColor = new THREE.Color(sheenColorHex);
  material.customProgramCacheKey = () => 'tactical-ocean-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOceanTime = timeUniform;
    shader.uniforms.uOceanSheen = { value: sheenColor };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec2 vOceanWorldXz;
        `
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        #include <project_vertex>
        vOceanWorldXz = ( modelMatrix * vec4( transformed, 1.0 ) ).xz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uOceanTime;
        uniform vec3 uOceanSheen;
        varying vec2 vOceanWorldXz;
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
        #include <normal_fragment_maps>
        float ow1 = sin( vOceanWorldXz.x * 0.055 + vOceanWorldXz.y * 0.032 + uOceanTime * 1.15 );
        float ow2 = cos( vOceanWorldXz.x * 0.028 - vOceanWorldXz.y * 0.068 + uOceanTime * 0.85 );
        float oCrest = smoothstep( 0.62, 0.98, 0.5 + 0.5 * ( ow1 * 0.6 + ow2 * 0.4 ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * 1.38 + vec3( 0.04, 0.06, 0.08 ), oCrest * 0.28 );
        normal = normalize( normal + vec3( ow1 * 0.028, ow2 * 0.024, 0.0 ) );
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        float oNdotV = clamp( dot( normalize( normal ), normalize( vViewPosition ) ), 0.0, 1.0 );
        float oFresnel = pow( 1.0 - oNdotV, 4.0 );
        outgoingLight += uOceanSheen * oFresnel * 0.24;
        #include <opaque_fragment>
        `
      );
  };
  material.needsUpdate = true;
}
