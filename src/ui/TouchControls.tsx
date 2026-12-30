import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Crosshair,
  Eye,
  Flame,
  Lock,
  Maximize,
  Minimize,
  Pause,
  Repeat,
  Target,
  ZoomIn,
} from 'lucide-react';
import type { InputManager } from '../engine/InputManager';
import type { GamePhase, TelemetryData } from '../engine/types';
import { triggerHaptic, useIsTouchDevice } from './OrientationGuard';
import { useFullscreen } from './useFullscreen';

interface TouchControlsProps {
  inputManager: InputManager | null;
  telemetry: TelemetryData;
  phase: GamePhase;
}

const DEFAULT_MAX_RADIUS = 28;
const THROTTLE_DRAG_SCALE = 1.55;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clampStickOffset(dx: number, dy: number, maxR: number): { x: number; y: number } {
  const dist = Math.hypot(dx, dy);
  if (dist <= maxR || dist < 0.0001) {
    return { x: dx, y: dy };
  }
  const scale = maxR / dist;
  return { x: dx * scale, y: dy * scale };
}

function measureStickRadius(el: HTMLElement | null): number {
  if (!el) return DEFAULT_MAX_RADIUS;
  const w = el.getBoundingClientRect().width;
  return w > 10 ? w * 0.34 : DEFAULT_MAX_RADIUS;
}

