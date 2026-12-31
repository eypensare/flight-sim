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
  type RendererBackendKind,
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
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`flex-1 basis-[calc(50%-0.375rem)] sm:basis-0 min-w-fit flex items-center justify-center py-2 px-3 rounded-md text-xs font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer ${
              active
                ? 'bg-white text-zinc-950'
                : 'bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function AircraftShowcaseThumb({
  aircraftId,
  name,
}: {
  aircraftId: AircraftId;
  name: string;
}): React.ReactElement {
  return (
    <div className="relative h-24 w-24 sm:h-[104px] sm:w-[104px] shrink-0 rounded-lg overflow-hidden bg-[#080c13]/85 border border-white/10 flex items-center justify-center">
      {/* Subtle dark tactical grid & radar reticle */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.045) 1px, transparent 1px)',
          backgroundSize: '16px 16px',
        }}
      />
      <svg
        viewBox="0 0 100 100"
        className="pointer-events-none absolute inset-0 h-full w-full text-slate-300/15"
        aria-hidden="true"
      >
        <circle cx="50" cy="50" r="38" fill="none" stroke="currentColor" strokeWidth="0.75" />
        <circle
          cx="50"
          cy="50"
          r="22"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.6"
          strokeDasharray="2 3"
        />
        <line x1="50" y1="6" x2="50" y2="94" stroke="currentColor" strokeWidth="0.5" />
        <line x1="6" y1="50" x2="94" y2="50" stroke="currentColor" strokeWidth="0.5" />
      </svg>
      <img
        src={`${import.meta.env.BASE_URL}hangar/${aircraftId}.webp`}
        alt={name}
        draggable={false}
        decoding="async"
        className="relative z-10 h-[88%] w-[88%] object-contain select-none drop-shadow-[0_6px_14px_rgba(0,0,0,0.8)]"
      />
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
  rendererBackend?: RendererBackendKind | null;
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
  rendererBackend = null,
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
  const [hoveredPresetId, setHoveredPresetId] = useState<PresetMapId | null>(null);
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
  const previewPresetId: PresetMapId = hoveredPresetId ?? selectedPresetId;
  const previewMapInfo =
    PRESET_MAPS.find((m) => m.id === previewPresetId) ?? PRESET_MAPS[0];
  const difficultyShortLabel =
    DIFFICULTY_OPTIONS.find((d) => d.id === difficulty)?.shortLabel ?? 'Gerçekçi';

  return (
    <div className="absolute inset-0 z-20 overflow-hidden pointer-events-auto">
      {/* Light edge-only tactical vignettes so live 3D background breathes */}
      <div
        className={`pointer-events-none absolute inset-0 transition-opacity duration-300 ${
          screen === 'setup' && !showSettings
            ? 'bg-gradient-to-r from-[#07090d]/72 via-transparent to-transparent'
            : 'bg-gradient-to-t from-[#07090d]/78 via-transparent to-[#07090d]/35'
        }`}
      />
      {screen === 'setup' && !showSettings && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[#07090d]/75 to-transparent" />
      )}

      {(gamepadConnected || showFullscreenButton) && !showSettings && (
        <div
          className="absolute z-20 flex items-center gap-2"
          style={{
            top: 'max(14px, calc(env(safe-area-inset-top, 0px) + 10px))',
            right: 'max(14px, calc(env(safe-area-inset-right, 0px) + 10px))',
          }}
        >
          {showFullscreenButton && (
            <button
              type="button"
              onClick={fullscreen.toggle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-black/50 backdrop-blur-md hover:bg-[#161c24] border border-[#28313c] hover:border-[#d97706]/70 font-mono text-[11px] font-semibold tracking-[0.12em] uppercase text-zinc-100 cursor-pointer touch-none transition-colors"
            >
              <Maximize className="w-3.5 h-3.5 text-zinc-300" />
              <span>TAM EKRAN</span>
            </button>
          )}
          {gamepadConnected && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-black/50 backdrop-blur-md border border-[#28313c] font-mono text-[11px] text-zinc-200">
              <Gamepad2 className="w-3.5 h-3.5 text-zinc-300" />
              <span>GAMEPAD</span>
            </div>
          )}
        </div>
      )}

      {/* ==================== STAGE 1: TITLE SCREEN ==================== */}
      {screen === 'title' && !showSettings && (
        <div
          className="relative h-full w-full flex flex-col items-center justify-center px-6"
          style={{
            paddingTop: 'env(safe-area-inset-top, 0px)',
            paddingBottom: 'env(safe-area-inset-bottom, 0px)',
          }}
        >
          <div className="flex flex-col items-center text-center space-y-10 sm:space-y-12">
            <div className="space-y-2">
              <h1 className="text-4xl sm:text-6xl font-semibold tracking-tight text-white drop-shadow-[0_2px_24px_rgba(0,0,0,0.7)]">
                Flight Simulator
              </h1>
              <div className="text-sm sm:text-base font-normal tracking-wide text-zinc-300 drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)]">
                with NyxLabs
              </div>
            </div>

            <div className="flex flex-col items-center gap-2.5 w-72">
              <button
                type="button"
                onClick={() => setScreen('setup')}
                className="w-full py-3.5 px-6 rounded-lg bg-white text-zinc-950 hover:bg-zinc-200 active:bg-zinc-300 font-semibold text-sm tracking-[0.18em] uppercase flex items-center justify-center gap-2.5 shadow-xl transition-colors duration-150 cursor-pointer"
              >
                <Play className="w-4 h-4 fill-zinc-950" />
                <span>OYNA</span>
              </button>

              <button
                type="button"
                onClick={() => setShowSettings(true)}
                className="w-full py-3 px-6 rounded-lg bg-black/40 backdrop-blur-md hover:bg-black/55 border border-white/10 text-zinc-200 hover:text-white font-medium text-sm tracking-[0.16em] uppercase flex items-center justify-center gap-2.5 transition-colors duration-150 cursor-pointer"
              >
                <Settings className="w-4 h-4 text-zinc-400" />
                <span>AYARLAR</span>
              </button>

              <a
                href="https://github.com/eypensare/flight-sim"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3 px-6 rounded-lg bg-black/40 backdrop-blur-md hover:bg-black/55 border border-white/10 text-zinc-300 hover:text-white font-medium text-sm tracking-[0.16em] uppercase flex items-center justify-center gap-2.5 transition-colors duration-150"
              >
                <ExternalLink className="w-4 h-4 text-zinc-400" />
                <span>GITHUB</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* ==================== STAGE 2: HANGAR / MISSION SETUP ==================== */}
      {screen === 'setup' && !showSettings && (
        <div
          className="relative h-full w-full overflow-hidden flex flex-col sm:flex-row gap-3 sm:gap-4"
          style={{
            paddingTop: 'max(14px, calc(env(safe-area-inset-top, 0px) + 10px))',
            paddingRight: 'max(16px, calc(env(safe-area-inset-right, 0px) + 12px))',
            paddingBottom: 'max(14px, calc(env(safe-area-inset-bottom, 0px) + 10px))',
            paddingLeft: 'max(16px, calc(env(safe-area-inset-left, 0px) + 12px))',
          }}
        >
          {/* LEFT COLUMN: full-height frosted hangar panel with zero overflow */}
          <div className="flex items-start min-h-0 shrink-0 sm:w-[364px] sm:max-h-full">
            <section className="w-full max-w-[376px] sm:max-w-full max-h-full overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden rounded-xl bg-black/45 backdrop-blur-md border border-white/10 p-3 sm:p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium tracking-wide text-zinc-400">Hangar</div>
                <button
                  type="button"
                  onClick={() => setScreen('title')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white/5 hover:bg-white/10 text-zinc-300 hover:text-white text-[10px] font-semibold tracking-[0.14em] uppercase transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>GERİ</span>
                </button>
              </div>

              {/* Aircraft showcase (vitrin) */}
              <div className="flex items-center gap-3.5">
                <AircraftShowcaseThumb aircraftId={activeAircraftId} name={activeEntry.name} />
                <div className="min-w-0 space-y-1">
                  <div className="inline-block rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-300">
                    {CATEGORY_OPTIONS.find((c) => c.id === category)?.label}
                  </div>
                  <h2 className="text-xl font-semibold tracking-tight text-white">
                    {activeEntry.name}
                  </h2>
                  <p className="text-[11px] leading-snug text-zinc-400">{activeEntry.roleSummary}</p>
                  <p className="text-[11px] leading-snug text-zinc-300">{activeEntry.weaponSummary}</p>
                </div>
              </div>

              {/* Platform categories */}
              <div className="grid grid-cols-2 gap-1.5">
                {CATEGORY_OPTIONS.map((cat) => {
                  const active = cat.id === category;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setCategory(cat.id)}
                      className={`text-left rounded-md px-3 py-2 transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'bg-white text-zinc-950'
                          : 'bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-semibold tracking-wide">{cat.label}</div>
                      <div className={`text-[10px] ${active ? 'text-zinc-600' : 'text-zinc-500'}`}>
                        {cat.sub}
                      </div>
                    </button>
                  );
                })}
              </div>

              {category === 'jet' && (
                <div className="space-y-1.5">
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
                      onChange={(id) => onUpdateSettings({ ...settings, droneProfile: id })}
                    />
                  </div>
                </>
              )}

              {category === 'kamikaze' && (
                <div className="space-y-1.5">
                  <SectionLabel>Uçuş Modu</SectionLabel>
                  <TacticalSegmented
                    options={FLIGHT_MODE_SEGMENT_OPTIONS}
                    value={flightMode}
                    onChange={setFlightMode}
                  />
                </div>
              )}

              {(category === 'siha' || category === 'jet') && (
                <div className="text-[11px] text-zinc-500 leading-snug">
                  {category === 'siha'
                    ? 'L: Cruise/Loiter · G: Alt Gimbal · T: EO/FLIR · F: Flare'
                    : 'W/S: Gaz/AB · Q / 1-4: Silah · T: FLIR · X: Flare · Space: Ateş'}
                </div>
              )}

              <div className="space-y-1.5">
                <SectionLabel>Zorluk</SectionLabel>
                <TacticalSegmented
                  options={DIFFICULTY_OPTIONS.map((d) => ({
                    id: d.id,
                    label: d.shortLabel,
                  }))}
                  value={difficulty}
                  onChange={(next) => onUpdateSettings({ ...settings, difficulty: next })}
                />
              </div>

              <div className="space-y-1.5">
                <SectionLabel>Atmosfer</SectionLabel>
                <TacticalSegmented
                  options={LIGHTING_OPTIONS}
                  value={settings.lightingPreset}
                  onChange={(id) => onUpdateSettings({ ...settings, lightingPreset: id })}
                />
              </div>
            </section>
          </div>

          {/* RIGHT COLUMN: open 3D space + bottom-aligned map strip, preview card & launch */}
          <div className="flex-1 min-w-0 flex flex-wrap lg:flex-nowrap items-end justify-end gap-3 mt-auto">
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-black/45 backdrop-blur-md border border-white/10 p-1.5 max-w-full lg:max-w-[calc(100%-290px)]">
              {PRESET_MAPS.map((map) => {
                const isSelected = !customFile && selectedPresetId === map.id;
                return (
                  <button
                    key={map.id}
                    type="button"
                    title={`${map.subtitle} — ${map.description}`}
                    onMouseEnter={() => setHoveredPresetId(map.id)}
                    onMouseLeave={() => setHoveredPresetId(null)}
                    onClick={() => {
                      setCustomFile(null);
                      setSelectedPresetId(map.id);
                      setLocalFileError(null);
                      onClearMapLoadError();
                    }}
                    className={`inline-flex items-center px-2.5 py-1.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                      isSelected
                        ? 'bg-white text-zinc-950'
                        : 'bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {map.name}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setShowCustomModal(true)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                  customFile
                    ? 'bg-white text-zinc-950'
                    : 'bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Upload className="w-3 h-3" />
                <span>{customFile ? customFile.name : 'Özel Harita'}</span>
              </button>
            </div>

            {/* Bottom-Right Map Preview Card, Summary & Launch Button */}
            <div className="flex flex-col items-end gap-2 shrink-0">
              <div className="w-60 sm:w-[272px] rounded-xl overflow-hidden bg-black/50 backdrop-blur-md border border-white/10 shadow-2xl">
                {!customFile || hoveredPresetId !== null ? (
                  <div className="relative aspect-video w-full overflow-hidden bg-[#080c13]">
                    <img
                      src={`${import.meta.env.BASE_URL}hangar/maps/${previewMapInfo.id}.webp`}
                      alt={previewMapInfo.name}
                      draggable={false}
                      decoding="async"
                      className="h-full w-full object-cover select-none"
                    />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
                    <div className="absolute top-2 left-2 rounded-full bg-black/55 backdrop-blur-sm border border-white/10 px-2 py-0.5 text-[9px] font-mono uppercase tracking-[0.12em] text-zinc-200">
                      {previewMapInfo.subtitle}
                    </div>
                    <div className="absolute inset-x-2.5 bottom-2">
                      <div className="text-xs font-semibold text-white truncate">
                        {previewMapInfo.name}
                      </div>
                      <div className="text-[10px] leading-tight text-zinc-300/90 line-clamp-1">
                        {previewMapInfo.description}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="aspect-video w-full flex flex-col items-center justify-center gap-1.5 bg-[#080c13]/90 px-3 text-center">
                    <FileBox className="w-6 h-6 text-[#e5951a]" />
                    <div className="text-xs font-semibold text-white truncate max-w-full">
                      {customFile.name}
                    </div>
                    <div className="text-[10px] font-mono text-zinc-400">
                      Özel Harita · {customScale.toFixed(1)}x · +{customSpawnOffset} m
                    </div>
                  </div>
                )}
              </div>
              <div className="text-[11px] tracking-wide text-zinc-200 tabular-nums drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)]">
                {activeEntry.shortName} · {selectedMapName} · {difficultyShortLabel}
              </div>
              <button
                type="button"
                onClick={handleLaunch}
                className="inline-flex items-center gap-2.5 px-6 sm:px-7 py-3 rounded-lg bg-white hover:bg-zinc-200 active:bg-zinc-300 text-zinc-950 font-semibold text-xs sm:text-sm tracking-[0.16em] uppercase shadow-2xl transition-colors duration-150 cursor-pointer"
              >
                <Play className="w-4 h-4 fill-zinc-950" />
                <span>UÇUŞU BAŞLAT</span>
              </button>
            </div>
          </div>
          {/* Custom Map Upload Modal */}
          {showCustomModal && (
            <div
              className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
              onClick={() => setShowCustomModal(false)}
            >
              <div
                className="w-full max-w-md rounded-[3px] bg-[#0c0f14]/96 border border-[#28313c] p-5 shadow-2xl space-y-4"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-[#222933] pb-3">
                  <span className="text-sm font-semibold text-zinc-100 uppercase tracking-wide">
                    Özel Harita Yükle
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowCustomModal(false)}
                    className="p-1 rounded-[2px] hover:bg-[#1a222e] text-zinc-400 hover:text-white cursor-pointer"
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
                  className={`rounded-[2px] border border-dashed p-5 text-center transition-colors cursor-pointer ${
                    isDragging
                      ? 'border-[#e5951a] bg-[#d97706]/10'
                      : 'border-[#334155] bg-[#0f131a] hover:border-[#4b5c72]'
                  }`}
                >
                  {customFile ? (
                    <div className="flex items-center justify-center gap-2 text-xs text-white">
                      <FileBox className="w-4 h-4 text-[#e5951a]" />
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
                      <span className="font-mono text-zinc-100 tabular-nums">
                        {customScale.toFixed(1)}x
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={10.0}
                      step={0.1}
                      value={customScale}
                      onChange={(e) => setCustomScale(parseFloat(e.target.value))}
                      className="w-full accent-[#e5951a] h-1 bg-[#222933] rounded-[1px] cursor-pointer"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-zinc-400">
                      <span>Spawn (+m)</span>
                      <span className="font-mono text-zinc-100 tabular-nums">
                        +{customSpawnOffset} m
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={customSpawnOffset}
                      onChange={(e) => setCustomSpawnOffset(parseInt(e.target.value, 10))}
                      className="w-full accent-[#e5951a] h-1 bg-[#222933] rounded-[1px] cursor-pointer"
                    />
                  </div>
                </div>

                {activeError && (
                  <div className="rounded-[2px] bg-red-500/10 border border-red-400/35 px-3 py-2 text-xs text-red-200">
                    {activeError}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  {customFile && (
                    <button
                      type="button"
                      onClick={() => setCustomFile(null)}
                      className="px-3 py-2 rounded-[2px] bg-[#121720] hover:bg-[#1a222e] border border-[#28313c] text-xs text-zinc-300 cursor-pointer"
                    >
                      Kaldır
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowCustomModal(false)}
                    className="px-4 py-2 rounded-[2px] bg-[#c97a10] hover:bg-[#dc8816] text-[#090b0e] font-bold text-xs uppercase tracking-wider cursor-pointer"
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
        <div className="absolute inset-0 flex items-center justify-center p-3 sm:p-4 bg-black/55">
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
            rendererBackend={rendererBackend}
          />
        </div>
      )}
    </div>
  );
}
