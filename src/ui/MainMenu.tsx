import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  FileBox,
  Gamepad2,
  Maximize,
  Play,
  Settings,
  Upload,
  X,
} from 'lucide-react';
import {
  AIRCRAFT_CATALOG,
  PRESET_MAPS,
  type AircraftId,
  type DifficultyMode,
  type DroneProfile,
  type FlightMode,
  type GameMode,
  type GameSettings,
  type MapSource,
  type MenuScreen,
  type PlatformCategory,
  type PresetMapId,
} from '../engine/types';
import { SettingsPanel } from './SettingsPanel';
import { useIsTouchDevice } from './OrientationGuard';
import { useFullscreen } from './useFullscreen';
import {
  DIFFICULTY_OPTIONS,
  DRONE_PROFILE_OPTIONS,
  LIGHTING_OPTIONS,
  SectionLabel,
} from './primitives';

function TacticalSegmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
}): React.ReactElement {
  return (
    <div
      className="grid gap-1.5"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`relative flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg border text-xs font-medium transition-all duration-200 cursor-pointer truncate ${
              active
                ? 'bg-white/15 border-white/60 text-white'
                : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
            }`}
          >
            {active && <span className="w-0.5 h-3 rounded-full bg-white shrink-0" />}
            <span className="truncate">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const ACCEPTED_EXTENSIONS = ['.glb', '.gltf', '.fbx', '.obj'];

const CATEGORY_OPTIONS: Array<{ id: PlatformCategory; label: string; sub: string }> = [
  { id: 'fpv', label: 'FPV', sub: '5" Carbon Quad' },
  { id: 'kamikaze', label: 'Kamikaze', sub: 'Switchblade 600' },
  { id: 'siha', label: 'SİHA', sub: 'MQ-9 Reaper' },
  { id: 'jet', label: 'Jet', sub: 'F-16C / F-22A / A-10C' },
];

const JET_VARIANTS: AircraftId[] = ['f16c', 'f22a', 'a10c'];

const FLIGHT_MODE_SEGMENT_OPTIONS: Array<{ id: FlightMode; label: string }> = [
  { id: 'ACRO', label: 'ACRO' },
  { id: 'ANGLE', label: 'ANGLE' },
];

const DRONE_PROFILE_SEGMENT_OPTIONS: Array<{ id: DroneProfile; label: string }> =
  DRONE_PROFILE_OPTIONS.map((p) => ({ id: p.id, label: p.title }));

interface MainMenuProps {
  settings: GameSettings;
  onUpdateSettings: (settings: GameSettings) => void;
  onResetSettings: () => void;
  onStartFlight: (
    mode: GameMode,
    mapSource: MapSource,
    difficulty: DifficultyMode,
    flightMode?: FlightMode,
    aircraftId?: AircraftId
  ) => void;
  onPreviewMap?: (mapSource: MapSource) => void;
  gamepadConnected: boolean;
  mapLoadError: string | null;
  onClearMapLoadError: () => void;
  customDroneName: string | null;
  isDroneModelLoading: boolean;
  droneModelError: string | null;
  onUploadDroneModel: (file: File) => void | Promise<void>;
  onResetDroneModel: () => void | Promise<void>;
}

function isSupportedModelFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function MainMenu({
  settings,
  onUpdateSettings,
  onResetSettings,
  onStartFlight,
  onPreviewMap,
  gamepadConnected,
  mapLoadError,
  onClearMapLoadError,
  customDroneName,
  isDroneModelLoading,
  droneModelError,
  onUploadDroneModel,
  onResetDroneModel,
}: MainMenuProps): React.ReactElement {
  const [screen, setScreen] = useState<Exclude<MenuScreen, 'playing'>>('title');
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const isTouchDevice = useIsTouchDevice();
  const fullscreen = useFullscreen();
  const showFullscreenButton =
    isTouchDevice && fullscreen.canShowButton && !fullscreen.isFullscreen && !showSettings;

  const [category, setCategory] = useState<PlatformCategory>('fpv');
  const [selectedJetId, setSelectedJetId] = useState<AircraftId>('f16c');
  const [flightMode, setFlightMode] = useState<FlightMode>('ACRO');
  const [selectedPresetId, setSelectedPresetId] = useState<PresetMapId>('military_valley');
  const [customFile, setCustomFile] = useState<File | null>(null);
  const [customScale, setCustomScale] = useState<number>(1.0);
  const [customSpawnOffset, setCustomSpawnOffset] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [showCustomModal, setShowCustomModal] = useState<boolean>(false);
  const [localFileError, setLocalFileError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const difficulty: DifficultyMode = settings.difficulty ?? 'realistic';

  const activeAircraftId: AircraftId =
    category === 'fpv'
      ? 'drone'
      : category === 'kamikaze'
        ? 'switchblade600'
        : category === 'siha'
          ? 'mq9_reaper'
          : selectedJetId;

  const activeEntry = AIRCRAFT_CATALOG[activeAircraftId];

  const handleSelectFile = (file: File | null | undefined) => {
    if (!file) return;
    setLocalFileError(null);
    onClearMapLoadError();
    if (!isSupportedModelFile(file)) {
      setLocalFileError(
        'Desteklenmeyen dosya biçimi. Lütfen .glb, .gltf, .fbx veya .obj yükleyin.'
      );
      return;
    }
    setCustomFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    handleSelectFile(e.dataTransfer.files?.[0]);
  };

  const handleLaunch = () => {
    const mode: GameMode = activeEntry.defaultMode;
    if (customFile) {
      onStartFlight(
        mode,
        {
          kind: 'custom',
          file: customFile,
          name: customFile.name.replace(/\.[^.]+$/, ''),
          scale: customScale,
          spawnHeightOffset: customSpawnOffset,
        },
        difficulty,
        flightMode,
        activeAircraftId
      );
    } else {
      onStartFlight(
        mode,
        { kind: 'preset', id: selectedPresetId },
        difficulty,
        flightMode,
        activeAircraftId
      );
    }
  };

  const activeError = localFileError || mapLoadError;
  const selectedMapName = customFile
    ? customFile.name
    : (PRESET_MAPS.find((m) => m.id === selectedPresetId)?.name ?? 'Askeri Operasyon Vadisi');
  const difficultyShortLabel =
    DIFFICULTY_OPTIONS.find((d) => d.id === difficulty)?.shortLabel ?? 'Gerçekçi';

  return (
    <div className="absolute inset-0 z-20 overflow-hidden pointer-events-auto">
      {/* Subtle cinematic vignette over live 3D background */}
      <div
        className={`pointer-events-none absolute inset-0 transition-opacity duration-300 ${
          screen === 'setup' && !showSettings
            ? 'bg-gradient-to-t from-black/70 via-black/15 to-black/35'
            : 'bg-gradient-to-t from-black/75 via-black/30 to-black/50'
        }`}
      />

      {(gamepadConnected || showFullscreenButton) && !showSettings && (
        <div
          className="absolute z-20 flex items-center gap-2"
          style={{
            top: 'max(16px, calc(env(safe-area-inset-top, 0px) + 12px))',
            right: 'max(16px, calc(env(safe-area-inset-right, 0px) + 12px))',
          }}
        >
          {showFullscreenButton && (
            <button
              type="button"
              onClick={fullscreen.toggle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-950/75 hover:bg-zinc-900/90 active:bg-white/20 backdrop-blur-xl border border-white/20 font-mono text-[11px] font-semibold tracking-[0.12em] uppercase text-zinc-100 shadow-lg cursor-pointer touch-none"
            >
              <Maximize className="w-3.5 h-3.5" />
              <span>TAM EKRAN</span>
            </button>
          )}
          {gamepadConnected && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-950/75 backdrop-blur-xl border border-white/10 font-mono text-[11px] text-zinc-200 shadow-lg">
              <Gamepad2 className="w-3.5 h-3.5" />
              <span>GAMEPAD</span>
            </div>
          )}
        </div>
      )}

      {/* ==================== STAGE 1: TITLE SCREEN ==================== */}
      {screen === 'title' && !showSettings && (
        <div className="relative h-full w-full flex flex-col items-center justify-center px-6">
          <div className="flex flex-col items-center text-center space-y-10">
            <div className="space-y-3">
              <div className="font-mono text-[11px] sm:text-xs font-medium uppercase tracking-[0.32em] text-zinc-400">
                TACTICAL FLIGHT &amp; COMBAT SIMULATION
              </div>
              <h1 className="text-3xl sm:text-5xl font-semibold uppercase tracking-[0.22em] text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.65)]">
                Flight Simulator
              </h1>
              <div className="font-mono text-xs sm:text-sm font-medium tracking-[0.26em] text-zinc-300">
                with NyxLabs
              </div>
            </div>

            <div className="flex flex-col items-center gap-3 w-72">
              <button
                type="button"
                onClick={() => setScreen('setup')}
                className="w-full py-3.5 px-6 rounded-xl bg-white text-zinc-950 hover:bg-zinc-200 font-semibold text-sm tracking-[0.18em] uppercase flex items-center justify-center gap-2.5 shadow-2xl transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
              >
                <Play className="w-4 h-4 fill-zinc-950" />
                <span>OYNA</span>
              </button>

              <button
                type="button"
                onClick={() => setShowSettings(true)}
                className="w-full py-3 px-6 rounded-xl bg-white/5 hover:bg-white/12 backdrop-blur-xl border border-white/10 text-white font-medium text-sm tracking-[0.16em] uppercase flex items-center justify-center gap-2.5 shadow-xl transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
              >
                <Settings className="w-4 h-4 text-zinc-300" />
                <span>AYARLAR</span>
              </button>

              <a
                href="https://github.com/eypensare/flight-sim"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3 px-6 rounded-xl bg-white/5 hover:bg-white/12 backdrop-blur-xl border border-white/10 text-zinc-200 hover:text-white font-medium text-sm tracking-[0.16em] uppercase flex items-center justify-center gap-2.5 shadow-xl transition-all duration-200 hover:scale-[1.01] active:scale-[0.99]"
              >
                <ExternalLink className="w-4 h-4 text-zinc-400" />
                <span>GITHUB</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* ==================== STAGE 2: NON-SCROLLING HANGAR / SETUP ==================== */}
      {screen === 'setup' && !showSettings && (
        <div className="relative h-screen w-screen overflow-hidden flex flex-col justify-between p-5 sm:p-6">
          {/* UPPER ROW: Left Platform Hangar (Top-Left + Context Settings Bottom-Left) */}
          <div className="flex items-start justify-between gap-4 min-h-0 flex-1">
            <div className="w-full max-w-[410px] flex flex-col gap-3">
              {/* TOP-LEFT: 4 Main Vehicle Categories + Jet Sub-selector */}
              <section className="rounded-2xl bg-zinc-950/75 backdrop-blur-xl border border-white/10 p-4 shadow-2xl space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-400">
                      HANGAR // GÖREV KURULUMU
                    </div>
                    <h2 className="text-base font-semibold tracking-tight text-white">
                      {activeEntry.name}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScreen('title')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/10 border border-white/10 text-zinc-300 hover:text-white text-[10px] font-semibold tracking-[0.14em] uppercase transition cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    <span>GERİ</span>
                  </button>
                </div>

                {/* 4 Main Categories */}
                <div className="grid grid-cols-2 gap-2">
                  {CATEGORY_OPTIONS.map((cat) => {
                    const active = cat.id === category;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setCategory(cat.id)}
                        className={`text-left rounded-xl border px-3 py-2 transition-all duration-200 cursor-pointer ${
                          active
                            ? 'bg-white/15 border-white/60 text-white'
                            : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                        }`}
                      >
                        <div className="text-xs font-semibold tracking-wide">{cat.label}</div>
                        <div className="font-mono text-[10px] opacity-75 truncate">{cat.sub}</div>
                      </button>
                    );
                  })}
                </div>

                {/* Jet Sub-Selection */}
                {category === 'jet' && (
                  <div className="pt-2 border-t border-white/10 space-y-1.5">
                    <SectionLabel>Jet Platformu</SectionLabel>
                    <TacticalSegmented
                      options={JET_VARIANTS.map((id) => ({
                        id,
                        label: AIRCRAFT_CATALOG[id].shortName,
                      }))}
                      value={selectedJetId}
                      onChange={setSelectedJetId}
                    />
                  </div>
                )}
              </section>

              {/* BOTTOM-LEFT: Context-Sensitive Platform Settings + Shared Difficulty & Atmosphere */}
              <section className="rounded-2xl bg-zinc-950/75 backdrop-blur-xl border border-white/10 p-4 shadow-2xl space-y-3">
                {/* Platform-Specific Controls */}
                {category === 'fpv' && (
                  <>
                    <div className="space-y-1.5">
                      <SectionLabel>Uçuş Modu</SectionLabel>
                      <TacticalSegmented
                        options={FLIGHT_MODE_SEGMENT_OPTIONS}
                        value={flightMode}
                        onChange={setFlightMode}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <SectionLabel>Drone Profili</SectionLabel>
                      <TacticalSegmented
                        options={DRONE_PROFILE_SEGMENT_OPTIONS}
                        value={settings.droneProfile}
                        onChange={(id) =>
                          onUpdateSettings({ ...settings, droneProfile: id })
                        }
                      />
                    </div>
                  </>
                )}

                {category === 'kamikaze' && (
                  <div className="space-y-2">
                    <SectionLabel>Uçuş Modu</SectionLabel>
                    <TacticalSegmented
                      options={FLIGHT_MODE_SEGMENT_OPTIONS}
                      value={flightMode}
                      onChange={setFlightMode}
                    />
                    <div className="text-[11px] text-zinc-400 leading-snug">
                      {activeEntry.weaponSummary}
                    </div>
                  </div>
                )}

                {(category === 'siha' || category === 'jet') && (
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 px-3 py-2.5 space-y-1">
                    <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-zinc-400">
                      Mühimmat &amp; Sistemler
                    </div>
                    <div className="text-xs font-medium text-white">
                      {activeEntry.weaponSummary}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {category === 'siha'
                        ? 'L: Cruise/Loiter · G: Alt Gimbal · T: EO/FLIR · F: Flare'
                        : 'W/S: Gaz/AB · Q / 1-4: Silah · X: Flare · Sol Tık / Space: Ateş'}
                    </div>
                  </div>
                )}

                {/* Shared Controls */}
                <div className="pt-2.5 border-t border-white/10 grid grid-cols-1 gap-2.5">
                  <div className="space-y-1">
                    <SectionLabel>Zorluk</SectionLabel>
                    <TacticalSegmented
                      options={DIFFICULTY_OPTIONS.map((d) => ({
                        id: d.id,
                        label: d.shortLabel,
                      }))}
                      value={difficulty}
                      onChange={(next) =>
                        onUpdateSettings({ ...settings, difficulty: next })
                      }
                    />
                  </div>

                  <div className="space-y-1">
                    <SectionLabel>Atmosfer</SectionLabel>
                    <TacticalSegmented
                      options={LIGHTING_OPTIONS}
                      value={settings.lightingPreset}
                      onChange={(id) =>
                        onUpdateSettings({ ...settings, lightingPreset: id })
                      }
                    />
                  </div>
                </div>
              </section>
            </div>
          </div>

          {/* BOTTOM EDGE: Horizontal Map Strip + Right Launch Block */}
          <div className="flex items-end justify-between gap-4 pt-3">
            {/* Horizontal Map Strip */}
            <div className="flex items-center gap-1.5 rounded-2xl bg-zinc-950/75 backdrop-blur-xl border border-white/10 p-1.5 shadow-2xl overflow-x-auto max-w-[calc(100vw-285px)]">
              {PRESET_MAPS.map((map) => {
                const isSelected = !customFile && selectedPresetId === map.id;
                return (
                  <button
                    key={map.id}
                    type="button"
                    title={`${map.subtitle} — ${map.description}`}
                    onClick={() => {
                      setCustomFile(null);
                      setSelectedPresetId(map.id);
                      setLocalFileError(null);
                      onClearMapLoadError();
                      onPreviewMap?.({ kind: 'preset', id: map.id });
                    }}
                    className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-left transition-all duration-200 cursor-pointer ${
                      isSelected
                        ? 'bg-white/15 border-white/60 text-white'
                        : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                    }`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: map.accentColor }}
                    />
                    <div className="text-[10.5px] font-semibold whitespace-nowrap">{map.name}</div>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setShowCustomModal(true)}
                className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[10.5px] font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer ${
                  customFile
                    ? 'bg-white/15 border-white/60 text-white'
                    : 'bg-white/[0.05] border-white/15 text-zinc-300 hover:bg-white/12 hover:text-white'
                }`}
              >
                <Upload className="w-3 h-3" />
                <span>{customFile ? customFile.name : 'Özel Harita'}</span>
              </button>
            </div>

            {/* Bottom-Right Summary & Launch Button */}
            <div className="flex flex-col items-end gap-2 shrink-0">
              <div className="font-mono text-[11px] tracking-wider text-zinc-200 uppercase drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
                {activeEntry.shortName} · {selectedMapName} · {difficultyShortLabel}
              </div>
              <button
                type="button"
                onClick={handleLaunch}
                className="inline-flex items-center gap-2.5 px-7 py-3.5 rounded-xl bg-white text-zinc-950 hover:bg-zinc-200 font-semibold text-sm tracking-[0.16em] uppercase shadow-2xl transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
              >
                <Play className="w-4 h-4 fill-zinc-950" />
                <span>UÇUŞU BAŞLAT</span>
              </button>
            </div>
          </div>

          {/* Custom Map Upload Modal */}
          {showCustomModal && (
            <div
              className="absolute inset-0 z-40 flex items-center justify-center bg-black/55 backdrop-blur-md p-4"
              onClick={() => setShowCustomModal(false)}
            >
              <div
                className="w-full max-w-md rounded-2xl bg-zinc-950/90 border border-white/15 p-5 shadow-2xl space-y-4"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-white/10 pb-3">
                  <span className="text-sm font-semibold text-white">Özel Harita Yükle</span>
                  <button
                    type="button"
                    onClick={() => setShowCustomModal(false)}
                    className="p-1 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".glb,.gltf,.fbx,.obj"
                  onChange={(e) => {
                    handleSelectFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />

                <div
                  onDrop={handleDrop}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onClick={() => fileInputRef.current?.click()}
                  className={`rounded-xl border border-dashed p-5 text-center transition cursor-pointer ${
                    isDragging
                      ? 'border-white/70 bg-white/12'
                      : 'border-white/20 bg-white/[0.03] hover:bg-white/[0.07]'
                  }`}
                >
                  {customFile ? (
                    <div className="flex items-center justify-center gap-2 text-xs text-white">
                      <FileBox className="w-4 h-4" />
                      <span>{customFile.name}</span>
                    </div>
                  ) : (
                    <div className="space-y-1 text-xs text-zinc-400">
                      <Upload className="w-5 h-5 mx-auto text-zinc-300" />
                      <div>.glb / .gltf / .fbx / .obj sürükle-bırak veya seç</div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex justify-between text-zinc-400">
                      <span>Ölçek</span>
                      <span className="font-mono text-white">{customScale.toFixed(1)}x</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={10.0}
                      step={0.1}
                      value={customScale}
                      onChange={(e) => setCustomScale(parseFloat(e.target.value))}
                      className="w-full accent-white h-1 bg-white/15 rounded-full cursor-pointer"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-zinc-400">
                      <span>Spawn (+m)</span>
                      <span className="font-mono text-white">+{customSpawnOffset} m</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={customSpawnOffset}
                      onChange={(e) => setCustomSpawnOffset(parseInt(e.target.value, 10))}
                      className="w-full accent-white h-1 bg-white/15 rounded-full cursor-pointer"
                    />
                  </div>
                </div>

                {activeError && (
                  <div className="rounded-lg bg-red-500/10 border border-red-400/30 px-3 py-2 text-xs text-red-200">
                    {activeError}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  {customFile && (
                    <button
                      type="button"
                      onClick={() => setCustomFile(null)}
                      className="px-3 py-2 rounded-lg bg-white/5 hover:bg-white/12 border border-white/10 text-xs text-zinc-300 cursor-pointer"
                    >
                      Kaldır
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowCustomModal(false)}
                    className="px-4 py-2 rounded-lg bg-white text-zinc-950 font-semibold text-xs cursor-pointer"
                  >
                    Tamam
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== SETTINGS MODAL ==================== */}
      {showSettings && (
        <div className="absolute inset-0 flex items-center justify-center p-4 bg-black/55 backdrop-blur-md">
          <SettingsPanel
            settings={settings}
            onChange={onUpdateSettings}
            onReset={onResetSettings}
            onBack={() => setShowSettings(false)}
            backLabel="Kapat"
            customDroneName={customDroneName}
            isDroneModelLoading={isDroneModelLoading}
            droneModelError={droneModelError}
            onUploadDroneModel={onUploadDroneModel}
            onResetDroneModel={onResetDroneModel}
          />
        </div>
      )}
    </div>
  );
}
