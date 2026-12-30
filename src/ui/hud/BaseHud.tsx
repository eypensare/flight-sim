import React from 'react';
import {
  REPLAY_FPS_OPTIONS,
  REPLAY_RESOLUTION_OPTIONS,
  type CameraMode,
  type ReplayExportFormat,
  type ReplayExportFps,
  type ReplayExportRange,
  type ReplayExportResolution,
  type TelemetryData,
} from '../../engine/types';
import { ShortcutDock, type ShortcutDockGroup } from './ShortcutDock';

const INFINITY_PATH =
  'M 110,48 C 132,18 192,18 192,48 C 192,78 132,78 110,48 C 88,18 28,18 28,48 C 28,78 88,78 110,48 Z';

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
  hideShortcutDock?: boolean;
  isTouchDevice?: boolean;
  modeTag: string;
  accentTagClass?: string;
  topCenterExtra?: React.ReactNode;
  children?: React.ReactNode;
  bottomLeft?: React.ReactNode;
  exportResolution: ReplayExportResolution;
  exportFps: ReplayExportFps;
  exportFormat: ReplayExportFormat;
  exportRange: ReplayExportRange;
  onChangeExportResolution: (r: ReplayExportResolution) => void;
  onChangeExportFps: (fps: ReplayExportFps) => void;
  onChangeExportFormat: (f: ReplayExportFormat) => void;
  onChangeExportRange: (range: ReplayExportRange) => void;
  onToggleReplayPause: () => void;
  onExitReplay: () => void;
  onSeekReplay: (progress01: number) => void;
  onCycleCamera: () => void;
  onStartReplayExport: (
    resolution: ReplayExportResolution,
    fps: ReplayExportFps,
    format: ReplayExportFormat,
    range: ReplayExportRange
  ) => void;
  onCancelReplayExport: () => void;
  showShortcuts: boolean;
  onToggleShortcuts: () => void;
  shortcutGroups: ShortcutDockGroup[];
}

