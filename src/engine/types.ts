export type GameMode = 'fly' | 'training' | 'kamikaze' | 'siha' | 'jet';
export type PlatformCategory = 'fpv' | 'kamikaze' | 'siha' | 'jet';
export type AircraftAudioProfile = 'quad' | 'kamikaze_pusher' | 'turboprop' | 'jet';
export type AircraftId = 'drone' | 'switchblade600' | 'mq9_reaper' | 'f16c' | 'f22a' | 'a10c';
export type SihaFlightMode = 'CRUISE' | 'LOITER';
export type GimbalZoom = 1 | 4 | 8;
export type WeaponType = 'gbu12' | 'mk82' | 'gbu31' | 'hellfire' | 'maverick' | 'gun_20mm' | 'gun_30mm';
export type MissileLockState = 'NONE' | 'SEEK' | 'ACQ' | 'LOCKED';

export interface WeaponSlotState {
  id: WeaponType;
  label: string;
  ammo: number;
  maxAmmo: number;
}

export interface AircraftCatalogEntry {
  id: AircraftId;
  name: string;
  shortName: string;
  category: PlatformCategory;
  defaultMode: GameMode;
  modelUrl: string;
  targetSizeM: number;
  roleSummary: string;
  weaponSummary: string;
  isFixedWing: boolean;
  isJet: boolean;
}

export const AIRCRAFT_CATALOG: Record<AircraftId, AircraftCatalogEntry> = {
  drone: {
    id: 'drone',
    name: '5" Carbon Quad',
    shortName: 'FPV Quad',
    category: 'fpv',
    defaultMode: 'fly',
    modelUrl: `${import.meta.env.BASE_URL}models/drone.glb`,
    targetSizeM: 0.35,
    roleSummary: 'Serbest stil, yarış ve yüksek çeviklikli karbon X-frame.',
    weaponSummary: 'Silahsız · Keşif & Akrobasi',
    isFixedWing: false,
    isJet: false,
  },
  switchblade600: {
    id: 'switchblade600',
    name: 'Switchblade 600',
    shortName: 'SB-600',
    category: 'kamikaze',
    defaultMode: 'kamikaze',
    modelUrl: `${import.meta.env.BASE_URL}models/switchblade600.glb`,
    targetSizeM: 1.6,
    roleSummary: 'Tandem kanatlı gezinen mühimmat (Loitering Munition).',
    weaponSummary: 'Doğrudan Çarpma Harp Başlığı',
    isFixedWing: false,
    isJet: false,
  },
  mq9_reaper: {
    id: 'mq9_reaper',
    name: 'MQ-9 Reaper',
    shortName: 'MQ-9',
    category: 'siha',
    defaultMode: 'siha',
    modelUrl: `${import.meta.env.BASE_URL}models/mq9_reaper.glb`,
    targetSizeM: 20.0,
    roleSummary: 'Orta irtifa uzun havada kalışlı keşif/taarruz SİHA.',
    weaponSummary: 'GBU-12 ×6 · AGM-114 Hellfire ×4',
    isFixedWing: true,
    isJet: false,
  },
  f16c: {
    id: 'f16c',
    name: 'F-16C Block 50',
    shortName: 'F-16C',
    category: 'jet',
    defaultMode: 'jet',
    modelUrl: `${import.meta.env.BASE_URL}models/f16c.glb`,
    targetSizeM: 15.06,
    roleSummary: 'Çok amaçlı av/bombardıman jeti, yüksek çeviklik & afterburner.',
    weaponSummary: 'M61 20mm ×510 · Mk-82 ×6 · GBU-31 JDAM ×4 · Maverick ×4',
    isFixedWing: true,
    isJet: true,
  },
  f22a: {
    id: 'f22a',
    name: 'F-22A Raptor',
    shortName: 'F-22A',
    category: 'jet',
    defaultMode: 'jet',
    modelUrl: `${import.meta.env.BASE_URL}models/f22a.glb`,
    targetSizeM: 18.92,
    roleSummary: 'İtki yönlendirmeli 5. nesil hava üstünlük jeti, yüksek AoA.',
    weaponSummary: 'M61 20mm ×510 · GBU-12 ×6',
    isFixedWing: true,
    isJet: true,
  },
  a10c: {
    id: 'a10c',
    name: 'A-10C Thunderbolt II',
    shortName: 'A-10C',
    category: 'jet',
    defaultMode: 'jet',
    modelUrl: `${import.meta.env.BASE_URL}models/a10c.glb`,
    targetSizeM: 17.53,
    roleSummary: 'Düşük hızlı zırhlı yakın hava destek (CAS) uçağı.',
    weaponSummary: 'GAU-8 30mm ×1150 · Maverick ×4 · Mk-82 ×6 · GBU-31 JDAM ×4',
    isFixedWing: true,
    isJet: true,
  },
};