export function TouchControls({
  inputManager,
  telemetry,
  phase,
}: TouchControlsProps): React.ReactElement | null {
  const isTouchDevice = useIsTouchDevice();
  const fullscreen = useFullscreen();

  const leftStickRef = useRef<HTMLDivElement | null>(null);
  const leftPointerIdRef = useRef<number | null>(null);
  const leftStartRef = useRef<{ x: number; y: number; baseThrottle: number; maxR: number }>({
    x: 0,
    y: 0,
    baseThrottle: 0.24,
    maxR: DEFAULT_MAX_RADIUS,
  });

  const rightPointerIdRef = useRef<number | null>(null);
  const rightStartRef = useRef<{ x: number; y: number; maxR: number }>({
    x: 0,
    y: 0,
    maxR: DEFAULT_MAX_RADIUS,
  });

  const firePointerIdRef = useRef<number | null>(null);

  const [leftKnob, setLeftKnob] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [throttleDisplay, setThrottleDisplay] = useState<number>(0);
  const [rightKnob, setRightKnob] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [leftActive, setLeftActive] = useState<boolean>(false);
  const [rightActive, setRightActive] = useState<boolean>(false);
  const [fireActive, setFireActive] = useState<boolean>(false);

  const isVisible =
    isTouchDevice &&
    phase === 'playing' &&
    !telemetry.replay?.active &&
    !telemetry.hudHidden &&
    inputManager !== null;

  const aircraftId = telemetry.aircraftId ?? 'drone';
  const isJetMode =
    telemetry.mode === 'jet' ||
    aircraftId === 'f16c' ||
    aircraftId === 'f22a' ||
    aircraftId === 'a10c';
  const isSihaMode = telemetry.mode === 'siha' || aircraftId === 'mq9_reaper';
  const isArmedPlatform = isSihaMode || isJetMode;
  const isGimbal = telemetry.cameraMode === 'gimbal';
  const isGoPro = telemetry.cameraMode === 'gopro';
  const flirEnabled = Boolean(telemetry.aircraft?.flirEnabled);
  const lockState = telemetry.aircraft?.missileLockState ?? 'NONE';
  const hasTargetLock =
    lockState === 'LOCKED' ||
    (isArmedPlatform && Boolean(telemetry.aircraft?.lockedTargetScreen?.visible));
  const hasMultipleWeapons = (telemetry.aircraft?.weapons?.length ?? 0) > 1;

  // Release all active touch pointers cleanly on hide, unmount, or window blur
  useEffect(() => {
    const releaseAll = () => {
      leftPointerIdRef.current = null;
      rightPointerIdRef.current = null;
      firePointerIdRef.current = null;
      setLeftActive(false);
      setRightActive(false);
      setFireActive(false);
      setRightKnob({ x: 0, y: 0 });
      if (inputManager) {
        inputManager.releaseTouchLeftStick();
        inputManager.releaseTouchRightStick();
        inputManager.setTouchFire(false);
        const curThr = inputManager.getTargetThrottle();
        const maxR = measureStickRadius(leftStickRef.current);
        setThrottleDisplay(curThr);
        setLeftKnob(clampStickOffset(0, (0.5 - curThr) * 2 * maxR, maxR));
      }
    };

    if (!isVisible) {
      releaseAll();
    }

    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [isVisible, inputManager]);

  // Keep left stick knob synced with engine target throttle when idle (start, restart, respawn)
  useEffect(() => {
    if (!inputManager || !isVisible || leftPointerIdRef.current !== null) return;
    const curThr = inputManager.getTargetThrottle();
    const maxR = measureStickRadius(leftStickRef.current);
    setThrottleDisplay(curThr);
    setLeftKnob(clampStickOffset(0, (0.5 - curThr) * 2 * maxR, maxR));
  }, [
    inputManager,
    isVisible,
    phase,
    telemetry.throttlePct,
    telemetry.aircraftId,
    telemetry.mode,
    telemetry.cameraMode,
  ]);

  if (!isVisible || !inputManager) return null;

  const hoverThrottle = inputManager.getHoverThrottleValue();
  const showHoverNotch = !inputManager.isThrottleHoldActive();
  const hoverPct = clamp(hoverThrottle * 100, 0, 100);

  // --- LEFT STICK: THROTTLE (relative, persistent) + YAW (spring-return) ---
  const handleLeftPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (leftPointerIdRef.current !== null) return;
    leftPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without capture support
    }
    const maxR = measureStickRadius(e.currentTarget);
    const baseThrottle = inputManager.getTargetThrottle();
    leftStartRef.current = { x: e.clientX, y: e.clientY, baseThrottle, maxR };
    inputManager.notifyUserGesture();
    setLeftActive(true);
    setThrottleDisplay(baseThrottle);
    setLeftKnob(clampStickOffset(0, (0.5 - baseThrottle) * 2 * maxR, maxR));
    inputManager.setTouchLeftStick(baseThrottle, 0, true);
  };

  const handleLeftPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== leftPointerIdRef.current) return;
    e.stopPropagation();
    const { maxR, baseThrottle } = leftStartRef.current;
    const dx = e.clientX - leftStartRef.current.x;
    const dy = e.clientY - leftStartRef.current.y;
    const yaw = clamp(dx / maxR, -1, 1);
    const nextThrottle = clamp(baseThrottle - dy / (maxR * THROTTLE_DRAG_SCALE), 0, 1);
    const knobPos = clampStickOffset(yaw * maxR, (0.5 - nextThrottle) * 2 * maxR, maxR);
    setThrottleDisplay(nextThrottle);
    setLeftKnob(knobPos);
    inputManager.setTouchLeftStick(nextThrottle, yaw, true);
  };

  const handleLeftPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== leftPointerIdRef.current) return;
    e.stopPropagation();
    const { maxR } = leftStartRef.current;
    leftPointerIdRef.current = null;
    setLeftActive(false);
    const heldThrottle = inputManager.getTargetThrottle();
    setThrottleDisplay(heldThrottle);
    setLeftKnob(clampStickOffset(0, (0.5 - heldThrottle) * 2 * maxR, maxR));
    inputManager.releaseTouchLeftStick();
  };

  // --- RIGHT STICK: PITCH + ROLL (spring-return) / GIMBAL SLEW ---
  const handleRightPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (rightPointerIdRef.current !== null) return;
    rightPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without capture support
    }
    const maxR = measureStickRadius(e.currentTarget);
    rightStartRef.current = { x: e.clientX, y: e.clientY, maxR };
    inputManager.notifyUserGesture();
    setRightActive(true);
    setRightKnob({ x: 0, y: 0 });
    inputManager.setTouchRightStick(0, 0, true);
  };

  const handleRightPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== rightPointerIdRef.current) return;
    e.stopPropagation();
    const { maxR } = rightStartRef.current;
    const dx = e.clientX - rightStartRef.current.x;
    const dy = e.clientY - rightStartRef.current.y;
    const clamped = clampStickOffset(dx, dy, maxR);
    const roll = clamp(clamped.x / maxR, -1, 1);
    const pitchUp = clamp(-clamped.y / maxR, -1, 1);
    setRightKnob(clamped);
    inputManager.setTouchRightStick(pitchUp, roll, true);
  };

  const handleRightPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== rightPointerIdRef.current) return;
    e.stopPropagation();
    rightPointerIdRef.current = null;
    setRightActive(false);
    setRightKnob({ x: 0, y: 0 });
    inputManager.releaseTouchRightStick();
  };

  // --- FIRE BUTTON (supports press-to-drop and hold-to-fire cannons) ---
  const handleFirePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (firePointerIdRef.current !== null) return;
    firePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without capture support
    }
    setFireActive(true);
    inputManager.setTouchFire(true);
  };

  const handleFirePointerEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== firePointerIdRef.current) return;
    e.stopPropagation();
    firePointerIdRef.current = null;
    setFireActive(false);
    inputManager.setTouchFire(false);
  };

  const topRightOffset =
    isJetMode || isGoPro
      ? 'max(10px, calc(env(safe-area-inset-right, 0px) + 8px))'
      : 'calc(max(10px, env(safe-area-inset-right, 0px)) + 84px)';

  const lockLabel =
    lockState === 'LOCKED' ? 'LOCKED' : lockState === 'ACQ' ? 'ACQ' : 'KİLİT';

  return (
    <div
      className="pointer-events-none fixed inset-0 z-30 select-none font-mono"
      style={{ textShadow: 'none' }}
    >
      {/* TOP-RIGHT COMPACT UTILITY STRIP */}
      <div
        className="pointer-events-auto fixed flex flex-nowrap items-center gap-1"
        style={{
          top: 'max(8px, calc(env(safe-area-inset-top, 0px) + 6px))',
          right: topRightOffset,
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic(10);
            inputManager.triggerZoomCycle();
          }}
          className="inline-flex items-center gap-1 h-7 px-2 rounded-[2px] bg-[#0b0e13]/72 active:bg-[#1e2631] border border-[#2d3643] text-[9px] font-semibold tracking-wider text-zinc-200 uppercase touch-none"
        >
          <ZoomIn className="w-3 h-3" />
          <span>ZM</span>
        </button>

        {fullscreen.canShowButton && (
          <button
            type="button"
            aria-label={fullscreen.isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              inputManager.notifyUserGesture();
              fullscreen.toggle();
            }}
            className={`inline-flex items-center justify-center w-7 h-7 rounded-[2px] border touch-none transition-colors ${
              fullscreen.isFullscreen
                ? 'bg-[#d97706]/25 border-[#e5951a] text-amber-200'
                : 'bg-[#0b0e13]/72 active:bg-[#1e2631] border-[#2d3643] text-zinc-200'
            }`}
          >
            {fullscreen.isFullscreen ? (
              <Minimize className="w-3 h-3" />
            ) : (
              <Maximize className="w-3 h-3" />
            )}
          </button>
        )}

        <button
          type="button"
          aria-label="Duraklat"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic(10);
            inputManager.triggerPause();
          }}
          className="inline-flex items-center justify-center w-7 h-7 rounded-[2px] bg-[#0b0e13]/72 active:bg-[#1e2631] border border-[#2d3643] text-zinc-200 touch-none"
        >
          <Pause className="w-3 h-3" />
        </button>
      </div>

      {/* LEFT THUMB CLUSTER (CAM / FLIR / GMB) ABOVE LEFT STICK */}
      <div
        className="pointer-events-auto fixed flex flex-wrap items-center gap-1.5"
        style={{
          left: 'max(12px, calc(env(safe-area-inset-left, 0px) + 10px))',
          bottom: 'calc(max(10px, env(safe-area-inset-bottom, 0px)) + var(--joy-size) + 12px)',
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic(10);
            inputManager.triggerCameraCycle();
          }}
          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-[2px] bg-[#0b0e13]/72 active:bg-[#1f2732] border border-[#2d3643] text-[10px] font-semibold tracking-wider text-zinc-200 uppercase touch-none"
        >
          <Camera className="w-3.5 h-3.5" />
          <span>CAM</span>
        </button>

        {isArmedPlatform && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              triggerHaptic(12);
              inputManager.triggerFlirToggle();
            }}
            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-[2px] border text-[10px] font-semibold tracking-wider uppercase touch-none transition-colors ${
              flirEnabled
                ? 'bg-[#e5e7eb]/20 border-zinc-200 text-white'
                : 'bg-[#0b0e13]/72 active:bg-[#1f2732] border-[#2d3643] text-zinc-200'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>FLIR</span>
          </button>
        )}

        {isSihaMode && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              triggerHaptic(12);
              inputManager.triggerGimbalToggle();
            }}
            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-[2px] border text-[10px] font-semibold tracking-wider uppercase touch-none transition-colors ${
              isGimbal
                ? 'bg-emerald-500/25 border-emerald-400/80 text-emerald-200'
                : 'bg-[#0b0e13]/72 active:bg-emerald-500/20 border-[#2d3643] text-zinc-200'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>GMB</span>
          </button>
        )}
      </div>

      {/* RIGHT THUMB COMBAT CLUSTER (FLR / WEAPON + LOCK + FIRE) ABOVE RIGHT STICK */}
      <div
        className="pointer-events-auto fixed flex flex-col items-end gap-1.5"
        style={{
          right: 'max(12px, calc(env(safe-area-inset-right, 0px) + 10px))',
          bottom: 'calc(max(10px, env(safe-area-inset-bottom, 0px)) + var(--joy-size) + 12px)',
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {isArmedPlatform && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                triggerHaptic(12);
                inputManager.triggerFlare();
              }}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-[2px] bg-[#0b0e13]/72 active:bg-[#d97706]/35 border border-[#d97706]/50 text-[9px] font-semibold tracking-wider text-amber-200 uppercase touch-none"
            >
              <Flame className="w-3 h-3" />
              <span>FLR</span>
            </button>

            {hasMultipleWeapons && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  triggerHaptic(10);
                  inputManager.triggerWeaponCycle();
                }}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-[2px] bg-[#0b0e13]/72 active:bg-[#1f2732] border border-[#2d3643] text-[9px] font-semibold tracking-wider text-zinc-200 uppercase touch-none"
              >
                <Repeat className="w-3 h-3" />
                <span>SİLAH</span>
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          {isArmedPlatform && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                inputManager.triggerTargetLock();
              }}
              className={`inline-flex items-center gap-1 min-h-[38px] px-2.5 rounded-[3px] border text-[10px] font-bold tracking-[0.12em] uppercase touch-none transition-colors ${
                hasTargetLock
                  ? 'bg-[#d97706]/35 border-[#f59e0b] text-amber-100'
                  : lockState === 'ACQ'
                    ? 'bg-[#d97706]/20 border-[#d97706]/80 text-amber-200 animate-pulse'
                    : 'bg-[#0b0e13]/75 active:bg-[#1f2732] border-[#334155] text-zinc-200'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{lockLabel}</span>
            </button>
          )}

          <button
            type="button"
            onPointerDown={handleFirePointerDown}
            onPointerUp={handleFirePointerEnd}
            onPointerCancel={handleFirePointerEnd}
            onLostPointerCapture={handleFirePointerEnd}
            onClick={(e) => e.stopPropagation()}
            className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-[3px] border font-bold text-[10px] tracking-[0.14em] uppercase touch-none transition-colors ${
              isArmedPlatform
                ? fireActive
                  ? 'bg-[#dc2626]/70 border-red-300 text-white'
                  : 'bg-[#0b0e13]/78 border-[#d97706]/80 text-amber-200'
                : fireActive
                  ? 'bg-white/15 border-white/25 text-zinc-200 opacity-65'
                  : 'bg-[#0b0e13]/40 border-[#262e38] text-zinc-500 opacity-50'
            }`}
          >
            <Target className="w-3.5 h-3.5" />
            <span>ATEŞ</span>
          </button>
        </div>
      </div>

      {/* BOTTOM-LEFT VIRTUAL JOYSTICK: GAZ (persistent) + YAW */}
      <div
        className="pointer-events-auto fixed"
        style={{
          left: 'max(12px, calc(env(safe-area-inset-left, 0px) + 10px))',
          bottom: 'max(10px, calc(env(safe-area-inset-bottom, 0px) + 8px))',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          ref={leftStickRef}
          onPointerDown={handleLeftPointerDown}
          onPointerMove={handleLeftPointerMove}
          onPointerUp={handleLeftPointerEnd}
          onPointerCancel={handleLeftPointerEnd}
          onLostPointerCapture={handleLeftPointerEnd}
          style={{ width: 'var(--joy-size)', height: 'var(--joy-size)' }}
          className={`relative rounded-full border transition-colors touch-none ${
            leftActive ? 'border-[#d97706]/80 bg-[#0d1218]/65' : 'border-white/20 bg-[#0b0e13]/52'
          }`}
        >
          <div className="pointer-events-none absolute left-1/2 top-2.5 bottom-2.5 w-px -translate-x-1/2 bg-white/12" />
          <div className="pointer-events-none absolute top-1/2 left-2.5 right-2.5 h-px -translate-y-1/2 bg-white/12" />
          {showHoverNotch && (
            <div
              className="pointer-events-none absolute left-1/2 w-4 h-0.5 -translate-x-1/2 translate-y-1/2 bg-[#e5951a]/70"
              style={{ bottom: `${hoverPct}%` }}
            />
          )}
          <span className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[8px] tracking-widest text-zinc-300/65 tabular-nums">
            {Math.round(throttleDisplay * 100)}%
          </span>
          <div
            className={`pointer-events-none absolute left-1/2 top-1/2 rounded-full border transition-colors ${
              leftActive
                ? 'bg-[#d97706]/35 border-[#f59e0b]'
                : 'bg-white/15 border-white/35'
            }`}
            style={{
              width: 'var(--joy-knob)',
              height: 'var(--joy-knob)',
              transform: `translate(calc(-50% + ${leftKnob.x}px), calc(-50% + ${leftKnob.y}px))`,
            }}
          />
        </div>
      </div>

      {/* BOTTOM-RIGHT VIRTUAL JOYSTICK: PITCH + ROLL / GIMBAL */}
      <div
        className="pointer-events-auto fixed"
        style={{
          right: 'max(12px, calc(env(safe-area-inset-right, 0px) + 10px))',
          bottom: 'max(10px, calc(env(safe-area-inset-bottom, 0px) + 8px))',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          onPointerDown={handleRightPointerDown}
          onPointerMove={handleRightPointerMove}
          onPointerUp={handleRightPointerEnd}
          onPointerCancel={handleRightPointerEnd}
          onLostPointerCapture={handleRightPointerEnd}
          style={{ width: 'var(--joy-size)', height: 'var(--joy-size)' }}
          className={`relative rounded-full border transition-colors touch-none ${
            rightActive
              ? isGimbal
                ? 'border-emerald-400/80 bg-emerald-950/50'
                : 'border-[#d97706]/80 bg-[#0d1218]/65'
              : isGimbal
                ? 'border-emerald-400/40 bg-[#0b0e13]/52'
                : 'border-white/20 bg-[#0b0e13]/52'
          }`}
        >
          <div className="pointer-events-none absolute left-1/2 top-2.5 bottom-2.5 w-px -translate-x-1/2 bg-white/12" />
          <div className="pointer-events-none absolute top-1/2 left-2.5 right-2.5 h-px -translate-y-1/2 bg-white/12" />
          <span
            className={`pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[8px] tracking-widest ${
              isGimbal ? 'text-emerald-200/65' : 'text-zinc-300/65'
            }`}
          >
            {isGimbal ? 'GMB' : 'P·R'}
          </span>
          <div
            className={`pointer-events-none absolute left-1/2 top-1/2 rounded-full border transition-colors ${
              rightActive
                ? isGimbal
                  ? 'bg-emerald-400/30 border-emerald-300'
                  : 'bg-[#d97706]/35 border-[#f59e0b]'
                : 'bg-white/15 border-white/35'
            }`}
            style={{
              width: 'var(--joy-knob)',
              height: 'var(--joy-knob)',
              transform: `translate(calc(-50% + ${rightKnob.x}px), calc(-50% + ${rightKnob.y}px))`,
            }}
          />
        </div>
      </div>
    </div>
  );
}