export function BaseHud({
  telemetry,
  canLockPointer,
  isReplay,
  isGoPro,
  hideTopRightCompass = false,
  minimalCorners = false,
  hideShortcutDock = false,
  isTouchDevice = false,
  modeTag,
  accentTagClass = 'border-white/15 bg-black/40 text-zinc-300',
  topCenterExtra,
  children,
  bottomLeft,
  exportResolution,
  exportFps,
  exportFormat,
  exportRange,
  onChangeExportResolution,
  onChangeExportFps,
  onChangeExportFormat,
  onChangeExportRange,
  onToggleReplayPause,
  onExitReplay,
  onSeekReplay,
  onCycleCamera,
  onStartReplayExport,
  onCancelReplayExport,
  showShortcuts,
  onToggleShortcuts,
  shortcutGroups,
}: BaseHudProps): React.ReactElement {
  const cameraMode: CameraMode = telemetry.cameraMode ?? 'fpv';
  const camLabel = getCameraLabel(cameraMode);
  const heading = ((Math.round(telemetry.headingDeg) % 360) + 360) % 360;
  const cardinal = getCardinal(heading);
  const replay = telemetry.replay;
  const exportState = replay?.exportState;
  const exportStatus = exportState?.status ?? 'idle';
  const isRecording = exportStatus === 'recording' || Boolean(exportState?.recording);
  const showExportOverlay = isReplay && exportStatus !== 'idle';
  const exportPct = Math.min(100, Math.max(0, Math.round((exportState?.progress ?? 0) * 100)));
  const isLongReplay = (replay?.durationSec ?? 0) > 30;
  const effectiveRange: ReplayExportRange = isLongReplay ? exportRange : 'full';
  const blurClass = isTouchDevice ? '' : 'backdrop-blur-md';

  const activeResLabel =
    REPLAY_RESOLUTION_OPTIONS.find((r) => r.id === (exportState?.resolution ?? exportResolution))
      ?.label ?? '1080p';
  const activeFps = exportState?.fps ?? exportFps;
  const activeFormat = (exportState?.format ?? exportFormat).toUpperCase();
  const activeRangeLabel =
    (exportState?.range ?? effectiveRange) === 'last30' ? 'SON 30 SN' : 'TÜM UÇUŞ';
  const exportSummaryText = `${activeResLabel} · ${activeFps} FPS · ${activeFormat} · ${activeRangeLabel}`;

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeekReplay(ratio);
  };

  return (
    <div
      className={`pointer-events-none relative w-full h-full flex flex-col justify-between ${
        isTouchDevice ? 'p-2.5 sm:p-4' : 'p-4 sm:p-6'
      }`}
      style={OSD_TEXT_STYLE}
    >
      {/* TOP BAR */}
      <div className="flex items-start justify-between text-xs sm:text-sm tracking-wider">
        <div className="flex flex-col gap-1.5">
          {isReplay && (
            <div className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#09090b]/80 border border-white/10 ${blurClass}`}>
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
                <span className={`px-1.5 py-0.5 rounded-[3px] border border-white/25 bg-zinc-950/75 text-[11px] text-zinc-100 ${blurClass}`}>
                  CAM {camLabel}
                </span>
                {telemetry.gamepadConnected && (
                  <span className={`px-1.5 py-0.5 rounded-[3px] border border-white/25 bg-zinc-950/75 text-[11px] text-zinc-100 ${blurClass}`}>
                    GP
                  </span>
                )}
                {telemetry.headlightOn && (
                  <span className={`px-1.5 py-0.5 rounded-[3px] border border-white/60 bg-zinc-950/80 text-[11px] font-bold ${blurClass}`}>
                    FAR
                  </span>
                )}
              </div>
              {telemetry.mapName && (
                <div className={`inline-block w-fit px-2 py-0.5 rounded bg-zinc-950/65 border border-white/15 text-[10px] tracking-[0.16em] uppercase text-zinc-100 ${blurClass}`}>
                  {telemetry.mapName}
                </div>
              )}
            </>
          )}
        </div>

        {/* Top-Center */}
        <div className="flex flex-col items-center gap-1.5">
          {!isGoPro && !minimalCorners && (
            <div className={`px-2.5 py-0.5 rounded-md bg-zinc-950/65 border border-white/15 text-sm sm:text-base font-bold tracking-[0.16em] ${blurClass}`}>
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
            <div className={`inline-block px-2.5 py-0.5 rounded-md bg-zinc-950/65 border border-white/15 font-semibold ${blurClass}`}>
              <span className="tabular-nums">{String(heading).padStart(3, '0')}°</span>{' '}
              <span className="text-zinc-200">{cardinal}</span>
            </div>
          )}
        </div>
      </div>

      {/* CENTER / MODE-SPECIFIC HUD LAYER */}
      {!isGoPro ? children : <div className="flex-1" />}

      {/* ANIMATED TACTICAL REPLAY EXPORT OVERLAY */}
      {showExportOverlay && exportState && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`pointer-events-auto absolute inset-0 z-40 flex items-center justify-center p-4 bg-zinc-950/45 ${
            isTouchDevice ? '' : 'backdrop-blur-[2px]'
          }`}
          style={{ textShadow: 'none' }}
        >
          <div className="replay-export-card relative w-full max-w-md rounded-md bg-zinc-950/92 border border-white/15 shadow-[0_24px_80px_rgba(0,0,0,0.9)] overflow-hidden backdrop-blur-2xl">
            {/* Tactical Corner Brackets */}
            <div
              className={`pointer-events-none absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 ${
                exportStatus === 'error'
                  ? 'border-red-500/80'
                  : exportStatus === 'completed'
                    ? 'border-emerald-400/85'
                    : 'border-emerald-400/65'
              }`}
            />
            <div
              className={`pointer-events-none absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 ${
                exportStatus === 'error'
                  ? 'border-red-500/80'
                  : exportStatus === 'completed'
                    ? 'border-emerald-400/85'
                    : 'border-emerald-400/65'
              }`}
            />
            <div
              className={`pointer-events-none absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 ${
                exportStatus === 'error'
                  ? 'border-red-500/80'
                  : exportStatus === 'completed'
                    ? 'border-emerald-400/85'
                    : 'border-emerald-400/65'
              }`}
            />
            <div
              className={`pointer-events-none absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 ${
                exportStatus === 'error'
                  ? 'border-red-500/80'
                  : exportStatus === 'completed'
                    ? 'border-emerald-400/85'
                    : 'border-emerald-400/65'
              }`}
            />

            {/* Top Thin Accent Bar */}
            <div
              className={`h-1 w-full ${
                exportStatus === 'error'
                  ? 'bg-gradient-to-r from-red-500/80 via-amber-400/60 to-red-500/80'
                  : exportStatus === 'completed'
                    ? 'bg-gradient-to-r from-emerald-500 via-emerald-300 to-emerald-500'
                    : 'bg-gradient-to-r from-emerald-500/40 via-emerald-300/85 to-emerald-500/40'
              }`}
            />

            <div className="px-6 py-6 flex flex-col items-center text-center gap-4">
              {exportStatus === 'recording' && (
                <>
                  {/* Pure SVG + CSS Infinity (∞) Jet Animation */}
                  <div className="relative flex items-center justify-center w-[240px] h-[104px]">
                    <svg
                      width="240"
                      height="104"
                      viewBox="0 0 220 96"
                      className="overflow-visible"
                      aria-hidden="true"
                    >
                      <defs>
                        <filter id="replayJetGlow" x="-40%" y="-40%" width="180%" height="180%">
                          <feGaussianBlur stdDeviation="2.6" result="blur" />
                          <feMerge>
                            <feMergeNode in="blur" />
                            <feMergeNode in="SourceGraphic" />
                          </feMerge>
                        </filter>
                      </defs>
                      {/* Base dotted tactical route */}
                      <path
                        d={INFINITY_PATH}
                        fill="none"
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth="1.6"
                        strokeDasharray="4 6"
                      />
                      {/* Glowing emerald contrail */}
                      <path
                        d={INFINITY_PATH}
                        pathLength={1000}
                        fill="none"
                        stroke="#34d399"
                        strokeWidth="2.8"
                        strokeLinecap="round"
                        opacity="0.7"
                        filter="url(#replayJetGlow)"
                        className="replay-infinity-trail"
                      />
                      {/* Crisp bright leading tip */}
                      <path
                        d={INFINITY_PATH}
                        pathLength={1000}
                        fill="none"
                        stroke="#ecfdf5"
                        strokeWidth="2"
                        strokeLinecap="round"
                        className="replay-infinity-head"
                      />
                      {/* Swept-wing mini jet following the infinity path */}
                      <g
                        className="replay-infinity-jet"
                        style={{ offsetPath: `path('${INFINITY_PATH}')` }}
                      >
                        <circle cx="-10" cy="0" r="2.2" fill="#fbbf24" opacity="0.95" />
                        <path
                          d="M 11,0 L 3,-2.2 L -4,-8.5 L -6.5,-8.5 L -3.5,-2 L -9.5,-1.5 L -11,-4.2 L -12.5,-4.2 L -11,0 L -12.5,4.2 L -11,4.2 L -9.5,1.5 L -3.5,2 L -6.5,8.5 L -4,8.5 L 3,2.2 Z"
                          fill="#f8fafc"
                          stroke="#34d399"
                          strokeWidth="0.6"
                          filter="url(#replayJetGlow)"
                        />
                      </g>
                    </svg>
                  </div>

                  <div className="space-y-1">
                    <div className="font-mono text-sm font-bold tracking-[0.2em] uppercase text-white">
                      VİDEO HAZIRLANIYOR...
                    </div>
                    <div className="font-mono text-[11px] tracking-[0.14em] text-emerald-300/90">
                      {exportState.stageLabel ?? 'Kareler işleniyor'}
                    </div>
                  </div>

                  {/* Large Live Percentage + Smooth Thin Progress Bar */}
                  <div className="w-full space-y-2">
                    <div className="font-mono text-4xl font-bold tabular-nums leading-none text-white">
                      %{exportPct}
                    </div>
                    <div className="relative w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-emerald-300 to-white transition-[width] duration-150 ease-out"
                        style={{ width: `${exportPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Summary Info Line */}
                  <div className="w-full px-3 py-1.5 rounded-sm bg-white/[0.04] border border-white/10 font-mono text-[11px] tracking-[0.14em] uppercase text-zinc-300 tabular-nums">
                    {exportSummaryText}
                  </div>

                  {/* Optional Hardware Fallback Notice */}
                  {exportState.fallbackNotice && (
                    <div className="w-full px-3 py-1.5 rounded-sm bg-amber-500/12 border border-amber-400/35 font-mono text-[10px] tracking-[0.1em] text-amber-200 leading-relaxed">
                      {exportState.fallbackNotice}
                    </div>
                  )}

                  {/* Prominent Cancel Button */}
                  <button
                    type="button"
                    onClick={onCancelReplayExport}
                    className="w-full py-2.5 px-4 rounded-sm bg-white/[0.06] hover:bg-red-500/20 border border-white/15 hover:border-red-400/50 text-zinc-200 hover:text-red-100 font-mono text-xs font-bold tracking-[0.18em] uppercase flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <span>İPTAL</span>
                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] text-zinc-300 tracking-wider">
                      ESC
                    </span>
                  </button>
                </>
              )}

              {exportStatus === 'completed' && (
                <>
                  <div className="flex items-center justify-center w-20 h-20">
                    <svg width="80" height="80" viewBox="0 0 80 80" aria-hidden="true">
                      <circle
                        cx="40"
                        cy="40"
                        r="28"
                        fill="rgba(16,185,129,0.1)"
                        stroke="#34d399"
                        strokeWidth="2.5"
                        className="replay-check-ring"
                      />
                      <path
                        d="M 27 41 L 36 50 L 54 31"
                        fill="none"
                        stroke="#ecfdf5"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="replay-check-tick"
                      />
                    </svg>
                  </div>

                  <div className="space-y-1">
                    <div className="font-mono text-base font-bold tracking-[0.2em] uppercase text-emerald-300">
                      VİDEO İNDİRİLDİ
                    </div>
                    <div className="font-mono text-[11px] tracking-[0.14em] text-zinc-400">
                      Dosya tarayıcı indirilenler klasörüne kaydedildi
                    </div>
                  </div>

                  <div className="w-full px-3 py-1.5 rounded-sm bg-emerald-500/10 border border-emerald-400/25 font-mono text-[11px] tracking-[0.14em] uppercase text-emerald-100 tabular-nums">
                    {exportSummaryText}
                  </div>
                </>
              )}

              {exportStatus === 'error' && (
                <>
                  <div className="flex items-center justify-center w-14 h-14 rounded-full bg-red-500/12 border border-red-400/40 font-mono text-2xl font-bold text-red-400">
                    !
                  </div>
                  <div className="space-y-1">
                    <div className="font-mono text-sm font-bold tracking-[0.2em] uppercase text-red-300">
                      DIŞA AKTARMA HATASI
                    </div>
                    <div className="font-mono text-[11px] tracking-[0.08em] text-zinc-300 leading-relaxed">
                      {exportState.error ?? 'Video dışa aktarılırken beklenmeyen bir hata oluştu.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onCancelReplayExport}
                    className="w-full py-2.5 px-4 rounded-sm bg-white/[0.08] hover:bg-white/15 border border-white/15 text-zinc-100 font-mono text-xs font-bold tracking-[0.18em] uppercase transition cursor-pointer"
                  >
                    KAPAT
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* BOTTOM BAR */}
      {isReplay ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`pointer-events-auto mx-auto w-full max-w-[96vw] xl:max-w-6xl rounded-lg bg-[#09090b]/85 border border-white/10 px-3 py-2 shadow-2xl flex flex-nowrap items-center gap-2 text-xs whitespace-nowrap overflow-x-auto ${blurClass}`}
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
              aria-label="Kayıt aralığı"
              value={effectiveRange}
              disabled={isRecording}
              onChange={(e) => onChangeExportRange(e.target.value as ReplayExportRange)}
              className="px-1.5 py-1 rounded-md bg-[#09090b]/90 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer disabled:opacity-50"
            >
              <option value="full" className="bg-[#09090b]">TÜM UÇUŞ</option>
              <option value="last30" disabled={!isLongReplay} className="bg-[#09090b]">
                SON 30 SN
              </option>
            </select>
            <select
              aria-label="Video formatı"
              value={exportFormat}
              disabled={isRecording}
              onChange={(e) => onChangeExportFormat(e.target.value as ReplayExportFormat)}
              className="px-1.5 py-1 rounded-md bg-[#09090b]/90 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer disabled:opacity-50"
            >
              <option value="mp4" className="bg-[#09090b]">MP4</option>
              <option value="webm" className="bg-[#09090b]">WEBM</option>
            </select>
            <select
              aria-label="Video çözünürlüğü"
              value={exportResolution}
              disabled={isRecording}
              onChange={(e) =>
                onChangeExportResolution(e.target.value as ReplayExportResolution)
              }
              className="px-1.5 py-1 rounded-md bg-[#09090b]/90 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer disabled:opacity-50"
            >
              {REPLAY_RESOLUTION_OPTIONS.map((r) => (
                <option key={r.id} value={r.id} className="bg-[#09090b]">
                  {r.label}
                </option>
              ))}
            </select>
            <select
              aria-label="Video FPS"
              value={exportFps}
              disabled={isRecording}
              onChange={(e) => onChangeExportFps(Number(e.target.value) as ReplayExportFps)}
              className="px-1.5 py-1 rounded-md bg-[#09090b]/90 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer disabled:opacity-50"
            >
              {REPLAY_FPS_OPTIONS.map((fps) => (
                <option key={fps} value={fps} className="bg-[#09090b]">
                  {fps} FPS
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
                onClick={() =>
                  onStartReplayExport(
                    exportResolution,
                    exportFps,
                    exportFormat,
                    effectiveRange
                  )
                }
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
            {replay.enteredFromCrash ? 'P / ESC: KAZA EKRANINA DÖN' : 'P / ESC: UÇUŞA DÖN'}
          </button>
        </div>
      ) : (
        !isGoPro && (
          <div
            className={`flex flex-wrap items-end gap-3 text-xs sm:text-sm tracking-wider ${
              isTouchDevice ? 'justify-center' : 'justify-between'
            }`}
          >
            <div className="flex items-center gap-4 sm:gap-6">{bottomLeft}</div>
            {!isTouchDevice && <div />}
          </div>
        )
      )}

      {/* Bottom-Center Collapsible Shortcut Dock */}
      {!isReplay && !isGoPro && !hideShortcutDock && (
        <ShortcutDock
          open={showShortcuts}
          onToggle={onToggleShortcuts}
          groups={shortcutGroups}
        />
      )}
    </div>
  );
}
