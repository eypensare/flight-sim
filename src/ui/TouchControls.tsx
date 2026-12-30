import React, { useEffect, useRef, useState } from 'react';
import { Camera, Crosshair, Flame, Maximize, Minimize, Pause, Repeat, Target, ZoomIn } from 'lucide-react';
import type { InputManager } from '../engine/InputManager';
import type { GamePhase, TelemetryData } from '../engine/types';
import { useIsTouchDevice } from './OrientationGuard';
import { useFullscreen } from './useFullscreen';

interface TouchControlsProps {
  inputManager: InputManager | null;
  telemetry: TelemetryData;
  phase: GamePhase;
}

const MAX_RADIUS = 30;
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

export function TouchControls({
  inputManager,
  telemetry,
  phase,
}: TouchControlsProps): React.ReactElement | null {
  const isTouchDevice = useIsTouchDevice();
  const fullscreen = useFullscreen();

  const leftPointerIdRef = useRef<number | null>(null);
  const leftStartRef = useRef<{ x: number; y: number; baseThrottle: number }>({
    x: 0,
    y: 0,
    baseThrottle: 0.24,
  });

  const rightPointerIdRef = useRef<number | null>(null);
  const rightStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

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
        setThrottleDisplay(curThr);
        setLeftKnob(clampStickOffset(0, (0.5 - curThr) * 2 * MAX_RADIUS, MAX_RADIUS));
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
    setThrottleDisplay(curThr);
    setLeftKnob(clampStickOffset(0, (0.5 - curThr) * 2 * MAX_RADIUS, MAX_RADIUS));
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
  const hoverOffsetY = clamp((0.5 - hoverThrottle) * 2 * MAX_RADIUS, -MAX_RADIUS, MAX_RADIUS);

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
    const baseThrottle = inputManager.getTargetThrottle();
    leftStartRef.current = { x: e.clientX, y: e.clientY, baseThrottle };
    inputManager.notifyUserGesture();
    setLeftActive(true);
    setThrottleDisplay(baseThrottle);
    setLeftKnob(clampStickOffset(0, (0.5 - baseThrottle) * 2 * MAX_RADIUS, MAX_RADIUS));
    inputManager.setTouchLeftStick(baseThrottle, 0, true);
  };

  const handleLeftPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== leftPointerIdRef.current) return;
    e.stopPropagation();
    const dx = e.clientX - leftStartRef.current.x;
    const dy = e.clientY - leftStartRef.current.y;
    const yaw = clamp(dx / MAX_RADIUS, -1, 1);
    const nextThrottle = clamp(
      leftStartRef.current.baseThrottle - dy / (MAX_RADIUS * THROTTLE_DRAG_SCALE),
      0,
      1
    );
    const knobPos = clampStickOffset(
      yaw * MAX_RADIUS,
      (0.5 - nextThrottle) * 2 * MAX_RADIUS,
      MAX_RADIUS
    );
    setThrottleDisplay(nextThrottle);
    setLeftKnob(knobPos);
    inputManager.setTouchLeftStick(nextThrottle, yaw, true);
  };

  const handleLeftPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== leftPointerIdRef.current) return;
    e.stopPropagation();
    leftPointerIdRef.current = null;
    setLeftActive(false);
    const heldThrottle = inputManager.getTargetThrottle();
    setThrottleDisplay(heldThrottle);
    setLeftKnob(clampStickOffset(0, (0.5 - heldThrottle) * 2 * MAX_RADIUS, MAX_RADIUS));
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
    rightStartRef.current = { x: e.clientX, y: e.clientY };
    inputManager.notifyUserGesture();
    setRightActive(true);
    setRightKnob({ x: 0, y: 0 });
    inputManager.setTouchRightStick(0, 0, true);
  };

  const handleRightPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== rightPointerIdRef.current) return;
    e.stopPropagation();
    const dx = e.clientX - rightStartRef.current.x;
    const dy = e.clientY - rightStartRef.current.y;
    const clamped = clampStickOffset(dx, dy, MAX_RADIUS);
    const roll = clamp(clamped.x / MAX_RADIUS, -1, 1);
    const pitchUp = clamp(-clamped.y / MAX_RADIUS, -1, 1);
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
      ? 'max(12px, calc(env(safe-area-inset-right, 0px) + 8px))'
      : 'calc(max(12px, env(safe-area-inset-right, 0px)) + 78px)';

  return (
    <div
      className="pointer-events-none fixed inset-0 z-30 select-none font-mono"
      style={{ textShadow: 'none' }}
    >
      {/* TOP-RIGHT COMPACT SINGLE-ROW ACTION BAR */}
      <div
        className="pointer-events-auto fixed flex flex-nowrap items-center gap-1"
        style={{
          top: 'max(10px, calc(env(safe-area-inset-top, 0px) + 8px))',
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
            inputManager.triggerCameraCycle();
          }}
          className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-zinc-950/40 active:bg-white/20 border border-white/15 text-[9px] font-semibold tracking-wider text-zinc-200/90 uppercase touch-none"
        >
          <Camera className="w-3 h-3" />
          <span>CAM</span>
        </button>

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            inputManager.triggerZoomCycle();
          }}
          className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-zinc-950/40 active:bg-white/20 border border-white/15 text-[9px] font-semibold tracking-wider text-zinc-200/90 uppercase touch-none"
        >
          <ZoomIn className="w-3 h-3" />
          <span>ZM</span>
        </button>

        {isSihaMode && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              inputManager.triggerGimbalToggle();
            }}
            className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[9px] font-semibold tracking-wider uppercase touch-none transition-colors ${
              isGimbal
                ? 'bg-emerald-500/35 border-emerald-300/75 text-emerald-100'
                : 'bg-zinc-950/40 active:bg-emerald-500/25 border-white/15 text-zinc-200/90'
            }`}
          >
            <Crosshair className="w-3 h-3" />
            <span>GMB</span>
          </button>
        )}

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
            className={`inline-flex items-center justify-center w-7 h-7 rounded-md border touch-none transition-colors ${
              fullscreen.isFullscreen
                ? 'bg-sky-500/30 border-sky-300/70 text-sky-100'
                : 'bg-zinc-950/40 active:bg-white/20 border-white/15 text-zinc-200/90'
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
            inputManager.triggerPause();
          }}
          className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-zinc-950/40 active:bg-white/20 border border-white/15 text-zinc-200/90 touch-none"
        >
          <Pause className="w-3 h-3" />
        </button>
      </div>

      {/* BOTTOM-RIGHT EDGE WEAPON / FIRE ROW (above right stick, keeps center clear) */}
      <div
        className="pointer-events-auto fixed flex items-center gap-1.5"
        style={{
          bottom: 'calc(max(12px, env(safe-area-inset-bottom, 0px)) + 98px)',
          right: 'max(14px, calc(env(safe-area-inset-right, 0px) + 10px))',
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {isArmedPlatform && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              inputManager.triggerFlare();
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950/45 active:bg-amber-500/45 border border-amber-300/45 text-[9px] font-semibold tracking-wider text-amber-200/95 uppercase touch-none"
          >
            <Flame className="w-3 h-3" />
            <span>FLR</span>
          </button>
        )}

        {isArmedPlatform && hasMultipleWeapons && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              inputManager.triggerWeaponCycle();
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950/40 active:bg-white/20 border border-white/20 text-[9px] font-semibold tracking-wider text-zinc-200/90 uppercase touch-none"
          >
            <Repeat className="w-3 h-3" />
            <span>SİLAH</span>
          </button>
        )}

        <button
          type="button"
          onPointerDown={handleFirePointerDown}
          onPointerUp={handleFirePointerEnd}
          onPointerCancel={handleFirePointerEnd}
          onLostPointerCapture={handleFirePointerEnd}
          onClick={(e) => e.stopPropagation()}
          className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border font-bold text-[10px] tracking-[0.14em] uppercase touch-none transition-all ${
            isArmedPlatform
              ? fireActive
                ? 'bg-amber-500/65 border-red-200 text-white scale-95 shadow-[0_0_16px_rgba(245,158,11,0.55)]'
                : 'bg-zinc-950/45 border-amber-400/55 text-amber-200/90'
              : fireActive
                ? 'bg-white/15 border-white/25 text-zinc-200 scale-95 opacity-60'
                : 'bg-zinc-950/25 border-white/10 text-zinc-500 opacity-45'
          }`}
        >
          <Target className="w-3.5 h-3.5" />
          <span>ATEŞ</span>
        </button>
      </div>

      {/* BOTTOM-LEFT MINIMAL VIRTUAL JOYSTICK: GAZ (persistent) + YAW */}
      <div
        className="pointer-events-auto fixed"
        style={{
          left: 'max(14px, calc(env(safe-area-inset-left, 0px) + 10px))',
          bottom: 'max(12px, calc(env(safe-area-inset-bottom, 0px) + 8px))',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          onPointerDown={handleLeftPointerDown}
          onPointerMove={handleLeftPointerMove}
          onPointerUp={handleLeftPointerEnd}
          onPointerCancel={handleLeftPointerEnd}
          onLostPointerCapture={handleLeftPointerEnd}
          className={`relative w-[84px] h-[84px] sm:w-[92px] sm:h-[92px] rounded-full border transition-colors touch-none ${
            leftActive ? 'border-sky-300/50 bg-zinc-900/35' : 'border-white/15 bg-zinc-950/25'
          }`}
        >
          {/* Vertical throttle track */}
          <div className="pointer-events-none absolute left-1/2 top-2.5 bottom-2.5 w-px -translate-x-1/2 bg-white/10" />
          {/* Horizontal yaw center line */}
          <div className="pointer-events-none absolute top-1/2 left-2.5 right-2.5 h-px -translate-y-1/2 bg-white/10" />
          {/* Hover throttle reference notch (FPV / Kamikaze) */}
          {showHoverNotch && (
            <div
              className="pointer-events-none absolute left-1/2 w-4 h-0.5 -translate-x-1/2 -translate-y-1/2 bg-sky-300/50 rounded-full"
              style={{ top: `calc(50% + ${hoverOffsetY}px)` }}
            />
          )}
          {/* Subtle inner throttle readout */}
          <span className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[8px] tracking-widest text-white/35 tabular-nums">
            {Math.round(throttleDisplay * 100)}%
          </span>
          {/* Knob */}
          <div
            className={`pointer-events-none absolute left-1/2 top-1/2 w-8 h-8 rounded-full border transition-colors ${
              leftActive
                ? 'bg-white/28 border-sky-200/75'
                : 'bg-white/15 border-white/35'
            }`}
            style={{
              transform: `translate(calc(-50% + ${leftKnob.x}px), calc(-50% + ${leftKnob.y}px))`,
            }}
          />
        </div>
      </div>

      {/* BOTTOM-RIGHT MINIMAL VIRTUAL JOYSTICK: PITCH + ROLL / GIMBAL */}
      <div
        className="pointer-events-auto fixed"
        style={{
          right: 'max(14px, calc(env(safe-area-inset-right, 0px) + 10px))',
          bottom: 'max(12px, calc(env(safe-area-inset-bottom, 0px) + 8px))',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          onPointerDown={handleRightPointerDown}
          onPointerMove={handleRightPointerMove}
          onPointerUp={handleRightPointerEnd}
          onPointerCancel={handleRightPointerEnd}
          onLostPointerCapture={handleRightPointerEnd}
          className={`relative w-[84px] h-[84px] sm:w-[92px] sm:h-[92px] rounded-full border transition-colors touch-none ${
            rightActive
              ? isGimbal
                ? 'border-emerald-300/60 bg-emerald-950/35'
                : 'border-sky-300/50 bg-zinc-900/35'
              : isGimbal
                ? 'border-emerald-300/30 bg-zinc-950/25'
                : 'border-white/15 bg-zinc-950/25'
          }`}
        >
          <div className="pointer-events-none absolute left-1/2 top-2.5 bottom-2.5 w-px -translate-x-1/2 bg-white/10" />
          <div className="pointer-events-none absolute top-1/2 left-2.5 right-2.5 h-px -translate-y-1/2 bg-white/10" />
          <span
            className={`pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[8px] tracking-widest ${
              isGimbal ? 'text-emerald-200/45' : 'text-white/35'
            }`}
          >
            {isGimbal ? 'GMB' : 'P·R'}
          </span>
          <div
            className={`pointer-events-none absolute left-1/2 top-1/2 w-8 h-8 rounded-full border transition-colors ${
              rightActive
                ? isGimbal
                  ? 'bg-emerald-300/30 border-emerald-200/80'
                  : 'bg-white/28 border-sky-200/75'
                : 'bg-white/15 border-white/35'
            }`}
            style={{
              transform: `translate(calc(-50% + ${rightKnob.x}px), calc(-50% + ${rightKnob.y}px))`,
            }}
          />
        </div>
      </div>
    </div>
  );
}
