import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FpvEngine } from './engine/FpvEngine';
import type { InputManager } from './engine/InputManager';
import {
  DEFAULT_GAME_SETTINGS,
  type AircraftId,
  type CustomDroneYawDeg,
  type DifficultyMode,
  type DroneProfile,
  type FlightMode,
  type GameMode,
  type GamePhase,
  type GameSettings,
  type LightingPreset,
  type MapSource,
  type RendererBackendKind,
  type ReplayExportFormat,
  type ReplayExportFps,
  type ReplayExportRange,
  type ReplayExportResolution,
  type TelemetryData,
} from './engine/types';
import { MainMenu } from './ui/MainMenu';
import { FpvOsd } from './ui/FpvOsd';
import { PauseOverlay } from './ui/PauseOverlay';
import { OrientationGuard } from './ui/OrientationGuard';
import { LoadingOverlay } from './ui/LoadingOverlay';

const SETTINGS_STORAGE_KEY = 'fpv_drone_settings_v6';

const INITIAL_TELEMETRY: TelemetryData = {
  speedKmh: 0,
  altitudeM: 0,
  throttlePct: 0,
  pitchDeg: 0,
  rollDeg: 0,
  headingDeg: 0,
  healthPct: 100,
  signalPct: 99,
  staticIntensity: 0,
  flightTimeSec: 0,
  mode: 'fly',
  difficulty: DEFAULT_GAME_SETTINGS.difficulty ?? 'realistic',
  flightMode: 'ACRO',
  mapName: 'Askeri Operasyon Vadisi',
  motorsArmed: true,
  pointerLocked: false,
  gamepadConnected: false,
  lastImpactStrength: 0,
  headlightOn: false,
  lightingPreset: 'daylight',
  droneProfile: 'cinewhoop',
  propwashIntensity: 0,
  cameraMode: 'fpv',
  cameraTiltDeg: DEFAULT_GAME_SETTINGS.cameraTiltDeg,
  replay: {
    active: false,
    paused: false,
    currentTimeSec: 0,
    durationSec: 0,
    progress: 0,
  },
};

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function isValidDifficultyMode(v: unknown): v is DifficultyMode {
  return v === 'realistic' || v === 'easy';
}

function isValidDroneProfile(v: unknown): v is DroneProfile {
  return v === 'freestyle' || v === 'racing' || v === 'cinewhoop';
}

function isValidLightingPreset(v: unknown): v is LightingPreset {
  return (
    v === 'daylight' || v === 'sunset' || v === 'overcast' || v === 'night'
  );
}

function isValidCustomDroneYawDeg(v: unknown): v is CustomDroneYawDeg {
  return v === 0 || v === 90 || v === 180 || v === 270;
}

function loadSettings(): GameSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GAME_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    const d = DEFAULT_GAME_SETTINGS;

    return {
      difficulty: isValidDifficultyMode(parsed.difficulty)
        ? parsed.difficulty
        : (d.difficulty ?? 'realistic'),
      quality:
        parsed.quality === 'performance' || parsed.quality === 'high'
          ? parsed.quality
          : d.quality,
      shadowsEnabled:
        typeof parsed.shadowsEnabled === 'boolean'
          ? parsed.shadowsEnabled
          : d.shadowsEnabled,
      bloomEnabled:
        typeof parsed.bloomEnabled === 'boolean'
          ? parsed.bloomEnabled
          : d.bloomEnabled,
      aoEnabled:
        typeof parsed.aoEnabled === 'boolean' ? parsed.aoEnabled : d.aoEnabled,
      motionBlurEnabled:
        typeof parsed.motionBlurEnabled === 'boolean'
          ? parsed.motionBlurEnabled
          : d.motionBlurEnabled,
      fogDensity: clampNumber(parsed.fogDensity, 0, 1, d.fogDensity),
      drawDistance: clampNumber(parsed.drawDistance, 200, 1200, d.drawDistance),
      fov: clampNumber(parsed.fov, 85, 120, d.fov),
      cameraTiltDeg: clampNumber(
        parsed.cameraTiltDeg,
        0,
        60,
        d.cameraTiltDeg
      ),
      lensDistortion: clampNumber(
        parsed.lensDistortion,
        0,
        1,
        d.lensDistortion
      ),
      staticMultiplier: clampNumber(
        parsed.staticMultiplier,
        0,
        1.5,
        d.staticMultiplier
      ),
      mouseSensitivity: clampNumber(
        parsed.mouseSensitivity,
        0.2,
        2.5,
        d.mouseSensitivity
      ),
      invertY:
        typeof parsed.invertY === 'boolean' ? parsed.invertY : d.invertY,
      pitchRate: clampNumber(parsed.pitchRate, 0.4, 2.0, d.pitchRate),
      rollRate: clampNumber(parsed.rollRate, 0.4, 2.0, d.rollRate),
      yawRate: clampNumber(parsed.yawRate, 0.4, 2.0, d.yawRate),
      expo: clampNumber(parsed.expo, 0, 0.85, d.expo),
      gamepadDeadzone: clampNumber(
        parsed.gamepadDeadzone,
        0.02,
        0.3,
        d.gamepadDeadzone
      ),
      masterVolume: clampNumber(parsed.masterVolume, 0, 1, d.masterVolume),
      motorVolume: clampNumber(parsed.motorVolume, 0, 1, d.motorVolume),
      impactStaticVolume: clampNumber(
        parsed.impactStaticVolume,
        0,
        1,
        d.impactStaticVolume
      ),
      droneProfile: isValidDroneProfile(parsed.droneProfile)
        ? parsed.droneProfile
        : d.droneProfile,
      lightingPreset: isValidLightingPreset(parsed.lightingPreset)
        ? parsed.lightingPreset
        : d.lightingPreset,
      exposure: clampNumber(parsed.exposure, 0.5, 2.2, d.exposure),
      customDroneYawDeg: isValidCustomDroneYawDeg(parsed.customDroneYawDeg)
        ? parsed.customDroneYawDeg
        : d.customDroneYawDeg,
    };
  } catch {
    return { ...DEFAULT_GAME_SETTINGS };
  }
}