export interface FpmTelemetry {
  /** Horizontal velocity angle relative to active camera forward (deg, + right). */
  azDeg: number;
  /** Vertical velocity angle: camera-relative elevation in fpv/los, world flight-path climb angle in chase (deg, + up). */
  elDeg: number;
  /** World flight-path climb/dive angle atan2(vy, horizSpeed) (deg). */
  climbDeg: number;
  /** Body-frame aerodynamic sideslip angle atan2(vx_body, -vz_body) (deg). */
  sideslipDeg: number;
}

export interface AircraftTelemetry {
  aircraftId: AircraftId;
  airspeedKts: number;
  mach: number;
  aoaDeg: number;
  gForce: number;
  stallWarning: boolean;
  afterburnerPct: number;
  sihaFlightMode?: SihaFlightMode;
  gimbalZoom?: GimbalZoom;
  flirEnabled?: boolean;
  laserActive?: boolean;
  laserTargetDistM?: number;
  activeWeapon?: WeaponType;
  activeWeaponLabel?: string;
  weapons?: WeaponSlotState[];
  ccipScreen?: { x: number; y: number; visible: boolean; inRange: boolean };
  lockedTargetScreen?: { x: number; y: number; visible: boolean; distanceM: number };
  missileLockState?: MissileLockState;
  missileLockProgress?: number;
  flareAmmo?: number;
  flareMaxAmmo?: number;
  fpm?: FpmTelemetry;
  maxG?: number;
  peakMach?: number;
  peakAirspeedKts?: number;
}
export type DifficultyMode = 'realistic' | 'easy';
export type MenuScreen = 'title' | 'setup' | 'playing';
export type FlightMode = 'ACRO' | 'ANGLE';
export type DroneProfile = 'freestyle' | 'racing' | 'cinewhoop';
export type LightingPreset = 'daylight' | 'sunset' | 'overcast' | 'night';
export type CameraMode = 'fpv' | 'gopro' | 'chase' | 'los' | 'gimbal';
export type CustomDroneYawDeg = 0 | 90 | 180 | 270;
export type GraphicsQuality = 'performance' | 'high';
export type RendererBackendKind = 'webgpu' | 'webgl2';
export type GamePhase = 'menu' | 'playing' | 'paused' | 'crashed' | 'target_destroyed';
export type PresetMapId =
  | 'map1'
  | 'map2'
  | 'map3'
  | 'map4'
  | 'desert_base'
  | 'military_valley'
  | 'hakkari_mountains'
  | 'naval_port';

export type ReplayExportResolution =
  | '360p'
  | '480p'
  | '720p'
  | '1080p'
  | '1440p'
  | '2160p';
export type ReplayExportFps = 30 | 60 | 120;
export type ReplayExportQuality = `${ReplayExportResolution}${ReplayExportFps}`;
export type ReplayExportFormat = 'mp4' | 'webm';
export type ReplayExportRange = 'full' | 'last30' | 'custom';
export type ReplayExportStatus = 'idle' | 'recording' | 'completed' | 'error';
export type ReplayExportStage =
  | 'preparing'
  | 'rendering_frames'
  | 'encoding_audio'
  | 'finalizing'
  | 'realtime_recording'
  | 'done';

export interface ReplayResolutionOption {
  id: ReplayExportResolution;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
}

