import React, { useState } from 'react';
import { AlertTriangle, Crosshair, Film, Home, Play, RotateCcw, Settings } from 'lucide-react';
import {
  AIRCRAFT_CATALOG,
  type FlightMode,
  type GamePhase,
  type GameSettings,
  type TelemetryData,
} from '../engine/types';
import type { FlightStats } from '../App';
import { SettingsPanel } from './SettingsPanel';
import {
  DIFFICULTY_OPTIONS,
  DroneProfilePicker,
  FlightModeSwitch,
  GLASS_PANEL,
  Kbd,
  LIGHTING_OPTIONS,
  SectionLabel,
  Segmented,
} from './primitives';

interface PauseOverlayProps {
  phase: Extract<GamePhase, 'paused' | 'crashed' | 'target_destroyed'>;
  telemetry: TelemetryData;
  flightStats: FlightStats;
  settings: GameSettings;
  onChangeSettings: (settings: GameSettings) => void;
  onResetSettings: () => void;
  onResume: () => void;
  onRestart: () => void;
  onReturnToMenu: () => void;
  onStartReplay?: () => void;
  customDroneName: string | null;
  isDroneModelLoading: boolean;
  droneModelError: string | null;
  onUploadDroneModel: (file: File) => void | Promise<void>;
  onResetDroneModel: () => void | Promise<void>;
  /** Toggles ACRO <-> ANGLE in the engine (same as the `M` key). */
  onToggleFlightMode?: () => void;
}

