import * as THREE from 'three';
import {
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  PMREMGenerator,
  WebGPURenderer,
  type CubeRenderTarget,
} from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  clamp as tslClamp,
  dot,
  float,
  materialEmissive,
  max as tslMax,
  normalWorld,
  normalize,
  positionWorld,
  pow,
  uniform,
} from 'three/tsl';

import { loadMap as loadMapAsset } from './MapLoader';
import {
  createSkyDomeMaterial,
  getAtmospherePreset,
  type TslSkyMaterialHandle,
} from './CityBuilder';
import { createDroneModel, type DroneModelHandle } from './DroneModelLoader';
import { InputManager, type ControlInput } from './InputManager';
import { AudioEngine, type WeaponSoundType } from './AudioEngine';
import { PhysicsWorld } from './PhysicsWorld';
import { DroneController } from './DroneController';
import { FixedWingPhysics } from './FixedWingPhysics';
import { BallisticsManager } from './BallisticsManager';
import {
  ReplayManager,
  type InterpolatedReplayFrame,
  type ReplaySampleInput,
} from './ReplayManager';
import { KamikazeManager } from './KamikazeManager';
import { SihaHologramArrow } from './SihaHologramArrow';
import { patchWebmDuration } from './webmDurationFix';
import {
  exportReplayMp4Offline,
  isWebCodecsMp4Supported,
  resolveSupportedMp4Preset,
} from './ReplayMp4Exporter';
import { renderHudToCanvas } from './ReplayHudRenderer';
import {
  applyPbrCacheAnisotropy,
  createTacticalRenderPipeline,
  type TacticalRenderPipelineHandle,
} from './TacticalShaders';
import { detectTouchDevice, triggerHaptic } from '../ui/OrientationGuard';
import {
  AIRCRAFT_CATALOG,
  buildReplayExportPreset,
  type AircraftAudioProfile,
  type AircraftId,
  type CameraMode,
  type DifficultyMode,
  type FlightMode,
  type FpmTelemetry,
  type FpvEngineCallbacks,
  type GameMode,
  type GamePhase,
  type GameSettings,
  type GimbalZoom,
  type LightingPreset,
  type MapBuildResult,
  type MapSource,
  type MapVisualSettings,
  type PlatformCategory,
  type RendererBackendKind,
  type ReplayExportFormat,
  type ReplayExportFps,
  type ReplayExportPreset,
  type ReplayExportRange,
  type ReplayExportResolution,
  type ReplayExportStage,
  type ReplayExportState,
  type ReplayExportStatus,
  type TelemetryData,
} from './types';

const TELEMETRY_INTERVAL = 1 / 30; // ~30Hz telemetry updates to React
const CAMERA_NEAR = 0.018; // Tight near plane so Prop-in-View arms/props never clip

const CAMERA_ORDER: CameraMode[] = ['fpv', 'gopro', 'chase', 'los'];
const FIXED_WING_CAMERA_ORDER: CameraMode[] = ['chase', 'fpv', 'los'];

function getAudioProfileForAircraft(id: AircraftId): AircraftAudioProfile {
  if (id === 'switchblade600') return 'kamikaze_pusher';
  if (id === 'mq9_reaper') return 'turboprop';
  if (id === 'f16c' || id === 'f22a' || id === 'a10c') return 'jet';
  return 'quad';
}

const CAMERA_BANNERS: Record<CameraMode, string> = {
  fpv: 'KAMERA: FPV',
  gopro: 'KAMERA: GOPRO',
  chase: 'KAMERA: 3. ŞAHIS',
  los: 'KAMERA: YERDEN (LOS)',
  gimbal: 'KAMERA: ALT GİMBAL',
};

const FIXED_WING_COCKPIT_OFFSETS: Partial<Record<AircraftId, [number, number, number]>> = {
  f16c: [0, 0.04, -3.05],
  f22a: [0, 0.02, -5.58],
  a10c: [0, 1.08, -5.05],
  mq9_reaper: [0, 0.08, -4.88],
};

const COCKPIT_OCCLUDER_NAME_RE = /pilot|helmet|headrest|head_rest|ejection_seat/i;

const LIGHTING_ORDER: LightingPreset[] = ['daylight', 'sunset', 'overcast', 'night'];

const LIGHTING_BANNERS: Record<LightingPreset, string> = {
  daylight: 'IŞIK: GÜNDÜZ',
  sunset: 'IŞIK: GÜN BATIMI',
  overcast: 'IŞIK: BULUTLU',
  night: 'IŞIK: GECE',
};

const ENV_INTENSITY_BY_PRESET: Record<LightingPreset, number> = {
  daylight: 0.82,
  overcast: 0.94,
  sunset: 0.78,
  night: 0.5,
};

const AIRCRAFT_RIM_BY_PRESET: Record<LightingPreset, { color: number; strength: number }> = {
  daylight: { color: 0xd8ecff, strength: 0.1 },
  sunset: { color: 0xffb26b, strength: 0.22 },
  overcast: { color: 0xdde9f6, strength: 0.3 },
  night: { color: 0x72adff, strength: 0.36 },
};

const JET_EXHAUST_NOZZLES: Partial<
  Record<AircraftId, ReadonlyArray<{ x: number; y: number; z: number; radius: number }>>
> = {
  f16c: [{ x: 0, y: -0.995, z: 6.95, radius: 0.39 }],
  f22a: [
    { x: -0.69, y: -0.99, z: 6.95, radius: 0.36 },
    { x: 0.69, y: -0.99, z: 6.95, radius: 0.36 },
  ],
  a10c: [
    { x: -1.45, y: 0.93, z: 5.65, radius: 0.44 },
    { x: 1.45, y: 0.93, z: 5.65, radius: 0.44 },
  ],
};

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const AGX_PRESET_EXPOSURE_SCALE: Record<LightingPreset, number> = {
  daylight: 0.92,
  overcast: 0.96,
  sunset: 1.05,
  night: 1.18,
};

const AIRCRAFT_GLASS_RE = /glass|windshield|visor|cockpit.*glass/i;
const AIRCRAFT_CANOPY_RE = /canopy/i;
const AIRCRAFT_METAL_RE = /nozzle|exhaust|metal|steel|titanium|chrome|gun|barrel|intake_lip|gear|strut|actuator|afterburner/i;

interface WebGPUAdapterLike {
  isFallbackAdapter?: boolean;
  info?: { isFallbackAdapter?: boolean };
}

interface NavigatorGpuLike {
  requestAdapter?: (options?: { powerPreference?: string }) => Promise<WebGPUAdapterLike | null>;
}