export const REPLAY_RESOLUTION_OPTIONS: readonly ReplayResolutionOption[] = [
  { id: '360p', label: '360p', shortLabel: '360p', width: 640, height: 360 },
  { id: '480p', label: '480p', shortLabel: '480p', width: 854, height: 480 },
  { id: '720p', label: '720p', shortLabel: '720p', width: 1280, height: 720 },
  { id: '1080p', label: '1080p', shortLabel: '1080p', width: 1920, height: 1080 },
  { id: '1440p', label: '1440p', shortLabel: '1440p', width: 2560, height: 1440 },
  { id: '2160p', label: '2160p 4K', shortLabel: '4K', width: 3840, height: 2160 },
] as const;

export const REPLAY_FPS_OPTIONS: readonly ReplayExportFps[] = [30, 60, 120] as const;

const REPLAY_BITRATE_TABLE: Record<
  ReplayExportResolution,
  Record<ReplayExportFps, number>
> = {
  '360p': { 30: 2_000_000, 60: 3_000_000, 120: 4_500_000 },
  '480p': { 30: 3_200_000, 60: 4_800_000, 120: 7_000_000 },
  '720p': { 30: 6_000_000, 60: 9_000_000, 120: 14_000_000 },
  '1080p': { 30: 10_000_000, 60: 16_000_000, 120: 24_000_000 },
  '1440p': { 30: 18_000_000, 60: 28_000_000, 120: 42_000_000 },
  '2160p': { 30: 30_000_000, 60: 45_000_000, 120: 65_000_000 },
};

export function computeReplayExportBitrate(
  resolution: ReplayExportResolution,
  fps: ReplayExportFps
): number {
  return REPLAY_BITRATE_TABLE[resolution][fps];
}

export interface ReplayExportPreset {
  id: string;
  resolution: ReplayExportResolution;
  label: string;
  width: number;
  height: number;
  fps: ReplayExportFps;
  videoBitsPerSecond: number;
}

export function buildReplayExportPreset(
  resolution: ReplayExportResolution,
  fps: ReplayExportFps
): ReplayExportPreset {
  const opt =
    REPLAY_RESOLUTION_OPTIONS.find((r) => r.id === resolution) ??
    REPLAY_RESOLUTION_OPTIONS[3];
  const videoBitsPerSecond = computeReplayExportBitrate(opt.id, fps);
  const mbps = (videoBitsPerSecond / 1_000_000).toFixed(
    videoBitsPerSecond % 1_000_000 === 0 ? 0 : 1
  );
  return {
    id: `${opt.id}${fps}`,
    resolution: opt.id,
    label: `${opt.label} · ${fps} FPS (${mbps} Mbps)`,
    width: opt.width & ~1,
    height: opt.height & ~1,
    fps,
    videoBitsPerSecond,
  };
}

export const REPLAY_EXPORT_PRESETS: readonly ReplayExportPreset[] = [
  buildReplayExportPreset('720p', 30),
  buildReplayExportPreset('1080p', 60),
  buildReplayExportPreset('1440p', 60),
  buildReplayExportPreset('2160p', 60),
] as const;

export interface ReplayExportState {
  status: ReplayExportStatus;
  recording: boolean;
  resolution: ReplayExportResolution;
  fps: ReplayExportFps;
  format: ReplayExportFormat;
  range: ReplayExportRange;
  clipDurationSec?: number;
  progress: number; // 0..1
  etaSec?: number | null;
  stage?: ReplayExportStage;
  stageLabel?: string;
  fallbackNotice?: string;
  error?: string;
}

export interface ReplayState {
  active: boolean;
  paused: boolean;
  currentTimeSec: number;
  durationSec: number;
  progress: number; // 0..1
  trimStartSec?: number;
  trimEndSec?: number;
  trimInProgress?: number; // 0..1
  trimOutProgress?: number; // 0..1
  hasFrames?: boolean;
  enteredFromCrash?: boolean;
  exportState?: ReplayExportState;
}

export interface PresetMapInfo {
  id: PresetMapId;
  name: string;
  subtitle: string;
  description: string;
  accentColor: string;
  url: string;
}

export interface CustomMapSource {
  kind: 'custom';
  file: File;
  name: string;
  scale: number;
  spawnHeightOffset?: number;
}

export interface PresetMapSource {
  kind: 'preset';
  id: PresetMapId;
}

export type MapSource = PresetMapSource | CustomMapSource;

export interface FlightSetupConfig {
  mode: GameMode;
  difficulty: DifficultyMode;
  mapSource: MapSource;
}

