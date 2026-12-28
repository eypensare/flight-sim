import React, { useState } from 'react';
import { AlertTriangle, Crosshair, Home, Play, RotateCcw, Settings } from 'lucide-react';
import type {
  FlightMode,
  GamePhase,
  GameSettings,
  TelemetryData,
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

function StatCell({
  label,
  value,
  unit,
}: {
  label: string;
  value: string;
  unit?: string;
}): React.ReactElement {
  return (
    <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3">
      <div className="font-mono text-[10px] tracking-[0.18em] uppercase text-zinc-500">
        {label}
      </div>
      <div className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
        {value}
        {unit && (
          <span className="ml-1 text-xs font-normal text-zinc-500">{unit}</span>
        )}
      </div>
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

  const handleFlightMode = (mode: FlightMode) => {
    if (mode !== telemetry.flightMode) onToggleFlightMode?.();
  };

  if (!isEndScreen && showFullSettings) {
    return (
      <div className="absolute inset-0 z-30 flex items-center justify-center p-4 bg-[#09090b]/60 backdrop-blur-md pointer-events-auto">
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
        />
      </div>
    );
  }

  return (
    <div
      className={`absolute inset-0 z-30 flex items-center justify-center p-4 pointer-events-auto ${
        isEndScreen
          ? 'bg-black/25 backdrop-blur-[2px]'
          : 'bg-[#09090b]/60 backdrop-blur-md'
      }`}
    >
      <div
        className={`w-full max-w-lg rounded-2xl ${GLASS_PANEL} p-6 space-y-5`}
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-white/10 pb-3">
          <div className="space-y-0.5">
            <div className="font-mono text-[10px] tracking-[0.22em] uppercase text-zinc-500">
              {telemetry.mode === 'jet'
                ? 'JET'
                : telemetry.mode === 'siha'
                  ? 'SİHA'
                  : telemetry.mode === 'kamikaze'
                    ? 'KAMİKAZE'
                    : telemetry.mode === 'fly'
                      ? 'FLY'
                      : 'TRAINING'}{' '}
              · {telemetry.flightMode} · {telemetry.mapName}
            </div>
            <h2 className="text-lg font-semibold tracking-tight text-white">
              {isTargetDestroyed
                ? telemetry.mode === 'siha' || telemetry.mode === 'kamikaze'
                  ? 'Tüm Hedefler İmha Edildi'
                  : 'Hedef İmha Edildi'
                : isCrashed
                  ? telemetry.mode === 'kamikaze' && telemetry.kamikaze?.missionOutcome === 'failed'
                    ? 'Görev Başarısız — Drone Hakkı Bitti'
                    : 'Sinyal Kaybı — Araç Düştü'
                  : 'Duraklatıldı'}
            </h2>
            {isTargetDestroyed && (
              <div className="font-mono text-[11px] tracking-[0.18em] text-zinc-400">
                {telemetry.mode === 'siha' || telemetry.mode === 'kamikaze'
                  ? 'MISSION COMPLETE // ALL TARGETS DESTROYED'
                  : 'TARGET DESTROYED // IMPACT CONFIRMED'}
              </div>
            )}
            {isCrashed && (
              <div className="font-mono text-[11px] tracking-[0.18em] text-zinc-500">
                {telemetry.mode === 'kamikaze' && telemetry.kamikaze?.missionOutcome === 'failed'
                  ? 'MISSION FAILED // DRONES EXHAUSTED'
                  : 'NO SIGNAL // MOTOR CUT'}
              </div>
            )}
          </div>
          {isTargetDestroyed ? (
            <Crosshair className="w-4 h-4 text-orange-400 mt-1" />
          ) : isCrashed ? (
            <AlertTriangle className="w-4 h-4 text-zinc-300 animate-pulse mt-1" />
          ) : (
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-zinc-500 mt-1">
              <Kbd>Esc</Kbd> devam
            </span>
          )}
        </div>

        {/* Body */}
        {isTargetDestroyed ? (
          telemetry.mode === 'siha' ? (
            <div className="grid grid-cols-2 gap-2">
              <StatCell
                label="İmha Edilen"
                value={`${telemetry.siha?.destroyedCount ?? 0} / ${telemetry.siha?.targetsTotal ?? 0}`}
              />
              <StatCell
                label="Geçen Süre"
                value={formatFlightTime(
                  telemetry.siha?.lastDestroyTimeSec ?? telemetry.flightTimeSec
                )}
              />
              <StatCell
                label="Kalan Mühimmat"
                value={`${telemetry.siha?.ammoRemaining ?? 0} / ${telemetry.siha?.ammoMax ?? 12}`}
              />
              <StatCell
                label="Maks. İrtifa"
                value={Math.max(
                  flightStats.maxAltitudeM,
                  telemetry.altitudeM
                ).toFixed(1)}
                unit="m"
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <StatCell
                label="Çarpma Hızı"
                value={String(
                  Math.round(
                    telemetry.kamikaze?.impactSpeedKmh ||
                      flightStats.peakSpeedKmh ||
                      telemetry.speedKmh
                  )
                )}
                unit="KM/H"
              />
              <StatCell
                label="Geçen Süre"
                value={formatFlightTime(
                  telemetry.kamikaze?.destroyTimeSec ?? telemetry.flightTimeSec
                )}
              />
              <StatCell
                label="İmha Edilen"
                value={`${telemetry.kamikaze?.destroyedCount ?? 1} / ${telemetry.kamikaze?.targetCount ?? 1}`}
              />
              <StatCell
                label="Kalan Drone"
                value={`${telemetry.kamikaze?.dronesRemaining ?? 0} / ${telemetry.kamikaze?.dronesTotal ?? 0}`}
              />
            </div>
          )
        ) : isCrashed ? (
          <div className="grid grid-cols-2 gap-2">
            {telemetry.mode === 'kamikaze' && telemetry.kamikaze ? (
              <>
                <StatCell
                  label="İmha Edilen"
                  value={`${telemetry.kamikaze.destroyedCount} / ${telemetry.kamikaze.targetCount}`}
                />
                <StatCell
                  label="Kalan Drone"
                  value={`${telemetry.kamikaze.dronesRemaining} / ${telemetry.kamikaze.dronesTotal}`}
                />
                <StatCell
                  label="Uçuş Süresi"
                  value={formatFlightTime(telemetry.flightTimeSec)}
                />
                <StatCell
                  label="Maks. Hız"
                  value={String(
                    Math.round(
                      Math.max(flightStats.peakSpeedKmh, telemetry.speedKmh)
                    )
                  )}
                  unit="KM/H"
                />
              </>
            ) : (
              <>
                <StatCell
                  label="Uçuş Süresi"
                  value={formatFlightTime(telemetry.flightTimeSec)}
                />
                <StatCell
                  label="Maks. Hız"
                  value={String(
                    Math.round(
                      Math.max(flightStats.peakSpeedKmh, telemetry.speedKmh)
                    )
                  )}
                  unit="KM/H"
                />
                <StatCell
                  label="Maks. İrtifa"
                  value={Math.max(
                    flightStats.maxAltitudeM,
                    telemetry.altitudeM
                  ).toFixed(1)}
                  unit="m"
                />
                <StatCell
                  label="Son Sinyal"
                  value={`${Math.max(0, Math.round(telemetry.signalPct))}%`}
                  unit="RSSI"
                />
              </>
            )}
          </div>
        ) : (
          <div className="space-y-3.5">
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
        )}

        {/* Actions */}
        <div className="space-y-2.5 pt-1">
          {!isEndScreen && (
            <button
              type="button"
              onClick={onResume}
              className="w-full py-3 px-4 rounded-xl bg-white text-zinc-950 font-semibold text-sm tracking-[0.14em] uppercase flex items-center justify-center gap-2 hover:bg-zinc-200 transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
            >
              <Play className="w-4 h-4 fill-zinc-950" />
              <span>Devam Et</span>
            </button>
          )}

          <div
            className={`grid gap-2 ${
              isEndScreen ? 'grid-cols-2' : 'grid-cols-3'
            }`}
          >
            <button
              type="button"
              onClick={onRestart}
              className={`py-2.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer ${
                isEndScreen
                  ? 'col-span-2 py-3 text-sm tracking-[0.14em] uppercase bg-white text-zinc-950 hover:bg-zinc-200'
                  : 'bg-white/[0.05] text-white border border-white/10 hover:bg-white/12'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{isEndScreen ? 'Yeniden Başlat' : 'Yeniden'}</span>
              <span className="font-mono text-[10px] opacity-60">(R)</span>
            </button>

            {!isEndScreen && (
              <button
                type="button"
                onClick={() => setShowFullSettings(true)}
                className="py-2.5 px-3 rounded-xl bg-white/[0.05] text-white border border-white/10 hover:bg-white/12 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Ayarlar</span>
              </button>
            )}

            <button
              type="button"
              onClick={onReturnToMenu}
              className={`py-2.5 px-3 rounded-xl bg-white/[0.05] text-zinc-300 border border-white/10 hover:bg-white/12 hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] cursor-pointer ${
                isEndScreen ? 'col-span-2' : ''
              }`}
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