async function detectShouldForceWebGL(): Promise<{ forceWebGL: boolean; reason: string }> {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.has('webgl')) {
      const val = (params.get('webgl') ?? '').toLowerCase();
      if (val !== '0' && val !== 'false') {
        return { forceWebGL: true, reason: 'URL ?webgl parameter' };
      }
    }
  }

  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return { forceWebGL: true, reason: 'navigator.gpu unavailable' };
  }

  const gpu = (navigator as Navigator & { gpu?: NavigatorGpuLike }).gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return { forceWebGL: true, reason: 'navigator.gpu.requestAdapter unavailable' };
  }

  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return { forceWebGL: true, reason: 'No WebGPU hardware adapter found' };
    }
    const isFallback =
      adapter.isFallbackAdapter === true || adapter.info?.isFallbackAdapter === true;
    if (isFallback) {
      return { forceWebGL: true, reason: 'WebGPU software fallback adapter detected' };
    }
    return { forceWebGL: false, reason: 'WebGPU hardware adapter ready' };
  } catch {
    return { forceWebGL: true, reason: 'WebGPU adapter probe failed' };
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngleRad(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function isSameMapSource(a: MapSource | null, b: MapSource | null): boolean {
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'preset' && b.kind === 'preset') {
    return a.id === b.id;
  }
  if (a.kind === 'custom' && b.kind === 'custom') {
    return (
      a.file === b.file &&
      a.scale === b.scale &&
      (a.spawnHeightOffset ?? 0) === (b.spawnHeightOffset ?? 0)
    );
  }
  return false;
}

export class FpvEngine {
  private container: HTMLElement;
  private settings: GameSettings;
  private callbacks: FpvEngineCallbacks;

  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: WebGPURenderer | null = null;
  private rendererInitPromise: Promise<void> | null = null;
  private rendererBackend: RendererBackendKind = 'webgl2';
  private renderPipeline: TacticalRenderPipelineHandle | null = null;

  // Sky HDR IBL Environment (PMREM from active atmosphere sky dome)
  private pmremGenerator: PMREMGenerator | null = null;
  private envRenderTarget: CubeRenderTarget | null = null;
  private skyIblScene: THREE.Scene | null = null;
  private skyIblGeo: THREE.SphereGeometry | null = null;
  private skyIblHandle: TslSkyMaterialHandle | null = null;
  private lastIblPreset: LightingPreset | null = null;

  // 3D Drone Airframe Model
  private droneModel: DroneModelHandle | null = null;
  private calibratedAircraftMats = new WeakSet<THREE.Material>();
  private upgradedAircraftMatMap = new WeakMap<THREE.Material, THREE.Material>();
  private aircraftNodeMats = new Set<THREE.Material>();
  private uAircraftRimColor = uniform(new THREE.Color(0xd8ecff));
  private uAircraftRimStrength = uniform(0.1);
  private uAircraftSunDir = uniform(new THREE.Vector3(0.45, 0.82, 0.35));
  private cockpitOrigMeshVisible = new WeakMap<THREE.Object3D, boolean>();
  private cockpitOrigMatState = new WeakMap<
    THREE.Material,
    { transparent: boolean; opacity: number; depthWrite: boolean }
  >();

  // FPV Night Headlight (SpotLight mounted on drone nose)
  private headlight: THREE.SpotLight;
  private headlightTarget: THREE.Object3D;
  private headlightOn = false;

  private currentMap: MapBuildResult | null = null;
  private currentMapSource: MapSource | null = null;
  private currentMapName = 'Gece Şehri';
  private activeSpawnPoint: { x: number; y: number; z: number } = { x: 0, y: 12, z: 30 };
  private statusBanner = '';
  private statusBannerTimer = 0;

  private physics: PhysicsWorld;
  private controller: DroneController;
  private fixedWing: FixedWingPhysics;
  private ballistics: BallisticsManager;
  private input: InputManager;
  private audio: AudioEngine;
  private replay: ReplayManager;
  private kamikaze: KamikazeManager;
  private sihaHologram: SihaHologramArrow;

  private phase: GamePhase = 'menu';
  private mode: GameMode = 'fly';
  private platformCategory: PlatformCategory = 'fpv';
  private aircraftId: AircraftId = 'drone';
  private isFixedWingActive = false;
  private gimbalZoom: GimbalZoom = 1;
  private gimbalYawOffset = 0;
  private gimbalPitchDeg = -62;
  private flirEnabled = false;
  private laserEnabled = true;
  private laserWorldPos = new THREE.Vector3();
  private laserTargetDistM = 0;
  private difficulty: DifficultyMode = 'realistic';
  private cameraMode: CameraMode = 'fpv';
  private preGimbalCameraMode: CameraMode = 'fpv';
  private kamikazeHitPending = false;
  private kamikazeHitDelayTimer = 0;
  private kamikazeRespawnCamTimer = 0;
  private kamikazePendingAction: 'respawn' | 'victory' | 'failed' | null = null;
  private kamikazeImpactOrbitAngle = 0;
  private kamikazeDronesTotal = 6;
  private kamikazeDronesRemaining = 6;
  private kamikazeMissionOutcome: 'in_progress' | 'victory' | 'failed' = 'in_progress';
  private slowMoTimer = 0;
  private replayCameraOverridden = false;
  private replayExportCanvas: HTMLCanvasElement | null = null;
  private replayExportCtx: CanvasRenderingContext2D | null = null;
  private replayLastPlaybackTime = 0;
  private lastReplayGunshotTime = -1;
  private rafId: number | null = null;
  private lastFrameTime = 0;
  private telemetryTimer = 0;
  private menuOrbitAngle = 0;
  private disposed = false;
  private initialized = false;

  // Cinematic HUD hide, flight peaks, Free Look & Optical Zoom state
  private hudHidden = false;
  private liveHudHiddenBeforeReplay = false;
  private flightMaxG = 1.0;
  private flightPeakMach = 0;
  private flightPeakKts = 0;
  private freeLookYawRad = 0;
  private freeLookPitchRad = 0;
  private opticalZoomLevel = 0;
  private tmpSihaTargetPos = new THREE.Vector3();
  private combatFeedback = { fireSeq: 0, hitSeq: 0, killSeq: 0, lockSeq: 0 };
  private lastFireFeedbackTime = 0;
  private shaderTime = 0;
  private gLocStrain = 0;
  private heatHazeLevel = 0;
  private heatNozzle0: [number, number] = [0.5, 0.5];
  private heatNozzle1: [number, number] = [0.5, 0.5];
  private heatNozzleCount = 0;
  private heatAxis: [number, number] = [0, 1];
  private heatRadius: [number, number] = [0.02, 0.055];
  private casStrength = 0;
  private motionBlurLevel = 0;
  private motionBlurEnabled = true;
  private aoEnabled = true;

  // Dynamic Resolution Scaling (DRS) hysteresis state
  private drsScale = 1.0;
  private emaFrameMs = 16.67;
  private drsCooldownSec = 0;
  private drsHighLoadSec = 0;
  private drsLowLoadSec = 0;

  // Dynamic camera feel state
  private cameraShake = 0;
  private dynPitchOffset = 0;
  private dynRollOffset = 0;
  private currentFov = 106;
  private chaseCamPos = new THREE.Vector3();
  private chaseCamQuat = new THREE.Quaternion();
  private chaseInitialized = false;

  // Latest replay interpolated frame when replay is active
  private currentReplayFrame: InterpolatedReplayFrame | null = null;
  private replayEnteredFromCrash = false;
  private crashRecordTailTimer = 0;
  private crashFlightTimeSec = 0;

  // Replay MP4/WebM video export state
  private replayExportActive = false;
  private replayOfflineExporting = false;
  private replayExportCancelled = false;
  private replayExportStatus: ReplayExportStatus = 'idle';
  private replayExportResolution: ReplayExportResolution = '1080p';
  private replayExportFps: ReplayExportFps = 60;
  private replayExportFormat: ReplayExportFormat = 'mp4';
  private replayExportRange: ReplayExportRange = 'full';
  private replayExportClipDurationSec = 0;
  private replayExportEtaSec: number | null = null;
  private replayExportStage: ReplayExportStage | undefined = undefined;
  private replayExportStageLabel: string | undefined = undefined;
  private replayExportFallbackNotice: string | undefined = undefined;
  private replayExportDismissTimer = 0;
  private replayExportElapsed = 0;
  private replayExportDuration = 0;
  private replayExportProgress = 0;
  private replayExportRecorder: MediaRecorder | null = null;
  private replayExportStream: MediaStream | null = null;
  private replayExportVideoTrack: (MediaStreamTrack & { requestFrame?: () => void }) | null = null;
  private replayExportChunks: Blob[] = [];
  private replayExportError: string | undefined = undefined;
  private replayExportPrevBloomEnabled = false;

  // Reusable math objects
  private camOffsetQuat = new THREE.Quaternion();
  private camEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private shakeOffset = new THREE.Vector3();
  private anchorWorld = new THREE.Vector3();
  private chaseDesiredPos = new THREE.Vector3();
  private chaseLookTarget = new THREE.Vector3();
  private chaseUp = new THREE.Vector3();
  private chaseMatrix = new THREE.Matrix4();
  private chaseTargetQuat = new THREE.Quaternion();
  private losPos = new THREE.Vector3();
  private headlightNoseOffset = new THREE.Vector3();
  private headlightForward = new THREE.Vector3();
  private fpmInvQuat = new THREE.Quaternion();
  private fpmCamVel = new THREE.Vector3();
  private fpmBodyVel = new THREE.Vector3();
  private listenerFwd = new THREE.Vector3();
  private listenerUp = new THREE.Vector3();
  private tmpFlarePos = new THREE.Vector3();
  private tmpFlareVel = new THREE.Vector3();
  private tmpNzStart = new THREE.Vector3();
  private tmpNzCenter = new THREE.Vector3();
  private tmpNzEnd = new THREE.Vector3();
  private tmpAftDir = new THREE.Vector3();
  private tmpToCam = new THREE.Vector3();

  private latestInput: ControlInput = {
    throttle: 0.24,
    yaw: 0,
    pitch: 0,
    roll: 0,
    pointerLocked: false,
    gamepadConnected: false,
  };

  private boundResize: () => void;

  constructor(
    container: HTMLElement,
    initialSettings: GameSettings,
    callbacks: FpvEngineCallbacks
  ) {
    this.container = container;
    this.difficulty = initialSettings.difficulty === 'easy' ? 'easy' : 'realistic';
    this.settings = {
      ...initialSettings,
      difficulty: this.difficulty,
      aoEnabled: initialSettings.aoEnabled ?? true,
      motionBlurEnabled: initialSettings.motionBlurEnabled ?? true,
    };
    this.aoEnabled = this.settings.aoEnabled;
    this.motionBlurEnabled = this.settings.motionBlurEnabled;
    this.callbacks = callbacks;
    this.currentFov = clamp(this.settings.fov, 85, 120);

    this.scene = new THREE.Scene();

    const width = Math.max(container.clientWidth, window.innerWidth, 1);
    const height = Math.max(container.clientHeight, window.innerHeight, 1);
    const farDist = clamp(this.settings.drawDistance, 200, 1400);

    this.camera = new THREE.PerspectiveCamera(this.currentFov, width / height, CAMERA_NEAR, farDist);

    // Setup FPV Night Headlight (SpotLight mounted on drone nose)
    this.headlight = new THREE.SpotLight(0xe8f4ff, 65, 150, Math.PI / 4.8, 0.45, 1.35);
    this.headlight.castShadow = false;
    this.headlight.visible = false;
    this.headlightTarget = new THREE.Object3D();
    this.scene.add(this.headlight);
    this.scene.add(this.headlightTarget);
    this.headlight.target = this.headlightTarget;

    this.physics = new PhysicsWorld();
    this.controller = new DroneController(this.settings);
    this.fixedWing = new FixedWingPhysics();
    this.input = new InputManager(this.settings);
    this.input.setHoverThrottle(this.controller.getHoverThrottle());
    this.audio = new AudioEngine(this.settings);
    this.replay = new ReplayManager();
    this.kamikaze = new KamikazeManager(this.scene, this.physics);
    this.sihaHologram = new SihaHologramArrow(this.scene);
    this.ballistics = new BallisticsManager(this.scene, this.physics, this.kamikaze);

    this.boundResize = this.handleResize.bind(this);
  }

  public getRendererBackend(): RendererBackendKind {
    return this.rendererBackend;
  }

  private computeAgxExposure(): number {
    const preset = this.settings.lightingPreset ?? 'daylight';
    const scale = AGX_PRESET_EXPOSURE_SCALE[preset] ?? 1.0;
    return clamp((this.settings.exposure ?? 1.15) * scale, 0.45, 2.5);
  }

  private getMaxTextureSize(): number {
    if (!this.renderer) return 4096;
    const backend = this.renderer.backend as {
      isWebGPUBackend?: boolean;
      device?: { limits?: { maxTextureDimension2D?: number } };
      gl?: WebGL2RenderingContext;
    };
    if (backend.isWebGPUBackend) {
      return backend.device?.limits?.maxTextureDimension2D ?? 8192;
    }
    if (backend.gl) {
      const glMax = backend.gl.getParameter(backend.gl.MAX_TEXTURE_SIZE);
      if (typeof glMax === 'number' && glMax > 0) return glMax;
    }
    return 4096;
  }

  private async ensureRendererInitialized(
    onProgress?: (stage: string, progress: number) => void
  ): Promise<void> {
    if (this.renderer && this.renderer.hasInitialized()) {
      return;
    }
    if (this.rendererInitPromise) {
      await this.rendererInitPromise;
      return;
    }

    this.rendererInitPromise = (async () => {
      onProgress?.('Grafik motoru başlatılıyor…', 10);

      const width = Math.max(this.container.clientWidth, window.innerWidth, 1);
      const height = Math.max(this.container.clientHeight, window.innerHeight, 1);
      const probe = await detectShouldForceWebGL();

      const createAndInit = async (forceWebGL: boolean): Promise<WebGPURenderer> => {
        const nextRenderer = new WebGPURenderer({
          antialias: true,
          powerPreference: 'high-performance',
          forceWebGL,
        });
        nextRenderer.toneMapping = THREE.AgXToneMapping;
        nextRenderer.toneMappingExposure = this.computeAgxExposure();
        nextRenderer.shadowMap.enabled = this.settings.shadowsEnabled;
        nextRenderer.shadowMap.type = THREE.PCFShadowMap;
        nextRenderer.setSize(width, height);
        nextRenderer.domElement.style.display = 'block';
        nextRenderer.domElement.style.width = '100%';
        nextRenderer.domElement.style.height = '100%';
        await nextRenderer.init();
        return nextRenderer;
      };

      let renderer: WebGPURenderer;
      let usedForceWebGL = probe.forceWebGL;
      try {
        renderer = await createAndInit(probe.forceWebGL);
      } catch (err) {
        if (probe.forceWebGL) {
          throw err;
        }
        console.warn('[FpvEngine] WebGPU init failed, falling back to WebGL 2:', err);
        usedForceWebGL = true;
        renderer = await createAndInit(true);
      }

      if (this.disposed) {
        void renderer.dispose();
        return;
      }

      this.renderer = renderer;
      this.container.appendChild(renderer.domElement);
      this.input.attach(renderer.domElement);

      const isWebGPU = Boolean(
        (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend
      );
      this.rendererBackend = isWebGPU ? 'webgpu' : 'webgl2';
      console.info(
        `[FpvEngine] Renderer backend initialized: ${
          isWebGPU ? 'WebGPU' : 'WebGL 2 Fallback'
        } (${usedForceWebGL ? probe.reason : 'WebGPU active'})`
      );
      this.callbacks.onBackendReady?.(this.rendererBackend);

      // Setup Sky HDR PMREM IBL generator & isolated sky scene
      this.pmremGenerator = new PMREMGenerator(renderer);
      const initialPreset = this.settings.lightingPreset ?? 'daylight';
      this.skyIblScene = new THREE.Scene();
      this.skyIblGeo = new THREE.SphereGeometry(50, 32, 24);
      this.skyIblHandle = createSkyDomeMaterial(getAtmospherePreset(initialPreset), {
        infinite: false,
        forIbl: true,
      });
      const skyIblMesh = new THREE.Mesh(this.skyIblGeo, this.skyIblHandle.material);
      skyIblMesh.frustumCulled = false;
      this.skyIblScene.add(skyIblMesh);
      this.rebuildSkyEnvironment(initialPreset);

      // Setup TSL RenderPipeline (single-pass MRT + half-res GTAO + controlled HDR Bloom + Tactical Post)
      this.renderPipeline = createTacticalRenderPipeline(renderer, this.scene, this.camera);
      this.applyVisualSettings();
    })();

    try {
      await this.rendererInitPromise;
    } catch (err) {
      this.rendererInitPromise = null;
      throw err;
    }
  }

  private rebuildSkyEnvironment(preset: LightingPreset): void {
    if (
      !this.pmremGenerator ||
      !this.renderer ||
      !this.renderer.hasInitialized() ||
      !this.skyIblScene ||
      !this.skyIblHandle
    ) {
      return;
    }
    if (this.lastIblPreset === preset && this.envRenderTarget) {
      return;
    }

    const palette = getAtmospherePreset(preset);
    this.skyIblHandle.applyPalette(palette);

    const prevTarget = this.envRenderTarget;
    this.envRenderTarget = this.pmremGenerator.fromScene(this.skyIblScene, 0.035, 0.1, 100);
    this.scene.environment = this.envRenderTarget.texture;
    this.lastIblPreset = preset;

    if (prevTarget) {
      prevTarget.dispose();
    }
  }

  /**
   * Runtime PBR + TSL Fresnel rim calibration on loaded aircraft scenes (without modifying
   * protected DroneModelLoader.ts): breaks exaggerated plastic sheen, preserves reflective
   * canopy glass and brushed metals, and adds a subtle atmospheric rim highlight so the
   * silhouette reads crisply against overcast skies and night environments.
   */
  private calibrateAircraftMaterials(root: THREE.Object3D): void {
    const rimColor = this.uAircraftRimColor;
    const rimStrength = this.uAircraftRimStrength;
    const rimSunDir = this.uAircraftSunDir;

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const meshName = obj.name || '';
      const isArray = Array.isArray(obj.material);
      const mats = isArray ? obj.material : [obj.material];
      let replacedAny = false;
      const nextMats: THREE.Material[] = mats.slice();

      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        if (!mat || this.calibratedAircraftMats.has(mat)) continue;
        if (
          !(mat instanceof THREE.MeshStandardMaterial) &&
          !(mat instanceof THREE.MeshPhysicalMaterial)
        ) {
          continue;
        }

        const cachedUpgrade = this.upgradedAircraftMatMap.get(mat);
        if (cachedUpgrade) {
          nextMats[i] = cachedUpgrade;
          replacedAny = true;
          continue;
        }

        const matName = mat.name || '';
        const isA10MisnamedFuselage =
          this.aircraftId === 'a10c' && meshName === 'A10C_Canopy';
        const isGlass =
          AIRCRAFT_GLASS_RE.test(matName) ||
          (!isA10MisnamedFuselage &&
            AIRCRAFT_CANOPY_RE.test(meshName) &&
            (mat.transparent || mat.opacity < 0.98 || AIRCRAFT_CANOPY_RE.test(matName)));

        if (isGlass) {
          this.calibratedAircraftMats.add(mat);
          mat.roughness = Math.min(mat.roughness, 0.08);
          mat.metalness = Math.max(mat.metalness, 0.12);
          mat.envMapIntensity = 1.65;
          mat.needsUpdate = true;
          continue;
        }

        const isNodeMat = Boolean((mat as { isNodeMaterial?: boolean }).isNodeMaterial);
        let nodeMat: MeshStandardNodeMaterial | MeshPhysicalNodeMaterial;
        if (isNodeMat) {
          nodeMat = mat as unknown as MeshStandardNodeMaterial | MeshPhysicalNodeMaterial;
        } else if (mat instanceof THREE.MeshPhysicalMaterial) {
          nodeMat = new MeshPhysicalNodeMaterial().copy(mat);
        } else {
          nodeMat = new MeshStandardNodeMaterial().copy(mat);
        }

        const isAerospaceMetal =
          AIRCRAFT_METAL_RE.test(matName) || AIRCRAFT_METAL_RE.test(meshName);
        if (isAerospaceMetal) {
          nodeMat.roughness = clamp(nodeMat.roughness, 0.28, 0.48);
          nodeMat.metalness = Math.max(nodeMat.metalness, 0.72);
          nodeMat.envMapIntensity = 1.22;
        } else {
          // Military matte / satin-coated fuselage, wings, and composite airframe
          if (nodeMat.roughnessMap) {
            nodeMat.roughness = Math.max(nodeMat.roughness, 0.78);
          } else {
            nodeMat.roughness = Math.max(nodeMat.roughness, 0.62);
          }
          if (nodeMat.metalness < 0.65) {
            nodeMat.metalness = Math.min(nodeMat.metalness, 0.26);
          }
          if (nodeMat instanceof MeshPhysicalNodeMaterial && nodeMat.clearcoat > 0.12) {
            nodeMat.clearcoat = 0.12;
          }
          nodeMat.envMapIntensity = 0.86;
        }

        nodeMat.emissiveNode = Fn(() => {
          const viewDirW = normalize(cameraPosition.sub(positionWorld));
          const nW = normalize(normalWorld);
          const ndotv = tslClamp(dot(nW, viewDirW), float(0.0), float(1.0));
          const rim = pow(float(1.0).sub(ndotv), float(3.3));
          const upBias = tslClamp(nW.y.mul(0.45).add(0.62), float(0.25), float(1.0));
          const sunBias = float(0.65).add(
            tslMax(dot(nW, normalize(rimSunDir)), float(0.0)).mul(0.35)
          );
          const rimGlow = rimColor.mul(rim).mul(upBias).mul(sunBias).mul(rimStrength);
          return materialEmissive.add(rimGlow);
        })();
        nodeMat.needsUpdate = true;

        this.calibratedAircraftMats.add(nodeMat);
        this.aircraftNodeMats.add(nodeMat);
        if (!isNodeMat) {
          this.upgradedAircraftMatMap.set(mat, nodeMat);
          this.calibratedAircraftMats.add(mat);
          nextMats[i] = nodeMat;
          replacedAny = true;
        }
      }

      if (replacedAny) {
        obj.material = isArray ? nextMats : nextMats[0];
      }
    });
  }

  private getMapVisualSettings(): MapVisualSettings {
    return {
      quality: this.settings.quality,
      shadowsEnabled: this.settings.shadowsEnabled,
      fogDensity: clamp(this.settings.fogDensity, 0, 1),
      drawDistance: clamp(this.settings.drawDistance, 200, 1400),
      lightingPreset: this.settings.lightingPreset ?? 'daylight',
      exposure: clamp(this.settings.exposure ?? 1.15, 0.5, 2.2),
    };
  }

  public async init(onInitProgress?: (stage: string, progress: number) => void): Promise<void> {
    if (this.initialized || this.disposed) return;

    await this.ensureRendererInitialized(onInitProgress);
    if (this.disposed) return;

    onInitProgress?.('Fizik motoru ve 3D sahne hazırlanıyor…', 35);
    await this.physics.init({ x: 0, y: 12, z: 30 });
    if (this.disposed) return;

    // Create 3D Drone Model (auto-checks /models/drone.glb or builds procedural carbon 5" X-frame)
    this.droneModel = await createDroneModel();
    if (this.disposed) {
      this.droneModel.dispose();
      this.droneModel = null;
      return;
    }
    this.droneModel.setCustomYawDeg(this.settings.customDroneYawDeg ?? 0);
    this.droneModel.setEffectsScene(this.scene);
    this.droneModel.root.visible = false;
    this.scene.add(this.droneModel.root);
    this.calibrateAircraftMaterials(this.droneModel.root);
    this.applySceneAnisotropy(this.droneModel.root);

    onInitProgress?.('Harita ve ses kütüphanesi yükleniyor…', 65);
    await Promise.all([
      this.audio.prebakeWeaponSounds(),
      this.loadMap({ kind: 'preset', id: 'military_valley' }),
    ]);
    if (this.disposed) return;
    onInitProgress?.('Hazır', 100);

    this.physics.setCollisionCallback((impactSpeed, angleFactor) => {
      // Isolate Jet & SİHA collisions strictly from DroneController (prevents analog static leak)
      if (this.isFixedWingActive) {
        if (this.phase !== 'playing' || this.replay.isActive()) return;
        const strength = clamp((impactSpeed - 4) / 36, 0.12, 1);
        this.cameraShake = Math.min(1.0, this.cameraShake + strength * 0.7);
        this.audio.playImpact(strength * 0.85);
        if (this.platformCategory === 'jet' && this.difficulty === 'realistic' && impactSpeed > 18) {
          const pose = this.physics.getDronePose();
          this.crashFlightTimeSec = this.fixedWing.getFlightTimeSec();
          this.replay.forceRecordSample(
            this.buildCurrentReplaySample(pose, pose.linvel.length() * 3.6)
          );
          this.kamikaze.triggerExplosionVisual(pose.position.x, pose.position.y, pose.position.z, 1.25);
          this.audio.playWeaponSound('explosion_kamikaze', 1.1, pose.position);
          this.replay.recordExplosion(pose.position.x, pose.position.y, pose.position.z, 1.25, 'explosion_kamikaze');
          this.crashRecordTailTimer = 1.2;
          this.audio.silenceAll();
          this.controller.setMotorsArmed(false);
          this.setPhase('crashed');
          this.input.setPlaying(false);
          this.input.exitPointerLock();
          this.emitTelemetryNow();
        }
        return;
      }

      if (this.mode === 'kamikaze') {
        if (this.phase !== 'playing' || this.replay.isActive() || this.kamikazeRespawnCamTimer > 0) return;
        if (this.difficulty === 'easy') {
          if (impactSpeed >= 1.8) {
            const strength = clamp((impactSpeed - 1.5) / 22, 0.08, 1);
            this.cameraShake = Math.min(1.0, this.cameraShake + strength * 0.55);
            this.audio.playImpact(strength * 0.75);
          }
          return;
        }
        this.controller.handleCollision(impactSpeed, angleFactor);
        return;
      }

      if (this.difficulty === 'easy') {
        if (impactSpeed >= 1.8) {
          const strength = clamp((impactSpeed - 1.5) / 22, 0.08, 1);
          this.cameraShake = Math.min(1.0, this.cameraShake + strength * 0.55);
          this.audio.playImpact(strength * 0.75);
        }
        return;
      }
      this.controller.handleCollision(impactSpeed, angleFactor);
    });

    this.controller.setCallbacks({
      onImpact: (strength) => {
        if (this.isFixedWingActive) return;
        this.cameraShake = Math.min(1.0, this.cameraShake + strength * 0.85);
        this.audio.playImpact(strength);
        this.emitTelemetryNow();
      },
      onCrash: () => {
        if (this.isFixedWingActive) return;
        if (this.replay.isActive()) {
          this.exitReplay();
        }
        if (this.mode === 'kamikaze' && this.kamikazeRespawnCamTimer <= 0) {
          this.handleKamikazeCrash();
          return;
        }
        const pose = this.physics.getDronePose();
        this.crashFlightTimeSec = this.controller.getFlightTimeSec();
        this.replay.forceRecordSample(
          this.buildCurrentReplaySample(pose, pose.linvel.length() * 3.6)
        );
        this.crashRecordTailTimer = 1.2;
        this.audio.silenceAll();
        this.setPhase('crashed');
        this.input.setPlaying(false);
        this.input.exitPointerLock();
        this.emitTelemetryNow();
      },
    });

    // Input is already attached inside ensureRendererInitialized()
    this.input.setCallbacks({
      onRestart: () => {
        if (
          this.phase === 'playing' ||
          this.phase === 'paused' ||
          this.phase === 'crashed' ||
          this.phase === 'target_destroyed'
        ) {
          this.restart();
        }
      },
      onPause: () => {
        if (this.replayExportActive) {
          this.cancelReplayExport();
          return;
        }
        if (this.replayExportStatus === 'error' || this.replayExportStatus === 'completed') {
          this.dismissReplayExportOverlay();
          return;
        }
        if (this.replay.isActive()) {
          this.exitReplay();
          return;
        }
        if (this.phase === 'playing') {
          this.pause();
        } else if (this.phase === 'paused') {
          this.resume();
        }
      },
      onToggleFlightMode: () => {
        if (this.phase === 'playing' && !this.replay.isActive()) {
          this.toggleFlightMode();
        }
      },
      onSaveSpawn: () => {
        if (this.phase === 'playing' && !this.replay.isActive()) {
          this.saveCurrentSpawn();
        }
      },
      onCycleLighting: () => {
        if (this.phase === 'playing') {
          this.cycleLighting();
        }
      },
      onToggleHeadlight: () => {
        if (this.phase === 'playing') {
          this.toggleHeadlight();
        }
      },
      onCycleCamera: () => {
        if (this.phase === 'playing' || this.replay.isActive()) {
          this.cycleCameraMode();
        }
      },
      onAdjustCameraTilt: (deltaDeg) => {
        if (this.phase === 'playing') {
          this.adjustCameraTilt(deltaDeg);
        }
      },
      onToggleReplay: () => {
        if (this.phase === 'playing' || this.phase === 'crashed') {
          this.toggleReplay();
        }
      },
      onToggleReplayPause: () => {
        if ((this.phase === 'playing' || this.phase === 'crashed') && this.replay.isActive()) {
          this.toggleReplayPause();
        }
      },
      onToggleGimbal: () => {
        if (
          this.phase === 'playing' &&
          (this.mode === 'siha' || this.aircraftId === 'mq9_reaper') &&
          !this.replay.isActive()
        ) {
          this.toggleGimbalCamera();
        }
      },
      onCycleGimbalZoom: () => {
        if (this.phase === 'playing' && this.cameraMode === 'gimbal' && !this.replay.isActive()) {
          this.cycleGimbalZoom();
        }
      },
      onCycleOpticalZoom: () => {
        if (this.phase === 'playing' && !this.replay.isActive()) {
          this.cycleOpticalZoom();
        }
      },
      onToggleFlir: () => {
        if (
          this.phase === 'playing' &&
          (this.mode === 'siha' || this.isFixedWingActive) &&
          !this.replay.isActive()
        ) {
          this.toggleFlir();
        }
      },
      onLockTarget: () => {
        if (this.phase === 'playing' && !this.replay.isActive()) {
          this.lockAircraftTarget();
        }
      },
      onToggleLoiter: () => {
        if (
          this.phase === 'playing' &&
          this.aircraftId === 'mq9_reaper' &&
          !this.replay.isActive()
        ) {
          this.toggleLoiter();
        }
      },
      onToggleLaser: () => {
        if (this.phase === 'playing' && !this.replay.isActive()) {
          if (this.cameraMode === 'gimbal' && (this.mode === 'siha' || this.aircraftId === 'mq9_reaper')) {
            this.toggleLaser();
          } else if (this.isFixedWingActive) {
            this.deployAircraftFlares();
          }
        }
      },
      onDeployFlares: () => {
        if (this.phase === 'playing' && this.isFixedWingActive && !this.replay.isActive()) {
          this.deployAircraftFlares();
        }
      },
      onCycleWeapon: () => {
        if (this.phase === 'playing' && this.isFixedWingActive && !this.replay.isActive()) {
          const spec = this.ballistics.selectWeapon('next');
          if (spec) {
            this.statusBanner = `SİLAH: ${spec.label.toUpperCase()}`;
            this.statusBannerTimer = 1.6;
            this.emitTelemetryNow();
          }
        }
      },
      onSelectWeaponSlot: (idx: number) => {
        if (this.phase === 'playing' && this.isFixedWingActive && !this.replay.isActive()) {
          const spec = this.ballistics.selectWeapon(idx);
          if (spec) {
            this.statusBanner = `SİLAH: ${spec.label.toUpperCase()}`;
            this.statusBannerTimer = 1.6;
            this.emitTelemetryNow();
          }
        }
      },
      onDropBomb: () => {
        if (this.phase === 'playing' && !this.replay.isActive()) {
          if (this.isFixedWingActive) {
            this.fireAircraftWeapon(false);
          } else if (this.mode === 'siha') {
            this.dropSihaBomb();
          }
        }
      },
      onToggleHud: () => {
        this.toggleHud();
      },
      onWheelZoom: (deltaY: number) => {
        if (this.phase !== 'playing' && !this.replay.isActive()) return;
        const normDelta = clamp(deltaY, -180, 180) / 100;
        if (this.cameraMode === 'gimbal') {
          const prevZoom = this.gimbalZoom;
          this.opticalZoomLevel = clamp(this.opticalZoomLevel - normDelta * 0.14, 0, 1);
          const zoomFov = THREE.MathUtils.lerp(58, 9, this.opticalZoomLevel);
          this.gimbalZoom = zoomFov <= 13 ? 8 : zoomFov <= 32 ? 4 : 1;
          if (this.gimbalZoom !== prevZoom) {
            this.emitTelemetryNow();
          }
        } else {
          this.opticalZoomLevel = clamp(this.opticalZoomLevel - normDelta * 0.14, -0.15, 1.0);
        }
      },
      onPointerLockChange: () => {
        this.emitTelemetryNow();
      },
      onUserGesture: () => {
        this.audio.unlock();
      },
    });

    window.addEventListener('resize', this.boundResize);

    this.syncMobileCombatAssist();
    this.initialized = true;
    this.lastFrameTime = performance.now();
    this.emitTelemetryNow();
    this.startLoop();
  }

  public async loadMap(source: MapSource): Promise<void> {
    if (this.disposed) return;

    const statusText =
      source.kind === 'custom'
        ? `${source.name} yükleniyor...`
        : 'Harita yükleniyor...';
    this.callbacks.onMapLoadingChange?.(true, statusText);

    try {
      const visual = this.getMapVisualSettings();
      const nextMap = await loadMapAsset(this.scene, source, visual);

      if (this.disposed) {
        nextMap.dispose();
        return;
      }

      if (this.currentMap) {
        this.currentMap.dispose();
      }

      this.currentMap = nextMap;
      this.currentMapSource = source;
      this.currentMapName = nextMap.name;
      this.activeSpawnPoint = { ...nextMap.spawnPoint };
      this.statusBannerTimer = 0;

      nextMap.setVisualSettings(visual);
      this.applySceneAnisotropy(this.scene);

      this.physics.loadMapColliders(nextMap.boxColliders, nextMap.trimeshColliders);
      this.physics.resetDrone(this.activeSpawnPoint, 0);
      this.replay.reset();
      this.currentReplayFrame = null;
      this.chaseInitialized = false;

      this.emitTelemetryNow();
    } finally {
      this.callbacks.onMapLoadingChange?.(false);
    }
  }

  public setDifficulty(mode: DifficultyMode): void {
    this.difficulty = mode === 'easy' ? 'easy' : 'realistic';
    this.settings = { ...this.settings, difficulty: this.difficulty };
    this.applyModePhysics(this.mode);
    this.emitTelemetryNow();
  }

  public getDifficulty(): DifficultyMode {
    return this.difficulty;
  }

  private teardownActiveSession(): void {
    if (this.replayExportActive) {
      this.finishReplayExport(true);
    }
    if (this.replay.isActive()) {
      this.replay.exitReplay();
    }
    this.replay.reset();
    this.currentReplayFrame = null;
    this.replayEnteredFromCrash = false;
    this.crashRecordTailTimer = 0;
    this.crashFlightTimeSec = 0;
    this.replayCameraOverridden = false;
    this.replayLastPlaybackTime = 0;
    this.lastReplayGunshotTime = -1;
    this.replayExportStatus = 'idle';
    this.replayExportClipDurationSec = 0;
    this.replayExportEtaSec = null;
    this.replayExportStage = undefined;
    this.replayExportStageLabel = undefined;
    this.replayExportFallbackNotice = undefined;
    this.replayExportError = undefined;
    this.replayExportDismissTimer = 0;
    this.liveHudHiddenBeforeReplay = false;

    this.audio.silenceAll();
    this.ballistics.clear();
    this.kamikaze.clear();
    this.sihaHologram.setVisible(false);
    this.droneModel?.clearTrails();

    // Restore any cockpit mesh/material transparency overrides before swapping aircraft models
    const prevFixedWing = this.isFixedWingActive;
    this.isFixedWingActive = false;
    this.cameraMode = 'chase';
    this.updateCockpitMeshVisibility();
    this.isFixedWingActive = prevFixedWing;

    this.fixedWing.resetState();
    this.flightMaxG = 1.0;
    this.flightPeakMach = 0;
    this.flightPeakKts = 0;
    this.freeLookYawRad = 0;
    this.freeLookPitchRad = 0;
    this.opticalZoomLevel = 0;
    this.combatFeedback = { fireSeq: 0, hitSeq: 0, killSeq: 0, lockSeq: 0 };
    this.lastFireFeedbackTime = 0;
    this.gLocStrain = 0;
    this.heatHazeLevel = 0;
    this.motionBlurLevel = 0;
    this.kamikazeHitPending = false;
    this.kamikazeHitDelayTimer = 0;
    this.kamikazeRespawnCamTimer = 0;
    this.kamikazePendingAction = null;
    this.kamikazeMissionOutcome = 'in_progress';
    this.slowMoTimer = 0;

    this.gimbalZoom = 1;
    this.gimbalYawOffset = 0;
    this.gimbalPitchDeg = -62;
    this.flirEnabled = false;
    this.laserEnabled = true;
    this.laserTargetDistM = 0;
    this.headlightOn = false;
    this.headlight.visible = false;

    this.cameraShake = 0;
    this.dynPitchOffset = 0;
    this.dynRollOffset = 0;
    this.chaseInitialized = false;
    this.statusBannerTimer = 0;

    this.input.setReplayActive(false);
    this.input.reset();
  }

  private handleKamikazeCrash(): void {
    const pose = this.physics.getDronePose();
    this.crashFlightTimeSec = this.controller.getFlightTimeSec();
    this.kamikazeDronesRemaining = Math.max(0, this.kamikazeDronesRemaining - 1);
    this.replay.forceRecordSample(
      this.buildCurrentReplaySample(pose, pose.linvel.length() * 3.6)
    );
    this.kamikaze.triggerExplosionVisual(pose.position.x, pose.position.y, pose.position.z, 1.0);
    this.replay.recordExplosion(pose.position.x, pose.position.y, pose.position.z, 1.0, 'explosion_kamikaze');
    this.audio.playWeaponSound('explosion_kamikaze', 0.95, pose.position);
    this.cameraShake = 1.3;
    this.controller.setMotorsArmed(false);
    if (this.droneModel) {
      this.droneModel.root.visible = false;
    }

    const targetsLeft = this.kamikaze.getRemainingTargetCount();
    this.kamikazeImpactOrbitAngle = Math.atan2(
      this.camera.position.x - pose.position.x,
      this.camera.position.z - pose.position.z
    );
    this.kamikazeRespawnCamTimer = 1.6;
    if (this.kamikazeDronesRemaining > 0 && targetsLeft > 0) {
      this.kamikazePendingAction = 'respawn';
      this.kamikazeMissionOutcome = 'in_progress';
      this.statusBanner = `DRONE KAYBI · ${this.kamikazeDronesRemaining}/${this.kamikazeDronesTotal} KALDI`;
    } else {
      this.kamikazePendingAction = 'failed';
      this.kamikazeMissionOutcome = 'failed';
      this.statusBanner = 'GÖREV BAŞARISIZ · DRONE HAKKI BİTTİ';
    }
    this.statusBannerTimer = 1.8;
    this.emitTelemetryNow();
  }

  private respawnKamikazeDrone(): void {
    const restit = this.difficulty === 'easy' ? 0.72 : 0.16;
    const frict = this.difficulty === 'easy' ? 0.2 : 0.55;
    this.physics.resetBodyFull(this.activeSpawnPoint, 0, {
      gravityY: -16.2,
      linearDamping: 0.0,
      angularDamping: 0.35,
      restitution: restit,
      friction: frict,
    });
    this.kamikaze.resetPrevDronePos();
    this.controller.respawnPreservingTime();
    this.input.configureForPlatform(
      'kamikaze',
      false,
      this.controller.getHoverThrottle(),
      this.controller.getHoverThrottle()
    );
    this.cameraShake = 0;
    this.dynPitchOffset = 0;
    this.dynRollOffset = 0;
    this.chaseInitialized = false;
    if (this.droneModel) {
      this.droneModel.root.visible = true;
      const pose = this.physics.getDronePose();
      this.droneModel.root.position.copy(pose.position);
      this.droneModel.root.quaternion.copy(pose.quaternion);
    }
    this.statusBanner = `YENİ DRONE · ${this.kamikazeDronesRemaining}/${this.kamikazeDronesTotal}`;
    this.statusBannerTimer = 1.8;
    this.emitTelemetryNow();
  }

  private yieldAnimationFrame(): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = window.setTimeout(finish, 34);
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          window.clearTimeout(timer);
          finish();
        });
      }
    });
  }

  private delayMs(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (typeof window !== 'undefined') {
        window.setTimeout(resolve, ms);
      } else {
        setTimeout(resolve, ms);
      }
    });
  }

  private applySceneAnisotropy(root: THREE.Object3D = this.scene): void {
    if (!this.renderer || !this.renderer.hasInitialized()) return;
    const maxAniso = Math.min(8, this.renderer.getMaxAnisotropy());
    if (maxAniso <= 1) return;
    applyPbrCacheAnisotropy(maxAniso);
    const texKeys = [
      'map',
      'normalMap',
      'roughnessMap',
      'metalnessMap',
      'bumpMap',
      'aoMap',
      'emissiveMap',
    ] as const;

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (!mat) continue;
        const matRecord = mat as unknown as Record<string, unknown>;
        for (const key of texKeys) {
          const tex = matRecord[key];
          if (tex instanceof THREE.Texture && tex.anisotropy < maxAniso) {
            tex.anisotropy = maxAniso;
            if (tex.image != null) {
              tex.needsUpdate = true;
            }
          }
        }
      }
    });
  }

  public async startGame(
    mode: GameMode,
    mapSource?: MapSource,
    difficultyOrFlightMode?: DifficultyMode | FlightMode,
    initialFlightMode?: FlightMode,
    requestedAircraftId?: AircraftId,
    onLaunchProgress?: (stage: string, progress: number) => void
  ): Promise<void> {
    if (!this.initialized || this.disposed) return;

    this.teardownActiveSession();

    onLaunchProgress?.('Grafik motoru başlatılıyor…', 6);
    await this.ensureRendererInitialized(onLaunchProgress);
    if (this.disposed) return;

    await this.audio.prewarmForFlight(onLaunchProgress);
    if (this.disposed) return;

    if (difficultyOrFlightMode === 'easy' || difficultyOrFlightMode === 'realistic') {
      this.difficulty = difficultyOrFlightMode;
      this.settings = { ...this.settings, difficulty: this.difficulty };
    }
    const resolvedFlightMode: FlightMode | undefined =
      difficultyOrFlightMode === 'ACRO' || difficultyOrFlightMode === 'ANGLE'
        ? difficultyOrFlightMode
        : initialFlightMode;

    onLaunchProgress?.("GPU shader'ları derleniyor…", 72);
    if (onLaunchProgress) {
      await this.yieldAnimationFrame();
      if (this.disposed) return;
    }

    if (mapSource && !isSameMapSource(this.currentMapSource, mapSource)) {
      await this.loadMap(mapSource);
      if (this.disposed) return;
    }

    if (!this.currentMap) return;
    onLaunchProgress?.("GPU shader'ları derleniyor…", 80);

    const resolvedAircraftId: AircraftId =
      requestedAircraftId ??
      (mode === 'kamikaze'
        ? 'switchblade600'
        : mode === 'siha'
          ? 'mq9_reaper'
          : mode === 'jet'
            ? 'f16c'
            : 'drone');

    this.aircraftId = resolvedAircraftId;
    const entry = AIRCRAFT_CATALOG[resolvedAircraftId];
    this.platformCategory = entry.category;
    this.isFixedWingActive = entry.isFixedWing;
    this.mode = mode;

    // Immediately switch isolated audio bus for this platform
    this.audio.configureProfile(getAudioProfileForAircraft(resolvedAircraftId), resolvedAircraftId);

    if (this.droneModel && !this.droneModel.isCustomModel) {
      await this.droneModel.loadAircraft(resolvedAircraftId);
      if (this.disposed) return;
      this.droneModel.clearTrails();
      this.calibrateAircraftMaterials(this.droneModel.root);
      this.applySceneAnisotropy(this.droneModel.root);
    }
    onLaunchProgress?.("GPU shader'ları derleniyor…", 86);

    this.applyModePhysics(mode);
    this.syncMobileCombatAssist();

    const hasGroundTargets =
      mode === 'kamikaze' || mode === 'siha' || mode === 'jet' || this.isFixedWingActive;

    if (hasGroundTargets) {
      this.kamikaze.spawnTargets(
        this.activeSpawnPoint,
        this.currentMap.boxColliders,
        this.droneModel ? [this.droneModel.root] : [],
        mode === 'siha' || mode === 'jet' || this.isFixedWingActive,
        this.currentMap.targetZones ?? []
      );
    } else {
      this.kamikaze.clear();
    }

    if (mode === 'kamikaze') {
      const targetTotal = Math.max(1, this.kamikaze.getTargetCount());
      this.kamikazeDronesTotal = targetTotal + 2;
      this.kamikazeDronesRemaining = this.kamikazeDronesTotal;
      this.kamikazeMissionOutcome = 'in_progress';
    } else {
      this.kamikazeDronesTotal = 0;
      this.kamikazeDronesRemaining = 0;
      this.kamikazeMissionOutcome = 'in_progress';
    }

    // Platform-appropriate default camera
    this.cameraMode = this.isFixedWingActive ? 'chase' : 'fpv';
    this.preGimbalCameraMode = this.cameraMode;
    this.updateLensPassForCamera();

    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.controller.reset(mode, resolvedFlightMode);

    if (this.isFixedWingActive) {
      const fwSpec = this.fixedWing.configure(resolvedAircraftId);
      this.ballistics.configureForAircraft(resolvedAircraftId);
      this.input.configureForPlatform(
        this.platformCategory,
        true,
        this.fixedWing.getThrottle(),
        this.controller.getHoverThrottle()
      );

      const spawnPos = {
        x: this.activeSpawnPoint.x,
        y: Math.max(this.activeSpawnPoint.y + fwSpec.spawnAltitudeM, fwSpec.spawnAltitudeM),
        z: this.activeSpawnPoint.z + 220,
      };
      this.physics.resetBodyFull(spawnPos, 0, {
        gravityY: -9.81,
        linearDamping: 0.0,
        angularDamping: 0.35,
        restitution: 0.25,
        friction: 0.45,
        initialLinvel: { x: 0, y: 0, z: -fwSpec.cruiseSpeedMs },
      });
    } else {
      this.ballistics.clear();
      this.input.configureForPlatform(
        this.platformCategory,
        false,
        this.controller.getHoverThrottle(),
        this.controller.getHoverThrottle()
      );
      const restit = this.difficulty === 'easy' || mode === 'training' ? 0.72 : 0.16;
      const frict = this.difficulty === 'easy' || mode === 'training' ? 0.2 : 0.55;
      const spawnPos =
        mode === 'siha'
          ? {
              x: this.activeSpawnPoint.x,
              y: Math.max(this.activeSpawnPoint.y + 24, 34),
              z: this.activeSpawnPoint.z,
            }
          : this.activeSpawnPoint;
      this.physics.resetBodyFull(spawnPos, 0, {
        gravityY: -16.2,
        linearDamping: 0.0,
        angularDamping: 0.35,
        restitution: restit,
        friction: frict,
      });
      this.kamikaze.resetPrevDronePos();
    }

    this.currentFov = clamp(this.settings.fov, 85, 120);
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();

    if (this.droneModel) {
      this.droneModel.root.visible = true;
      const pose = this.physics.getDronePose();
      this.droneModel.root.position.copy(pose.position);
      this.droneModel.root.quaternion.copy(pose.quaternion);
    }
    this.updateCockpitMeshVisibility();

    this.headlight.visible = this.headlightOn;

    const initialPose = this.getActiveRenderPose();
    this.updateActiveCamera(
      0.016,
      initialPose.position,
      initialPose.quaternion,
      initialPose.speedKmh
    );

    this.applySceneAnisotropy(this.scene);
    if (onLaunchProgress) {
      await this.yieldAnimationFrame();
      if (this.disposed) return;
    }

    if (this.renderer && this.renderer.hasInitialized()) {
      // Temporarily reveal all hidden first-shot VFX meshes (ballistics prototypes, muzzle flashes,
      // tracers, missile flames, flares, and explosion pools) so compileAsync & MRT pipeline
      // warm-up compile their shaders BEFORE the loading screen closes.
      const restoreBallistics = this.ballistics.prepareShaderPrewarm();
      const savedKamikaze: Array<{ obj: THREE.Object3D; visible: boolean; frustumCulled: boolean }> = [];
      const kamikazeRoot = this.scene.getObjectByName('kamikaze_root');
      if (kamikazeRoot) {
        kamikazeRoot.traverse((obj) => {
          if (obj instanceof THREE.Light) return;
          savedKamikaze.push({ obj, visible: obj.visible, frustumCulled: obj.frustumCulled });
          obj.visible = true;
          obj.frustumCulled = false;
        });
      }

      try {
        await this.renderer.compileAsync(this.scene, this.camera);
        if (this.disposed) return;
        // Execute 1 MRT warm-up pass so GTAO normal MRT + Bloom + NodeMaterial pipelines compile too
        if (this.renderPipeline) {
          this.renderPipeline.render();
        }
      } finally {
        restoreBallistics();
        for (const entry of savedKamikaze) {
          entry.obj.visible = entry.visible;
          entry.obj.frustumCulled = entry.frustumCulled;
        }
      }

      if (this.disposed) return;
      // Render 1 clean frame with all VFX hidden again so canvas underneath overlay is pristine
      if (this.renderPipeline) {
        this.renderPipeline.render();
      } else {
        this.renderer.render(this.scene, this.camera);
      }
    }
    onLaunchProgress?.("GPU shader'ları derleniyor…", 94);
    if (onLaunchProgress) {
      await this.yieldAnimationFrame();
      if (this.disposed) return;
    }

    onLaunchProgress?.('Uçuşa hazır', 100);
    if (onLaunchProgress) {
      await this.delayMs(100);
      if (this.disposed) return;
    }

    this.drsScale = 1.0;
    this.emaFrameMs = 16.67;
    this.drsCooldownSec = 1.2;
    this.drsHighLoadSec = 0;
    this.drsLowLoadSec = 0;
    this.applyDrsPixelRatio();
    this.lastFrameTime = performance.now();

    this.setPhase('playing');
    this.input.setPlaying(true);
    this.input.requestPointerLock();
    this.emitTelemetryNow();
  }

  public toggleFlightMode(): FlightMode {
    const next = this.controller.toggleFlightMode();
    this.emitTelemetryNow();
    return next;
  }

  public cycleCameraMode(): CameraMode {
    const order = this.isFixedWingActive ? FIXED_WING_CAMERA_ORDER : CAMERA_ORDER;
    const baseMode = this.cameraMode === 'gimbal' ? this.preGimbalCameraMode : this.cameraMode;
    const idx = order.indexOf(baseMode);
    const next = order[(idx >= 0 ? idx + 1 : 0) % order.length];
    this.cameraMode = next;
    this.freeLookYawRad = 0;
    this.freeLookPitchRad = 0;
    if (this.replay.isActive()) {
      this.replayCameraOverridden = true;
    }
    if (next === 'chase') {
      this.chaseInitialized = false;
    }
    this.updateLensPassForCamera();
    this.updateCockpitMeshVisibility();

    const activePose = this.getActiveRenderPose();
    this.updateActiveCamera(0.016, activePose.position, activePose.quaternion, activePose.speedKmh);

    this.statusBanner =
      this.isFixedWingActive && next === 'fpv' ? 'KAMERA: KOKPİT' : CAMERA_BANNERS[next];
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
    return next;
  }

  public toggleGimbalCamera(): CameraMode {
    if (this.cameraMode === 'gimbal') {
      this.cameraMode = this.preGimbalCameraMode;
    } else {
      this.preGimbalCameraMode = this.cameraMode;
      this.cameraMode = 'gimbal';
    }
    this.freeLookYawRad = 0;
    this.freeLookPitchRad = 0;
    this.opticalZoomLevel = 0;
    this.combatFeedback = { fireSeq: 0, hitSeq: 0, killSeq: 0, lockSeq: 0 };
    this.lastFireFeedbackTime = 0;
    this.gLocStrain = 0;
    this.heatHazeLevel = 0;
    this.motionBlurLevel = 0;
    this.updateLensPassForCamera();
    this.updateCockpitMeshVisibility();

    const activePose = this.getActiveRenderPose();
    this.updateActiveCamera(0.016, activePose.position, activePose.quaternion, activePose.speedKmh);

    this.statusBanner = CAMERA_BANNERS[this.cameraMode];
    this.statusBannerTimer = 1.8;
    this.emitTelemetryNow();
    return this.cameraMode;
  }

  public cycleGimbalZoom(): GimbalZoom {
    this.gimbalZoom = this.gimbalZoom === 1 ? 4 : this.gimbalZoom === 4 ? 8 : 1;
    this.opticalZoomLevel = this.gimbalZoom === 8 ? 1 : this.gimbalZoom === 4 ? 0.816 : 0;
    this.statusBanner = `GİMBAL ZOOM: ${this.gimbalZoom}X`;
    this.statusBannerTimer = 1.4;
    this.emitTelemetryNow();
    return this.gimbalZoom;
  }

  public cycleOpticalZoom(): void {
    if (this.cameraMode === 'gimbal') {
      this.cycleGimbalZoom();
      return;
    }
    const nextLevel =
      this.opticalZoomLevel < 0.25 ? 0.5 : this.opticalZoomLevel < 0.85 ? 1.0 : 0;
    this.opticalZoomLevel = nextLevel;
    const label = nextLevel === 0 ? '1X' : nextLevel < 0.85 ? '2X' : '4X';
    this.statusBanner = `OPTİK ZOOM: ${label}`;
    this.statusBannerTimer = 1.4;
    this.emitTelemetryNow();
  }

  public toggleFlir(): boolean {
    this.flirEnabled = !this.flirEnabled;
    this.updateLensPassForCamera();
    this.statusBanner = this.flirEnabled ? 'SENSÖR: FLIR TERMAL' : 'SENSÖR: EO OPTİK';
    this.statusBannerTimer = 1.6;
    this.emitTelemetryNow();
    return this.flirEnabled;
  }

  public lockAircraftTarget(): void {
    if (this.phase !== 'playing' || this.replay.isActive()) return;
    if (this.cameraMode === 'gimbal' && (this.mode === 'siha' || this.aircraftId === 'mq9_reaper')) {
      this.laserEnabled = true;
      this.combatFeedback.lockSeq += 1;
      this.audio.playTargetLock();
      triggerHaptic(15);
      this.statusBanner = 'LAZER HEDEF KİLİDİ AKTİF';
      this.statusBannerTimer = 1.5;
      this.emitTelemetryNow();
      return;
    }
    if (!this.isFixedWingActive) return;
    const pose = this.physics.getDronePose();
    const res = this.ballistics.cycleOrAcquireTargetLock(pose.position, pose.quaternion);
    if (res.locked) {
      this.combatFeedback.lockSeq += 1;
      this.audio.playTargetLock();
      triggerHaptic(15);
      this.statusBanner = res.switchedWeaponLabel
        ? `KİLİT: ${res.distanceM ?? 0}M · ${res.switchedWeaponLabel.toUpperCase()}`
        : `HEDEF KİLİTLENDİ · ${res.distanceM ?? 0}M`;
    } else {
      this.statusBanner = 'MENZİLDE HEDEF YOK';
    }
    this.statusBannerTimer = 1.5;
    this.emitTelemetryNow();
  }

  private syncMobileCombatAssist(): void {
    const isMobile = detectTouchDevice();
    this.ballistics.setMobileAssist(isMobile);
    this.kamikaze.setMobileAssist(isMobile);
  }

  private recordFireFeedback(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastFireFeedbackTime < 90) return;
    this.lastFireFeedbackTime = now;
    this.combatFeedback.fireSeq += 1;
    triggerHaptic(15);
  }

  public toggleLaser(): boolean {
    this.laserEnabled = !this.laserEnabled;
    this.statusBanner = this.laserEnabled ? 'LAZER: AKTİF' : 'LAZER: KAPALI';
    this.statusBannerTimer = 1.4;
    this.emitTelemetryNow();
    return this.laserEnabled;
  }

  public toggleLoiter(): void {
    const pose = this.physics.getDronePose();
    const targets = this.kamikaze.getLivingTargets();
    const targetPos = targets.length > 0 ? targets[0].position : undefined;
    const next = this.fixedWing.toggleLoiter(pose.position, targetPos);
    this.statusBanner = next === 'LOITER' ? 'OTOPİLOT: LOITER YÖRÜNGE' : 'OTOPİLOT: CRUISE MANUEL';
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
  }

  public deployAircraftFlares(): void {
    if (!this.isFixedWingActive || this.phase !== 'playing') return;
    if (this.ballistics.deployFlares()) {
      this.statusBanner = 'KARŞI TEDBİR: FLARE SALVO';
      this.statusBannerTimer = 1.4;
      this.emitTelemetryNow();
    }
  }

  public fireAircraftWeapon(continuousGunOnly: boolean): void {
    if (!this.isFixedWingActive || this.phase !== 'playing') return;
    const pose = this.physics.getDronePose();
    const firedList = this.ballistics.fire(
      pose.position,
      pose.quaternion,
      pose.linvel,
      continuousGunOnly
    );
    if (firedList.length > 0) {
      this.recordFireFeedback();
      for (const fired of firedList) {
        this.replay.recordProjectileFire(
          fired.spec.id,
          fired.spawnPos,
          fired.initVel,
          fired.targetPoint
        );
      }
      const first = firedList[0];
      if (first.spec.kind === 'gun') {
        this.audio.playWeaponSound(
          first.spec.id === 'gun_30mm' ? 'gun_30mm' : 'gun_20mm',
          1.0,
          first.spawnPos
        );
      } else if (first.spec.kind === 'missile') {
        this.audio.playWeaponSound(
          first.spec.id === 'maverick' ? 'missile_launch_heavy' : 'missile_launch_light',
          1.0,
          first.spawnPos
        );
        this.statusBanner = `${first.spec.label.toUpperCase()} ATEŞLENDİ`;
        this.statusBannerTimer = 1.4;
        this.emitTelemetryNow();
      } else {
        this.statusBanner = `${first.spec.label.toUpperCase()} BIRAKILDI`;
        this.statusBannerTimer = 1.4;
        this.audio.playWeaponSound('bomb_release', 0.75, first.spawnPos);
        this.emitTelemetryNow();
      }
    }
  }

  public dropSihaBomb(): void {
    if (this.mode !== 'siha' || this.phase !== 'playing' || this.kamikazeHitPending) return;
    const pose = this.physics.getDronePose();
    const drop = this.kamikaze.dropBomb(pose.position, pose.linvel);
    if (drop) {
      this.recordFireFeedback();
      this.replay.recordBombDrop(drop.x, drop.y, drop.z, drop.vx, drop.vy, drop.vz);
      this.audio.playWeaponSound('bomb_release', 0.55);
      this.statusBanner = 'MÜHİMMAT BIRAKILDI';
      this.statusBannerTimer = 1.2;
      this.emitTelemetryNow();
    }
  }

  public adjustCameraTilt(deltaDeg: number): number {
    const nextTilt = clamp(Math.round(this.settings.cameraTiltDeg + deltaDeg), 0, 60);
    this.settings = { ...this.settings, cameraTiltDeg: nextTilt };
    this.callbacks.onSettingsChange?.({ cameraTiltDeg: nextTilt });

    if (this.phase === 'playing') {
      const activePose = this.getActiveRenderPose();
      this.updateActiveCamera(0.016, activePose.position, activePose.quaternion, activePose.speedKmh);
    }

    this.statusBanner = `KAMERA AÇISI: ${nextTilt}°`;
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
    return nextTilt;
  }

  private buildCurrentReplaySample(
    pose: {
      position: THREE.Vector3;
      quaternion: THREE.Quaternion;
      linvel: THREE.Vector3;
    },
    speedKmh: number,
    overrides?: Partial<ReplaySampleInput>
  ): ReplaySampleInput {
    const angles = this.controller.computeEulerAnglesDeg(pose.quaternion);
    const ammoTuple = this.isFixedWingActive ? this.ballistics.getAmmoTuple() : [0, 0, 0, 0];
    const fwSnap = this.isFixedWingActive ? this.fixedWing.getTelemetrySnapshot() : null;
    return {
      position: pose.position,
      velocity: pose.linvel,
      quaternion: pose.quaternion,
      throttle: this.isFixedWingActive ? this.fixedWing.getThrottle() : this.controller.getThrottle(),
      speedKmh,
      altitudeM: Math.max(0, pose.position.y),
      pitchDeg: angles.pitchDeg,
      rollDeg: angles.rollDeg,
      headingDeg: angles.headingDeg,
      flightMode: this.controller.getFlightMode(),
      motorsArmed: this.controller.isMotorsArmed(),
      droneVisible: !this.kamikazeHitPending && this.kamikazeRespawnCamTimer <= 0,
      cameraMode: this.cameraMode,
      gimbalYaw: this.gimbalYawOffset,
      gimbalPitch: this.gimbalPitchDeg,
      gimbalZoom: this.gimbalZoom,
      flirEnabled: this.flirEnabled,
      laserActive: this.cameraMode === 'gimbal' && this.laserEnabled && this.laserTargetDistM > 0,
      laserDistM: this.laserTargetDistM,
      afterburner: this.isFixedWingActive ? this.fixedWing.getAfterburner() : 0,
      gForce: fwSnap ? fwSnap.gForce : 1,
      aoaDeg: fwSnap ? fwSnap.aoaDeg : 0,
      mach: fwSnap ? fwSnap.mach : 0,
      airspeedKts: fwSnap ? fwSnap.airspeedKts : speedKmh / 1.852,
      stallWarning: fwSnap ? fwSnap.stallWarning : false,
      sihaFlightMode: fwSnap ? fwSnap.sihaFlightMode : 'CRUISE',
      activeWeaponIdx: this.isFixedWingActive ? this.ballistics.getActiveSlotIndex() : 0,
      ammo0: ammoTuple[0],
      ammo1: ammoTuple[1],
      ammo2: ammoTuple[2],
      ammo3: ammoTuple[3],
      kamikazeDestroyed: this.kamikaze.getDestroyedCount(),
      kamikazeDronesRem: this.kamikazeDronesRemaining,
      sihaDestroyed: this.kamikaze.getDestroyedCount(),
      ...overrides,
    };
  }

  private buildReplayExportState(): ReplayExportState {
    return {
      status: this.replayExportStatus,
      recording: this.replayExportActive,
      resolution: this.replayExportResolution,
      fps: this.replayExportFps,
      format: this.replayExportFormat,
      range: this.replayExportRange,
      clipDurationSec: this.replayExportClipDurationSec,
      progress: this.replayExportActive
        ? clamp(this.replayExportProgress, 0, 1)
        : this.replayExportStatus === 'completed'
          ? 1
          : 0,
      etaSec: this.replayExportEtaSec,
      stage: this.replayExportStage,
      stageLabel: this.replayExportStageLabel,
      fallbackNotice: this.replayExportFallbackNotice,
      error: this.replayExportError,
    };
  }

  private dismissReplayExportOverlay(): void {
    this.replayExportDismissTimer = 0;
    this.replayExportStatus = 'idle';
    this.replayExportClipDurationSec = 0;
    this.replayExportEtaSec = null;
    this.replayExportStage = undefined;
    this.replayExportStageLabel = undefined;
    this.replayExportFallbackNotice = undefined;
    this.replayExportError = undefined;
    this.replayExportProgress = 0;
    this.emitTelemetryNow();
  }

  public toggleReplay(): void {
    if (this.phase !== 'playing' && this.phase !== 'crashed') return;

    if (this.replay.isActive()) {
      this.exitReplay();
      return;
    }

    if (this.phase === 'crashed' && this.crashRecordTailTimer > 0) {
      const padFrames = Math.min(72, Math.ceil(this.crashRecordTailTimer * 60));
      const pose = this.physics.getDronePose();
      const staticSample = this.buildCurrentReplaySample(pose, 0, {
        motorsArmed: false,
        throttle: 0,
        afterburner: 0,
        speedKmh: 0,
      });
      for (let i = 0; i < padFrames; i++) {
        this.replay.forceRecordSample(staticSample);
      }
      this.crashRecordTailTimer = 0;
    }

    if (!this.replay.startReplay()) {
      this.statusBanner = 'TEKRAR VERİSİ YOK';
      this.statusBannerTimer = 1.5;
      this.emitTelemetryNow();
      return;
    }

    this.replayEnteredFromCrash = this.phase === 'crashed';
    this.liveHudHiddenBeforeReplay = this.hudHidden;
    this.hudHidden = false;
    this.input.setReplayActive(true);
    this.input.exitPointerLock();
    this.replayCameraOverridden = false;
    this.replayLastPlaybackTime = 0;
    this.replayExportStatus = 'idle';
    this.replayExportClipDurationSec = 0;
    this.replayExportEtaSec = null;
    this.replayExportStage = undefined;
    this.replayExportStageLabel = undefined;
    this.replayExportFallbackNotice = undefined;
    this.replayExportError = undefined;
    this.replayExportDismissTimer = 0;
    this.kamikaze.setLiveBombsVisible(false);
    this.kamikaze.clearReplayBombs();
    this.kamikaze.resetExplosionPool();
    this.ballistics.setLiveProjectilesVisible(false);
    this.ballistics.clearReplayProjectiles();
    this.droneModel?.clearTrails();
    this.currentReplayFrame = this.replay.sampleAtCurrentTime();
    this.chaseInitialized = false;

    if (this.currentReplayFrame) {
      this.syncDroneAndCameraFromFrame(
        this.currentReplayFrame,
        0.016,
        this.replay.getPlaybackTimeSec()
      );
    }

    this.statusBanner = 'ANLIK TEKRAR';
    this.statusBannerTimer = 1.8;
    this.emitTelemetryNow();
  }

  public toggleHud(): boolean {
    if (this.phase !== 'playing' && !this.replay.isActive()) {
      return this.hudHidden;
    }
    this.hudHidden = !this.hudHidden;

    if (this.replay.isActive() && this.currentReplayFrame) {
      if (this.hudHidden) {
        this.sihaHologram.setVisible(false);
      }
      this.syncDroneAndCameraFromFrame(
        this.currentReplayFrame,
        0,
        this.replay.getPlaybackTimeSec()
      );
    } else if (this.hudHidden) {
      this.sihaHologram.setVisible(false);
      if (this.isFixedWingActive) {
        const pose = this.getActiveRenderPose();
        this.ballistics.computeCcip(
          pose.position,
          pose.quaternion,
          this.physics.getDronePose().linvel,
          false
        );
      } else if (this.mode === 'siha') {
        const pose = this.physics.getDronePose();
        this.kamikaze.updateCcipMarker(pose.position, pose.linvel, false);
      }
    }

    this.emitTelemetryNow();
    return this.hudHidden;
  }

  public toggleReplayPause(): void {
    if (!this.replay.isActive()) return;
    this.replay.togglePause();
    this.emitTelemetryNow();
  }

  public setReplayPaused(paused: boolean): void {
    if (!this.replay.isActive() || this.replayExportActive) return;
    this.replay.setPaused(paused);
    this.emitTelemetryNow();
  }

  public setReplayTrim(
    inProgress01: number,
    outProgress01: number,
    editedHandle?: 'in' | 'out'
  ): void {
    if (!this.replay.isActive() || this.replayExportActive) return;
    const { startSec, endSec } = this.replay.setTrimRange(
      inProgress01,
      outProgress01,
      editedHandle
    );
    const dur = this.replay.getDurationSec();
    const targetSec = editedHandle === 'out' ? endSec : startSec;
    this.replay.seek(dur > 0 ? targetSec / dur : 0);
    this.replayLastPlaybackTime = this.replay.getPlaybackTimeSec();
    this.kamikaze.clearReplayBombs();
    this.kamikaze.resetExplosionPool();
    this.ballistics.clearReplayProjectiles();
    this.droneModel?.clearTrails();
    this.currentReplayFrame = this.replay.sampleAtCurrentTime();
    if (this.currentReplayFrame) {
      this.syncDroneAndCameraFromFrame(
        this.currentReplayFrame,
        0.016,
        this.replayLastPlaybackTime
      );
    }
    this.emitTelemetryNow();
  }

  public exitReplay(): void {
    if (!this.replay.isActive()) return;
    if (this.replayExportActive) {
      this.cancelReplayExport();
    }
    const returnedToCrash = this.replayEnteredFromCrash;
    this.replayEnteredFromCrash = false;
    this.hudHidden = returnedToCrash ? false : this.liveHudHiddenBeforeReplay;
    this.liveHudHiddenBeforeReplay = false;
    this.replayExportDismissTimer = 0;
    this.replayExportStatus = 'idle';
    this.replayExportClipDurationSec = 0;
    this.replayExportEtaSec = null;
    this.replayExportStage = undefined;
    this.replayExportStageLabel = undefined;
    this.replayExportFallbackNotice = undefined;
    this.replayExportError = undefined;

    this.replay.exitReplay();
    this.currentReplayFrame = null;
    this.replayCameraOverridden = false;
    this.input.setReplayActive(false);
    this.chaseInitialized = false;

    const pose = this.physics.getDronePose();
    if (this.mode === 'kamikaze' || this.mode === 'siha' || this.mode === 'jet' || this.isFixedWingActive) {
      this.kamikaze.restoreLiveTargets();
    }
    this.ballistics.clearReplayProjectiles();
    this.ballistics.setLiveProjectilesVisible(true);
    this.droneModel?.clearTrails();

    if (returnedToCrash) {
      this.audio.silenceAll();
      this.input.setPlaying(false);
      this.input.exitPointerLock();
      if (this.droneModel) {
        if (this.mode === 'kamikaze') {
          this.droneModel.root.visible = false;
        } else {
          this.droneModel.root.visible = this.cameraMode !== 'gimbal';
          this.droneModel.root.position.copy(pose.position);
          this.droneModel.root.quaternion.copy(pose.quaternion);
        }
      }
      this.updateCockpitMeshVisibility();
      if (this.mode === 'kamikaze') {
        const boomPos = this.kamikaze.getLastExplosionPosition();
        this.camera.position.set(
          boomPos.x + Math.sin(this.kamikazeImpactOrbitAngle) * 18,
          boomPos.y + 9,
          boomPos.z + Math.cos(this.kamikazeImpactOrbitAngle) * 18
        );
        this.camera.up.set(0, 1, 0);
        this.camera.lookAt(boomPos);
      } else {
        this.updateActiveCamera(0.016, pose.position, pose.quaternion, pose.linvel.length() * 3.6);
      }
      this.statusBannerTimer = 0;
      this.emitTelemetryNow();
      return;
    }

    if (this.mode === 'siha' && !this.isFixedWingActive) {
      this.kamikaze.updateCcipMarker(pose.position, pose.linvel, true);
    }

    // Immediately restore drone model & camera to live physics pose
    if (this.droneModel) {
      this.droneModel.root.visible = this.cameraMode !== 'gimbal';
      this.droneModel.root.position.copy(pose.position);
      this.droneModel.root.quaternion.copy(pose.quaternion);
    }
    this.updateCockpitMeshVisibility();
    this.updateActiveCamera(0.016, pose.position, pose.quaternion, pose.linvel.length() * 3.6);

    this.statusBanner = 'CANLI UÇUŞ';
    this.statusBannerTimer = 1.5;
    this.emitTelemetryNow();
  }

  public seekReplay(progress01: number): void {
    if (!this.replay.isActive() || this.replayExportActive) return;
    this.replay.seek(progress01);
    this.replayLastPlaybackTime = this.replay.getPlaybackTimeSec();
    this.kamikaze.clearReplayBombs();
    this.kamikaze.resetExplosionPool();
    this.ballistics.clearReplayProjectiles();
    this.droneModel?.clearTrails();
    this.currentReplayFrame = this.replay.sampleAtCurrentTime();
    if (this.currentReplayFrame) {
      this.syncDroneAndCameraFromFrame(
        this.currentReplayFrame,
        0.016,
        this.replay.getPlaybackTimeSec()
      );
    }
    this.emitTelemetryNow();
  }

  public startReplayExport(
    resolution: ReplayExportResolution,
    fps: ReplayExportFps,
    requestedFormat: ReplayExportFormat = 'mp4',
    range: ReplayExportRange = 'full'
  ): void {
    if (!this.replay.isActive() || this.replayExportActive) return;

    const state = this.replay.getState();
    const totalDuration = Math.max(0.25, state.durationSec);
    if (range === 'full') {
      this.replay.setTrimRange(0, 1);
    } else if (range === 'last30' && totalDuration > 30) {
      this.replay.setTrimRange((totalDuration - 30) / totalDuration, 1);
    }

    const startOffsetSec = this.replay.getTrimStartSec();
    const endSec = this.replay.getTrimEndSec();
    const clipDuration = Math.max(0.25, endSec - startOffsetSec);
    const effectiveRange: ReplayExportRange =
      range === 'custom' ? 'custom' : totalDuration <= 30 ? 'full' : range;

    this.replayExportError = undefined;
    this.replayExportFallbackNotice = undefined;
    this.replayExportDismissTimer = 0;
    this.replayExportResolution = resolution;
    this.replayExportFps = fps;
    this.replayExportFormat = requestedFormat;
    this.replayExportRange = effectiveRange;
    this.replayExportClipDurationSec = Math.round(clipDuration * 10) / 10;
    this.replayExportEtaSec = null;
    this.replayExportStatus = 'recording';
    this.replayExportStage = 'preparing';
    this.replayExportStageLabel = 'Donanım desteği kontrol ediliyor';
    this.replayExportProgress = 0;

    // Path A: True Zero-Drop Frame-by-Frame Offline MP4 Export via WebCodecs + mp4-muxer
    if (requestedFormat === 'mp4' && isWebCodecsMp4Supported()) {
      void this.runOfflineMp4Export(
        resolution,
        fps,
        startOffsetSec,
        clipDuration,
        totalDuration
      );
      return;
    }

    // Path B: Real-time MediaRecorder Export (WebM with EBML duration fix, or MP4 fallback) + Game Audio
    const preset = this.clampPresetToMaxTexture(buildReplayExportPreset(resolution, fps));
    this.startMediaRecorderExport(
      preset,
      startOffsetSec,
      clipDuration,
      totalDuration,
      requestedFormat
    );
  }

  private clampPresetToMaxTexture(preset: ReplayExportPreset): ReplayExportPreset {
    const maxTex = this.getMaxTextureSize();
    if (preset.width <= maxTex && preset.height <= maxTex) return preset;
    const scale = maxTex / Math.max(preset.width, preset.height);
    const w = Math.max(2, Math.floor(preset.width * scale) & ~1);
    const h = Math.max(2, Math.floor(preset.height * scale) & ~1);
    return { ...preset, width: w, height: h };
  }

  private clipNeedsHudOverlay(startSec: number, endSec: number): boolean {
    if (this.hudHidden) return false;
    if (this.replayCameraOverridden) return this.cameraMode !== 'gopro';
    return !this.replay.isAllGoProInWindow(startSec, endSec);
  }

  private ensureExportCompositeCanvas(width: number, height: number): HTMLCanvasElement {
    const w = width & ~1;
    const h = height & ~1;
    if (
      !this.replayExportCanvas ||
      !this.replayExportCtx ||
      this.replayExportCanvas.width !== w ||
      this.replayExportCanvas.height !== h
    ) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      this.replayExportCanvas = canvas;
      this.replayExportCtx = canvas.getContext('2d');
    }
    return this.replayExportCanvas;
  }

  private compositeExportFrame(frame: InterpolatedReplayFrame, replayTimeSec: number): void {
    if (!this.replayExportCanvas || !this.replayExportCtx || !this.renderer) return;
    const ctx = this.replayExportCtx;
    const w = this.replayExportCanvas.width;
    const h = this.replayExportCanvas.height;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(this.renderer.domElement, 0, 0, w, h);
    if (!this.hudHidden && this.cameraMode !== 'gopro') {
      const tel = this.buildReplayTelemetry(frame, replayTimeSec);
      tel.cameraMode = this.cameraMode;
      tel.hudHidden = this.hudHidden;
      renderHudToCanvas(ctx, w, h, tel);
    }
    ctx.restore();
  }

  private async runOfflineMp4Export(
    requestedResolution: ReplayExportResolution,
    requestedFps: ReplayExportFps,
    startOffsetSec: number,
    clipDuration: number,
    totalDuration: number
  ): Promise<void> {
    this.replayExportActive = true;
    this.replayOfflineExporting = true;
    this.replayExportCancelled = false;
    this.replayExportStatus = 'recording';
    this.replayExportFormat = 'mp4';
    this.replayExportElapsed = 0;
    this.replayExportDuration = clipDuration;
    this.replayExportProgress = 0;
    this.replayExportStage = 'preparing';
    this.replayExportStageLabel = 'Donanım desteği kontrol ediliyor';
    this.emitTelemetryNow();

    const maxTex = this.getMaxTextureSize();
    const resolved = await resolveSupportedMp4Preset(
      requestedResolution,
      requestedFps,
      maxTex
    );

    if (this.replayExportCancelled || this.disposed) {
      this.replayOfflineExporting = false;
      this.replayExportActive = false;
      this.replayExportStatus = 'idle';
      this.replayExportStage = undefined;
      this.replayExportStageLabel = undefined;
      this.replayExportFallbackNotice = undefined;
      this.replayExportProgress = 0;
      if (!this.disposed) {
        this.statusBanner = 'KAYIT İPTAL EDİLDİ';
        this.statusBannerTimer = 1.8;
        this.emitTelemetryNow();
      }
      return;
    }

    if (!resolved) {
      this.replayOfflineExporting = false;
      this.replayExportActive = false;
      const fallbackPreset = this.clampPresetToMaxTexture(
        buildReplayExportPreset(requestedResolution, requestedFps)
      );
      this.startMediaRecorderExport(
        fallbackPreset,
        startOffsetSec,
        clipDuration,
        totalDuration,
        'mp4'
      );
      return;
    }

    const { preset, videoConfig, fallbackNotice } = resolved;
    this.replayExportResolution = preset.resolution;
    this.replayExportFps = preset.fps;
    this.replayExportFallbackNotice = fallbackNotice;
    if (fallbackNotice) {
      this.statusBanner = fallbackNotice;
      this.statusBannerTimer = 3.6;
    } else {
      this.statusBanner = `MP4 İŞLENİYOR · ${preset.id.toUpperCase()}`;
      this.statusBannerTimer = 2.4;
    }

    if (!this.renderer) {
      this.replayOfflineExporting = false;
      this.replayExportActive = false;
      return;
    }

    this.replayExportPrevBloomEnabled = this.settings.bloomEnabled;
    this.renderPipeline?.update({ bloomEnabled: false });

    const exportW = preset.width & ~1;
    const exportH = preset.height & ~1;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(exportW, exportH, false);
    this.camera.aspect = exportW / exportH;
    this.camera.updateProjectionMatrix();
    const needsComposite = this.clipNeedsHudOverlay(
      startOffsetSec,
      startOffsetSec + clipDuration
    );
    let exportCanvas: HTMLCanvasElement;
    if (needsComposite) {
      exportCanvas = this.ensureExportCompositeCanvas(exportW, exportH);
    } else {
      this.replayExportCanvas = null;
      this.replayExportCtx = null;
      exportCanvas = this.renderer.domElement;
    }

    this.audio.silenceAll();

    this.kamikaze.clearReplayBombs();
    this.kamikaze.resetExplosionPool();
    this.ballistics.clearReplayProjectiles();
    this.droneModel?.clearTrails();
    this.chaseInitialized = false;

    const clipEndSec = startOffsetSec + clipDuration + 0.05;
    const explosions = this.replay
      .getAllExplosionEventsNormalized()
      .filter((ev) => ev.time >= startOffsetSec && ev.time <= clipEndSec)
      .map((ev) => ({ ...ev, time: ev.time - startOffsetSec }));
    const bombDrops = this.replay
      .getAllBombDropEventsNormalized()
      .filter((ev) => ev.time >= startOffsetSec && ev.time <= clipEndSec)
      .map((ev) => ({ ...ev, time: ev.time - startOffsetSec }));
    const projEvents = this.replay
      .getAllProjectileFireEventsNormalized()
      .filter((ev) => ev.time >= startOffsetSec && ev.time <= clipEndSec)
      .map((ev) => ({ ...ev, time: ev.time - startOffsetSec }));
    const flareEvents = this.replay
      .getAllFlareEventsNormalized()
      .filter((ev) => ev.time >= startOffsetSec && ev.time <= clipEndSec)
      .map((ev) => ({ ...ev, time: ev.time - startOffsetSec }));

    const gunshots: Array<{ time: number; caliber: '20mm' | '30mm' }> = [];
    let lastDedupGunTime = -1;
    for (const p of projEvents) {
      if (p.weaponId === 'gun_20mm' || p.weaponId === 'gun_30mm') {
        if (Math.abs(p.time - lastDedupGunTime) >= 0.012) {
          lastDedupGunTime = p.time;
          gunshots.push({ time: p.time, caliber: p.weaponId === 'gun_30mm' ? '30mm' : '20mm' });
        }
      }
    }
    const missileLaunches = projEvents
      .filter(
        (p): p is typeof p & { weaponId: 'hellfire' | 'maverick' } =>
          p.weaponId === 'hellfire' || p.weaponId === 'maverick'
      )
      .map((p) => ({ time: p.time, weaponId: p.weaponId }));
    let prevEventT = -0.0001;

    this.emitTelemetryNow();

    try {
      const blob = await exportReplayMp4Offline({
        canvas: exportCanvas,
        preset,
        videoConfig,
        durationSec: clipDuration,
        droneProfile: this.settings.droneProfile,
        audioProfile: getAudioProfileForAircraft(this.aircraftId),
        aircraftId: this.aircraftId,
        explosions,
        gunshots,
        missileLaunches,
        audioEngine: this.audio,
        sampleAudioTimeline: (stepSec) => {
          const out: Array<{
            timeSec: number;
            throttle: number;
            speedKmh: number;
            motorsArmed: boolean;
            afterburner: number;
          }> = [];
          for (let t = 0; t <= clipDuration; t += stepSec) {
            const f = this.replay.sampleAtTime(startOffsetSec + t);
            if (f) {
              out.push({
                timeSec: t,
                throttle: f.throttle,
                speedKmh: f.speedKmh,
                motorsArmed: f.motorsArmed,
                afterburner: f.afterburner,
              });
            }
          }
          return out;
        },
        renderFrameAt: (timeSec, fixedDt, stepExplosions) => {
          const absClipTime = startOffsetSec + timeSec;
          for (const bd of bombDrops) {
            if (bd.time > prevEventT && bd.time <= timeSec) {
              this.kamikaze.triggerReplayBombVisual(bd.x, bd.y, bd.z, bd.vx, bd.vy, bd.vz);
            }
          }
          for (const pe of projEvents) {
            if (pe.time > prevEventT && pe.time <= timeSec) {
              this.ballistics.triggerReplayProjectile(pe);
            }
          }
          for (const fe of flareEvents) {
            if (fe.time > prevEventT && fe.time <= timeSec) {
              this.tmpFlarePos.set(fe.x, fe.y, fe.z);
              this.tmpFlareVel.set(fe.vx, fe.vy, fe.vz);
              this.ballistics.spawnReplayFlare(this.tmpFlarePos, this.tmpFlareVel);
            }
          }
          prevEventT = timeSec;

          for (const ev of stepExplosions) {
            this.kamikaze.triggerExplosionVisual(ev.x, ev.y, ev.z, ev.scale);
          }

          const frame = this.replay.sampleAtTime(absClipTime);
          if (frame) {
            this.currentReplayFrame = frame;
            this.syncDroneAndCameraFromFrame(frame, fixedDt, absClipTime);
          }

          this.kamikaze.updateVisuals(fixedDt, true);
          this.ballistics.updateReplayProjectiles(fixedDt);
          this.ballistics.updateFlaresVisualOnly(fixedDt);
          this.currentMap?.update(fixedDt, this.getActiveRenderPose().position);
          this.render();
          const frameNeedsHud = !this.hudHidden && this.cameraMode !== 'gopro';
          if (frameNeedsHud && frame) {
            const hudCanvas = this.ensureExportCompositeCanvas(exportW, exportH);
            this.compositeExportFrame(frame, absClipTime);
            return hudCanvas;
          }
          return this.renderer!.domElement;
        },
        onStageChange: (stage, label) => {
          this.replayExportStage = stage;
          this.replayExportStageLabel = label;
          if (stage === 'preparing') {
            this.replayExportEtaSec = null;
          } else if (stage === 'encoding_audio' || stage === 'finalizing') {
            this.replayExportEtaSec = 0.4;
          } else if (stage === 'done') {
            this.replayExportEtaSec = 0;
          }
          if (!this.disposed) {
            this.emitTelemetryNow();
          }
        },
        onProgress: (p, etaSec) => {
          this.replayExportProgress = p;
          this.replayExportElapsed = p * clipDuration;
          if (etaSec !== undefined) {
            this.replayExportEtaSec = etaSec;
          }
          if (!this.disposed) {
            this.emitTelemetryNow();
          }
        },
        isCancelled: () => this.replayExportCancelled || this.disposed,
      });

      this.replayOfflineExporting = false;
      this.replayExportActive = false;
      this.restoreRendererAfterExport();

      if (blob && !this.replayExportCancelled && !this.disposed) {
        this.triggerVideoDownload(blob, preset.id, 'mp4');
        this.replayExportStatus = 'completed';
        this.replayExportStage = 'done';
        this.replayExportStageLabel = 'Dosya indirildi';
        this.replayExportProgress = 1;
        this.replayExportDismissTimer = 2.8;
        this.statusBanner = `VİDEO İNDİRİLDİ (${preset.id.toUpperCase()} · MP4)`;
        this.statusBannerTimer = 2.6;
        this.emitTelemetryNow();
      } else if (this.replayExportCancelled && !this.disposed) {
        this.replayExportStatus = 'idle';
        this.replayExportStage = undefined;
        this.replayExportStageLabel = undefined;
        this.replayExportFallbackNotice = undefined;
        this.replayExportProgress = 0;
        this.statusBanner = 'KAYIT İPTAL EDİLDİ';
        this.statusBannerTimer = 1.8;
        this.emitTelemetryNow();
      }
    } catch {
      this.replayOfflineExporting = false;
      this.replayExportActive = false;
      this.replayExportProgress = 0;
      this.restoreRendererAfterExport();

      if (!this.disposed && !this.replayExportCancelled) {
        this.startMediaRecorderExport(
          preset,
          startOffsetSec,
          clipDuration,
          totalDuration,
          'mp4'
        );
      } else if (!this.disposed) {
        this.replayExportStatus = 'idle';
        this.replayExportStage = undefined;
        this.replayExportStageLabel = undefined;
        this.replayExportFallbackNotice = undefined;
        this.emitTelemetryNow();
      }
    }
  }

  private triggerVideoDownload(
    blob: Blob,
    presetId: string,
    ext: 'mp4' | 'webm'
  ): void {
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fpv-replay-${presetId}-${stamp}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  private startMediaRecorderExport(
    preset: ReplayExportPreset,
    startOffsetSec: number,
    clipDuration: number,
    totalDuration: number,
    requestedFormat: ReplayExportFormat
  ): void {
    if (!this.renderer) return;
    const canvas = this.renderer.domElement;
    if (
      typeof MediaRecorder === 'undefined' ||
      typeof canvas.captureStream !== 'function'
    ) {
      this.replayExportStatus = 'error';
      this.replayExportActive = false;
      this.replayExportError = 'Tarayıcı MediaRecorder / captureStream desteklemiyor.';
      this.replayExportDismissTimer = 3.5;
      this.statusBanner = 'KAYIT DESTEKLENMİYOR';
      this.statusBannerTimer = 2.4;
      this.emitTelemetryNow();
      return;
    }

    const mp4MimeTypes = [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4;codecs=h264',
      'video/mp4',
    ];
    const webmMimeTypes = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];

    let actualFormat: ReplayExportFormat = requestedFormat;
    let mimeType = '';
    let fellBackToWebm = false;

    if (requestedFormat === 'mp4') {
      const mp4Match = mp4MimeTypes.find((m) => MediaRecorder.isTypeSupported(m));
      if (mp4Match) {
        mimeType = mp4Match;
        actualFormat = 'mp4';
      } else {
        actualFormat = 'webm';
        fellBackToWebm = true;
        mimeType = webmMimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      }
    } else {
      mimeType = webmMimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      actualFormat = 'webm';
    }

    this.replayExportFormat = actualFormat;
    this.replayExportResolution = preset.resolution;
    this.replayExportFps = preset.fps;
    if (fellBackToWebm) {
      this.replayExportFallbackNotice = 'MP4 desteklenmediği için WebM olarak kaydediliyor';
    }

    // Seek replay to selected clip start and ensure playback is running
    const startProgress = totalDuration > 0 ? clamp(startOffsetSec / totalDuration, 0, 1) : 0;
    this.replay.seek(startProgress);
    if (this.replay.isPaused()) {
      this.replay.togglePause();
    }
    this.kamikaze.clearReplayBombs();
    this.kamikaze.resetExplosionPool();
    this.ballistics.clearReplayProjectiles();
    this.droneModel?.clearTrails();

    this.replayExportActive = true;
    this.replayOfflineExporting = false;
    this.replayExportCancelled = false;
    this.replayExportStatus = 'recording';
    this.replayExportStage = 'realtime_recording';
    this.replayExportStageLabel = 'Kareler ve ses kaydediliyor';
    this.replayExportElapsed = 0;
    this.replayExportDuration = clipDuration;
    this.replayExportProgress = 0;
    this.replayExportChunks = [];

    this.replayExportPrevBloomEnabled = this.settings.bloomEnabled;
    this.renderPipeline?.update({ bloomEnabled: false });

    const exportW = preset.width & ~1;
    const exportH = preset.height & ~1;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(exportW, exportH, false);
    this.camera.aspect = exportW / exportH;
    this.camera.updateProjectionMatrix();
    const needsComposite = this.clipNeedsHudOverlay(
      startOffsetSec,
      startOffsetSec + clipDuration
    );
    let captureCanvas: HTMLCanvasElement;
    if (needsComposite) {
      captureCanvas = this.ensureExportCompositeCanvas(exportW, exportH);
    } else {
      this.replayExportCanvas = null;
      this.replayExportCtx = null;
      captureCanvas = this.renderer.domElement;
    }

    this.currentReplayFrame = this.replay.sampleAtCurrentTime();
    if (this.currentReplayFrame) {
      this.syncDroneAndCameraFromFrame(
        this.currentReplayFrame,
        0.016,
        this.replay.getPlaybackTimeSec()
      );
    }
    this.render();
    if (needsComposite && this.currentReplayFrame) {
      this.compositeExportFrame(this.currentReplayFrame, this.replay.getPlaybackTimeSec());
    }

    try {
      const videoStream = captureCanvas.captureStream(0);
      const videoTracks = videoStream.getVideoTracks();
      const videoTrack = (videoTracks[0] ?? null) as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | null;

      const audioStream = this.audio.getAudioStream();
      const audioTracks = audioStream ? audioStream.getAudioTracks() : [];
      const combinedStream = new MediaStream([...videoTracks, ...audioTracks]);

      const options: MediaRecorderOptions = {
        videoBitsPerSecond: preset.videoBitsPerSecond,
        ...(mimeType ? { mimeType } : {}),
      };
      const recorder = new MediaRecorder(combinedStream, options);

      this.replayExportStream = videoStream; // Track only videoStream so audioStream stays alive for gameplay!
      this.replayExportVideoTrack = videoTrack;
      this.replayExportRecorder = recorder;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          this.replayExportChunks.push(ev.data);
        }
      };

      recorder.onerror = () => {
        this.replayExportError = 'Video kaydı sırasında hata oluştu.';
        this.replayExportStatus = 'error';
        this.replayExportDismissTimer = 3.5;
        this.finishReplayExport(true, true);
      };

      recorder.onstop = () => {
        const wasCancelled = this.replayExportCancelled;
        const hadError = this.replayExportStatus === 'error';
        const chunks = this.replayExportChunks;
        const recordedMs = Math.max(250, Math.round(this.replayExportElapsed * 1000));
        this.replayExportChunks = [];

        if (this.replayExportStream) {
          for (const track of this.replayExportStream.getTracks()) {
            track.stop();
          }
          this.replayExportStream = null;
        }
        this.replayExportVideoTrack = null;
        this.replayExportRecorder = null;
        this.replayExportActive = false;
        this.replayExportElapsed = 0;

        this.restoreRendererAfterExport();

        if (!wasCancelled && !hadError && chunks.length > 0 && !this.disposed) {
          this.replayExportStage = 'finalizing';
          this.replayExportStageLabel = 'Dosya hazırlanıyor';
          this.replayExportEtaSec = 0.4;
          this.replayExportProgress = 0.98;
          this.emitTelemetryNow();

          const fallbackType = actualFormat === 'mp4' ? 'video/mp4' : 'video/webm';
          const rawBlob = new Blob(chunks, { type: mimeType || fallbackType });

          const finalizeDownload = (finalBlob: Blob) => {
            if (this.disposed) return;
            const ext = actualFormat === 'mp4' ? 'mp4' : 'webm';
            this.triggerVideoDownload(finalBlob, preset.id, ext);

            this.replayExportStatus = 'completed';
            this.replayExportStage = 'done';
            this.replayExportStageLabel = 'Dosya indirildi';
            this.replayExportProgress = 1;
            this.replayExportDismissTimer = 2.8;

            this.statusBanner = `VİDEO İNDİRİLDİ (${preset.id.toUpperCase()} · ${ext.toUpperCase()})`;
            this.statusBannerTimer = 2.6;
            this.emitTelemetryNow();
          };

          if (actualFormat === 'webm') {
            void patchWebmDuration(rawBlob, recordedMs).then(finalizeDownload);
          } else {
            finalizeDownload(rawBlob);
          }
        } else if (wasCancelled && !hadError && !this.disposed) {
          this.replayExportStatus = 'idle';
          this.replayExportStage = undefined;
          this.replayExportStageLabel = undefined;
          this.replayExportFallbackNotice = undefined;
          this.replayExportProgress = 0;
          this.statusBanner = 'KAYIT İPTAL EDİLDİ';
          this.statusBannerTimer = 1.8;
          this.emitTelemetryNow();
        } else if (hadError && !this.disposed) {
          this.replayExportProgress = 0;
          this.emitTelemetryNow();
        }
      };

      recorder.start(250);
      videoTrack?.requestFrame?.();

      this.statusBanner = fellBackToWebm
        ? 'MP4 DESTEKLENMİYOR · WEBM KAYDI BAŞLADI'
        : `KAYIT BAŞLADI · ${preset.id.toUpperCase()} ${actualFormat.toUpperCase()}`;
      this.statusBannerTimer = fellBackToWebm ? 3.2 : 2.0;
      this.emitTelemetryNow();
    } catch {
      this.replayExportActive = false;
      this.replayExportVideoTrack = null;
      this.replayExportStatus = 'error';
      this.replayExportError = 'MediaRecorder başlatılamadı.';
      this.replayExportDismissTimer = 3.5;
      this.restoreRendererAfterExport();
      this.statusBanner = 'KAYIT BAŞLATILAMADI';
      this.statusBannerTimer = 2.2;
      this.emitTelemetryNow();
    }
  }

  public cancelReplayExport(): void {
    if (this.replayExportStatus === 'error' || this.replayExportStatus === 'completed') {
      this.dismissReplayExportOverlay();
      return;
    }
    if (!this.replayExportActive) return;
    if (this.replayOfflineExporting) {
      this.replayExportCancelled = true;
      return;
    }
    this.finishReplayExport(true);
  }

  private finishReplayExport(cancelled: boolean, keepError = false): void {
    this.replayExportCancelled = cancelled;
    const rec = this.replayExportRecorder;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        this.replayExportActive = false;
        this.replayExportVideoTrack = null;
        if (!keepError && cancelled) {
          this.replayExportStatus = 'idle';
          this.replayExportStage = undefined;
          this.replayExportStageLabel = undefined;
          this.replayExportFallbackNotice = undefined;
        }
        this.restoreRendererAfterExport();
      }
    } else {
      if (this.replayExportStream) {
        for (const track of this.replayExportStream.getTracks()) {
          track.stop();
        }
        this.replayExportStream = null;
      }
      this.replayExportVideoTrack = null;
      this.replayExportRecorder = null;
      this.replayExportActive = false;
      if (!keepError && cancelled) {
        this.replayExportStatus = 'idle';
        this.replayExportStage = undefined;
        this.replayExportStageLabel = undefined;
        this.replayExportFallbackNotice = undefined;
      }
      this.restoreRendererAfterExport();
      if (!this.disposed) {
        this.emitTelemetryNow();
      }
    }
  }

  private restoreRendererAfterExport(): void {
    if (this.disposed) return;
    this.replayExportCanvas = null;
    this.replayExportCtx = null;
    this.renderPipeline?.update({ bloomEnabled: this.replayExportPrevBloomEnabled });
    this.applyVisualSettings();
    this.handleResize();
  }

  public async loadCustomDroneModel(file: File): Promise<string> {
    if (!this.droneModel) {
      throw new Error('Drone model sistemi henüz hazır değil.');
    }
    await this.droneModel.loadCustomFile(file);
    this.droneModel.setCustomYawDeg(this.settings.customDroneYawDeg ?? 0);
    this.calibrateAircraftMaterials(this.droneModel.root);
    this.applySceneAnisotropy(this.droneModel.root);
    this.statusBanner = 'ÖZEL DRONE YÜKLENDİ';
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
    return this.droneModel.modelName;
  }

  public async resetDroneModel(): Promise<void> {
    if (!this.droneModel) return;
    await this.droneModel.resetToDefaultModel();
    this.calibrateAircraftMaterials(this.droneModel.root);
    this.applySceneAnisotropy(this.droneModel.root);
    this.statusBanner = 'VARSAYILAN DRONE';
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
  }

  public saveCurrentSpawn(): void {
    if (!this.initialized || this.disposed) return;
    const pos = this.physics.getDronePose().position;
    this.activeSpawnPoint = {
      x: pos.x,
      y: Math.max(pos.y, 1.5),
      z: pos.z,
    };
    this.statusBanner = 'SPAWN SAVED';
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
  }

  public cycleLighting(): LightingPreset {
    const current = this.settings.lightingPreset ?? 'daylight';
    const idx = LIGHTING_ORDER.indexOf(current);
    const next = LIGHTING_ORDER[(idx + 1) % LIGHTING_ORDER.length];
    this.settings = { ...this.settings, lightingPreset: next };
    this.callbacks.onSettingsChange?.({ lightingPreset: next });
    this.applyVisualSettings();
    this.statusBanner = LIGHTING_BANNERS[next];
    this.statusBannerTimer = 2.0;
    this.emitTelemetryNow();
    return next;
  }

  public toggleHeadlight(): boolean {
    this.headlightOn = !this.headlightOn;
    this.headlight.visible = this.headlightOn && this.phase !== 'menu';
    this.statusBanner = this.headlightOn ? 'FAR AÇIK' : 'FAR KAPALI';
    this.statusBannerTimer = 1.8;
    this.emitTelemetryNow();
    return this.headlightOn;
  }

  public pause(): void {
    if (this.phase !== 'playing') return;
    if (this.replay.isActive()) {
      this.exitReplay();
    }
    this.setPhase('paused');
    this.input.setPlaying(false);
    this.input.exitPointerLock();
    this.emitTelemetryNow();
  }

  public resume(): void {
    if (this.phase !== 'paused') return;
    this.audio.unlock();
    this.audio.warmUp();
    this.setPhase('playing');
    this.input.setPlaying(true);
    this.input.requestPointerLock();
    this.lastFrameTime = performance.now();
    this.emitTelemetryNow();
  }

  public restart(): void {
    this.callbacks.onRestart?.();
    void this.startGame(
      this.mode,
      undefined,
      this.difficulty,
      this.controller.getFlightMode(),
      this.aircraftId
    );
  }

  public returnToMenu(): void {
    this.teardownActiveSession();
    this.hudHidden = false;
    this.liveHudHiddenBeforeReplay = false;
    this.sihaHologram.setVisible(false);
    this.setPhase('menu');
    this.input.setPlaying(false);
    this.input.exitPointerLock();
    if (this.droneModel) {
      this.droneModel.root.visible = false;
    }
    this.updateCockpitMeshVisibility();
    this.camera.fov = 68;
    this.camera.updateProjectionMatrix();
    this.emitTelemetryNow();
  }

  public updateSettings(settings: GameSettings): void {
    const prevDifficulty = this.difficulty;
    if (settings.difficulty === 'easy' || settings.difficulty === 'realistic') {
      this.difficulty = settings.difficulty;
    }
    this.settings = {
      ...settings,
      difficulty: this.difficulty,
      aoEnabled: settings.aoEnabled ?? true,
      motionBlurEnabled: settings.motionBlurEnabled ?? true,
      cameraTiltDeg: clamp(settings.cameraTiltDeg ?? 30, 0, 60),
    };
    this.aoEnabled = this.settings.aoEnabled;
    this.motionBlurEnabled = this.settings.motionBlurEnabled;
    if (!this.motionBlurEnabled) {
      this.motionBlurLevel = 0;
    }

    if (this.difficulty !== prevDifficulty) {
      this.applyModePhysics(this.mode);
    }

    this.input.updateSettings(this.settings);
    this.controller.updateSettings(this.settings);
    this.input.setHoverThrottle(this.controller.getHoverThrottle());
    this.audio.updateSettings(this.settings);
    this.droneModel?.setCustomYawDeg(this.settings.customDroneYawDeg ?? 0);
    this.applyVisualSettings();
    this.emitTelemetryNow();
  }

  public getInputManager(): InputManager {
    return this.input;
  }

  public requestPointerLock(): void {
    this.audio.unlock();
    if (this.phase === 'playing' && !this.replay.isActive()) {
      this.input.requestPointerLock();
    }
  }

  private applyModePhysics(mode: GameMode): void {
    if (this.difficulty === 'easy' || mode === 'training') {
      this.physics.setRestitution(0.72, 0.2);
    } else if (mode === 'siha') {
      this.physics.setRestitution(0.35, 0.45);
    } else {
      this.physics.setRestitution(0.16, 0.55);
    }
  }

  public setMotionBlurEnabled(enabled: boolean): void {
    this.motionBlurEnabled = Boolean(enabled);
    this.settings = { ...this.settings, motionBlurEnabled: this.motionBlurEnabled };
    if (!this.motionBlurEnabled) {
      this.motionBlurLevel = 0;
    }
    this.updateLensPassForCamera();
  }

  private getBaseDpr(): number {
    return this.settings.quality === 'high'
      ? Math.min(window.devicePixelRatio || 1, 2)
      : 1;
  }

  private getEffectiveDpr(): number {
    return Math.max(0.65, this.getBaseDpr() * this.drsScale);
  }

  private applyDrsPixelRatio(): void {
    if (this.disposed || !this.renderer || this.replayExportActive || this.replayOfflineExporting) {
      return;
    }
    const effectiveDpr = this.getEffectiveDpr();
    this.renderer.setPixelRatio(effectiveDpr);
  }

  private stepDynamicResolution(rawDtSec: number): void {
    if (
      this.phase !== 'playing' ||
      this.replay.isActive() ||
      this.replayExportActive ||
      this.replayOfflineExporting
    ) {
      return;
    }
    if (rawDtSec <= 0.0005 || rawDtSec > 0.25) {
      return;
    }

    const frameMs = rawDtSec * 1000;
    this.emaFrameMs += (frameMs - this.emaFrameMs) * 0.08;

    if (this.drsCooldownSec > 0) {
      this.drsCooldownSec = Math.max(0, this.drsCooldownSec - rawDtSec);
    }

    if (this.emaFrameMs > 22.5) {
      this.drsHighLoadSec += rawDtSec;
      this.drsLowLoadSec = 0;
    } else if (this.emaFrameMs < 15.2) {
      this.drsLowLoadSec += rawDtSec;
      this.drsHighLoadSec = 0;
    } else {
      this.drsHighLoadSec = Math.max(0, this.drsHighLoadSec - rawDtSec * 2);
      this.drsLowLoadSec = Math.max(0, this.drsLowLoadSec - rawDtSec * 2);
    }

    if (this.drsCooldownSec > 0) return;

    if (this.drsHighLoadSec >= 0.45 && this.drsScale > 0.65 + 1e-4) {
      const nextScale = Math.max(0.65, Math.round((this.drsScale - 0.10) * 100) / 100);
      this.drsHighLoadSec = 0;
      this.drsCooldownSec = 1.2;
      if (Math.abs(nextScale - this.drsScale) > 1e-4) {
        this.drsScale = nextScale;
        this.applyDrsPixelRatio();
      }
    } else if (this.drsLowLoadSec >= 0.75 && this.drsScale < 1.0 - 1e-4) {
      const nextScale = Math.min(1.0, Math.round((this.drsScale + 0.05) * 100) / 100);
      this.drsLowLoadSec = 0;
      this.drsCooldownSec = 2.0;
      if (Math.abs(nextScale - this.drsScale) > 1e-4) {
        this.drsScale = nextScale;
        this.applyDrsPixelRatio();
      }
    }
  }

  private syncPostShaderUniforms(): void {
    if (!this.renderPipeline) return;
    this.renderPipeline.update({
      time: this.shaderTime,
      gLoad: this.gLocStrain,
      heatHaze: this.heatHazeLevel,
      heatNozzle0: this.heatNozzle0,
      heatNozzle1: this.heatNozzle1,
      heatNozzleCount: this.heatNozzleCount,
      heatAxis: this.heatAxis,
      heatRadius: this.heatRadius,
      highQuality: this.settings.quality === 'high' ? 1.0 : 0.0,
      casStrength: this.casStrength,
      motionBlur: this.motionBlurLevel,
    });
  }

  private stepTacticalShaderState(dt: number): void {
    let activeMach = 0;
    let activeAb = 0;

    if ((this.phase === 'playing' || this.replay.isActive()) && this.isFixedWingActive) {
      const gForce = this.replay.isActive()
        ? (this.currentReplayFrame?.gForce ?? 1)
        : this.fixedWing.getGForce();
      const ab = this.replay.isActive()
        ? (this.currentReplayFrame?.afterburner ?? 0)
        : this.fixedWing.getAfterburner();
      activeMach = this.replay.isActive()
        ? (this.currentReplayFrame?.mach ?? 0)
        : this.fixedWing.getTelemetrySnapshot().mach;
      activeAb = ab;

      // Preserve physiological G-LOC (+G blackout/grey-out and -G redout)
      const targetG =
        gForce > 5.2
          ? clamp((gForce - 5.2) / 3.8, 0, 0.92)
          : gForce < -1.6
            ? -clamp((-1.6 - gForce) / 2.2, 0, 0.78)
            : 0;
      const gRate = Math.abs(targetG) > Math.abs(this.gLocStrain) ? 1.8 : 2.6;
      this.gLocStrain += (targetG - this.gLocStrain) * (1 - Math.exp(-gRate * dt));

      // Strictly ZERO heat haze in cockpit / gimbal cameras
      const isCockpitOrGimbal =
        this.cameraMode === 'fpv' ||
        this.cameraMode === 'gopro' ||
        this.cameraMode === 'gimbal';
      const nozzles = JET_EXHAUST_NOZZLES[this.aircraftId];

      if (isCockpitOrGimbal || this.platformCategory !== 'jet' || !nozzles || ab <= 0.04) {
        this.heatHazeLevel = 0;
        this.heatNozzleCount = 0;
      } else {
        this.camera.updateMatrixWorld();
        const pose = this.getActiveRenderPose();
        const camDist = this.camera.position.distanceTo(pose.position);
        const distFade = 1.0 - smoothstepJS(32, 125, camDist);

        this.tmpAftDir.set(0, 0, 1).applyQuaternion(pose.quaternion).normalize();
        this.tmpToCam.copy(this.camera.position).sub(pose.position).normalize();
        const rearVis = smoothstepJS(-0.15, 0.25, this.tmpToCam.dot(this.tmpAftDir));

        const aspect = Math.max(0.5, this.camera.aspect || 16 / 9);
        const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));

        let projectedCount = 0;
        let axisX = 0;
        let axisY = 1;
        let maxRx = 0.012;
        let maxRy = 0.032;

        for (let i = 0; i < nozzles.length && projectedCount < 2; i++) {
          const nz = nozzles[i];
          this.tmpNzStart.set(nz.x, nz.y, nz.z + 0.55).applyQuaternion(pose.quaternion).add(pose.position);
          this.tmpNzCenter.set(nz.x, nz.y, nz.z + 2.3 + ab * 1.6).applyQuaternion(pose.quaternion).add(pose.position);
          this.tmpNzEnd.set(nz.x, nz.y, nz.z + 5.0 + ab * 3.4).applyQuaternion(pose.quaternion).add(pose.position);

          const dNozzle = Math.max(4.0, this.camera.position.distanceTo(this.tmpNzCenter));
          this.tmpNzStart.project(this.camera);
          this.tmpNzCenter.project(this.camera);
          this.tmpNzEnd.project(this.camera);

          if (this.tmpNzCenter.z < -1 || this.tmpNzCenter.z > 1) {
            continue;
          }

          // Top-left UV origin matches Three.js r188 QuadGeometry & screenUV on both WebGPU & WebGL 2
          const uCenter = this.tmpNzCenter.x * 0.5 + 0.5;
          const vCenter = 0.5 - this.tmpNzCenter.y * 0.5;
          if (uCenter < -0.2 || uCenter > 1.2 || vCenter < -0.2 || vCenter > 1.2) {
            continue;
          }

          const uStart = this.tmpNzStart.x * 0.5 + 0.5;
          const vStart = 0.5 - this.tmpNzStart.y * 0.5;
          const uEnd = this.tmpNzEnd.x * 0.5 + 0.5;
          const vEnd = 0.5 - this.tmpNzEnd.y * 0.5;

          const dx = (uEnd - uStart) * aspect;
          const dy = vEnd - vStart;
          const segLen = Math.hypot(dx, dy);
          if (projectedCount === 0) {
            if (segLen >= 0.008) {
              axisX = dx / segLen;
              axisY = dy / segLen;
            } else {
              axisX = 0;
              axisY = 1;
            }
          }

          const rx = clamp(((nz.radius * (1.3 + ab * 0.4)) / (dNozzle * tanHalfFov)) * 0.5, 0.008, 0.034);
          const ry = clamp(Math.max(segLen * 0.52, rx * 1.45), 0.022, 0.075);
          if (rx > maxRx) maxRx = rx;
          if (ry > maxRy) maxRy = ry;

          if (projectedCount === 0) {
            this.heatNozzle0 = [uCenter, vCenter];
          } else {
            this.heatNozzle1 = [uCenter, vCenter];
          }
          projectedCount += 1;
        }

        this.heatNozzleCount = projectedCount;
        this.heatAxis = [axisX, axisY];
        this.heatRadius = [maxRx, maxRy];

        const targetHaze =
          projectedCount > 0
            ? ab * distFade * rearVis * (this.settings.quality === 'high' ? 0.92 : 0.62)
            : 0;
        if (targetHaze <= 0.001) {
          this.heatHazeLevel = 0;
        } else {
          this.heatHazeLevel += (targetHaze - this.heatHazeLevel) * (1 - Math.exp(-8.5 * dt));
        }
      }
    } else {
      const decay = Math.exp(-4.0 * dt);
      this.gLocStrain *= decay;
      this.heatHazeLevel = 0;
      this.heatNozzleCount = 0;
      if (Math.abs(this.gLocStrain) < 0.002) this.gLocStrain = 0;
    }

    const flirActive =
      this.flirEnabled &&
      (this.cameraMode === 'gimbal' || this.mode === 'siha' || this.isFixedWingActive);

    // Contrast-Adaptive Sharpening (CAS): 0 in FLIR; 0.36 high / 0.24 performance, +0.14 boost under DRS
    if (flirActive) {
      this.casStrength = 0;
    } else {
      const baseCas = this.settings.quality === 'high' ? 0.36 : 0.24;
      const drsBoost =
        !this.replayExportActive && !this.replayOfflineExporting && this.drsScale < 0.95
          ? clamp((0.95 - this.drsScale) / (0.95 - 0.65), 0, 1) * 0.14
          : 0;
      this.casStrength = clamp(baseCas + drsBoost, 0, 1);
    }

    // Speed-gated peripheral radial motion blur:
    // Fixed-wing: ZERO blur at low speed (e.g. M 0.38); engages gently only > M 0.85 or high-speed afterburner.
    const flightMotionActive =
      (this.phase === 'playing' || (this.replay.isActive() && !this.replay.isPaused())) &&
      this.phase !== 'menu' &&
      this.phase !== 'paused' &&
      !flirActive &&
      this.motionBlurEnabled &&
      this.cameraMode !== 'gimbal' &&
      this.cameraMode !== 'los';

    if (!this.motionBlurEnabled || flirActive || this.phase === 'menu' || this.phase === 'paused') {
      this.motionBlurLevel = 0;
    } else if (flightMotionActive) {
      const speedKmh = this.getActiveRenderPose().speedKmh;
      let targetBlur = 0;
      if (this.isFixedWingActive) {
        const machBlur = clamp((activeMach - 0.85) / 0.55, 0, 1) * 0.22;
        const abBlur =
          activeAb > 0.15
            ? clamp((activeMach - 0.55) / 0.45, 0, 1) * activeAb * 0.14
            : 0;
        targetBlur = clamp(machBlur + abBlur, 0, 0.28);
      } else {
        targetBlur = clamp((speedKmh - 150) / 150, 0, 1) * 0.18;
      }
      this.motionBlurLevel += (targetBlur - this.motionBlurLevel) * (1 - Math.exp(-7.5 * dt));
      if (this.motionBlurLevel < 0.002) this.motionBlurLevel = 0;
    } else {
      this.motionBlurLevel *= Math.exp(-8.0 * dt);
      if (this.motionBlurLevel < 0.002) this.motionBlurLevel = 0;
    }

    this.updateLensPassForCamera();
  }

  private updateLensPassForCamera(): void {
    if (!this.renderPipeline) return;
    const flirActive =
      this.flirEnabled &&
      (this.cameraMode === 'gimbal' || this.mode === 'siha' || this.isFixedWingActive);

    let distortion = 0;
    let vignette = flirActive ? 0.22 : 0.08;
    if (this.cameraMode === 'fpv' && !this.isFixedWingActive) {
      const distAmount = clamp(this.settings.lensDistortion, 0, 1);
      distortion = distAmount * 0.24;
      vignette = 0.16 + distAmount * 0.24;
    } else if (this.cameraMode === 'gopro' && !this.isFixedWingActive) {
      const distAmount = clamp(this.settings.lensDistortion, 0, 1) * 0.45;
      distortion = distAmount * 0.18;
      vignette = 0.08;
    }

    this.renderPipeline.update({
      flir: flirActive ? 1.0 : 0.0,
      distortion,
      vignette,
    });
    this.syncPostShaderUniforms();
  }

  private applyVisualSettings(): void {
    const isHigh = this.settings.quality === 'high';
    this.drsScale = 1.0;
    this.emaFrameMs = 16.67;
    this.drsCooldownSec = 0;
    this.drsHighLoadSec = 0;
    this.drsLowLoadSec = 0;
    const effectiveDpr = this.getEffectiveDpr();
    const preset = this.settings.lightingPreset ?? 'daylight';

    if (this.renderer) {
      this.renderer.shadowMap.enabled = this.settings.shadowsEnabled;
      this.renderer.toneMapping = THREE.AgXToneMapping;
      this.renderer.toneMappingExposure = this.computeAgxExposure();
    }

    // Regenerate Sky HDR PMREM IBL only when lighting preset changes
    this.rebuildSkyEnvironment(preset);
    this.scene.environmentIntensity = ENV_INTENSITY_BY_PRESET[preset] ?? 0.82;

    // Update aircraft atmospheric Fresnel rim lighting & sun direction
    const rimSpec = AIRCRAFT_RIM_BY_PRESET[preset] ?? AIRCRAFT_RIM_BY_PRESET.daylight;
    this.uAircraftRimColor.value.setHex(rimSpec.color);
    this.uAircraftRimStrength.value = rimSpec.strength;
    this.uAircraftSunDir.value.copy(getAtmospherePreset(preset).sunDir);

    const farDist = clamp(this.settings.drawDistance, 200, 1400);
    if (Math.abs(this.camera.far - farDist) > 0.5) {
      this.camera.far = farDist;
      this.camera.updateProjectionMatrix();
    }

    if (this.renderPipeline) {
      const bloomActive = this.settings.bloomEnabled && !this.replayExportActive;
      const bloomThreshold =
        preset === 'night' ? 1.24 : preset === 'sunset' ? 1.36 : 1.52;
      const bloomStrength = !bloomActive
        ? 0
        : preset === 'night'
          ? isHigh
            ? 0.36
            : 0.26
          : preset === 'sunset'
            ? isHigh
              ? 0.28
              : 0.2
            : preset === 'overcast'
              ? isHigh
                ? 0.2
                : 0.13
              : isHigh
                ? 0.22
                : 0.14;
      const bloomRadius =
        preset === 'night' ? 0.48 : preset === 'sunset' ? 0.44 : 0.38;

      this.renderPipeline.update({
        aoEnabled: this.aoEnabled,
        aoStrength: isHigh ? 0.72 : 0.58,
        aoSamples: isHigh ? 12 : 8,
        bloomEnabled: bloomActive,
        bloomStrength,
        bloomThreshold,
        bloomRadius,
      });
    }

    this.updateLensPassForCamera();

    if (this.renderer && !this.replayExportActive && !this.replayOfflineExporting) {
      const width = Math.max(this.container.clientWidth, window.innerWidth, 1);
      const height = Math.max(this.container.clientHeight, window.innerHeight, 1);
      this.renderer.setPixelRatio(effectiveDpr);
      this.renderer.setSize(width, height);
    }

    this.currentMap?.setVisualSettings(this.getMapVisualSettings());
  }

  private setPhase(phase: GamePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.callbacks.onPhaseChange(phase);
  }

  private handleResize(): void {
    if (this.disposed || !this.renderer || this.replayExportActive || this.replayOfflineExporting) {
      return;
    }
    this.syncMobileCombatAssist();
    const width = Math.max(this.container.clientWidth, window.innerWidth, 1);
    const height = Math.max(this.container.clientHeight, window.innerHeight, 1);
    const effectiveDpr = this.getEffectiveDpr();

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(effectiveDpr);
    this.renderer.setSize(width, height);
  }

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);

      const rawDt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      if (this.replayOfflineExporting) return;

      this.stepDynamicResolution(rawDt);

      const dt = Math.min(Math.max(rawDt, 0.0001), 0.05);

      this.update(dt);
      this.render();
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private getActiveRenderPose(): {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    speedKmh: number;
  } {
    if (this.replay.isActive() && this.currentReplayFrame) {
      return {
        position: this.currentReplayFrame.position,
        quaternion: this.currentReplayFrame.quaternion,
        speedKmh: this.currentReplayFrame.speedKmh,
      };
    }
    const pose = this.physics.getDronePose();
    return {
      position: pose.position,
      quaternion: pose.quaternion,
      speedKmh: pose.linvel.length() * 3.6,
    };
  }

  private syncDroneAndCameraFromFrame(
    frame: InterpolatedReplayFrame,
    dt: number,
    replayTimeSec: number
  ): void {
    // Follow recorded camera/gimbal/FLIR state unless user manually overrode camera with C
    if (!this.replayCameraOverridden) {
      if (this.cameraMode !== frame.cameraMode) {
        this.cameraMode = frame.cameraMode;
        if (this.cameraMode === 'chase') {
          this.chaseInitialized = false;
        }
        this.updateLensPassForCamera();
        this.updateCockpitMeshVisibility();
      }
      this.gimbalYawOffset = frame.gimbalYaw;
      this.gimbalPitchDeg = frame.gimbalPitch;
      this.gimbalZoom = frame.gimbalZoom;
      if (this.flirEnabled !== frame.flirEnabled) {
        this.flirEnabled = frame.flirEnabled;
        this.updateLensPassForCamera();
      }
    }

    if (this.droneModel) {
      this.droneModel.root.visible = frame.droneVisible && this.cameraMode !== 'gimbal';
      this.droneModel.root.position.copy(frame.position);
      this.droneModel.root.quaternion.copy(frame.quaternion);
      this.droneModel.update({
        dt: this.replay.isPaused() && !this.replayOfflineExporting ? 0 : dt,
        throttle: frame.throttle,
        motorsArmed: frame.motorsArmed,
        flightMode: frame.flightMode,
        cameraMode: this.cameraMode,
        afterburner: frame.afterburner,
        gForce: frame.gForce,
        aoaDeg: frame.aoaDeg,
        worldPosition: frame.position,
        worldQuaternion: frame.quaternion,
      });
    }

    if (this.mode === 'kamikaze' || this.mode === 'siha' || this.mode === 'jet' || this.isFixedWingActive) {
      const absReplayTime = this.replay.getWindowStartSec() + replayTimeSec;
      this.kamikaze.syncReplayTargetsAt(absReplayTime);
    }

    if (this.isFixedWingActive) {
      this.ballistics.computeCcipForReplay(
        frame.position,
        frame.quaternion,
        frame.velocity,
        frame.activeWeaponIdx,
        !this.hudHidden,
        frame.laserActive
      );
    } else if (this.mode === 'siha') {
      this.kamikaze.updateCcipMarker(frame.position, frame.velocity, !this.hudHidden, true);
    }

    this.updateHeadlightPose(frame.position, frame.quaternion);
    this.updateActiveCamera(dt, frame.position, frame.quaternion, frame.speedKmh);
    this.updateSihaHologram(dt, frame.position, true);
  }

  private syncAudioListener(): void {
    this.listenerFwd.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    this.listenerUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
    this.audio.updateListener(
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      this.listenerFwd.x,
      this.listenerFwd.y,
      this.listenerFwd.z,
      this.listenerUp.x,
      this.listenerUp.y,
      this.listenerUp.z
    );
  }

  private update(dt: number): void {
    this.shaderTime = (this.shaderTime + dt) % 10000;
    let simDt = dt;
    if (this.slowMoTimer > 0) {
      this.slowMoTimer = Math.max(0, this.slowMoTimer - dt);
      simDt = dt * 0.25;
    }

    const shadowFocusPos =
      this.phase === 'menu' ? this.camera.position : this.getActiveRenderPose().position;
    this.currentMap?.update(simDt, shadowFocusPos);
    if (
      (this.mode === 'kamikaze' || this.mode === 'siha' || this.mode === 'jet' || this.isFixedWingActive) &&
      this.phase !== 'menu' &&
      !this.replay.isActive()
    ) {
      this.kamikaze.updateVisuals(simDt, false, this.replay.getRecordedTimeSec());
    }

    if (this.phase === 'menu' || this.phase === 'paused') {
      if (this.phase === 'menu') {
        this.updateMenuCamera(dt);
      }
      this.stepTacticalShaderState(dt);
      this.syncAudioListener();
      this.audio.update({
        throttle: 0,
        angularLoad: 0,
        speedKmh: 0,
        motorsArmed: false,
        staticIntensity: 0,
        propwashIntensity: 0,
        droneProfile: this.settings.droneProfile,
        audioProfile: getAudioProfileForAircraft(this.aircraftId),
        aircraftId: this.aircraftId,
        afterburner: 0,
        active: false,
        dt,
      });
      return;
    }

    if (this.phase === 'target_destroyed') {
      if (this.cameraShake > 0.001) {
        this.cameraShake *= Math.exp(-6 * dt);
      } else {
        this.cameraShake = 0;
      }
      const boomPos = this.kamikaze.getLastExplosionPosition();
      const shakeMag = this.cameraShake * 0.25;
      this.camera.position.set(
        boomPos.x + Math.sin(this.menuOrbitAngle) * 16 + (Math.random() - 0.5) * shakeMag,
        boomPos.y + 8 + (Math.random() - 0.5) * shakeMag,
        boomPos.z + Math.cos(this.menuOrbitAngle) * 16
      );
      this.menuOrbitAngle += dt * 0.35;
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(boomPos);
      this.stepTacticalShaderState(dt);
      this.syncAudioListener();
      this.audio.update({
        throttle: 0,
        angularLoad: 0,
        speedKmh: 0,
        motorsArmed: false,
        staticIntensity: 0,
        propwashIntensity: 0,
        droneProfile: this.settings.droneProfile,
        audioProfile: getAudioProfileForAircraft(this.aircraftId),
        aircraftId: this.aircraftId,
        afterburner: 0,
        active: false,
        dt,
      });
      return;
    }

    if (this.statusBannerTimer > 0) {
      this.statusBannerTimer = Math.max(0, this.statusBannerTimer - dt);
    }

    if (this.replayExportDismissTimer > 0) {
      this.replayExportDismissTimer = Math.max(0, this.replayExportDismissTimer - dt);
      if (this.replayExportDismissTimer === 0 && !this.replayExportActive) {
        this.replayExportStatus = 'idle';
        this.replayExportStage = undefined;
        this.replayExportStageLabel = undefined;
        this.replayExportFallbackNotice = undefined;
        this.replayExportError = undefined;
        this.replayExportProgress = 0;
        this.emitTelemetryNow();
      }
    }

    // --- Instant Replay Playback Branch ---
    if (this.replay.isActive()) {
      const prevReplayTime = this.replay.getPlaybackTimeSec();
      const preventWrap = this.replayExportActive && !this.replayOfflineExporting;
      const frame = this.replay.advance(dt, preventWrap);
      const nextReplayTime = this.replay.getPlaybackTimeSec();
      this.currentReplayFrame = frame;

      if (!this.replay.isPaused()) {
        if (nextReplayTime < prevReplayTime) {
          this.kamikaze.clearReplayBombs();
          this.ballistics.clearReplayProjectiles();
          this.droneModel?.clearTrails();
        }
        const droppedBombs = this.replay.getBombDropEventsInWindow(prevReplayTime, nextReplayTime);
        if (droppedBombs.length > 0) {
          this.audio.playWeaponSound('bomb_release', 0.55);
        }
        for (const bd of droppedBombs) {
          this.kamikaze.triggerReplayBombVisual(bd.x, bd.y, bd.z, bd.vx, bd.vy, bd.vz);
        }
        const firedProjs = this.replay.getProjectileFireEventsInWindow(prevReplayTime, nextReplayTime);
        if (nextReplayTime < prevReplayTime) {
          this.lastReplayGunshotTime = -1;
        }
        for (const pe of firedProjs) {
          this.ballistics.triggerReplayProjectile(pe);
          const pePos = { x: pe.x, y: pe.y, z: pe.z };
          if (pe.weaponId === 'gun_20mm' || pe.weaponId === 'gun_30mm') {
            if (Math.abs(pe.time - this.lastReplayGunshotTime) >= 0.012) {
              this.lastReplayGunshotTime = pe.time;
              this.audio.playWeaponSound(pe.weaponId, 1.0, pePos);
            }
          } else if (pe.weaponId === 'hellfire' || pe.weaponId === 'maverick') {
            this.audio.playWeaponSound(
              pe.weaponId === 'maverick' ? 'missile_launch_heavy' : 'missile_launch_light',
              1.0,
              pePos
            );
          } else if (pe.weaponId === 'mk82' || pe.weaponId === 'gbu12' || pe.weaponId === 'gbu31') {
            this.audio.playWeaponSound('bomb_release', 0.65, pePos);
          }
        }
        const replayFlares = this.replay.getFlareEventsInWindow(prevReplayTime, nextReplayTime);
        for (const fe of replayFlares) {
          this.tmpFlarePos.set(fe.x, fe.y, fe.z);
          this.tmpFlareVel.set(fe.vx, fe.vy, fe.vz);
          this.ballistics.spawnReplayFlare(this.tmpFlarePos, this.tmpFlareVel);
          this.audio.playWeaponSound('flare_pop', 0.9, this.tmpFlarePos);
        }
        const crossed = this.replay.getExplosionEventsInWindow(prevReplayTime, nextReplayTime);
        for (const ev of crossed) {
          this.kamikaze.triggerExplosionVisual(ev.x, ev.y, ev.z, ev.scale);
          this.audio.playWeaponSound(
            ev.soundType ?? 'explosion_bomb',
            ev.soundType === 'explosion_jdam' ? 1.25 : Math.min(1.25, ev.scale),
            { x: ev.x, y: ev.y, z: ev.z }
          );
        }
      }

      this.replayLastPlaybackTime = nextReplayTime;

      if (this.replayExportActive && !this.replayOfflineExporting && !this.replay.isPaused()) {
        this.replayExportElapsed += dt;
        this.replayExportProgress =
          this.replayExportDuration > 0
            ? clamp(this.replayExportElapsed / this.replayExportDuration, 0, 1)
            : 0;
        if (this.replayExportElapsed < 0.7) {
          this.replayExportEtaSec = null;
        } else {
          const rem = Math.max(0, this.replayExportDuration - this.replayExportElapsed);
          this.replayExportEtaSec = rem < 1 ? 0.5 : Math.round(rem);
        }
        if (
          this.replayExportElapsed >= this.replayExportDuration ||
          nextReplayTime >= this.replay.getTrimEndSec() - 0.001
        ) {
          this.finishReplayExport(false);
        }
      }

      if (frame) {
        this.syncDroneAndCameraFromFrame(frame, dt, nextReplayTime);

        if (!this.replay.isPaused()) {
          this.kamikaze.updateVisuals(dt, true);
          this.ballistics.updateReplayProjectiles(dt);
          this.ballistics.updateFlaresVisualOnly(dt);
        }

        this.syncAudioListener();
        this.audio.update({
          throttle: frame.throttle,
          angularLoad: Math.min(1.2, frame.gForce / 6),
          speedKmh: frame.speedKmh,
          motorsArmed: frame.motorsArmed,
          staticIntensity: 0,
          propwashIntensity: 0,
          droneProfile: this.settings.droneProfile,
          audioProfile: getAudioProfileForAircraft(this.aircraftId),
          aircraftId: this.aircraftId,
          afterburner: frame.afterburner,
          active: !this.replay.isPaused(),
          dt,
        });
      }

      this.stepTacticalShaderState(dt);
      this.telemetryTimer += dt;
      if (this.telemetryTimer >= TELEMETRY_INTERVAL) {
        this.telemetryTimer = 0;
        this.emitTelemetryNow();
      }
      return;
    }

    // --- Kamikaze Impact / Respawn Camera Branch (1.6 - 1.8s) ---
    if (this.phase === 'playing' && this.mode === 'kamikaze' && this.kamikazeRespawnCamTimer > 0) {
      this.kamikazeRespawnCamTimer -= dt;
      if (this.cameraShake > 0.001) {
        this.cameraShake *= Math.exp(-6 * dt);
      } else {
        this.cameraShake = 0;
      }
      const boomPos = this.kamikaze.getLastExplosionPosition();
      const shakeMag = this.cameraShake * 0.22;
      this.kamikazeImpactOrbitAngle += dt * 0.65;
      this.camera.position.set(
        boomPos.x + Math.sin(this.kamikazeImpactOrbitAngle) * 18 + (Math.random() - 0.5) * shakeMag,
        boomPos.y + 9 + (Math.random() - 0.5) * shakeMag,
        boomPos.z + Math.cos(this.kamikazeImpactOrbitAngle) * 18
      );
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(boomPos);

      // Keep recording replay frames with droneVisible = false during impact camera
      this.replay.recordStep(dt, {
        position: boomPos,
        velocity: new THREE.Vector3(),
        quaternion: this.camera.quaternion,
        throttle: 0,
        speedKmh: 0,
        altitudeM: Math.max(0, boomPos.y),
        pitchDeg: 0,
        rollDeg: 0,
        headingDeg: 0,
        flightMode: this.controller.getFlightMode(),
        motorsArmed: false,
        droneVisible: false,
        cameraMode: this.cameraMode,
        kamikazeDestroyed: this.kamikaze.getDestroyedCount(),
        kamikazeDronesRem: this.kamikazeDronesRemaining,
      });

      this.syncAudioListener();
      this.audio.update({
        throttle: 0,
        angularLoad: 0,
        speedKmh: 0,
        motorsArmed: false,
        staticIntensity: 0,
        propwashIntensity: 0,
        droneProfile: this.settings.droneProfile,
        audioProfile: getAudioProfileForAircraft(this.aircraftId),
        aircraftId: this.aircraftId,
        afterburner: 0,
        active: true,
        dt,
      });

      if (this.kamikazeRespawnCamTimer <= 0) {
        const action = this.kamikazePendingAction;
        this.kamikazePendingAction = null;
        if (action === 'victory') {
          this.setPhase('target_destroyed');
          this.input.setPlaying(false);
          this.input.exitPointerLock();
        } else if (action === 'failed') {
          this.setPhase('crashed');
          this.input.setPlaying(false);
          this.input.exitPointerLock();
        } else {
          this.respawnKamikazeDrone();
        }
        this.emitTelemetryNow();
        return;
      }

      this.telemetryTimer += dt;
      if (this.telemetryTimer >= TELEMETRY_INTERVAL) {
        this.telemetryTimer = 0;
        this.emitTelemetryNow();
      }
      return;
    }

    // --- Live Flight / Crashed Physics Branch ---
    this.latestInput = this.input.poll(simDt);

    if (this.isFixedWingActive) {
      const gimbalActive = this.cameraMode === 'gimbal';
      const fwInput = gimbalActive
        ? { ...this.latestInput, pitch: 0, roll: 0, yaw: 0 }
        : this.latestInput;
      if (gimbalActive && this.aircraftId === 'mq9_reaper') {
        const dx = this.latestInput.mouseDeltaX ?? 0;
        const dy = this.latestInput.mouseDeltaY ?? 0;
        const slewScale = 0.0022 / this.gimbalZoom;
        this.gimbalYawOffset = clamp(this.gimbalYawOffset - dx * slewScale, -1.65, 1.65);
        this.gimbalPitchDeg = clamp(this.gimbalPitchDeg - dy * slewScale * 57.3, -89, -15);
      }

      this.physics.step(simDt, (fixedDt) => {
        this.fixedWing.stepPhysics(
          this.physics,
          fwInput,
          fixedDt,
          this.controller.isMotorsArmed()
        );
      });
    } else {
      this.physics.step(simDt, (fixedDt) => {
        this.controller.stepPhysics(this.physics, this.latestInput, fixedDt);
      });
    }

    const pose = this.physics.getDronePose();
    const speedKmh = pose.linvel.length() * 3.6;

    // Update fixed-wing / jet ballistics, continuous gun fire, laser designation & CCIP
    if (this.phase === 'playing' && this.isFixedWingActive) {
      if (this.latestInput.fireHeld && this.ballistics.isGunActive()) {
        this.fireAircraftWeapon(true);
      }

      if (this.cameraMode === 'gimbal' && this.laserEnabled) {
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
        const toi = this.physics.castRay(this.camera.position, dir, 1800);
        if (toi !== null) {
          this.laserWorldPos.copy(this.camera.position).addScaledVector(dir, toi);
          this.laserTargetDistM = Math.round(toi);
          this.ballistics.setLaserDesignation(true, this.laserWorldPos);
        } else {
          this.laserTargetDistM = 0;
          this.ballistics.setLaserDesignation(false);
        }
      } else {
        this.laserTargetDistM = 0;
        this.ballistics.setLaserDesignation(false);
      }

      this.ballistics.computeCcip(
        pose.position,
        pose.quaternion,
        pose.linvel,
        !this.hudHidden
      );

      // Track peak G-force, Mach, and airspeed for Blackbox crash telemetry
      const fwSnapNow = this.fixedWing.getTelemetrySnapshot();
      if (fwSnapNow.gForce > this.flightMaxG) this.flightMaxG = fwSnapNow.gForce;
      if (fwSnapNow.mach > this.flightPeakMach) this.flightPeakMach = fwSnapNow.mach;
      if (fwSnapNow.airspeedKts > this.flightPeakKts) this.flightPeakKts = fwSnapNow.airspeedKts;

      this.ballistics.updateFlares(
        simDt,
        pose.position,
        pose.quaternion,
        pose.linvel,
        (flarePos, flareVel) => {
          this.audio.playWeaponSound('flare_pop', 0.95, flarePos);
          this.replay.recordFlare(flarePos, flareVel);
        }
      );

      this.ballistics.update(
        simDt,
        this.fixedWing.getFlightTimeSec(),
        this.replay.getRecordedTimeSec(),
        (res, spec) => {
          const distToCam = this.camera.position.distanceTo(res.hitPos);
          const isJdam = spec.id === 'gbu31';
          const visualScale = isJdam
            ? 3.2
            : spec.kind === 'gun'
              ? 0.45
              : res.destroyedNow > 0
                ? 1.25
                : 1.0;
          const audioIntensity = isJdam
            ? 1.25
            : spec.kind === 'gun'
              ? 0.95
              : res.destroyedNow > 0
                ? 1.15
                : 0.95;
          const soundType: WeaponSoundType = isJdam
            ? 'explosion_jdam'
            : spec.kind === 'bomb'
              ? 'explosion_bomb'
              : spec.kind === 'missile'
                ? 'explosion_missile'
                : res.destroyedNow > 0
                  ? 'explosion_missile'
                  : 'impact_cannon';
          // Let AudioEngine HRTF PannerNode + 343 m/s delay + air absorption handle distance attenuation
          this.audio.playWeaponSound(soundType, audioIntensity, res.hitPos);
          this.replay.recordExplosion(res.hitPos.x, res.hitPos.y, res.hitPos.z, visualScale, soundType);
          const shakeFromDist = isJdam
            ? clamp(1.75 - distToCam / 900, 0.35, 1.75)
            : clamp(1.0 - distToCam / 520, 0.12, 1.0);
          this.cameraShake = Math.max(
            this.cameraShake,
            isJdam
              ? shakeFromDist
              : res.destroyedNow > 0
                ? Math.max(0.7, shakeFromDist * 0.95)
                : spec.kind === 'gun'
                  ? 0.14
                  : shakeFromDist * 0.45
          );
          if (res.destroyedNow > 0) {
            this.combatFeedback.hitSeq += 1;
            this.combatFeedback.killSeq += 1;
            triggerHaptic(15);
            this.statusBanner = `HEDEF İMHA (${spec.label.toUpperCase()})`;
            this.statusBannerTimer = 2.0;
          }
          this.emitTelemetryNow();
        }
      );
      if (this.ballistics.consumeJustLocked()) {
        this.combatFeedback.lockSeq += 1;
        this.audio.playTargetLock();
        triggerHaptic(15);
        this.emitTelemetryNow();
      }
    }

    // Record 60Hz full-flight sample during live flight + brief post-crash tail
    if (this.phase === 'playing') {
      this.replay.recordStep(dt, this.buildCurrentReplaySample(pose, speedKmh));
    } else if (this.phase === 'crashed' && this.crashRecordTailTimer > 0) {
      this.crashRecordTailTimer = Math.max(0, this.crashRecordTailTimer - dt);
      this.replay.recordStep(
        dt,
        this.buildCurrentReplaySample(pose, speedKmh, {
          motorsArmed: false,
          throttle: 0,
          afterburner: 0,
        })
      );
    }

    // --- Kamikaze Multi-Target Hit Check & Auto-Respawn ---
    if (this.phase === 'playing' && this.mode === 'kamikaze') {
      const hit = this.kamikaze.checkHit(
        pose.position,
        speedKmh,
        this.controller.getFlightTimeSec(),
        this.replay.getRecordedTimeSec()
      );
      if (hit) {
        this.combatFeedback.hitSeq += 1;
        this.combatFeedback.killSeq += 1;
        triggerHaptic(15);
        const hitScale = clamp(speedKmh / 140, 0.6, 1.2);
        this.kamikazeDronesRemaining = Math.max(0, this.kamikazeDronesRemaining - 1);
        this.cameraShake = 1.65;
        this.slowMoTimer = 0.25;
        this.audio.playWeaponSound('explosion_kamikaze', hitScale, hit.hitPos);
        this.replay.recordExplosion(hit.hitPos.x, hit.hitPos.y, hit.hitPos.z, hitScale, 'explosion_kamikaze');
        this.controller.setMotorsArmed(false);
        if (this.droneModel) {
          this.droneModel.root.visible = false;
        }
        this.kamikazeImpactOrbitAngle = Math.atan2(
          this.camera.position.x - hit.hitPos.x,
          this.camera.position.z - hit.hitPos.z
        );
        this.kamikazeRespawnCamTimer = 1.8;
        if (hit.allDestroyed) {
          this.kamikazePendingAction = 'victory';
          this.kamikazeMissionOutcome = 'victory';
          this.statusBanner = 'TÜM HEDEFLER İMHA EDİLDİ!';
        } else if (this.kamikazeDronesRemaining <= 0) {
          this.kamikazePendingAction = 'failed';
          this.kamikazeMissionOutcome = 'failed';
          this.statusBanner = 'GÖREV BAŞARISIZ · DRONE HAKKI BİTTİ';
        } else {
          this.kamikazePendingAction = 'respawn';
          this.kamikazeMissionOutcome = 'in_progress';
          this.statusBanner = `HEDEF İMHA (${this.kamikaze.getDestroyedCount()}/${this.kamikaze.getTargetCount()})`;
        }
        this.statusBannerTimer = 2.0;
        this.emitTelemetryNow();
        return;
      }
    }

    // --- SİHA Bomb Update & Impact Check (legacy quad SİHA fallback only) ---
    if (this.phase === 'playing' && this.mode === 'siha' && !this.isFixedWingActive) {
      if (this.kamikazeHitPending) {
        this.kamikaze.updateCcipMarker(pose.position, pose.linvel, false);
        this.kamikazeHitDelayTimer -= dt;
        if (this.kamikazeHitDelayTimer <= 0) {
          this.kamikazeHitPending = false;
          this.setPhase('target_destroyed');
          this.input.setPlaying(false);
          this.input.exitPointerLock();
          this.emitTelemetryNow();
          return;
        }
      } else {
        const impacts = this.kamikaze.updateBombs(
          simDt,
          this.controller.getFlightTimeSec(),
          this.replay.getRecordedTimeSec()
        );
        this.kamikaze.updateCcipMarker(
          pose.position,
          pose.linvel,
          !this.replay.isActive() && !this.hudHidden
        );
        for (const imp of impacts) {
          const distToDrone = pose.position.distanceTo(imp.hitPos);
          const distIntensity = clamp(1.15 - distToDrone / 240, 0.45, 1.15);
          const expScale = imp.destroyedNow > 0 ? Math.max(0.85, distIntensity) : distIntensity * 0.75;
          this.audio.playWeaponSound('explosion_bomb', expScale, imp.hitPos);
          this.replay.recordExplosion(imp.hitPos.x, imp.hitPos.y, imp.hitPos.z, expScale, 'explosion_bomb');
          this.cameraShake = Math.max(
            this.cameraShake,
            imp.destroyedNow > 0 ? 1.15 : 0.55
          );
          if (imp.destroyedNow > 0) {
            this.combatFeedback.hitSeq += 1;
            this.combatFeedback.killSeq += 1;
            triggerHaptic(15);
            this.statusBanner = `HEDEF İMHA (+${imp.destroyedNow * 2} MÜHİMMAT)`;
            this.statusBannerTimer = 2.2;
          }
          if (imp.allDestroyed) {
            this.kamikazeHitPending = true;
            this.kamikazeHitDelayTimer = 0.85;
          }
          this.emitTelemetryNow();
        }
      }
    }

    if (this.droneModel && !this.kamikazeHitPending) {
      this.droneModel.root.visible = this.cameraMode !== 'gimbal';
      this.droneModel.root.position.copy(pose.position);
      this.droneModel.root.quaternion.copy(pose.quaternion);
      this.droneModel.update({
        dt: simDt,
        throttle: this.isFixedWingActive ? this.fixedWing.getThrottle() : this.controller.getThrottle(),
        motorsArmed: this.controller.isMotorsArmed(),
        flightMode: this.controller.getFlightMode(),
        cameraMode: this.cameraMode,
        afterburner: this.isFixedWingActive ? this.fixedWing.getAfterburner() : 0,
        gForce: this.isFixedWingActive ? this.fixedWing.getGForce() : 1,
        aoaDeg: this.isFixedWingActive ? this.fixedWing.getAoaDeg() : 0,
        worldPosition: pose.position,
        worldQuaternion: pose.quaternion,
      });
    }

    this.updateHeadlightPose(pose.position, pose.quaternion);
    this.updateActiveCamera(dt, pose.position, pose.quaternion, speedKmh);
    this.updateSihaHologram(dt, pose.position, false);
    this.stepTacticalShaderState(dt);
    this.syncAudioListener();

    this.audio.update({
      throttle:
        this.phase === 'crashed'
          ? 0
          : this.isFixedWingActive
            ? this.fixedWing.getThrottle()
            : this.controller.getThrottle(),
      angularLoad:
        this.phase === 'crashed'
          ? 0
          : this.isFixedWingActive
            ? Math.min(1.2, this.fixedWing.getGForce() / 6)
            : this.controller.getAngularLoad(),
      speedKmh,
      motorsArmed: this.phase === 'crashed' ? false : this.controller.isMotorsArmed(),
      staticIntensity:
        this.phase === 'crashed'
          ? 0
          : this.cameraMode === 'fpv' && !this.isFixedWingActive
            ? this.controller.getStaticIntensity()
            : 0,
      propwashIntensity:
        this.phase === 'crashed' || this.isFixedWingActive
          ? 0
          : this.controller.getPropwashIntensity(),
      droneProfile: this.settings.droneProfile,
      audioProfile: getAudioProfileForAircraft(this.aircraftId),
      aircraftId: this.aircraftId,
      afterburner:
        this.phase === 'crashed'
          ? 0
          : this.isFixedWingActive
            ? this.fixedWing.getAfterburner()
            : 0,
      active: this.phase !== 'crashed',
      dt,
    });

    this.telemetryTimer += dt;
    if (this.telemetryTimer >= TELEMETRY_INTERVAL) {
      this.telemetryTimer = 0;
      this.emitTelemetryNow();
    }
  }

  private updateHeadlightPose(dronePos: THREE.Vector3, droneQuat: THREE.Quaternion): void {
    if (!this.headlightOn) {
      this.headlight.visible = false;
      return;
    }
    this.headlight.visible = true;

    // Mount headlight on the front nose of the 0.35m quad, angled along camera tilt
    this.headlightNoseOffset.set(0, 0.025, -0.15).applyQuaternion(droneQuat);
    this.headlight.position.copy(dronePos).add(this.headlightNoseOffset);

    const tiltRad = THREE.MathUtils.degToRad(clamp(this.settings.cameraTiltDeg ?? 30, 0, 60));
    this.headlightForward
      .set(0, Math.sin(tiltRad) * 30, -Math.cos(tiltRad) * 30)
      .applyQuaternion(droneQuat);
    this.headlightTarget.position.copy(this.headlight.position).add(this.headlightForward);
    this.headlightTarget.updateMatrixWorld();
  }

  private updateMenuCamera(dt: number): void {
    this.menuOrbitAngle += dt * 0.045;
    const isMilitaryValley =
      this.currentMapSource?.kind === 'preset' &&
      this.currentMapSource.id === 'military_valley';
    const radius = isMilitaryValley ? 185 : 150;
    const x = Math.sin(this.menuOrbitAngle) * radius;
    const z = Math.cos(this.menuOrbitAngle) * radius;
    const lookY = Math.max(14, this.activeSpawnPoint.y + 2);
    const y = Math.max(55, this.activeSpawnPoint.y + 34) + Math.sin(this.menuOrbitAngle * 1.4) * 8;

    this.camera.up.set(0, 1, 0);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(0, lookY, -20);

    if (Math.abs(this.camera.fov - 62) > 0.1) {
      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();
    }
  }

  private stepFreeLookAngles(dt: number): void {
    const { dx, dy } = this.input.consumeFreeLookDelta();
    const active = this.input.isFreeLookActive();

    if (active) {
      const sens = clamp(this.settings.mouseSensitivity, 0.2, 2.5);
      const zoomScale = clamp(this.currentFov / 75, 0.32, 1.0);
      const step = 0.0032 * Math.sqrt(sens) * zoomScale;

      if (this.cameraMode === 'chase') {
        this.freeLookYawRad = wrapAngleRad(this.freeLookYawRad - dx * step);
        this.freeLookPitchRad = clamp(
          this.freeLookPitchRad + dy * step,
          THREE.MathUtils.degToRad(-34),
          THREE.MathUtils.degToRad(56)
        );
      } else if (this.cameraMode === 'fpv' || this.cameraMode === 'gopro') {
        this.freeLookYawRad = clamp(
          this.freeLookYawRad - dx * step,
          THREE.MathUtils.degToRad(-110),
          THREE.MathUtils.degToRad(110)
        );
        this.freeLookPitchRad = clamp(
          this.freeLookPitchRad - dy * step,
          THREE.MathUtils.degToRad(-35),
          THREE.MathUtils.degToRad(75)
        );
      }
    } else {
      const decay = Math.exp(-14 * dt);
      this.freeLookYawRad *= decay;
      this.freeLookPitchRad *= decay;
      if (Math.abs(this.freeLookYawRad) < 0.0004) this.freeLookYawRad = 0;
      if (Math.abs(this.freeLookPitchRad) < 0.0004) this.freeLookPitchRad = 0;
    }
  }

  private resolveZoomedFov(baseFov: number, minFov = 24, maxWideFov = 78): number {
    if (this.opticalZoomLevel >= 0) {
      return THREE.MathUtils.lerp(baseFov, minFov, this.opticalZoomLevel);
    }
    const wideCap = Math.max(maxWideFov, baseFov + 5);
    return THREE.MathUtils.lerp(baseFov, wideCap, -this.opticalZoomLevel / 0.15);
  }

  private updateSihaHologram(
    dt: number,
    aircraftPos: THREE.Vector3,
    isReplay: boolean
  ): void {
    const isSihaPlatform = this.mode === 'siha' || this.aircraftId === 'mq9_reaper';
    const hasTarget =
      isSihaPlatform &&
      !this.hudHidden &&
      (this.phase === 'playing' || this.phase === 'paused') &&
      this.kamikaze.getNearestTargetWorldPosition(
        aircraftPos,
        this.tmpSihaTargetPos,
        isReplay
      );
    this.sihaHologram.update(dt, hasTarget, this.camera, aircraftPos, this.tmpSihaTargetPos);
  }

  private updateActiveCamera(
    dt: number,
    dronePos: THREE.Vector3,
    droneQuat: THREE.Quaternion,
    speedKmh: number
  ): void {
    const propwash = this.replay.isActive() ? 0 : this.controller.getPropwashIntensity();
    this.stepFreeLookAngles(dt);

    if (this.cameraShake > 0.001) {
      this.cameraShake *= Math.exp(-11 * dt);
    } else {
      this.cameraShake = 0;
    }

    if (this.cameraMode === 'fpv' || this.cameraMode === 'gopro') {
      this.updateFirstPersonCamera(dt, dronePos, droneQuat, speedKmh, propwash, this.cameraMode === 'gopro');
    } else if (this.cameraMode === 'gimbal') {
      this.updateGimbalCamera(dt, dronePos, droneQuat);
    } else if (this.cameraMode === 'chase') {
      this.updateChaseCamera(dt, dronePos, droneQuat, speedKmh);
    } else {
      this.updateLosCamera(dt, dronePos);
    }
  }

  private updateGimbalCamera(
    dt: number,
    dronePos: THREE.Vector3,
    droneQuat: THREE.Quaternion
  ): void {
    const zoomFov = THREE.MathUtils.lerp(58, 9, clamp(this.opticalZoomLevel, 0, 1));
    const fovAlpha = 1 - Math.exp(-12 * dt);
    this.currentFov += (zoomFov - this.currentFov) * fovAlpha;
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.camEuler.setFromQuaternion(droneQuat, 'YXZ');
    const yawRad = this.camEuler.y + this.gimbalYawOffset;
    const pitchRad = THREE.MathUtils.degToRad(this.gimbalPitchDeg);

    const shakeMag = this.cameraShake * 0.06;
    const shakeRoll = (Math.random() - 0.5) * this.cameraShake * 0.04;
    const shakePitch = (Math.random() - 0.5) * this.cameraShake * 0.03;

    this.camEuler.set(pitchRad + shakePitch, yawRad, shakeRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(this.camEuler);
    this.camera.up.set(0, 1, 0);
    const mountDrop = this.isFixedWingActive ? 1.45 : 0.16;
    this.camera.position.set(
      dronePos.x + (Math.random() - 0.5) * shakeMag,
      dronePos.y - mountDrop + (Math.random() - 0.5) * shakeMag,
      dronePos.z + (Math.random() - 0.5) * shakeMag
    );
  }

  private updateCockpitMeshVisibility(): void {
    if (!this.droneModel) return;
    const inCockpit =
      this.isFixedWingActive && (this.cameraMode === 'fpv' || this.cameraMode === 'gopro');

    const saveAndSetMat = (mat: THREE.Material, opacity: number) => {
      if (!this.cockpitOrigMatState.has(mat)) {
        this.cockpitOrigMatState.set(mat, {
          transparent: mat.transparent,
          opacity: mat.opacity,
          depthWrite: mat.depthWrite,
        });
      }
      mat.transparent = true;
      mat.opacity = opacity;
      mat.depthWrite = false;
      mat.needsUpdate = true;
    };

    const restoreMat = (mat: THREE.Material) => {
      const orig = this.cockpitOrigMatState.get(mat);
      if (orig) {
        mat.transparent = orig.transparent;
        mat.opacity = orig.opacity;
        mat.depthWrite = orig.depthWrite;
        mat.needsUpdate = true;
      }
    };

    this.droneModel.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      if (!inCockpit) {
        const origVis = this.cockpitOrigMeshVisible.get(obj);
        if (origVis !== undefined) {
          obj.visible = origVis;
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.Material) restoreMat(m);
        }
        return;
      }

      if (!this.cockpitOrigMeshVisible.has(obj)) {
        this.cockpitOrigMeshVisible.set(obj, obj.visible);
      }

      const name = obj.name;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];

      // Generic safeguard against pilot/helmet/headrest/ejection seat meshes blocking the camera
      if (COCKPIT_OCCLUDER_NAME_RE.test(name)) {
        obj.visible = false;
        return;
      }

      if (this.aircraftId === 'f22a') {
        // Hide headrest / seat-back / milky combiner glass & canopy tint meshes blocking pilot eye
        if (name === 'Object_4' || name === 'Object_6' || name === 'Object_9' || name === 'Object_20') {
          obj.visible = false;
          return;
        }
        for (const m of mats) {
          if (!(m instanceof THREE.Material)) continue;
          if (m.name === 'Glowing_green.001' || m.name === 'plumes') {
            obj.visible = false;
            return;
          }
        }
      } else if (this.aircraftId === 'f16c') {
        for (const m of mats) {
          if (!(m instanceof THREE.Material)) continue;
          if (name === 'F16C_Canopy' || m.name.toLowerCase() === 'glass') {
            saveAndSetMat(m, 0.10);
          }
        }
      } else if (this.aircraftId === 'a10c') {
        // A-10C GLB node names are swapped: A10C_Airframe uses Glass (canopy); NEVER hide A10C_Canopy (fuselage)!
        for (const m of mats) {
          if (!(m instanceof THREE.Material)) continue;
          if (m.name.toLowerCase() === 'glass') {
            saveAndSetMat(m, 0.08);
          }
        }
      }
    });
  }

  private updateFirstPersonCamera(
    dt: number,
    dronePos: THREE.Vector3,
    droneQuat: THREE.Quaternion,
    speedKmh: number,
    propwash: number,
    isGoPro: boolean
  ): void {
    // Dynamic high-speed FOV + optical zoom (Scroll)
    const baseFov = clamp(this.settings.fov, 85, 120);
    const baseTargetFov = this.isFixedWingActive
      ? 78 + clamp((speedKmh - 280) / 420, 0, 1) * 3.5
      : clamp(
          baseFov +
            clamp(speedKmh / 120, 0, 1) * 2.5 +
            Math.pow(clamp((speedKmh - 120) / 145, 0, 1), 0.85) * 7.5,
          85,
          132
        );
    const targetFov = this.resolveZoomedFov(
      baseTargetFov,
      24,
      this.isFixedWingActive ? 82 : Math.max(85, baseTargetFov)
    );

    const fovAlpha = 1 - Math.exp(-12 * dt);
    this.currentFov += (targetFov - this.currentFov) * fovAlpha;
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // Subtle g-force / angular inertia reaction (stabilized further in GoPro & fixed-wing cockpit mode)
    const inputScale = this.replay.isActive()
      ? 0
      : this.isFixedWingActive
        ? 0.25
        : isGoPro
          ? 0.45
          : 1.0;
    const targetDynPitch = -this.latestInput.pitch * 0.04 * inputScale;
    const targetDynRoll = -this.latestInput.roll * 0.03 * inputScale;
    const dynAlpha = 1 - Math.exp(-10 * dt);
    this.dynPitchOffset += (targetDynPitch - this.dynPitchOffset) * dynAlpha;
    this.dynRollOffset += (targetDynRoll - this.dynRollOffset) * dynAlpha;

    const shakeFactor = this.isFixedWingActive ? 0.16 : isGoPro ? 0.22 : 1.0;
    const totalShake = (this.cameraShake + propwash * 0.16) * shakeFactor;
    const shakeMag = totalShake * 0.045; // Kept compact relative to airframe/cockpit framing
    this.shakeOffset.set(
      (Math.random() - 0.5) * shakeMag,
      (Math.random() - 0.5) * shakeMag,
      (Math.random() - 0.5) * shakeMag
    );

    const shakeRoll = (Math.random() - 0.5) * totalShake * 0.12;
    const shakePitch = (Math.random() - 0.5) * totalShake * 0.09;

    // Cockpit anchor for fixed-wing aircraft, or Prop-in-View anchor for quadcopters
    const fixedWingOffset = this.isFixedWingActive
      ? FIXED_WING_COCKPIT_OFFSETS[this.aircraftId]
      : undefined;
    if (fixedWingOffset) {
      this.anchorWorld
        .set(fixedWingOffset[0], fixedWingOffset[1], fixedWingOffset[2])
        .applyQuaternion(droneQuat);
    } else if (this.droneModel) {
      this.anchorWorld.copy(this.droneModel.fpvCameraAnchor).applyQuaternion(droneQuat);
    } else {
      this.anchorWorld.set(0, 0.044, 0.018).applyQuaternion(droneQuat);
    }

    // Straight-ahead level view (0°) in fixed-wing cockpit so HUD/CCIP align with windscreen + Free Look head turn
    const tiltRad = this.isFixedWingActive
      ? 0
      : THREE.MathUtils.degToRad(clamp(this.settings.cameraTiltDeg ?? 30, 0, 60));
    this.camEuler.set(
      tiltRad + this.dynPitchOffset + shakePitch + this.freeLookPitchRad,
      this.freeLookYawRad,
      this.dynRollOffset + shakeRoll,
      'YXZ'
    );
    this.camOffsetQuat.setFromEuler(this.camEuler);

    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(dronePos).add(this.anchorWorld).add(this.shakeOffset);
    this.camera.quaternion.copy(droneQuat).multiply(this.camOffsetQuat);
  }

  private updateChaseCamera(
    dt: number,
    dronePos: THREE.Vector3,
    droneQuat: THREE.Quaternion,
    speedKmh: number
  ): void {
    const chaseDist = this.droneModel?.chaseDistance ?? 1.35;
    const chaseH = this.droneModel?.chaseHeight ?? 0.45;
    const baseH = this.isFixedWingActive ? chaseH * 0.68 : chaseH + 0.14;
    const minDist = chaseDist * 0.55;
    const maxDist = chaseDist * 1.6;

    // 360° Free Look spherical orbit around the aircraft
    const orbitRadius = Math.hypot(chaseDist, baseH);
    const baseElev = Math.atan2(baseH, chaseDist);
    const elev = clamp(
      baseElev + this.freeLookPitchRad,
      THREE.MathUtils.degToRad(-24),
      THREE.MathUtils.degToRad(72)
    );
    const horizR = orbitRadius * Math.cos(elev);

    this.chaseDesiredPos
      .set(
        horizR * Math.sin(this.freeLookYawRad),
        orbitRadius * Math.sin(elev),
        horizR * Math.cos(this.freeLookYawRad)
      )
      .applyQuaternion(droneQuat);
    this.chaseDesiredPos.add(dronePos);
    this.chaseDesiredPos.y = Math.max(this.isFixedWingActive ? 2.5 : 0.35, this.chaseDesiredPos.y);

    if (!this.chaseInitialized) {
      this.chaseCamPos.copy(this.chaseDesiredPos);
    } else {
      const followRate = this.input.isFreeLookActive()
        ? 28
        : this.isFixedWingActive
          ? 10
          : 16;
      const posAlpha = 1 - Math.exp(-followRate * dt);
      this.chaseCamPos.lerp(this.chaseDesiredPos, posAlpha);

      const dx = this.chaseCamPos.x - dronePos.x;
      const dy = this.chaseCamPos.y - dronePos.y;
      const dz = this.chaseCamPos.z - dronePos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxDist) {
        const s = maxDist / dist;
        this.chaseCamPos.set(
          dronePos.x + dx * s,
          Math.max(this.isFixedWingActive ? 2.5 : 0.35, dronePos.y + dy * s),
          dronePos.z + dz * s
        );
      } else if (dist < minDist && dist > 0.001) {
        const s = minDist / dist;
        this.chaseCamPos.set(
          dronePos.x + dx * s,
          Math.max(this.isFixedWingActive ? 2.5 : 0.35, dronePos.y + dy * s),
          dronePos.z + dz * s
        );
      }
    }

    // Prevent 3rd-person chase camera from clipping inside sloped mountains, piers, or buildings
    const camDx = this.chaseCamPos.x - dronePos.x;
    const camDy = this.chaseCamPos.y - dronePos.y;
    const camDz = this.chaseCamPos.z - dronePos.z;
    const camDist = Math.hypot(camDx, camDy, camDz);
    if (camDist > 0.05) {
      const invDist = 1 / camDist;
      const hitToi = this.physics.castRay(
        dronePos,
        { x: camDx * invDist, y: camDy * invDist, z: camDz * invDist },
        camDist + 0.5
      );
      if (hitToi !== null && hitToi < camDist + 0.35) {
        const clampedDist = Math.max(this.isFixedWingActive ? 3.5 : 0.45, hitToi - 0.4);
        this.chaseCamPos.set(
          dronePos.x + camDx * invDist * clampedDist,
          dronePos.y + camDy * invDist * clampedDist,
          dronePos.z + camDz * invDist * clampedDist
        );
      }
    }
    const groundProbeY = this.chaseCamPos.y + 4.0;
    const downToi = this.physics.castRay(
      { x: this.chaseCamPos.x, y: groundProbeY, z: this.chaseCamPos.z },
      { x: 0, y: -1, z: 0 },
      4.6
    );
    if (downToi !== null) {
      const minClearY = groundProbeY - downToi + (this.isFixedWingActive ? 1.4 : 0.45);
      if (this.chaseCamPos.y < minClearY) {
        this.chaseCamPos.y = minClearY;
      }
    }

    // Boresight-parallel look target for fixed-wing jets so gun pipper aligns cleanly at (50%, 50%);
    // smoothly blend to aircraft center when orbiting in Free Look.
    const orbitBlend = clamp(Math.hypot(this.freeLookYawRad, this.freeLookPitchRad) / 0.35, 0, 1);
    const defaultLookAhead = this.isFixedWingActive ? 145 : 0.18;
    const defaultLookY = this.isFixedWingActive ? baseH - 0.45 : 0.04;
    const orbitCenterY = this.isFixedWingActive ? 0.3 : 0.04;
    const lookAhead = THREE.MathUtils.lerp(defaultLookAhead, 0, orbitBlend);
    const lookY = THREE.MathUtils.lerp(defaultLookY, orbitCenterY, orbitBlend);

    this.chaseLookTarget.set(0, lookY, -lookAhead).applyQuaternion(droneQuat).add(dronePos);

    // Blend drone local +Y with world +Y so flips/dives track smoothly without gimbal-lock spin
    this.chaseUp.set(0, 1, 0).applyQuaternion(droneQuat);
    this.chaseUp.y += 0.65;
    if (this.chaseUp.lengthSq() < 0.001) {
      this.chaseUp.set(0, 1, 0);
    } else {
      this.chaseUp.normalize();
    }

    this.chaseMatrix.lookAt(this.chaseCamPos, this.chaseLookTarget, this.chaseUp);
    this.chaseTargetQuat.setFromRotationMatrix(this.chaseMatrix);

    if (!this.chaseInitialized) {
      this.chaseCamQuat.copy(this.chaseTargetQuat);
      this.chaseInitialized = true;
    } else {
      const rotAlpha = 1 - Math.exp(-28 * dt);
      this.chaseCamQuat.slerp(this.chaseTargetQuat, rotAlpha);
    }

    const baseTargetFov = 74 + clamp((speedKmh - 120) / 220, 0, 1) * 4;
    const targetFov = this.resolveZoomedFov(baseTargetFov, 24, 78);
    const fovAlpha = 1 - Math.exp(-12 * dt);
    this.currentFov += (targetFov - this.currentFov) * fovAlpha;
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.copy(this.chaseCamPos);
    this.camera.quaternion.copy(this.chaseCamQuat);
  }

  private updateLosCamera(dt: number, dronePos: THREE.Vector3): void {
    // Fixed ground/spawn observer tripod camera tracking the drone (Line-of-Sight)
    this.losPos.set(
      this.activeSpawnPoint.x + 2.5,
      Math.max(1.8, this.activeSpawnPoint.y - 1.0),
      this.activeSpawnPoint.z + 4.5
    );

    const dist = this.losPos.distanceTo(dronePos);
    if (dist < 0.4) {
      this.losPos.z += 1.5;
    }

    // Gentle dynamic telephoto zoom as the 0.35m quad flies far away
    const targetFov = clamp(65 - Math.max(0, dist - 25) * 0.22, 20, 65);
    const fovAlpha = 1 - Math.exp(-6 * dt);
    this.currentFov += (targetFov - this.currentFov) * fovAlpha;
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(this.losPos);
    this.camera.lookAt(dronePos);
  }

  private render(): void {
    if (!this.renderer || !this.renderer.hasInitialized()) return;

    if (this.renderPipeline) {
      this.renderPipeline.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    if (this.replayExportActive && !this.replayOfflineExporting) {
      if (this.currentReplayFrame && this.replayExportCanvas) {
        this.compositeExportFrame(this.currentReplayFrame, this.replayLastPlaybackTime);
      }
      if (this.replayExportVideoTrack?.requestFrame) {
        this.replayExportVideoTrack.requestFrame();
      }
    }
  }

  private computeFpmTelemetry(
    vel: THREE.Vector3,
    aircraftQuat: THREE.Quaternion
  ): FpmTelemetry {
    const speed = vel.length();
    if (speed < 1.5) {
      return { azDeg: 0, elDeg: 0, climbDeg: 0, sideslipDeg: 0 };
    }
    const blend = clamp((speed - 1.5) / 4.0, 0, 1);

    this.fpmInvQuat.copy(aircraftQuat).invert();
    this.fpmBodyVel.copy(vel).applyQuaternion(this.fpmInvQuat);
    const sideslipDeg =
      THREE.MathUtils.radToDeg(
        Math.atan2(this.fpmBodyVel.x, Math.max(2.0, -this.fpmBodyVel.z))
      ) * blend;

    const horizSpeed = Math.max(1.0, Math.hypot(vel.x, vel.z));
    const climbDeg = THREE.MathUtils.radToDeg(Math.atan2(vel.y, horizSpeed)) * blend;

    this.fpmInvQuat.copy(this.camera.quaternion).invert();
    this.fpmCamVel.copy(vel).applyQuaternion(this.fpmInvQuat);
    const denom = Math.max(1.0, speed * 0.35, -this.fpmCamVel.z);
    const camAzDeg = THREE.MathUtils.radToDeg(Math.atan2(this.fpmCamVel.x, denom)) * blend;
    const camElDeg = THREE.MathUtils.radToDeg(Math.atan2(this.fpmCamVel.y, denom)) * blend;

    const azDeg = camAzDeg;
    const elDeg = this.cameraMode === 'chase' ? climbDeg : camElDeg;

    return {
      azDeg: Math.round(azDeg * 100) / 100,
      elDeg: Math.round(elDeg * 100) / 100,
      climbDeg: Math.round(climbDeg * 100) / 100,
      sideslipDeg: Math.round(sideslipDeg * 100) / 100,
    };
  }

  private buildReplayTelemetry(
    f: InterpolatedReplayFrame,
    replayTimeSec: number
  ): TelemetryData {
    const baseReplayState = this.replay.getState();
    const replayState = {
      ...baseReplayState,
      currentTimeSec: Math.round(replayTimeSec * 100) / 100,
      enteredFromCrash: this.replayEnteredFromCrash,
      exportState: this.buildReplayExportState(),
    };
    const tiltDeg = clamp(this.settings.cameraTiltDeg ?? 30, 0, 60);
    const absReplayTime = this.replay.getWindowStartSec() + replayTimeSec;
    const targetCounts = this.kamikaze.getReplayTargetCountsAt(absReplayTime);

    const kamikazeTelemetry =
      this.mode === 'kamikaze'
        ? {
            ...this.kamikaze.getTelemetry(f.position, f.quaternion),
            targetCount: targetCounts.total,
            destroyedCount: Math.max(f.kamikazeDestroyed, targetCounts.destroyed),
            dronesRemaining: f.kamikazeDronesRem,
            dronesTotal: this.kamikazeDronesTotal,
            respawning: !f.droneVisible,
            missionOutcome: this.kamikazeMissionOutcome,
          }
        : undefined;

    const sihaTelemetry =
      this.mode === 'siha' || this.mode === 'jet' || this.isFixedWingActive
        ? {
            ...this.kamikaze.getSihaTelemetry(
              f.position,
              f.quaternion,
              this.cameraMode === 'gimbal'
            ),
            targetsRemaining: targetCounts.remaining,
            targetsTotal: targetCounts.total,
            destroyedCount: Math.max(f.sihaDestroyed, targetCounts.destroyed),
          }
        : undefined;

    const aircraftTelemetry = this.isFixedWingActive
      ? {
          aircraftId: this.aircraftId,
          airspeedKts: Math.round(f.airspeedKts),
          mach: Math.round(f.mach * 100) / 100,
          aoaDeg: Math.round(f.aoaDeg * 10) / 10,
          gForce: Math.round(f.gForce * 10) / 10,
          stallWarning: f.stallWarning,
          afterburnerPct: Math.round(f.afterburner * 100),
          sihaFlightMode: f.sihaFlightMode,
          gimbalZoom: this.gimbalZoom,
          flirEnabled: this.flirEnabled,
          laserActive: f.laserActive,
          laserTargetDistM: Math.round(f.laserDistM),
          maxG: Math.round(this.flightMaxG * 10) / 10,
          peakMach: Math.round(this.flightPeakMach * 100) / 100,
          peakAirspeedKts: Math.round(this.flightPeakKts),
          fpm: this.computeFpmTelemetry(f.velocity, f.quaternion),
          ...this.ballistics.getWeaponsForReplay(
            f.activeWeaponIdx,
            [f.ammo0, f.ammo1, f.ammo2, f.ammo3],
            this.camera
          ),
        }
      : undefined;

    return {
      speedKmh: Math.round(f.speedKmh * 10) / 10,
      altitudeM: Math.round(f.altitudeM * 10) / 10,
      throttlePct: Math.round(f.throttle * 100),
      pitchDeg: Math.round(f.pitchDeg * 10) / 10,
      rollDeg: Math.round(f.rollDeg * 10) / 10,
      headingDeg: this.isFixedWingActive
        ? Math.round(f.headingDeg * 10) / 10
        : Math.round(f.headingDeg),
      healthPct: Math.round(this.controller.getHealthPct()),
      signalPct: Math.round(this.controller.getSignalPct()),
      staticIntensity: 0,
      flightTimeSec: replayTimeSec,
      mode: this.mode,
      difficulty: this.difficulty,
      flightMode: f.flightMode,
      mapName: this.currentMapName,
      motorsArmed: f.motorsArmed,
      pointerLocked: this.input.isPointerLocked(),
      gamepadConnected: this.latestInput.gamepadConnected,
      lastImpactStrength: 0,
      statusBanner: this.statusBannerTimer > 0 ? this.statusBanner : undefined,
      headlightOn: this.headlightOn,
      lightingPreset: this.settings.lightingPreset ?? 'daylight',
      droneProfile: this.settings.droneProfile,
      propwashIntensity: 0,
      cameraMode: this.cameraMode,
      cameraTiltDeg: tiltDeg,
      replay: replayState,
      kamikaze: kamikazeTelemetry,
      siha: sihaTelemetry,
      aircraftId: this.aircraftId,
      aircraft: aircraftTelemetry,
      hudHidden: this.hudHidden,
      maxGForce: Math.round(this.flightMaxG * 10) / 10,
      combatFeedback: { ...this.combatFeedback },
      rendererBackend: this.rendererBackend,
    };
  }

  private emitTelemetryNow(): void {
    const baseReplayState = this.replay.getState();
    if (baseReplayState.active && this.currentReplayFrame) {
      this.callbacks.onTelemetry(
        this.buildReplayTelemetry(this.currentReplayFrame, this.replay.getPlaybackTimeSec())
      );
      return;
    }

    const replayState = {
      ...baseReplayState,
      enteredFromCrash: this.replayEnteredFromCrash,
      exportState: this.buildReplayExportState(),
    };
    const tiltDeg = clamp(this.settings.cameraTiltDeg ?? 30, 0, 60);
    const livePose = this.physics.getDronePose();
    const kamikazeTelemetry =
      this.mode === 'kamikaze'
        ? {
            ...this.kamikaze.getTelemetry(livePose.position, livePose.quaternion),
            dronesRemaining: this.kamikazeDronesRemaining,
            dronesTotal: this.kamikazeDronesTotal,
            respawning: this.kamikazeRespawnCamTimer > 0,
            missionOutcome: this.kamikazeMissionOutcome,
          }
        : undefined;
    const sihaTelemetry =
      this.mode === 'siha' || this.mode === 'jet' || this.isFixedWingActive
        ? this.kamikaze.getSihaTelemetry(
            livePose.position,
            livePose.quaternion,
            this.cameraMode === 'gimbal'
          )
        : undefined;
    const fwSnap = this.isFixedWingActive ? this.fixedWing.getTelemetrySnapshot() : undefined;
    const balSnap = this.isFixedWingActive ? this.ballistics.getTelemetry(this.camera) : undefined;
    const aircraftTelemetry = fwSnap && balSnap
      ? {
          aircraftId: this.aircraftId,
          ...fwSnap,
          gimbalZoom: this.gimbalZoom,
          flirEnabled: this.flirEnabled,
          laserActive: this.cameraMode === 'gimbal' && this.laserEnabled && this.laserTargetDistM > 0,
          laserTargetDistM: this.laserTargetDistM,
          maxG: Math.round(this.flightMaxG * 10) / 10,
          peakMach: Math.round(this.flightPeakMach * 100) / 100,
          peakAirspeedKts: Math.round(this.flightPeakKts),
          fpm: this.computeFpmTelemetry(livePose.linvel, livePose.quaternion),
          ...balSnap,
        }
      : undefined;

    const telemetry = this.controller.buildTelemetry(
      this.physics,
      this.latestInput,
      this.currentMapName,
      this.headlightOn,
      this.settings.lightingPreset ?? 'daylight',
      this.cameraMode,
      tiltDeg,
      replayState
    );
    telemetry.difficulty = this.difficulty;
    telemetry.kamikaze = kamikazeTelemetry;
    telemetry.siha = sihaTelemetry;
    telemetry.aircraftId = this.aircraftId;
    telemetry.aircraft = aircraftTelemetry;
    if (this.isFixedWingActive) {
      telemetry.throttlePct = Math.round(this.fixedWing.getThrottle() * 100);
      telemetry.flightTimeSec = this.fixedWing.getFlightTimeSec();
      telemetry.headingDeg =
        Math.round(this.controller.computeEulerAnglesDeg(livePose.quaternion).headingDeg * 10) / 10;
    }
    if (this.phase === 'crashed' && this.crashFlightTimeSec > 0) {
      telemetry.flightTimeSec = this.crashFlightTimeSec;
    }
    telemetry.statusBanner = this.statusBannerTimer > 0 ? this.statusBanner : undefined;
    telemetry.hudHidden = this.hudHidden;
    telemetry.maxGForce = Math.round(this.flightMaxG * 10) / 10;
    telemetry.combatFeedback = { ...this.combatFeedback };
    telemetry.rendererBackend = this.rendererBackend;
    this.callbacks.onTelemetry(telemetry);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.replayExportActive) {
      this.finishReplayExport(true);
    }

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    window.removeEventListener('resize', this.boundResize);

    this.input.detach();
    this.audio.dispose();
    this.physics.dispose();
    this.ballistics.dispose();
    this.sihaHologram.dispose();
    this.kamikaze.dispose();
    this.currentMap?.dispose();
    this.currentMap = null;

    for (const m of this.aircraftNodeMats) {
      m.dispose();
    }
    this.aircraftNodeMats.clear();

    if (this.droneModel) {
      this.scene.remove(this.droneModel.root);
      this.droneModel.dispose();
      this.droneModel = null;
    }

    this.scene.remove(this.headlight);
    this.scene.remove(this.headlightTarget);
    this.headlight.dispose();

    this.scene.environment = null;
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.skyIblHandle?.dispose();
    this.skyIblHandle = null;
    this.skyIblGeo?.dispose();
    this.skyIblGeo = null;
    this.skyIblScene = null;
    this.lastIblPreset = null;
    this.pmremGenerator?.dispose();
    this.pmremGenerator = null;

    this.renderPipeline?.dispose();
    this.renderPipeline = null;

    if (this.renderer) {
      const domEl = this.renderer.domElement;
      void this.renderer.dispose();
      if (domEl.parentElement === this.container) {
        this.container.removeChild(domEl);
      }
      this.renderer = null;
    }
  }
}

export default FpvEngine;