export interface GameSettings {
  difficulty?: DifficultyMode;
  droneProfile: DroneProfile;
  lightingPreset: LightingPreset;
  exposure: number;
  quality: GraphicsQuality;
  shadowsEnabled: boolean;
  bloomEnabled: boolean;
  aoEnabled: boolean;
  motionBlurEnabled: boolean;
  fogDensity: number;
  drawDistance: number;
  fov: number;
  cameraTiltDeg: number;
  lensDistortion: number;
  staticMultiplier: number;
  mouseSensitivity: number;
  invertY: boolean;
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  expo: number;
  gamepadDeadzone: number;
  customDroneYawDeg: CustomDroneYawDeg;
  masterVolume: number;
  motorVolume: number;
  impactStaticVolume: number;
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  difficulty: 'realistic',
  droneProfile: 'cinewhoop',
  lightingPreset: 'daylight',
  exposure: 1.15,
  quality: 'performance',
  shadowsEnabled: true,
  bloomEnabled: false,
  aoEnabled: true,
  motionBlurEnabled: true,
  fogDensity: 0.52,
  drawDistance: 650,
  fov: 120,
  cameraTiltDeg: 30,
  lensDistortion: 1.0,
  staticMultiplier: 1.0,
  mouseSensitivity: 1.0,
  invertY: false,
  pitchRate: 1.0,
  rollRate: 1.0,
  yawRate: 1.0,
  expo: 0.09,
  gamepadDeadzone: 0.08,
  customDroneYawDeg: 0,
  masterVolume: 0.7,
  motorVolume: 0.25,
  impactStaticVolume: 0.75,
};

export const PRESET_MAPS: PresetMapInfo[] = [
  {
    id: 'map1',
    name: 'Gece Şehri',
    subtitle: 'MAP 1 // METROPOL',
    description: 'Neon ışıklı gökdelenler, ana bulvar ve FPV yarış kapılarıyla yoğun şehir uçuşu.',
    accentColor: '#f59e0b',
    url: `${import.meta.env.BASE_URL}maps/map1.glb`,
  },
  {
    id: 'map2',
    name: 'Açık Alan Antrenman',
    subtitle: 'MAP 2 // ARENA',
    description: 'Geniş açık saha, alçak engeller, slalom direkleri ve serbest stil pratik kapıları.',
    accentColor: '#10b981',
    url: `${import.meta.env.BASE_URL}maps/map2.glb`,
  },
  {
    id: 'map3',
    name: 'Dar Koridorlar',
    subtitle: 'MAP 3 // ENDÜSTRİYEL',
    description: 'Sıkışık endüstriyel bloklar, dar geçiş tünelleri ve teknik hassasiyet parkuru.',
    accentColor: '#38bdf8',
    url: `${import.meta.env.BASE_URL}maps/map3.glb`,
  },
  {
    id: 'map4',
    name: 'Gün Batımı Kuleleri',
    subtitle: 'MAP 4 // YÜKSEK İRTİFA',
    description: 'Kızıl gün batımı altında dev kuleler, dikey dalış hatları ve köprü geçişleri.',
    accentColor: '#f43f5e',
    url: `${import.meta.env.BASE_URL}maps/map4.glb`,
  },
  {
    id: 'desert_base',
    name: 'Savaş Alanı / Çöl Üssü',
    subtitle: 'MAP 5 // ÇÖL ÜSSÜ',
    description: 'Açık çöl arazisi, alçak kum tepeleri, pist, hangarlar, gözetleme ve radar kulesi.',
    accentColor: '#d97706',
    url: `${import.meta.env.BASE_URL}maps/desert_base.glb`,
  },
  {
    id: 'military_valley',
    name: 'Askeri Operasyon Vadisi',
    subtitle: 'GENİŞ ÜS & VADİ',
    description: '1200m geniş askeri vadi, içinden uçulabilen düz çatılı hangarlar, taktik köprü ve ileri karakol.',
    accentColor: '#78716c',
    url: `${import.meta.env.BASE_URL}maps/military_valley.glb`,
  },
  {
    id: 'hakkari_mountains',
    name: 'Hakkari Dağları',
    subtitle: '4500m // DAĞ & KANYON',
    description: '4500m sarp dağ sırtları, derin kanyon trench-run hattı, ana kalekol üssü, taş köprü ve ileri karakollar.',
    accentColor: '#a8a29e',
    url: `${import.meta.env.BASE_URL}maps/hakkari_mountains.glb`,
  },
  {
    id: 'naval_port',
    name: 'Askeri Liman & Deniz Üssü',
    subtitle: '4500m // LİMAN & DENİZ',
    description: '4500m yansımalı deniz, rıhtım vinçleri, konteyner labirenti, fırkateynler, yakıt çiftliği ve kıyı pisti.',
    accentColor: '#0ea5e9',
    url: `${import.meta.env.BASE_URL}maps/naval_port.glb`,
  },
];