function saveSettings(settings: GameSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export interface FlightStats {
  peakSpeedKmh: number;
  maxAltitudeM: number;
  maxG: number;
  peakMach: number;
}

export function App(): React.ReactElement {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FpvEngine | null>(null);
  const [inputManager, setInputManager] = useState<InputManager | null>(null);
  const initialSettingsRef = useRef<GameSettings>(loadSettings());

  const [phase, setPhase] = useState<GamePhase>('menu');
  const [settings, setSettings] = useState<GameSettings>(
    () => initialSettingsRef.current
  );
  const [telemetry, setTelemetry] = useState<TelemetryData>(INITIAL_TELEMETRY);
  const [flightStats, setFlightStats] = useState<FlightStats>({
    peakSpeedKmh: 0,
    maxAltitudeM: 0,
    maxG: 1.0,
    peakMach: 0,
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [initProgress, setInitProgress] = useState<{
    stage: string;
    progress: number;
  }>({
    stage: 'Grafik motoru başlatılıyor…',
    progress: 8,
  });
  const [rendererBackend, setRendererBackend] =
    useState<RendererBackendKind | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [isMapLoading, setIsMapLoading] = useState<boolean>(false);
  const [mapLoadingText, setMapLoadingText] = useState<string>('');
  const [mapLoadError, setMapLoadError] = useState<string | null>(null);
  const [launchLoading, setLaunchLoading] = useState<{
    visible: boolean;
    stage: string;
    progress: number;
    subtitle?: string;
  }>({
    visible: false,
    stage: 'Grafik motoru başlatılıyor…',
    progress: 0,
  });

  const [customDroneName, setCustomDroneName] = useState<string | null>(null);
  const [isDroneModelLoading, setIsDroneModelLoading] =
    useState<boolean>(false);
  const [droneModelError, setDroneModelError] = useState<string | null>(null);

  const phaseRef = useRef<GamePhase>(phase);
  phaseRef.current = phase;
  const settingsRef = useRef<GameSettings>(settings);
  settingsRef.current = settings;

  useEffect(() => {
    const container = canvasHostRef.current;
    if (!container) return;

    let cancelled = false;
    setIsLoading(true);
    setInitError(null);

    const engine = new FpvEngine(container, initialSettingsRef.current, {
      onTelemetry: (data: TelemetryData) => {
        if (cancelled) return;
        setTelemetry(data);
        if (
          data.lightingPreset !== settingsRef.current.lightingPreset ||
          data.cameraTiltDeg !== settingsRef.current.cameraTiltDeg
        ) {
          const synced: GameSettings = {
            ...settingsRef.current,
            lightingPreset: data.lightingPreset,
            cameraTiltDeg: data.cameraTiltDeg,
          };
          settingsRef.current = synced;
          setSettings(synced);
          saveSettings(synced);
        }
        if (phaseRef.current === 'playing' && !data.replay?.active) {
          const curG = Math.max(
            1.0,
            data.aircraft?.gForce ?? 1.0,
            data.aircraft?.maxG ?? 1.0,
            data.maxGForce ?? 1.0
          );
          const curMach = Math.max(
            data.aircraft?.mach ?? 0,
            data.aircraft?.peakMach ?? 0
          );
          setFlightStats((prev) => {
            if (
              data.speedKmh > prev.peakSpeedKmh ||
              data.altitudeM > prev.maxAltitudeM ||
              curG > prev.maxG ||
              curMach > prev.peakMach
            ) {
              return {
                peakSpeedKmh: Math.max(prev.peakSpeedKmh, data.speedKmh),
                maxAltitudeM: Math.max(prev.maxAltitudeM, data.altitudeM),
                maxG: Math.max(prev.maxG, curG),
                peakMach: Math.max(prev.peakMach, curMach),
              };
            }
            return prev;
          });
        }
      },
      onPhaseChange: (nextPhase: GamePhase) => {
        if (cancelled) return;
        setPhase(nextPhase);
      },
      onMapLoadingChange: (loading: boolean, statusText?: string) => {
        if (cancelled) return;
        setIsMapLoading(loading);
        setMapLoadingText(statusText ?? '');
      },
      onSettingsChange: (patch: Partial<GameSettings>) => {
        if (cancelled) return;
        const next: GameSettings = { ...settingsRef.current, ...patch };
        settingsRef.current = next;
        setSettings(next);
        saveSettings(next);
      },
      onBackendReady: (backend: RendererBackendKind) => {
        if (cancelled) return;
        setRendererBackend(backend);
      },
      onRestart: () => {
        if (cancelled) return;
        setFlightStats({ peakSpeedKmh: 0, maxAltitudeM: 0, maxG: 1.0, peakMach: 0 });
      },
    });

    engineRef.current = engine;
    setInputManager(engine.getInputManager());

    engine
      .init((stage: string, progress: number) => {
        if (cancelled) return;
        setInitProgress({ stage, progress });
      })
      .then(() => {
        if (cancelled) return;
        setRendererBackend(engine.getRendererBackend());
        engine.setDifficulty(
          initialSettingsRef.current.difficulty ?? 'realistic'
        );
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Simülasyon motoru başlatılırken beklenmeyen bir hata oluştu.';
        setInitError(message);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
      engineRef.current = null;
      setInputManager(null);
      engine.dispose();
    };
  }, []);

  const handleSettingsChange = useCallback((next: GameSettings) => {
    settingsRef.current = next;
    setSettings(next);
    saveSettings(next);
    if (next.difficulty) {
      engineRef.current?.setDifficulty(next.difficulty);
    }
    engineRef.current?.updateSettings(next);
  }, []);

  const handleResetSettings = useCallback(() => {
    const fresh = { ...DEFAULT_GAME_SETTINGS };
    settingsRef.current = fresh;
    setSettings(fresh);
    saveSettings(fresh);
    engineRef.current?.setDifficulty(fresh.difficulty ?? 'realistic');
    engineRef.current?.updateSettings(fresh);
  }, []);

  const handleUploadDroneModel = useCallback(async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    setDroneModelError(null);
    setIsDroneModelLoading(true);
    try {
      const loadedName = await engine.loadCustomDroneModel(file);
      setCustomDroneName(loadedName || file.name);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : '3D drone modeli yüklenirken hata oluştu. Lütfen geçerli bir .glb veya .gltf dosyası seçin.';
      setDroneModelError(message);
    } finally {
      setIsDroneModelLoading(false);
    }
  }, []);

  const handleResetDroneModel = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setDroneModelError(null);
    setIsDroneModelLoading(true);
    try {
      await engine.resetDroneModel();
      setCustomDroneName(null);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : 'Varsayılan drone modeline dönülürken bir hata oluştu.';
      setDroneModelError(message);
    } finally {
      setIsDroneModelLoading(false);
    }
  }, []);

  const handleStartFlight = useCallback(
    async (
      mode: GameMode,
      mapSource: MapSource,
      difficulty: DifficultyMode,
      flightMode?: FlightMode,
      aircraftId?: AircraftId
    ) => {
      const engine = engineRef.current;
      if (!engine) return;
      setMapLoadError(null);
      setFlightStats({ peakSpeedKmh: 0, maxAltitudeM: 0, maxG: 1.0, peakMach: 0 });
      if (settingsRef.current.difficulty !== difficulty) {
        const next: GameSettings = { ...settingsRef.current, difficulty };
        settingsRef.current = next;
        setSettings(next);
        saveSettings(next);
      }
      engine.setDifficulty(difficulty);
      setLaunchLoading({
        visible: true,
        stage: 'Grafik motoru başlatılıyor…',
        progress: 5,
      });
      try {
        await engine.startGame(
          mode,
          mapSource,
          difficulty,
          flightMode,
          aircraftId,
          (stage: string, progress: number) => {
            setLaunchLoading((prev) => ({
              ...prev,
              visible: true,
              stage,
              progress,
            }));
          }
        );
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : 'Harita yüklenirken bir hata oluştu. Lütfen geçerli bir 3D dosya seçin.';
        setMapLoadError(message);
        setIsMapLoading(false);
      } finally {
        setLaunchLoading((prev) => ({
          ...prev,
          visible: false,
        }));
      }
    },
    []
  );

  const handlePreviewMap = useCallback((mapSource: MapSource) => {
    const engine = engineRef.current;
    if (!engine) return;
    setMapLoadError(null);
    void engine.loadMap(mapSource).catch((err: unknown) => {
      const message =
        err instanceof Error
          ? err.message
          : 'Harita önizlemesi yüklenirken bir hata oluştu.';
      setMapLoadError(message);
      setIsMapLoading(false);
    });
  }, []);

  const handleResume = useCallback(() => {
    engineRef.current?.resume();
  }, []);

  const handleRestart = useCallback(() => {
    setFlightStats({ peakSpeedKmh: 0, maxAltitudeM: 0, maxG: 1.0, peakMach: 0 });
    engineRef.current?.restart();
  }, []);

  const handleReturnToMenu = useCallback(() => {
    setMapLoadError(null);
    engineRef.current?.returnToMenu();
  }, []);

  const handleRequestPointerLock = useCallback(() => {
    engineRef.current?.requestPointerLock();
  }, []);

  const handleToggleReplayPause = useCallback(() => {
    engineRef.current?.toggleReplayPause();
  }, []);

  const handleSetReplayPaused = useCallback((paused: boolean) => {
    engineRef.current?.setReplayPaused(paused);
  }, []);

  const handleSetReplayTrim = useCallback(
    (inProgress01: number, outProgress01: number, editedHandle?: 'in' | 'out') => {
      engineRef.current?.setReplayTrim(inProgress01, outProgress01, editedHandle);
    },
    []
  );

  const handleExitReplay = useCallback(() => {
    engineRef.current?.exitReplay();
  }, []);

  const handleSeekReplay = useCallback((progress01: number) => {
    engineRef.current?.seekReplay(progress01);
  }, []);

  const handleToggleFlightMode = useCallback(() => {
    engineRef.current?.toggleFlightMode();
  }, []);

  const handleCycleCamera = useCallback(() => {
    engineRef.current?.cycleCameraMode();
  }, []);

  const handleToggleHud = useCallback(() => {
    engineRef.current?.toggleHud();
  }, []);

  useEffect(() => {
    const preventF1Help = (e: KeyboardEvent) => {
      if (e.code === 'F1') {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', preventF1Help, true);
    return () => window.removeEventListener('keydown', preventF1Help, true);
  }, []);

  const handleStartReplay = useCallback(() => {
    engineRef.current?.toggleReplay();
  }, []);

  const handleStartReplayExport = useCallback(
    (
      resolution: ReplayExportResolution,
      fps: ReplayExportFps,
      format: ReplayExportFormat,
      range: ReplayExportRange
    ) => {
      engineRef.current?.startReplayExport(resolution, fps, format, range);
    },
    []
  );

  const handleCancelReplayExport = useCallback(() => {
    engineRef.current?.cancelReplayExport();
  }, []);

  return (
    <div className="fixed inset-0 w-screen h-screen overflow-hidden bg-[#0a0d12] text-zinc-100 select-none">
      {/* Three.js Canvas Host */}
      <div ref={canvasHostRef} className="absolute inset-0" />

      {/* Initialization Loading Overlay (uses unified LoadingOverlay with GPU init stage) */}
      <LoadingOverlay
        visible={isLoading}
        stage={initProgress.stage}
        progress={initProgress.progress}
        rendererBackend={rendererBackend}
      />

      {/* Map Loading Overlay (preset switch or custom GLB/FBX/OBJ load) */}
      {!isLoading && isMapLoading && !launchLoading.visible && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0a0d12]/78">
          <div className="flex flex-col items-center gap-4 px-8 py-7 rounded-[3px] bg-[#0c0f14]/96 border border-[#262e38] shadow-2xl">
            <div className="relative h-9 w-9">
              <div className="absolute inset-0 rounded-full border-2 border-[#262e38]" />
              <div className="absolute inset-0 rounded-full border-2 border-t-[#e5951a] animate-spin" />
            </div>
            <div className="text-center space-y-1">
              <div className="font-mono text-xs tracking-[0.22em] uppercase text-zinc-100">
                HARİTA YÜKLENİYOR
              </div>
              <div className="text-xs text-zinc-400">
                {mapLoadingText || 'Geometri ve çarpışma ağı hazırlanıyor...'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Initialization Error State */}
      {!isLoading && initError && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-[#0a0d12]/96">
          <div className="max-w-md w-full rounded-[3px] bg-[#0c0f14]/96 border border-red-500/45 p-6 shadow-2xl space-y-4">
            <div className="font-mono text-xs tracking-[0.2em] uppercase text-red-400">
              BAŞLATMA HATASI
            </div>
            <p className="text-sm text-zinc-300 leading-relaxed">{initError}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 rounded-[2px] bg-[#c97a10] hover:bg-[#dc8816] border border-[#f59e0b]/80 text-[#090b0e] font-bold text-sm tracking-[0.14em] uppercase transition-colors cursor-pointer"
            >
              SAYFAYI YENİLE
            </button>
          </div>
        </div>
      )}

      {/* 2-Stage AAA Glassmorphism Main Menu (Title -> Setup + Settings Modal) */}
      {!isLoading && !initError && phase === 'menu' && (
        <MainMenu
          settings={settings}
          onUpdateSettings={handleSettingsChange}
          onResetSettings={handleResetSettings}
          onStartFlight={handleStartFlight}
          onPreviewMap={handlePreviewMap}
          gamepadConnected={telemetry.gamepadConnected}
          mapLoadError={mapLoadError}
          onClearMapLoadError={() => setMapLoadError(null)}
          customDroneName={customDroneName}
          isDroneModelLoading={isDroneModelLoading}
          droneModelError={droneModelError}
          onUploadDroneModel={handleUploadDroneModel}
          onResetDroneModel={handleResetDroneModel}
          rendererBackend={rendererBackend ?? telemetry.rendererBackend ?? null}
        />
      )}

      {/* In-Flight Betaflight FPV OSD & Instant Replay Overlay */}
      {!isLoading && !initError && phase !== 'menu' && (
        <FpvOsd
          telemetry={telemetry}
          phase={phase}
          inputManager={inputManager}
          onRequestPointerLock={handleRequestPointerLock}
          onToggleReplayPause={handleToggleReplayPause}
          onSetReplayPaused={handleSetReplayPaused}
          onSetReplayTrim={handleSetReplayTrim}
          onExitReplay={handleExitReplay}
          onSeekReplay={handleSeekReplay}
          onCycleCamera={handleCycleCamera}
          onToggleHud={handleToggleHud}
          onStartReplayExport={handleStartReplayExport}
          onCancelReplayExport={handleCancelReplayExport}
        />
      )}

      {/* Pause, Crash & Target Destroyed Overlays */}
      {!isLoading &&
        !initError &&
        !telemetry.replay?.active &&
        (phase === 'paused' ||
          phase === 'crashed' ||
          phase === 'target_destroyed') && (
          <PauseOverlay
            phase={phase}
            telemetry={telemetry}
            flightStats={flightStats}
            settings={settings}
            onChangeSettings={handleSettingsChange}
            onResetSettings={handleResetSettings}
            onResume={handleResume}
            onRestart={handleRestart}
            onReturnToMenu={handleReturnToMenu}
            onStartReplay={handleStartReplay}
            customDroneName={customDroneName}
            isDroneModelLoading={isDroneModelLoading}
            droneModelError={droneModelError}
            onUploadDroneModel={handleUploadDroneModel}
            onResetDroneModel={handleResetDroneModel}
            onToggleFlightMode={handleToggleFlightMode}
          />
        )}
      <LoadingOverlay
        visible={launchLoading.visible}
        stage={launchLoading.stage}
        progress={launchLoading.progress}
        subtitle={launchLoading.subtitle}
        rendererBackend={rendererBackend ?? telemetry.rendererBackend ?? null}
      />
      <OrientationGuard />
    </div>
  );
}

export default App;