function formatFlightTime(totalSeconds: number): string {
  const safeSec = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function BlackboxStatCell({
  label,
  value,
  unit,
  subValue,
  accentClass = 'text-white',
}: {
  label: string;
  value: string;
  unit?: string;
  subValue?: string;
  accentClass?: string;
}): React.ReactElement {
  return (
    <div className="relative rounded-[2px] bg-[#10151d] border border-[#242c36] px-3.5 py-2.5 overflow-hidden">
      <div className="absolute top-0 left-0 w-1.5 h-1.5 border-t border-l border-[#3b4656]" />
      <div className="absolute bottom-0 right-0 w-1.5 h-1.5 border-b border-r border-[#3b4656]" />
      <div className="font-mono text-[10px] tracking-[0.2em] uppercase text-zinc-400">
        {label}
      </div>
      <div className={`mt-1.5 font-mono text-xl font-bold tabular-nums leading-none ${accentClass}`}>
        {value}
        {unit && (
          <span className="ml-1.5 text-[11px] font-semibold tracking-wider text-zinc-400">
            {unit}
          </span>
        )}
      </div>
      {subValue && (
        <div className="mt-1.5 font-mono text-[10px] tracking-[0.14em] uppercase text-zinc-500 tabular-nums">
          {subValue}
        </div>
      )}
    </div>
  );
}

export function PauseOverlay({
  phase,
  telemetry,
  flightStats,
  settings,
  onChangeSettings,
  onResetSettings,
  onResume,
  onRestart,
  onReturnToMenu,
  onStartReplay,
  customDroneName,
  isDroneModelLoading,
  droneModelError,
  onUploadDroneModel,
  onResetDroneModel,
  onToggleFlightMode,
}: PauseOverlayProps): React.ReactElement {
  const isCrashed = phase === 'crashed';
  const isTargetDestroyed = phase === 'target_destroyed';
  const isEndScreen = isCrashed || isTargetDestroyed;
  const [showFullSettings, setShowFullSettings] = useState(false);

  const aircraftId = telemetry.aircraftId ?? 'drone';
  const aircraftEntry = AIRCRAFT_CATALOG[aircraftId];
  const isJet =
    telemetry.mode === 'jet' ||
    aircraftId === 'f16c' ||
    aircraftId === 'f22a' ||
    aircraftId === 'a10c' ||
    Boolean(aircraftEntry?.isJet);
  const isSiha = telemetry.mode === 'siha' || aircraftId === 'mq9_reaper';
  const isKamikaze = telemetry.mode === 'kamikaze' || aircraftId === 'switchblade600';
  const isFpvDrone = !isJet && !isSiha && !isKamikaze && aircraftId === 'drone';
  const isKamikazeFailed =
    isCrashed &&
    telemetry.mode === 'kamikaze' &&
    telemetry.kamikaze?.missionOutcome === 'failed';

  const modeLabel = isJet
    ? 'JET'
    : isSiha
      ? 'SİHA'
      : telemetry.mode === 'kamikaze'
        ? 'KAMİKAZE'
        : telemetry.mode === 'fly'
          ? 'FLY'
          : 'TRAINING';

  const handleFlightMode = (mode: FlightMode) => {
    if (mode !== telemetry.flightMode) onToggleFlightMode?.();
  };

  if (!isEndScreen && showFullSettings) {
    return (
      <div className="absolute inset-0 z-30 flex items-center justify-center p-3 sm:p-4 bg-black/55 pointer-events-auto">
        <SettingsPanel
          settings={settings}
          onChange={onChangeSettings}
          onReset={onResetSettings}
          onBack={() => setShowFullSettings(false)}
          backLabel="Duraklatma Menüsü"
          customDroneName={customDroneName}
          isDroneModelLoading={isDroneModelLoading}
          droneModelError={droneModelError}
          onUploadDroneModel={onUploadDroneModel}
          onResetDroneModel={onResetDroneModel}
          rendererBackend={telemetry.rendererBackend ?? null}
        />
      </div>
    );
  }

  // Dedicated Cinematic Tactical Blackbox Telemetry End Screen (all modes)
  if (isEndScreen) {
    const peakKmh = Math.round(Math.max(flightStats.peakSpeedKmh, telemetry.speedKmh));
    const peakKts = Math.max(
      telemetry.aircraft?.peakAirspeedKts ?? 0,
      Math.round(peakKmh / 1.852)
    );
    const peakMach = Math.max(
      telemetry.aircraft?.peakMach ?? 0,
      flightStats.peakMach,
      peakKmh / 1225
    );
    const maxAltM = Math.max(flightStats.maxAltitudeM, telemetry.altitudeM);
    const maxG = Math.max(
      1.0,
      telemetry.maxGForce ?? 1.0,
      telemetry.aircraft?.maxG ?? 1.0,
      flightStats.maxG
    );

    const bracketColor = isTargetDestroyed ? 'border-amber-400/75' : 'border-red-500/75';
    const hazardGradient = isTargetDestroyed
      ? 'repeating-linear-gradient(-45deg, rgba(245,158,11,0.85) 0px, rgba(245,158,11,0.85) 8px, rgba(16,185,129,0.55) 8px, rgba(16,185,129,0.55) 16px)'
      : 'repeating-linear-gradient(-45deg, rgba(239,68,68,0.9) 0px, rgba(239,68,68,0.9) 8px, rgba(245,158,11,0.65) 8px, rgba(245,158,11,0.65) 16px)';

    const headerTitle = isTargetDestroyed
      ? isSiha || telemetry.mode === 'kamikaze'
        ? 'Tüm Hedefler İmha Edildi'
        : 'Hedef İmha Edildi'
      : isJet
        ? 'HAVA ARACI DÜŞTÜ'
        : isKamikazeFailed
          ? 'Görev Başarısız — Drone Hakkı Bitti'
          : 'Sinyal Kaybı — Araç Düştü';

    const headerSubtitle = isTargetDestroyed
      ? isSiha || telemetry.mode === 'kamikaze'
        ? 'MISSION COMPLETE // ALL TARGETS DESTROYED'
        : 'TARGET DESTROYED // IMPACT CONFIRMED'
      : isJet
        ? 'IMPACT // EJECT · BLACKBOX TELEMETRY'
        : isKamikazeFailed
          ? 'MISSION FAILED // DRONES EXHAUSTED'
          : 'NO SIGNAL // MOTOR CUT';

    return (
      <div className="absolute inset-0 z-30 flex items-center justify-center p-3 sm:p-4 bg-black/55 pointer-events-auto">
        <div className="relative w-full max-w-xl max-h-[calc(100dvh-1.5rem)] overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden rounded-[3px] bg-[#0c0f14]/95 border border-[#262e38] shadow-[0_24px_64px_rgba(0,0,0,0.88)]">
          {/* Tactical Corner Brackets */}
          <div className={`pointer-events-none absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 z-10 ${bracketColor}`} />
          <div className={`pointer-events-none absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 z-10 ${bracketColor}`} />
          <div className={`pointer-events-none absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 z-10 ${bracketColor}`} />
          <div className={`pointer-events-none absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 z-10 ${bracketColor}`} />

          {/* Top Hazard / Emergency Status Bar */}
          <div className="h-1.5 w-full" style={{ backgroundImage: hazardGradient }} />

          {/* Blackbox Metadata Strip */}
          <div className="px-5 py-2 bg-white/[0.03] border-b border-white/10 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase">
            <span className="inline-flex items-center gap-2 text-zinc-200">
              <span
                className={`inline-block w-2 h-2 rounded-full animate-pulse ${
                  isTargetDestroyed
                    ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)]'
                    : 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.95)]'
                }`}
              />
              {isTargetDestroyed ? 'BDA // MISSION TELEMETRY' : 'FDR // BLACKBOX REC'}
            </span>
            <span className="text-zinc-400 truncate">
              {aircraftEntry?.name ?? '5" Carbon Quad'} · {modeLabel}
              {!isJet && !isSiha ? ` · ${telemetry.flightMode}` : ''} · {telemetry.mapName}
            </span>
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            {/* Title Block */}
            <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
              <div className="space-y-1">
                <h2
                  className={`font-mono text-xl sm:text-2xl font-bold tracking-[0.06em] ${
                    isJet && isCrashed ? 'uppercase text-red-50' : 'text-white'
                  }`}
                >
                  {headerTitle}
                </h2>
                <div
                  className={`font-mono text-[11px] tracking-[0.18em] uppercase ${
                    isTargetDestroyed ? 'text-amber-300/90' : 'text-red-400/90'
                  }`}
                >
                  {headerSubtitle}
                </div>
              </div>
              {isTargetDestroyed ? (
                <div className="shrink-0 p-2 rounded-sm border border-amber-400/35 bg-amber-500/10">
                  <Crosshair className="w-5 h-5 text-amber-300" />
                </div>
              ) : (
                <div className="shrink-0 p-2 rounded-sm border border-red-500/35 bg-red-500/10">
                  <AlertTriangle className="w-5 h-5 text-red-400 animate-pulse" />
                </div>
              )}
            </div>

            {/* 2x2 Blackbox Telemetry Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              {isTargetDestroyed ? (
                isSiha ? (
                  <>
                    <BlackboxStatCell
                      label="İmha Edilen"
                      value={`${telemetry.siha?.destroyedCount ?? 0} / ${telemetry.siha?.targetsTotal ?? 0}`}
                      subValue="HEDEF DOĞRULANDI"
                      accentClass="text-amber-300"
                    />
                    <BlackboxStatCell
                      label="Geçen Süre"
                      value={formatFlightTime(
                        telemetry.siha?.lastDestroyTimeSec ?? telemetry.flightTimeSec
                      )}
                      subValue="T+ GÖREV SÜRESİ"
                    />
                    <BlackboxStatCell
                      label="Kalan Mühimmat"
                      value={`${telemetry.siha?.ammoRemaining ?? 0} / ${telemetry.siha?.ammoMax ?? 12}`}
                      subValue="MÜHİMMAT ENVANTERİ"
                    />
                    <BlackboxStatCell
                      label="Maks. İrtifa"
                      value={maxAltM.toFixed(1)}
                      unit="m"
                      subValue="MSL TAVAN İRTİFA"
                    />
                  </>
                ) : (
                  <>
                    <BlackboxStatCell
                      label="Çarpma Hızı"
                      value={String(
                        Math.round(
                          telemetry.kamikaze?.impactSpeedKmh || peakKmh
                        )
                      )}
                      unit="KM/H"
                      subValue="SON TERMİNAL HIZ"
                      accentClass="text-amber-300"
                    />
                    <BlackboxStatCell
                      label="Geçen Süre"
                      value={formatFlightTime(
                        telemetry.kamikaze?.destroyTimeSec ?? telemetry.flightTimeSec
                      )}
                      subValue="T+ GÖREV SÜRESİ"
                    />
                    <BlackboxStatCell
                      label="İmha Edilen"
                      value={`${telemetry.kamikaze?.destroyedCount ?? 1} / ${telemetry.kamikaze?.targetCount ?? 1}`}
                      subValue="HEDEF DOĞRULANDI"
                    />
                    <BlackboxStatCell
                      label="Kalan Drone"
                      value={`${telemetry.kamikaze?.dronesRemaining ?? 0} / ${telemetry.kamikaze?.dronesTotal ?? 0}`}
                      subValue="FİLO DURUMU"
                    />
                  </>
                )
              ) : isJet ? (
                <>
                  <BlackboxStatCell
                    label="Uçuş Süresi"
                    value={formatFlightTime(telemetry.flightTimeSec)}
                    subValue="T+ KAYIT SÜRESİ"
                  />
                  <BlackboxStatCell
                    label="Maks. Hız"
                    value={String(peakKts)}
                    unit="KTS"
                    subValue={`MACH ${peakMach.toFixed(2)} · ${peakKmh} KM/H`}
                  />
                  <BlackboxStatCell
                    label="Maks. İrtifa"
                    value={maxAltM.toFixed(0)}
                    unit="m"
                    subValue="MSL TAVAN İRTİFA"
                  />
                  <BlackboxStatCell
                    label="Maks. G · İmha"
                    value={maxG.toFixed(1)}
                    unit="G"
                    subValue={`İMHA: ${telemetry.siha?.destroyedCount ?? 0}/${telemetry.siha?.targetsTotal ?? 0} HEDEF`}
                    accentClass={maxG >= 7.5 ? 'text-red-300' : maxG >= 5.5 ? 'text-amber-300' : 'text-emerald-300'}
                  />
                </>
              ) : telemetry.mode === 'kamikaze' && telemetry.kamikaze ? (
                <>
                  <BlackboxStatCell
                    label="İmha Edilen"
                    value={`${telemetry.kamikaze.destroyedCount} / ${telemetry.kamikaze.targetCount}`}
                    subValue="HEDEF RAPORU"
                  />
                  <BlackboxStatCell
                    label="Kalan Drone"
                    value={`${telemetry.kamikaze.dronesRemaining} / ${telemetry.kamikaze.dronesTotal}`}
                    subValue="FİLO DURUMU"
                  />
                  <BlackboxStatCell
                    label="Uçuş Süresi"
                    value={formatFlightTime(telemetry.flightTimeSec)}
                    subValue="T+ KAYIT SÜRESİ"
                  />
                  <BlackboxStatCell
                    label="Maks. Hız"
                    value={String(peakKmh)}
                    unit="KM/H"
                    subValue="TEPE HIZ"
                  />
                </>
              ) : (
                <>
                  <BlackboxStatCell
                    label="Uçuş Süresi"
                    value={formatFlightTime(telemetry.flightTimeSec)}
                    subValue="T+ KAYIT SÜRESİ"
                  />
                  <BlackboxStatCell
                    label="Maks. Hız"
                    value={String(peakKmh)}
                    unit="KM/H"
                    subValue="TEPE HIZ"
                  />
                  <BlackboxStatCell
                    label="Maks. İrtifa"
                    value={maxAltM.toFixed(1)}
                    unit="m"
                    subValue="TEPE İRTİFA"
                  />
                  <BlackboxStatCell
                    label="Son Sinyal"
                    value={`${Math.max(0, Math.round(telemetry.signalPct))}%`}
                    unit="RSSI"
                    subValue="RF BAĞLANTI GÜCÜ"
                    accentClass={telemetry.signalPct <= 25 ? 'text-red-300' : 'text-white'}
                  />
                </>
              )}
            </div>

            {/* Primary & Secondary Actions */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={onRestart}
                className="w-full py-3 px-4 rounded-[2px] bg-[#c97a10] hover:bg-[#dc8816] active:bg-[#b56d0d] border border-[#f59e0b]/80 text-[#090b0e] font-mono font-bold text-sm tracking-[0.18em] uppercase flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Yeniden Başlat</span>
                <span className="px-1.5 py-0.5 rounded-[2px] bg-black/15 font-mono text-[10px] tracking-wider">
                  R
                </span>
              </button>
              {isCrashed && (() => {
                const canReplay = Boolean(
                  telemetry.replay?.hasFrames ?? (telemetry.replay?.durationSec ?? 0) > 0
                );
                return (
                  <button
                    type="button"
                    disabled={!canReplay}
                    onClick={() => canReplay && onStartReplay?.()}
                    title={canReplay ? 'Uçuş ve kaza anını tekrar izle (P)' : 'Yeterli tekrar kaydı yok'}
                    className={`w-full py-2.5 px-4 rounded-[2px] border font-mono text-xs font-bold tracking-[0.16em] uppercase flex items-center justify-center gap-2 transition-colors duration-150 ${
                      canReplay
                        ? 'bg-red-500/15 hover:bg-red-500/25 border-red-400/45 text-red-100 hover:text-white cursor-pointer'
                        : 'bg-[#0f131a] border-[#242c36] text-zinc-500 opacity-50 cursor-not-allowed'
                    }`}
                  >
                    <Film className="w-3.5 h-3.5" />
                    <span>Tekrar İzle</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-[2px] font-mono text-[10px] tracking-wider ${
                        canReplay
                          ? 'bg-red-400/20 text-red-100 border border-red-400/30'
                          : 'bg-[#161c24] text-zinc-500 border border-[#242c36]'
                      }`}
                    >
                      P
                    </span>
                  </button>
                );
              })()}
              <button
                type="button"
                onClick={onReturnToMenu}
                className="w-full py-2.5 px-4 rounded-[2px] bg-[#121720] hover:bg-[#1a222e] border border-[#28313c] text-zinc-300 hover:text-white font-mono text-xs font-semibold tracking-[0.14em] uppercase flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
              >
                <Home className="w-3.5 h-3.5" />
                <span>Ana Menü</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center p-3 sm:p-4 bg-black/55 pointer-events-auto">
      <div
        className={`relative w-full max-w-lg max-h-[calc(100dvh-1.5rem)] overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden rounded-[3px] ${GLASS_PANEL} p-4 sm:p-6 space-y-4 sm:space-y-5`}
      >
        <div className="pointer-events-none absolute top-0 left-0 w-2.5 h-2.5 border-t border-l border-[#e5951a]/60" />
        <div className="pointer-events-none absolute bottom-0 right-0 w-2.5 h-2.5 border-b border-r border-[#e5951a]/60" />

        {/* Header */}
        <div className="flex items-start justify-between border-b border-[#222933] pb-3">
          <div className="space-y-0.5">
            <div className="font-mono text-[10px] tracking-[0.22em] uppercase text-[#e5951a]">
              {modeLabel} · {isFpvDrone ? `${telemetry.flightMode} · ` : ''}
              {telemetry.mapName}
            </div>
            <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
              Duraklatıldı
            </h2>
          </div>
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-zinc-400 mt-1">
            <Kbd>Esc</Kbd> devam
          </span>
        </div>

        {/* Body */}
        <div className="space-y-3.5">
          {isFpvDrone && (
            <>
          <div className="space-y-1.5">
            <SectionLabel>Drone Profili</SectionLabel>
            <DroneProfilePicker
              layout="card"
              value={settings.droneProfile}
              onChange={(id) =>
                onChangeSettings({ ...settings, droneProfile: id })
              }
            />
          </div>

          <div className="space-y-1.5">
            <SectionLabel
              right={
                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-600">
                  <Kbd>M</Kbd>
                </span>
              }
            >
              Uçuş Modu
            </SectionLabel>
            <FlightModeSwitch
              value={telemetry.flightMode}
              onChange={handleFlightMode}
            />
          </div>
            </>
          )}

          <div className="space-y-1.5">
            <SectionLabel>Zorluk</SectionLabel>
            <Segmented
              options={DIFFICULTY_OPTIONS.map((d) => ({
                id: d.id,
                label: d.label,
              }))}
              value={settings.difficulty ?? 'realistic'}
              onChange={(id) =>
                onChangeSettings({ ...settings, difficulty: id })
              }
            />
          </div>

          <div className="space-y-1.5">
            <SectionLabel
              right={
                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-600">
                  <Kbd>L</Kbd>
                </span>
              }
            >
              Atmosfer
            </SectionLabel>
            <Segmented
              options={LIGHTING_OPTIONS}
              value={settings.lightingPreset}
              onChange={(id) =>
                onChangeSettings({ ...settings, lightingPreset: id })
              }
            />
          </div>
        </div>

        {/* Actions */}
        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={onResume}
            className="w-full py-3 px-4 rounded-[2px] bg-[#c97a10] hover:bg-[#dc8816] active:bg-[#b56d0d] border border-[#f59e0b]/80 text-[#090b0e] font-bold text-sm tracking-[0.14em] uppercase flex items-center justify-center gap-2 transition-colors duration-150 cursor-pointer"
          >
            <Play className="w-4 h-4 fill-[#090b0e]" />
            <span>Devam Et</span>
          </button>

          <div className="grid gap-2 grid-cols-3">
            <button
              type="button"
              onClick={onRestart}
              className="py-2.5 px-3 rounded-[2px] bg-[#121720] text-zinc-100 border border-[#28313c] hover:bg-[#1a222e] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Yeniden</span>
              <span className="font-mono text-[10px] opacity-60">(R)</span>
            </button>

            <button
              type="button"
              onClick={() => setShowFullSettings(true)}
              className="py-2.5 px-3 rounded-[2px] bg-[#121720] text-zinc-100 border border-[#28313c] hover:bg-[#1a222e] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Ayarlar</span>
            </button>

            <button
              type="button"
              onClick={onReturnToMenu}
              className="py-2.5 px-3 rounded-[2px] bg-[#121720] text-zinc-300 border border-[#28313c] hover:bg-[#1a222e] hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
            >
              <Home className="w-3.5 h-3.5" />
              <span>Ana Menü</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