export interface KamikazeTelemetry {
  active: boolean;
  targetCount: number;
  destroyedCount: number;
  dronesRemaining: number;
  dronesTotal: number;
  respawning: boolean;
  missionOutcome?: 'in_progress' | 'victory' | 'failed';
  distanceM: number;
  bearingDeg: number;
  elevationDeg: number;
  inFront: boolean;
  impactSpeedKmh: number;
  destroyTimeSec: number;
}

export interface SihaTelemetry {
  active: boolean;
  gimbalActive: boolean;
  ammoRemaining: number;
  ammoMax: number;
  activeBombs: number;
  targetsRemaining: number;
  targetsTotal: number;
  destroyedCount: number;
  distanceM: number;
  bearingDeg: number;
  lastDestroyTimeSec: number;
}

export interface CombatFeedbackState {
  fireSeq: number;
  hitSeq: number;
  killSeq: number;
  lockSeq: number;
}

export interface TelemetryData {
  speedKmh: number;
  altitudeM: number;
  throttlePct: number;
  pitchDeg: number;
  rollDeg: number;
  headingDeg: number;
  healthPct: number;
  signalPct: number;
  staticIntensity: number;
  flightTimeSec: number;
  mode: GameMode;
  difficulty?: DifficultyMode;
  flightMode: FlightMode;
  mapName: string;
  motorsArmed: boolean;
  pointerLocked: boolean;
  gamepadConnected: boolean;
  lastImpactStrength: number;
  headlightOn: boolean;
  lightingPreset: LightingPreset;
  droneProfile: DroneProfile;
  propwashIntensity: number;
  cameraMode: CameraMode;
  cameraTiltDeg: number;
  replay: ReplayState;
  kamikaze?: KamikazeTelemetry;
  siha?: SihaTelemetry;
  aircraftId?: AircraftId;
  aircraft?: AircraftTelemetry;
  statusBanner?: string;
  hudHidden?: boolean;
  maxGForce?: number;
  combatFeedback?: CombatFeedbackState;
  rendererBackend?: RendererBackendKind;
}

export interface CityColliderBox {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
}

export interface TrimeshColliderData {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface MapVisualSettings {
  quality: GraphicsQuality;
  shadowsEnabled: boolean;
  fogDensity: number;
  drawDistance: number;
  lightingPreset: LightingPreset;
  exposure: number;
}

export interface MapTargetZone {
  name: string;
  x: number;
  z: number;
  radius: number;
  elevationY?: number;
  sampleHeight?: (x: number, z: number) => number;
  surface?: 'ground' | 'water' | 'any';
  variantHint?: 'vehicle' | 'depot' | 'radar' | 'vessel';
}

export interface MapBuildResult {
  name: string;
  boxColliders: CityColliderBox[];
  trimeshColliders: TrimeshColliderData[];
  spawnPoint: { x: number; y: number; z: number };
  targetZones?: MapTargetZone[];
  setVisualSettings: (opts: MapVisualSettings) => void;
  update: (dt: number, focusPos?: { x: number; y: number; z: number }) => void;
  dispose: () => void;
}

export type CityBuildResult = MapBuildResult;

export interface FpvEngineCallbacks {
  onTelemetry: (data: TelemetryData) => void;
  onPhaseChange: (phase: GamePhase) => void;
  onMapLoadingChange?: (loading: boolean, statusText?: string) => void;
  onSettingsChange?: (patch: Partial<GameSettings>) => void;
  onBackendReady?: (backend: RendererBackendKind) => void;
  onRestart?: () => void;
}
