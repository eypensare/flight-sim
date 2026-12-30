import React, { useEffect, useState } from 'react';
import {
  AIRCRAFT_CATALOG,
  type CameraMode,
  type GamePhase,
  type ReplayExportFormat,
  type ReplayExportFps,
  type ReplayExportRange,
  type ReplayExportResolution,
  type TelemetryData,
} from '../engine/types';
import type { InputManager } from '../engine/InputManager';
import { BaseHud } from './hud/BaseHud';
import { FpvAnalogOverlay, FpvHud } from './hud/FpvHud';
import { SihaGimbalOverlay, SihaHud } from './hud/SihaHud';
import { JetHud } from './hud/JetHud';
import type { ShortcutDockGroup } from './hud/ShortcutDock';
import { useIsTouchDevice } from './OrientationGuard';
import { TouchControls } from './TouchControls';

interface FpvOsdProps {
  telemetry: TelemetryData;
  phase: GamePhase;
  inputManager?: InputManager | null;
  onRequestPointerLock: () => void;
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
}

export function FpvOsd({
  telemetry,
  phase,
  inputManager = null,
  onRequestPointerLock,
  onToggleReplayPause,
  onSetReplayPaused,
  onSetReplayTrim,
  onExitReplay,
  onSeekReplay,
  onCycleCamera,
  onToggleHud,
  onStartReplayExport,
  onCancelReplayExport,
}: FpvOsdProps): React.ReactElement {
  const [exportResolution, setExportResolution] = useState<ReplayExportResolution>('1080p');
  const [exportFps, setExportFps] = useState<ReplayExportFps>(60);
  const [exportFormat, setExportFormat] = useState<ReplayExportFormat>('mp4');
  const [exportRange, setExportRange] = useState<ReplayExportRange>('full');
  const [showShortcuts, setShowShortcuts] = useState<boolean>(false);

  const cameraMode: CameraMode = telemetry.cameraMode ?? 'fpv';
  const isFpvCam = cameraMode === 'fpv';
  const isGoPro = cameraMode === 'gopro';
  const isGimbal = cameraMode === 'gimbal';
  const isTouchDevice = useIsTouchDevice();
  const blurClass = isTouchDevice ? '' : 'backdrop-blur-md';
  const isReplay = Boolean(telemetry.replay?.active);
  const canLockPointer = !isTouchDevice && phase === 'playing' && !isReplay && !telemetry.pointerLocked;

  const aircraftId = telemetry.aircraftId ?? 'drone';
  const isJetMode = telemetry.mode === 'jet' || aircraftId === 'f16c' || aircraftId === 'f22a' || aircraftId === 'a10c';
  const isSihaMode = telemetry.mode === 'siha' || aircraftId === 'mq9_reaper';
  const isKamikaze = Boolean(telemetry.kamikaze?.active);
  const siha = telemetry.siha;
  const ac = telemetry.aircraft;
  const weapons = ac?.weapons ?? [];

  const hudHidden = Boolean(telemetry.hudHidden);

  useEffect(() => {
    if (isReplay) {
      setExportRange('full');
    }
  }, [isReplay]);

  useEffect(() => {
    if ((phase !== 'playing' && phase !== 'paused') || isReplay || hudHidden) {
      setShowShortcuts(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.code === 'KeyH' && !e.repeat) {
        e.preventDefault();
        setShowShortcuts((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, isReplay, hudHidden]);

  const handleOsdClick = () => {
    if (canLockPointer) {
      onRequestPointerLock();
    }
  };

  // Cinematic / Photo Mode: hide 100% of 2D HUD elements during live flight
  if (hudHidden && phase === 'playing' && !isReplay) {
    return (
      <div
        onClick={handleOsdClick}
        className={`absolute inset-0 z-10 overflow-hidden select-none ${
          canLockPointer ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
        }`}
      />
    );
  }

  const modeTag = isJetMode
    ? AIRCRAFT_CATALOG[aircraftId]?.shortName ?? 'JET'
    : isSihaMode
      ? 'MQ-9 SİHA'
      : telemetry.mode === 'kamikaze'
        ? 'SB-600'
        : `${telemetry.flightMode}`;

  const accentTagClass = isSihaMode
    ? 'border-emerald-400/50 bg-emerald-950/60 text-emerald-200'
    : isJetMode
      ? 'border-white/50 bg-black/55 text-white'
      : 'border-white/60 bg-black/45 text-white';

  const topCenterExtra = (
    <>
      {isSihaMode && !isJetMode && siha && !isReplay && (
        <div
          className={`inline-flex items-center gap-2.5 px-3 py-1 rounded-md border shadow-[0_2px_10px_rgba(0,0,0,0.55)] ${blurClass} ${
            isGimbal
              ? 'border-emerald-400/50 bg-emerald-950/75 text-emerald-100'
              : 'border-white/25 bg-zinc-950/78 text-white'
          }`}
        >
          <span className="text-[11px] tracking-[0.16em] opacity-80">DIST</span>
          <span className="text-xs sm:text-sm font-bold tabular-nums">{siha.distanceM}m</span>
          <span className="text-[10px] font-bold border-l border-white/20 pl-2 tabular-nums">
            İMHA {siha.destroyedCount}
          </span>
          <span className="text-[10px] opacity-85 border-l border-white/20 pl-2 tabular-nums">
            HEDEF {siha.targetsRemaining}
          </span>
        </div>
      )}

      {isKamikaze && telemetry.kamikaze && !isReplay && (
        <div className={`inline-flex items-center gap-2.5 px-3 py-1 rounded-md border border-white/20 bg-zinc-950/78 shadow-[0_2px_10px_rgba(0,0,0,0.55)] ${blurClass}`}>
          <span
            className="inline-flex items-center justify-center w-4 h-4 text-orange-400 font-bold leading-none"
            style={{
              transform: `rotate(${Math.max(-180, Math.min(180, telemetry.kamikaze.bearingDeg))}deg)`,
              transition: 'transform 80ms linear',
            }}
          >
            ▲
          </span>
          <span className="text-[11px] tracking-[0.14em] text-zinc-300">DIST</span>
          <span className="text-xs sm:text-sm font-bold tabular-nums text-white">
            {telemetry.kamikaze.distanceM}m
          </span>
          {telemetry.kamikaze.targetCount > 0 && (
            <span className="text-[10px] text-emerald-200 font-semibold border-l border-white/15 pl-2 tabular-nums">
              HEDEF: {telemetry.kamikaze.destroyedCount}/{telemetry.kamikaze.targetCount}
            </span>
          )}
          {telemetry.kamikaze.dronesTotal > 0 && (
            <span
              className={`text-[10px] font-bold border-l border-white/15 pl-2 tabular-nums ${
                telemetry.kamikaze.dronesRemaining <= 1
                  ? 'text-red-400'
                  : 'text-amber-200'
              }`}
            >
              DRONE: {telemetry.kamikaze.dronesRemaining}/{telemetry.kamikaze.dronesTotal}
            </span>
          )}
          {telemetry.kamikaze.respawning && (
            <span className="text-[10px] font-bold text-orange-300 border-l border-white/15 pl-2 tracking-[0.14em] animate-pulse">
              YENİ DRONE...
            </span>
          )}
        </div>
      )}
    </>
  );

  const weaponBar = isJetMode
    ? null
    : isSihaMode && weapons.length > 0 ? (
      <div className="flex flex-wrap items-center gap-2">
        {weapons.map((w, idx) => {
          const active = w.id === ac?.activeWeapon;
          const pct = w.maxAmmo > 0 ? Math.max(0, Math.min(100, (w.ammo / w.maxAmmo) * 100)) : 0;
          return (
            <div
              key={w.id}
              className={`min-w-[126px] px-2.5 py-1.5 rounded-lg border text-[11px] tabular-nums transition-colors ${blurClass} ${
                active
                  ? 'border-emerald-300/80 bg-zinc-950/82 text-white font-bold'
                  : 'border-white/12 bg-zinc-950/60 text-zinc-300 font-medium'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate">
                  <span className={`mr-1 ${active ? 'text-emerald-300' : 'text-zinc-500'}`}>
                    {idx + 1}
                  </span>
                  {w.label}
                </span>
                <span className={active ? 'text-white' : 'text-zinc-400'}>
                  {w.ammo}/{w.maxAmmo}
                </span>
              </div>
              <div className="mt-1 h-0.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full transition-[width] duration-75 ${
                    w.ammo === 0
                      ? 'bg-red-500/70'
                      : active
                        ? 'bg-emerald-300'
                        : 'bg-zinc-400/60'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    ) : (
      <div className={`flex items-center gap-4 px-3 py-1.5 rounded-xl bg-zinc-950/75 border border-white/20 shadow-[0_2px_12px_rgba(0,0,0,0.65)] text-zinc-100 ${blurClass}`}>
        <div
          className={`flex items-center gap-1.5 font-bold ${
            (telemetry.mode === 'fly' && telemetry.healthPct <= 30) || !telemetry.motorsArmed
              ? 'animate-pulse'
              : ''
          }`}
        >
          <span className="text-zinc-300">HP</span>
          <span className="tabular-nums">{Math.max(0, Math.round(telemetry.healthPct))}%</span>
        </div>
        <div className="flex items-center gap-1.5 font-bold">
          <span className="text-zinc-300">RSSI</span>
          <span className="tabular-nums">{Math.min(99, Math.max(0, Math.round(telemetry.signalPct)))}%</span>
        </div>
      </div>
    );

  const shortcutGroups: ShortcutDockGroup[] = [
    {
      title: 'UÇUŞ',
      accentClass: 'text-emerald-300',
      items: [
        { label: 'Pitch / Roll', keys: ['Fare', 'Oklar'] },
        { label: isJetMode ? 'Gaz / AB (%80+)' : 'Gaz', keys: ['W', 'S'] },
        { label: 'Yaw', keys: ['A', 'D'] },
        ...(isSihaMode
          ? [{ label: 'Cruise / Loiter', keys: ['L'] }]
          : !isJetMode
            ? [{ label: 'ACRO / ANGLE', keys: ['M'] }]
            : []),
        { label: 'Yeniden Başlat', keys: ['R'] },
        { label: 'Duraklat', keys: ['Esc'] },
      ],
    },
    {
      title: 'KAMERA',
      accentClass: 'text-sky-300',
      items: [
        { label: 'Kamera Değiştir', keys: ['C', 'V'] },
        { label: 'Serbest Bakış', keys: ['Sağ Tık + Fare'] },
        { label: 'Optik Zoom', keys: ['Scroll'] },
        ...(isSihaMode
          ? [
              { label: 'Alt Gimbal', keys: ['G'] },
              { label: 'EO / FLIR Termal', keys: ['T'] },
              { label: 'Gimbal Zoom', keys: ['Z'] },
            ]
          : !isJetMode
            ? [{ label: 'Kamera Eğimi', keys: ['Z', 'X'] }]
            : []),
      ],
    },
    {
      title: 'SİLAH',
      accentClass: 'text-amber-300',
      items: isJetMode
        ? [
            { label: 'Ateş Et', keys: ['Sol Tık', 'Space'] },
            { label: 'Silah Seç', keys: ['Q', '1-4'] },
            { label: 'Bomba Bırak', keys: ['B'] },
            { label: 'Flare (Isı Fişeği)', keys: ['X'] },
          ]
        : isSihaMode
          ? [
              { label: 'Mühimmat Ateşle', keys: ['Sol Tık', 'Space'] },
              { label: 'Silah Seç', keys: ['Q', '1-2'] },
              { label: 'Lazer İşaretleme', keys: ['X'] },
              { label: 'Flare (Isı Fişeği)', keys: ['F'] },
            ]
          : isKamikaze
            ? [
                { label: 'Harp Başlığı', keys: ['Çarpma'] },
                { label: 'Far', keys: ['F'] },
                { label: 'Spawn Kaydet', keys: ['T'] },
              ]
            : [
                { label: 'Durum', keys: ['Keşif'] },
                { label: 'Far', keys: ['F'] },
                { label: 'Spawn Kaydet', keys: ['T'] },
              ],
    },
    {
      title: 'ARAYÜZ',
      accentClass: 'text-zinc-300',
      items: [
        { label: 'HUD Gizle', keys: ['F1', 'Y'] },
        { label: 'Kısayollar', keys: ['H'] },
        { label: 'Anlık Tekrar', keys: ['P'] },
        ...(!isSihaMode ? [{ label: 'Atmosfer', keys: ['L'] }] : []),
      ],
    },
  ];

  return (
    <div
      onClick={handleOsdClick}
      className={`absolute inset-0 z-10 overflow-hidden font-mono select-none ${
        canLockPointer ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
      }`}
    >
      {!isJetMode && !isSihaMode && !hudHidden && (
        <FpvAnalogOverlay telemetry={telemetry} isFpv={isFpvCam} isTouchDevice={isTouchDevice} />
      )}
      {isSihaMode && !hudHidden && <SihaGimbalOverlay isGimbal={isGimbal} />}

      <BaseHud
        telemetry={telemetry}
        canLockPointer={canLockPointer}
        isReplay={isReplay}
        isGoPro={isGoPro}
        hideTopRightCompass={isJetMode}
        minimalCorners={isJetMode}
        modeTag={modeTag}
        accentTagClass={accentTagClass}
        topCenterExtra={topCenterExtra}
        bottomLeft={weaponBar}
        exportResolution={exportResolution}
        exportFps={exportFps}
        exportFormat={exportFormat}
        exportRange={exportRange}
        onChangeExportResolution={setExportResolution}
        onChangeExportFps={setExportFps}
        onChangeExportFormat={setExportFormat}
        onChangeExportRange={setExportRange}
        onToggleReplayPause={onToggleReplayPause}
        onSetReplayPaused={onSetReplayPaused}
        onSetReplayTrim={onSetReplayTrim}
        onExitReplay={onExitReplay}
        onSeekReplay={onSeekReplay}
        onCycleCamera={onCycleCamera}
        onToggleHud={onToggleHud}
        onStartReplayExport={onStartReplayExport}
        onCancelReplayExport={onCancelReplayExport}
        showShortcuts={showShortcuts}
        onToggleShortcuts={() => setShowShortcuts((prev) => !prev)}
        shortcutGroups={shortcutGroups}
        isTouchDevice={isTouchDevice}
        hideShortcutDock={isTouchDevice && !showShortcuts}
      >
        {isSihaMode ? (
          <SihaHud telemetry={telemetry} isTouchDevice={isTouchDevice} />
        ) : isJetMode ? (
          <JetHud telemetry={telemetry} isTouchDevice={isTouchDevice} />
        ) : (
          <FpvHud telemetry={telemetry} isFpv={isFpvCam} isReplay={isReplay} isTouchDevice={isTouchDevice} />
        )}
      </BaseHud>

      <TouchControls
        inputManager={inputManager}
        telemetry={telemetry}
        phase={phase}
      />
    </div>
  );
}
