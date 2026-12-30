import React, { useEffect, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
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

function formatClipSec(sec: number): string {
  const safe = Math.max(0, sec);
  return `${safe < 10 ? '0' : ''}${safe.toFixed(1)}s`;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function formatExportEta(etaSec: number | null | undefined): string {
  if (etaSec == null || !Number.isFinite(etaSec)) {
    return 'Tahmini süre: Hesaplanıyor...';
  }
  if (etaSec < 1) {
    return 'Kalan süre: < 1 sn';
  }
  const rounded = Math.max(1, Math.round(etaSec));
  if (rounded >= 60) {
    const mins = Math.floor(rounded / 60);
    const secs = rounded % 60;
    return `Kalan süre: ~${mins} dk ${secs} sn`;
  }
  return `Kalan süre: ~${rounded} sn`;
}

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
  onSetReplayPaused: (paused: boolean) => void;
  onSetReplayTrim: (
    inProgress01: number,
    outProgress01: number,
    editedHandle?: 'in' | 'out'
  ) => void;
  onExitReplay: () => void;
  onSeekReplay: (progress01: number) => void;
  onCycleCamera: () => void;
  onToggleHud: () => void;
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
  onSetReplayPaused,
  onSetReplayTrim,
  onExitReplay,
  onSeekReplay,
  onCycleCamera,
  onToggleHud,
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
  const durationSec = Math.max(0.1, replay?.durationSec ?? 0);
  const isLongReplay = (replay?.durationSec ?? 0) > 30;
  const trimIn = clamp01(replay?.trimInProgress ?? 0);
  const trimOut = clamp01(replay?.trimOutProgress ?? 1);
  const trimStartSec = replay?.trimStartSec ?? 0;
  const trimEndSec = replay?.trimEndSec ?? (replay?.durationSec ?? 0);
  const clipDurSec = Math.max(0, trimEndSec - trimStartSec);
  const playhead = clamp01(replay?.progress ?? 0);
  const effectiveRange: ReplayExportRange =
    exportRange === 'custom' ? 'custom' : isLongReplay ? exportRange : 'full';
  const blurClass = isTouchDevice || showExportOverlay ? '' : 'backdrop-blur-md';
  const isHudHidden = Boolean(telemetry.hudHidden);
  const hideFlightHud = isGoPro || isHudHidden;

  const timelineTrackRef = useRef<HTMLDivElement | null>(null);
  const wasPlayingBeforeDragRef = useRef<boolean>(false);
  const [activeDrag, setActiveDrag] = useState<'in' | 'out' | 'playhead' | null>(null);
  const activeDragRef = useRef<'in' | 'out' | 'playhead' | null>(null);
  const latestTrimRef = useRef<{ inP: number; outP: number }>({ inP: trimIn, outP: trimOut });
  latestTrimRef.current = { inP: trimIn, outP: trimOut };

  const [showExportPopover, setShowExportPopover] = useState<boolean>(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const popoverBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isReplay || isRecording) {
      setShowExportPopover(false);
    }
  }, [isReplay, isRecording]);

  useEffect(() => {
    if (!showExportPopover) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (popoverRef.current?.contains(target) || popoverBtnRef.current?.contains(target))
      ) {
        return;
      }
      setShowExportPopover(false);
    };
    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setShowExportPopover(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDownCapture, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDownCapture, true);
    };
  }, [showExportPopover]);

  const selectedResLabel =
    REPLAY_RESOLUTION_OPTIONS.find((r) => r.id === exportResolution)?.label ?? '1080p';

  const activeResLabel =
    REPLAY_RESOLUTION_OPTIONS.find((r) => r.id === (exportState?.resolution ?? exportResolution))
      ?.label ?? '1080p';
  const activeFps = exportState?.fps ?? exportFps;
  const activeFormat = (exportState?.format ?? exportFormat).toUpperCase();
  const activeRange = exportState?.range ?? effectiveRange;
  const activeRangeLabel =
    activeRange === 'custom'
      ? `ÖZEL (${(exportState?.clipDurationSec ?? clipDurSec).toFixed(1)} SN)`
      : activeRange === 'last30'
        ? 'SON 30 SN'
        : 'TÜM UÇUŞ';
  const exportSummaryText = `${activeResLabel} · ${activeFps} FPS · ${activeFormat} · ${activeRangeLabel}`;

  const ratioFromClientX = (clientX: number): number => {
    const rect = timelineTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return clamp01((clientX - rect.left) / rect.width);
  };

  const handleRangeSelect = (next: ReplayExportRange) => {
    onChangeExportRange(next);
    if (next === 'full') {
      onSetReplayTrim(0, 1);
    } else if (next === 'last30') {
      const startP = durationSec > 30 ? clamp01((durationSec - 30) / durationSec) : 0;
      onSetReplayTrim(startP, 1);
    }
  };

  const startDrag = (
    e: React.PointerEvent<HTMLElement>,
    mode: 'in' | 'out' | 'playhead'
  ) => {
    if (isRecording) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture issues on unsupported devices
    }

    activeDragRef.current = mode;
    setActiveDrag(mode);

    if (mode === 'in' || mode === 'out') {
      const wasPlaying = Boolean(replay && !replay.paused);
      wasPlayingBeforeDragRef.current = wasPlaying;
      if (wasPlaying) {
        onSetReplayPaused(true);
      }
      applyDragRatio(mode, ratioFromClientX(e.clientX));
    } else {
      const ratio = ratioFromClientX(e.clientX);
      onSeekReplay(Math.min(trimOut, Math.max(trimIn, ratio)));
    }
  };

  const applyDragRatio = (mode: 'in' | 'out' | 'playhead', ratio: number) => {
    if (mode === 'playhead') {
      onSeekReplay(Math.min(trimOut, Math.max(trimIn, ratio)));
      return;
    }
    const minRatioGap = durationSec > 0 ? Math.min(1, 0.5 / durationSec) : 0;
    onChangeExportRange('custom');
    if (mode === 'in') {
      const maxIn = Math.max(0, latestTrimRef.current.outP - minRatioGap);
      const nextIn = Math.min(maxIn, Math.max(0, ratio));
      latestTrimRef.current = { inP: nextIn, outP: latestTrimRef.current.outP };
      onSetReplayTrim(nextIn, latestTrimRef.current.outP, 'in');
    } else {
      const minOut = Math.min(1, latestTrimRef.current.inP + minRatioGap);
      const nextOut = Math.max(minOut, Math.min(1, ratio));
      latestTrimRef.current = { inP: latestTrimRef.current.inP, outP: nextOut };
      onSetReplayTrim(latestTrimRef.current.inP, nextOut, 'out');
    }
  };

  const handleDragMove = (e: React.PointerEvent<HTMLElement>) => {
    const mode = activeDragRef.current;
    if (!mode) return;
    e.stopPropagation();
    applyDragRatio(mode, ratioFromClientX(e.clientX));
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const mode = activeDragRef.current;
    if (!mode) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }

    activeDragRef.current = null;
    setActiveDrag(null);

    if ((mode === 'in' || mode === 'out') && wasPlayingBeforeDragRef.current) {
      wasPlayingBeforeDragRef.current = false;
      if (mode === 'out') {
        onSeekReplay(latestTrimRef.current.inP);
      }
      onSetReplayPaused(false);
    }
  };

  return (
    <div
      className={`pointer-events-none relative w-full h-full flex flex-col justify-between ${
        isTouchDevice ? 'text-[11px]' : ''
      }`}
      style={{
        ...OSD_TEXT_STYLE,
        paddingTop: isTouchDevice
          ? 'max(8px, calc(env(safe-area-inset-top, 0px) + 6px))'
          : 'max(16px, calc(env(safe-area-inset-top, 0px) + 12px))',
        paddingRight: isTouchDevice
          ? 'max(10px, calc(env(safe-area-inset-right, 0px) + 8px))'
          : 'max(16px, calc(env(safe-area-inset-right, 0px) + 12px))',
        paddingBottom: isTouchDevice
          ? 'max(8px, calc(env(safe-area-inset-bottom, 0px) + 6px))'
          : 'max(16px, calc(env(safe-area-inset-bottom, 0px) + 12px))',
        paddingLeft: isTouchDevice
          ? 'max(10px, calc(env(safe-area-inset-left, 0px) + 8px))'
          : 'max(16px, calc(env(safe-area-inset-left, 0px) + 12px))',
      }}
    >
      {/* TOP BAR */}
      <div className="flex items-start justify-between text-xs sm:text-sm tracking-wider">
        <div className="flex flex-col gap-1.5">
          {isReplay && (
            <div className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-[3px] bg-[#0b0e13]/92 border border-[#28303a] shadow-[0_8px_28px_rgba(0,0,0,0.55)] ${blurClass}`}>
              {replay.paused ? (
                <span className="inline-flex items-center gap-1.5 text-amber-200 font-bold text-xs tracking-[0.16em]">
                  <span className="inline-block h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]" />
                  REPLAY DURAKLATILDI
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-white font-bold text-xs tracking-[0.18em]">
                  <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.9)]" />
                  REPLAY
                </span>
              )}
              <span className="px-1.5 py-0.5 rounded-[2px] bg-[#161c24] border border-[#2a3340] text-[10px] font-semibold tracking-wider text-zinc-100">
                {camLabel}
              </span>
              {isHudHidden && !isGoPro && (
                <span className="px-1.5 py-0.5 rounded-[2px] bg-zinc-800/90 border border-[#2a3340] text-[10px] font-semibold tracking-wider text-zinc-300">
                  HUD KAPALI
                </span>
              )}
            </div>
          )}

          {!hideFlightHud && !minimalCorners && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`px-1.5 py-0.5 rounded-[2px] border text-[11px] font-bold ${accentTagClass}`}>
                  {modeTag}
                </span>
                <span className={`px-1.5 py-0.5 rounded-[2px] border border-[#28303a] bg-[#0b0e13]/85 text-[11px] text-zinc-100 ${blurClass}`}>
                  CAM {camLabel}
                </span>
                {telemetry.gamepadConnected && (
                  <span className={`px-1.5 py-0.5 rounded-[2px] border border-[#28303a] bg-[#0b0e13]/85 text-[11px] text-zinc-100 ${blurClass}`}>
                    GP
                  </span>
                )}
                {telemetry.headlightOn && (
                  <span className={`px-1.5 py-0.5 rounded-[2px] border border-[#d97706]/70 bg-[#0b0e13]/90 text-[11px] font-bold text-amber-200 ${blurClass}`}>
                    FAR
                  </span>
                )}
              </div>
              {telemetry.mapName && (
                <div className={`inline-block w-fit px-2 py-0.5 rounded-[2px] bg-[#0b0e13]/80 border border-[#28303a] text-[10px] tracking-[0.16em] uppercase text-zinc-200 ${blurClass}`}>
                  {telemetry.mapName}
                </div>
              )}
            </>
          )}
        </div>

        {/* Top-Center */}
        <div className="flex flex-col items-center gap-1.5">
          {!hideFlightHud && !minimalCorners && (
            <div className={`px-2.5 py-0.5 rounded-[2px] bg-[#0b0e13]/82 border border-[#28303a] text-sm sm:text-base font-bold tracking-[0.16em] tabular-nums ${blurClass}`}>
              {formatFlightTime(telemetry.flightTimeSec)}
            </div>
          )}
          {!hideFlightHud && topCenterExtra}
          {!hideFlightHud &&
            telemetry.statusBanner &&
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
          {!hideFlightHud &&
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
          {!hideFlightHud && !hideTopRightCompass && (
            <div className={`inline-block px-2.5 py-0.5 rounded-[2px] bg-[#0b0e13]/82 border border-[#28303a] font-semibold ${blurClass}`}>
              <span className="tabular-nums">{String(heading).padStart(3, '0')}°</span>{' '}
              <span className="text-zinc-200">{cardinal}</span>
            </div>
          )}
        </div>
      </div>

      {/* CENTER / MODE-SPECIFIC HUD LAYER */}
      {!hideFlightHud ? children : <div className="flex-1" />}

      {/* ANIMATED TACTICAL REPLAY EXPORT OVERLAY (Zero Backdrop-Blur for Max 4K Performance) */}
      {showExportOverlay && exportState && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute inset-0 z-40 flex items-center justify-center p-4 bg-black/80"
          style={{ textShadow: 'none' }}
        >
          <div className="replay-export-card relative w-full max-w-md rounded-md bg-[#09090b]/96 border border-white/15 shadow-[0_24px_80px_rgba(0,0,0,0.92)] overflow-hidden">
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
                  {/* Pure SVG + CSS Infinity (∞) Jet Animation (GPU-Friendly, No feGaussianBlur) */}
                  <div className="replay-infinity-stage relative flex items-center justify-center w-[240px] h-[104px]">
                    <svg
                      width="240"
                      height="104"
                      viewBox="0 0 220 96"
                      className="overflow-visible"
                      aria-hidden="true"
                    >
                      {/* Base dotted tactical route */}
                      <path
                        d={INFINITY_PATH}
                        fill="none"
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth="1.6"
                        strokeDasharray="4 6"
                      />
                      {/* Soft wide outer emerald glow halo (zero blur filter cost) */}
                      <path
                        d={INFINITY_PATH}
                        pathLength={1000}
                        fill="none"
                        stroke="rgba(52,211,153,0.26)"
                        strokeWidth="6.5"
                        strokeLinecap="round"
                        className="replay-infinity-trail"
                      />
                      {/* Crisp emerald contrail */}
                      <path
                        d={INFINITY_PATH}
                        pathLength={1000}
                        fill="none"
                        stroke="#34d399"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        opacity="0.85"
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
                        className="replay-progress-fill h-full w-full rounded-full bg-gradient-to-r from-emerald-500 via-emerald-300 to-white transition-transform duration-150 ease-out"
                        style={{ transform: `scaleX(${exportPct / 100})` }}
                      />
                    </div>
                    <div className="font-mono text-[11px] tracking-[0.12em] text-zinc-300 tabular-nums">
                      {formatExportEta(exportState.etaSec)}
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

      {/* BOTTOM BAR — SPACIOUS 2-TIER TACTICAL REPLAY DOCK */}
      {isReplay ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`pointer-events-auto relative mx-auto w-[min(880px,94vw)] rounded-[3px] bg-[#0b0e13]/92 border border-[#28303a] px-4 py-3 shadow-[0_20px_60px_rgba(0,0,0,0.85)] flex flex-col gap-2.5 text-xs ${blurClass}`}
          style={{ textShadow: 'none' }}
        >
          {/* Row 1: Full-Width Dual-Handle IN/OUT Trim Timeline */}
          <div className="flex items-center gap-3 w-full">
            <span className="font-mono text-xs font-semibold tabular-nums text-white min-w-[44px] shrink-0">
              {formatClipSec(replay.currentTimeSec)}
            </span>

            <div
              ref={timelineTrackRef}
              onPointerDown={(e) => startDrag(e, 'playhead')}
              onPointerMove={handleDragMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              role="slider"
              aria-label="Tekrar zaman çizelgesi ve kırpma"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(playhead * 100)}
              className={`relative flex-1 min-w-[120px] h-6 flex items-center select-none touch-none ${
                isRecording ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
              }`}
            >
              {/* Base track */}
              <div className="relative w-full h-3 rounded-sm bg-white/10 overflow-hidden">
                {/* Dimmed trimmed-out left region */}
                <div
                  className="absolute inset-y-0 left-0 bg-zinc-950/80"
                  style={{ width: `${trimIn * 100}%` }}
                />
                {/* Dimmed trimmed-out right region */}
                <div
                  className="absolute inset-y-0 right-0 bg-zinc-950/80"
                  style={{ width: `${(1 - trimOut) * 100}%` }}
                />
                {/* Highlighted active IN-OUT region */}
                <div
                  className="absolute inset-y-0 bg-emerald-500/25 border-y border-emerald-400/70"
                  style={{
                    left: `${trimIn * 100}%`,
                    width: `${Math.max(0, (trimOut - trimIn) * 100)}%`,
                  }}
                />
                {/* Active played fill inside IN..playhead */}
                <div
                  className="absolute inset-y-0 bg-emerald-400/80"
                  style={{
                    left: `${trimIn * 100}%`,
                    width: `${Math.max(0, Math.min(trimOut, Math.max(trimIn, playhead)) - trimIn) * 100}%`,
                  }}
                />
              </div>

              {/* Playhead cursor */}
              <div
                className="pointer-events-none absolute top-0.5 bottom-0.5 w-0.5 bg-white shadow-[0_0_6px_rgba(255,255,255,0.95)] z-20 -translate-x-1/2"
                style={{ left: `${Math.min(trimOut, Math.max(trimIn, playhead)) * 100}%` }}
              />

              {/* IN Trim Handle (Emerald) */}
              <button
                type="button"
                aria-label="Başlangıç kırpma tutamacı (IN)"
                disabled={isRecording}
                onPointerDown={(e) => startDrag(e, 'in')}
                onPointerMove={handleDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={`absolute top-0 bottom-0 w-3 -translate-x-1/2 rounded-l-sm bg-emerald-400 hover:bg-emerald-300 border border-emerald-950 flex items-center justify-center shadow-[0_0_8px_rgba(52,211,153,0.5)] cursor-ew-resize touch-none disabled:cursor-not-allowed ${
                  trimIn > 0.92 ? 'z-40' : 'z-30'
                }`}
                style={{ left: `${trimIn * 100}%` }}
              >
                <span className="w-[1.5px] h-2.5 rounded-full bg-emerald-950/80" />
                {activeDrag === 'in' && (
                  <span className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-emerald-500 text-zinc-950 font-mono text-[10px] font-bold tabular-nums shadow-lg whitespace-nowrap">
                    IN {formatClipSec(trimStartSec)}
                  </span>
                )}
              </button>

              {/* OUT Trim Handle (Amber) */}
              <button
                type="button"
                aria-label="Bitiş kırpma tutamacı (OUT)"
                disabled={isRecording}
                onPointerDown={(e) => startDrag(e, 'out')}
                onPointerMove={handleDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                className={`absolute top-0 bottom-0 w-3 -translate-x-1/2 rounded-r-sm bg-amber-400 hover:bg-amber-300 border border-amber-950 flex items-center justify-center shadow-[0_0_8px_rgba(251,191,36,0.5)] cursor-ew-resize touch-none disabled:cursor-not-allowed ${
                  trimIn > 0.92 ? 'z-30' : 'z-40'
                }`}
                style={{ left: `${trimOut * 100}%` }}
              >
                <span className="w-[1.5px] h-2.5 rounded-full bg-amber-950/80" />
                {activeDrag === 'out' && (
                  <span className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-amber-400 text-zinc-950 font-mono text-[10px] font-bold tabular-nums shadow-lg whitespace-nowrap">
                    OUT {formatClipSec(trimEndSec)}
                  </span>
                )}
              </button>
            </div>

            <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-400/25 font-mono text-[11px] text-emerald-200 tabular-nums shrink-0 whitespace-nowrap">
              {formatClipSec(trimStartSec)} – {formatClipSec(trimEndSec)} · {clipDurSec.toFixed(1)}s
            </span>
          </div>

          {/* Row 2: 3 Clean Control Groups */}
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            {/* Left Group: Playback & View */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleReplayPause}
                className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/15 border border-white/12 font-semibold text-[11px] tracking-wider text-white transition cursor-pointer whitespace-nowrap"
              >
                {replay.paused ? '▶ OYNAT' : '❚❚ DURAKLAT'}
              </button>

              <button
                type="button"
                onClick={onCycleCamera}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/14 border border-white/10 font-semibold text-[11px] tracking-wider text-zinc-100 transition cursor-pointer whitespace-nowrap"
              >
                C: {camLabel}
              </button>

              <button
                type="button"
                onClick={onToggleHud}
                title={isGoPro ? 'GoPro kamerasında HUD her zaman kapalıdır' : 'HUD görünürlüğünü aç/kapat (F1)'}
                className={`px-2.5 py-1.5 rounded-lg border font-semibold text-[11px] tracking-wider transition cursor-pointer whitespace-nowrap ${
                  !isHudHidden && !isGoPro
                    ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/40 text-emerald-200'
                    : 'bg-white/[0.04] hover:bg-white/12 border-white/10 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {isHudHidden ? 'F1: HUD KAPALI' : 'F1: HUD AÇIK'}
              </button>
            </div>

            {/* Right Area: Export Controls + Divider + Exit */}
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              {/* Export Settings Popover Anchor + Download CTA */}
              <div className="relative flex items-center gap-1.5">
                {showExportPopover && !isRecording && (
                  <div
                    ref={popoverRef}
                    className="absolute bottom-full right-0 mb-2.5 w-[min(352px,90vw)] rounded-xl bg-[#09090b]/96 border border-white/15 p-3.5 shadow-[0_24px_64px_rgba(0,0,0,0.92)] z-50 space-y-3"
                  >
                    <div className="flex items-center justify-between border-b border-white/10 pb-2">
                      <span className="font-mono text-[10px] font-bold tracking-[0.18em] uppercase text-zinc-200">
                        Export Ayarları
                      </span>
                      <span className="font-mono text-[10px] tracking-[0.1em] text-zinc-400 tabular-nums">
                        Klip: {clipDurSec.toFixed(1)}s · {isGoPro || isHudHidden ? 'HUD KAPALI' : 'HUD AÇIK'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <label className="flex flex-col gap-1">
                        <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-zinc-400">
                          Aralık
                        </span>
                        <select
                          aria-label="Kayıt aralığı"
                          value={effectiveRange}
                          onChange={(e) => handleRangeSelect(e.target.value as ReplayExportRange)}
                          className="w-full px-2 py-1.5 rounded-lg bg-zinc-900 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer focus:outline-none focus:border-emerald-400/60"
                        >
                          <option value="full" className="bg-[#09090b]">Tüm Uçuş</option>
                          <option value="last30" disabled={!isLongReplay} className="bg-[#09090b]">
                            Son 30 sn
                          </option>
                          <option value="custom" className="bg-[#09090b]">Özel</option>
                        </select>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-zinc-400">
                          Format
                        </span>
                        <select
                          aria-label="Video formatı"
                          value={exportFormat}
                          onChange={(e) => onChangeExportFormat(e.target.value as ReplayExportFormat)}
                          className="w-full px-2 py-1.5 rounded-lg bg-zinc-900 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer focus:outline-none focus:border-emerald-400/60"
                        >
                          <option value="mp4" className="bg-[#09090b]">MP4</option>
                          <option value="webm" className="bg-[#09090b]">WEBM</option>
                        </select>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-zinc-400">
                          Çözünürlük
                        </span>
                        <select
                          aria-label="Video çözünürlüğü"
                          value={exportResolution}
                          onChange={(e) =>
                            onChangeExportResolution(e.target.value as ReplayExportResolution)
                          }
                          className="w-full px-2 py-1.5 rounded-lg bg-zinc-900 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer focus:outline-none focus:border-emerald-400/60"
                        >
                          {REPLAY_RESOLUTION_OPTIONS.map((r) => (
                            <option key={r.id} value={r.id} className="bg-[#09090b]">
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="flex flex-col gap-1">
                        <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-zinc-400">
                          FPS
                        </span>
                        <select
                          aria-label="Video FPS"
                          value={exportFps}
                          onChange={(e) => onChangeExportFps(Number(e.target.value) as ReplayExportFps)}
                          className="w-full px-2 py-1.5 rounded-lg bg-zinc-900 border border-white/15 text-[11px] font-semibold tracking-wider text-zinc-100 cursor-pointer focus:outline-none focus:border-emerald-400/60"
                        >
                          {REPLAY_FPS_OPTIONS.map((fps) => (
                            <option key={fps} value={fps} className="bg-[#09090b]">
                              {fps} FPS
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>
                )}

                <button
                  ref={popoverBtnRef}
                  type="button"
                  disabled={isRecording}
                  onClick={() => setShowExportPopover((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-semibold text-[11px] tracking-wider transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap ${
                    showExportPopover
                      ? 'bg-white/15 border-white/30 text-white'
                      : 'bg-white/[0.06] hover:bg-white/14 border-white/12 text-zinc-200'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5 text-zinc-300" />
                  <span className="tabular-nums">
                    {selectedResLabel} · {exportFps} FPS · {exportFormat.toUpperCase()}
                  </span>
                </button>

                {isRecording ? (
                  <button
                    type="button"
                    onClick={onCancelReplayExport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 border border-red-400/45 font-bold text-[11px] tracking-wider text-red-100 transition cursor-pointer whitespace-nowrap"
                  >
                    <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                    KAYIT %{exportPct} · İPTAL
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setShowExportPopover(false);
                      onStartReplayExport(
                        exportResolution,
                        exportFps,
                        exportFormat,
                        effectiveRange
                      );
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 font-bold text-[11px] tracking-wider text-emerald-100 hover:text-white transition cursor-pointer whitespace-nowrap"
                  >
                    VİDEOYU İNDİR
                  </button>
                )}
              </div>

              <div className="hidden sm:block h-5 w-px bg-white/12" />

              <button
                type="button"
                onClick={onExitReplay}
                className="px-3 py-1.5 rounded-lg bg-zinc-100 text-zinc-950 hover:bg-white font-bold text-[11px] tracking-wider transition cursor-pointer whitespace-nowrap"
              >
                {replay.enteredFromCrash ? 'P / ESC: KAZA EKRANINA DÖN' : 'P / ESC: UÇUŞA DÖN'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        !hideFlightHud && (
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
      {!isReplay && !hideFlightHud && !hideShortcutDock && (
        <ShortcutDock
          open={showShortcuts}
          onToggle={onToggleShortcuts}
          groups={shortcutGroups}
        />
      )}
    </div>
  );
}
