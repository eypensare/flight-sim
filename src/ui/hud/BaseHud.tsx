import React from 'react';
import {
  REPLAY_EXPORT_PRESETS,
  type CameraMode,
  type ReplayExportFormat,
  type ReplayExportQuality,
  type TelemetryData,
} from '../../engine/types';
import { Kbd } from '../primitives';

export const OSD_TEXT_STYLE: React.CSSProperties = {
  color: '#fafafa',
  textShadow:
    '0 1px 3px rgba(0, 0, 0, 0.98), 0 0 2px rgba(0, 0, 0, 0.95), 0 2px 8px rgba(0, 0, 0, 0.85)',
};

export function formatFlightTime(totalSeconds: number): string {
  const safeSec = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getCardinal(headingDeg: number): string {
  const norm = ((headingDeg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(norm / 45) % 8];
}

export function getCameraLabel(mode: CameraMode): string {
  switch (mode) {
    case 'fpv':
      return 'FPV';
    case 'gopro':
      return 'GOPRO';
    case 'chase':
      return '3. ŞAHIS';
    case 'los':
      return 'LOS';
    case 'gimbal':
      return 'GİMBAL';
  }
}

interface BaseHudProps {
  telemetry: TelemetryData;
  canLockPointer: boolean;
  isReplay: boolean;
  isGoPro: boolean;
  hideTopRightCompass?: boolean;
  minimalCorners?: boolean;
  modeTag: string;
  accentTagClass?: string;
  topCenterExtra?: React.ReactNode;
  children?: React.ReactNode;
  bottomLeft?: React.ReactNode;
  exportQuality: ReplayExportQuality;
  exportFormat: ReplayExportFormat;
  onChangeExportQuality: (q: ReplayExportQuality) => void;
  onChangeExportFormat: (f: ReplayExportFormat) => void;
  onToggleReplayPause: () => void;
  onExitReplay: () => void;
  onSeekReplay: (progress01: number) => void;
  onCycleCamera: () => void;
  onStartReplayExport: (q: ReplayExportQuality, f: ReplayExportFormat) => void;
  onCancelReplayExport: () => void;
  showShortcuts: boolean;
  onToggleShortcuts: () => void;
  shortcuts: Array<[string, string]>;
}

export function BaseHud({
  telemetry,
  canLockPointer,
  isReplay,
  isGoPro,
  hideTopRightCompass = false,
  minimalCorners = false,
  modeTag,
  accentTagClass = 'border-white/15 bg-black/40 text-zinc-300',
  topCenterExtra,
  children,
  bottomLeft,
  exportQuality,
  exportFormat,
  onChangeExportQuality,
  onChangeExportFormat,
  onToggleReplayPause,
  onExitReplay,
  onSeekReplay,
  onCycleCamera,
  onStartReplayExport,
  onCancelReplayExport,
  showShortcuts,
  onToggleShortcuts,
  shortcuts,
}: BaseHudProps): React.ReactElement {
  const cameraMode: CameraMode = telemetry.cameraMode ?? 'fpv';
  const camLabel = getCameraLabel(cameraMode);
  const heading = ((Math.round(telemetry.headingDeg) % 360) + 360) % 360;
  const cardinal = getCardinal(heading);
  const replay = telemetry.replay;
  const exportState = replay?.exportState;
  const isRecording = Boolean(exportState?.recording);
  const exportPct = Math.min(100, Math.max(0, Math.round((exportState?.progress ?? 0) * 100)));

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeekReplay(ratio);
  };

  return (
    <div
      className="pointer-events-none relative w-full h-full p-4 sm:p-6 flex flex-col justify-between"
      style={OSD_TEXT_STYLE}
    >
      {/* TOP BAR */}
      <div className="flex items-start justify-between text-xs sm:text-sm tracking-wider">
        <div className="flex flex-col gap-1.5">
          {isReplay && (
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#09090b]/80 border border-white/10 backdrop-blur-md">
              {replay.paused ? (
                <span className="text-zinc-200 font-bold text-xs tracking-[0.16em]">
                  ❚❚ REPLAY DURAKLATILDI
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-white font-bold text-xs tracking-[0.18em]">
                  <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.9)]" />
                  REPLAY
                </span>
              )}
              <span className="px-1.5 py-0.5 rounded bg-white/15 text-[10px] tracking-wider text-slate-100">
                {camLabel}
              </span>
            </div>
          )}

          {!isGoPro && !minimalCorners && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`px-1.5 py-0.5 rounded-[3px] border text-[11px] font-bold ${accentTagClass}`}>
                  {modeTag}
                </span>
                <span className="px-1.5 py-0.5 rounded-[3px] border border-white/25 bg-zinc-950/75 text-[11px] text-zinc-100 backdrop-blur-md">
                  CAM {camLabel}
                </span>
                {telemetry.gamepadConnected && (
                  <span className="px-1.5 py-0.5 rounded-[3px] border border-white/25 bg-zinc-950/75 text-[11px] text-zinc-100 backdrop-blur-md">
                    GP
                  </span>
                )}
                {telemetry.headlightOn && (
                  <span className="px-1.5 py-0.5 rounded-[3px] border border-white/60 bg-zinc-950/80 text-[11px] font-bold backdrop-blur-md">
                    FAR
                  </span>
                )}
              </div>
              {telemetry.mapName && (
                <div className="inline-block w-fit px-2 py-0.5 rounded bg-zinc-950/65 border border-white/15 text-[10px] tracking-[0.16em] uppercase text-zinc-100 backdrop-blur-md">
                  {telemetry.mapName}
                </div>
              )}
            </>
          )}
        </div>

        {/* Top-Center */}
        <div className="flex flex-col items-center gap-1.5">
          {!isGoPro && !minimalCorners && (
            <div className="px-2.5 py-0.5 rounded-md bg-zinc-950/65 border border-white/15 backdrop-blur-md text-sm sm:text-base font-bold tracking-[0.16em]">
              {formatFlightTime(telemetry.flightTimeSec)}
            </div>
          )}
          {topCenterExtra}
          {telemetry.statusBanner &&
            (minimalCorners ? (
              !telemetry.statusBanner.startsWith('SİLAH:') && (
                <div
                  className="text-[11px] font-mono font-semibold tracking-[0.2em] uppercase text-[#86efac]/85"
                  style={{ textShadow: '0 1px 2px rgba(0,0,0,0.92), 0 0 1.5px rgba(0,0,0,0.88)' }}
                >
                  {telemetry.statusBanner}
                </div>
              )
            ) : (
              <div className="px-2.5 py-0.5 rounded-[3px] border border-white/20 bg-black/65 text-xs font-bold tracking-[0.18em] uppercase">
                &gt;&gt; {telemetry.statusBanner} &lt;&lt;
              </div>
            ))}
          {!isGoPro &&
            canLockPointer &&
            (minimalCorners ? (
              <div
                className="text-[11px] font-mono tracking-[0.18em] text-[#86efac]/75 animate-pulse"
                style={{ textShadow: '0 1px 2px rgba(0,0,0,0.92), 0 0 1.5px rgba(0,0,0,0.88)' }}
              >
                FARE KİLİDİ İÇİN TIKLA
              </div>
            ) : (
              <div className="px-2.5 py-0.5 rounded-[3px] border border-white/20 bg-black/50 text-[11px] tracking-[0.14em] animate-pulse">
                FARE KİLİDİ İÇİN TIKLA
              </div>
            ))}
        </div>

        {/* Top-Right Compass */}
        <div className="text-right text-xs sm:text-sm tracking-widest min-w-[74px]">
          {!isGoPro && !hideTopRightCompass && (
            <div className="inline-block px-2.5 py-0.5 rounded-md bg-zinc-950/65 border border-white/15 backdrop-blur-md font-semibold">
              <span className="tabular-nums">{String(heading).padStart(3, '0')}°</span>{' '}
              <span className="text-zinc-200">{cardinal}</span>
            </div>
          )}
        </div>
      </div>

      {/* CENTER / MODE-SPECIFIC HUD LAYER */}
      {!isGoPro ? children : <div className="flex-1" />}

      {/* BOTTOM BAR */}
      {isReplay ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto mx-auto w-full max-w-[96vw] xl:max-w-6xl rounded-lg bg-[#09090b]/85 backdrop-blur-md border border-white/10 px-3 py-2 shadow-2xl flex flex-nowrap items-center gap-2 text-xs whitespace-nowrap overflow-x-auto"
          style={{ textShadow: 'none' }}
        >
          <button
            type="button"
            onClick={onToggleReplayPause}
            className="px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/15 border border-white/10 font-semibold text-[11px] tracking-wider text-white transition cursor-pointer shrink-0"
          >
            {replay.paused ? '▶ OYNAT' : '❚❚ DURAKLAT'}
          </button>

          <span className="tabular-nums text-[11px] text-zinc-300 shrink-0">
            {replay.currentTimeSec.toFixed(1)}s / {Math.max(0.1, replay.durationSec).toFixed(1)}s
          </span>

          <div
            onClick={handleTimelineClick}
            role="slider"
            aria-label="Tekrar zaman çizelgesi"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((replay.progress ?? 0) * 100)}
            className="relative flex-1 min-w-[90px] h-2 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer overflow-hidden"
          >
            <div
              className="absolute inset-y-0 left-0 bg-white rounded-full transition-[width] duration-75"
              style={{ width: `${Math.min(100, Math.max(0, (replay.progress ?? 0) * 100))}%` }}
            />
          </div>

          <button
            type="button"
            onClick={onCycleCamera}
            className="px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/15 border border-white/10 text-[11px] text-zinc-100 transition cursor-pointer shrink-0"
          >
            C: {camLabel}
          </button>

          <div className="flex items-center gap-1.5 shrink-0 border-l border-white/10 pl-2">
            <select
              aria-label="Video formatı"
              value={exportFormat}
              disabled={isRecording}
              onChange={(e) => onChangeExportFormat(e.target.value as ReplayExportFormat)}
              className="px-1.5 py-1 rounded-md bg-[#09090b]/90 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer"
            >
              <option value="mp4" className="bg-[#09090b]">MP4</option>
              <option value="webm" className="bg-[#09090b]">WEBM</option>
            </select>
            <select
              aria-label="Video kayıt kalitesi"
              value={exportQuality}
              disabled={isRecording}
              onChange={(e) => onChangeExportQuality(e.target.value as ReplayExportQuality)}
              className="px-1.5 py-1 rounded-md bg-[#09090b]/90 border border-white/15 text-[11px] text-zinc-100 cursor-pointer"
            >
              {REPLAY_EXPORT_PRESETS.map((p) => (
                <option key={p.id} value={p.id} className="bg-[#09090b]">
                  {p.label}
                </option>
              ))}
            </select>
            {isRecording ? (
              <button
                type="button"
                onClick={onCancelReplayExport}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-white/15 hover:bg-white/25 border border-white/25 font-semibold text-[11px] tracking-wider text-white cursor-pointer shrink-0"
              >
                <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                KAYIT {exportPct}% · İPTAL
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onStartReplayExport(exportQuality, exportFormat)}
                className="px-2 py-1 rounded-md bg-white/[0.08] hover:bg-white/20 border border-white/20 font-semibold text-[11px] tracking-wider text-zinc-100 cursor-pointer shrink-0"
              >
                VİDEOYU İNDİR
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onExitReplay}
            className="px-2 py-1 rounded-md bg-zinc-100 text-zinc-950 hover:bg-white font-semibold text-[11px] tracking-wider cursor-pointer shrink-0"
          >
            P / ESC: UÇUŞA DÖN
          </button>
        </div>
      ) : (
        !isGoPro && (
          <div className="flex flex-wrap items-end justify-between gap-3 text-xs sm:text-sm tracking-wider">
            <div className="flex items-center gap-4 sm:gap-6">{bottomLeft}</div>
            {minimalCorners ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleShortcuts();
                }}
                title="Kısayollar (H)"
                aria-label="Kısayollar (H)"
                className="pointer-events-auto inline-flex items-center justify-center px-1.5 py-0.5 rounded border border-[#86efac]/25 bg-transparent text-[#86efac] opacity-35 hover:opacity-90 text-[10px] font-mono font-semibold tracking-[0.14em] transition-opacity duration-200 cursor-pointer"
                style={{ textShadow: '0 1px 2px rgba(0,0,0,0.92)' }}
              >
                H
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleShortcuts();
                }}
                className="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-zinc-950/65 hover:bg-zinc-900/80 border border-white/10 backdrop-blur-md text-[11px] font-medium tracking-wide text-zinc-300 hover:text-white transition-all duration-200 cursor-pointer"
                style={{ textShadow: 'none' }}
              >
                <span className="font-mono text-[10px] font-semibold text-white">H:</span>
                <span>Kısayollar</span>
              </button>
            )}
          </div>
        )
      )}

      {/* Shortcuts Popover */}
      {showShortcuts && !isReplay && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed bottom-16 right-4 sm:right-6 z-30 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-zinc-950/85 backdrop-blur-xl border border-white/10 shadow-2xl p-4 font-sans"
          style={{ textShadow: 'none' }}
        >
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5 mb-3">
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-300">
              Kısayollar
            </span>
            <button
              type="button"
              onClick={onToggleShortcuts}
              className="font-mono text-[10px] text-zinc-400 hover:text-white transition cursor-pointer"
            >
              H · Kapat
            </button>
          </div>
          <div className="space-y-1.5 text-xs">
            {shortcuts.map(([keys, label]) => (
              <div key={keys + label} className="flex items-center justify-between gap-3">
                <span className="text-zinc-400">{label}</span>
                <Kbd>{keys}</Kbd>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
