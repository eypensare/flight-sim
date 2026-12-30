import type { GameSettings, PlatformCategory } from './types';

export interface ControlInput {
  /** Normalized throttle 0..1 */
  throttle: number;
  /** Normalized yaw -1..1 (-1 = left, +1 = right) */
  yaw: number;
  /** Normalized pitch -1..1 (-1 = nose up, +1 = nose down / forward) */
  pitch: number;
  /** Normalized roll -1..1 (-1 = left, +1 = right) */
  roll: number;
  /** True while fire trigger (LMB in pointer lock or Space) is held */
  fireHeld?: boolean;
  /** Raw mouse movement delta X/Y for gimbal slewing */
  mouseDeltaX?: number;
  mouseDeltaY?: number;
  pointerLocked: boolean;
  gamepadConnected: boolean;
}

export interface InputCallbacks {
  onRestart?: () => void;
  onPause?: () => void;
  onToggleFlightMode?: () => void;
  onSaveSpawn?: () => void;
  onCycleLighting?: () => void;
  onToggleHeadlight?: () => void;
  onCycleCamera?: () => void;
  onAdjustCameraTilt?: (deltaDeg: number) => void;
  onToggleReplay?: () => void;
  onToggleReplayPause?: () => void;
  onToggleGimbal?: () => void;
  onCycleGimbalZoom?: () => void;
  onCycleOpticalZoom?: () => void;
  onToggleFlir?: () => void;
  onLockTarget?: () => void;
  onToggleLoiter?: () => void;
  onToggleLaser?: () => void;
  onDeployFlares?: () => void;
  onCycleWeapon?: () => void;
  onSelectWeaponSlot?: (index: number) => void;
  onDropBomb?: () => void;
  onToggleHud?: () => void;
  onWheelZoom?: (deltaY: number) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onUserGesture?: () => void;
}

const DEFAULT_HOVER_THROTTLE = 0.24;

function applyDeadzone(value: number, deadzone: number): number {
  const abs = Math.abs(value);
  if (abs <= deadzone) return 0;
  const scaled = (abs - deadzone) / (1 - deadzone);
  return Math.sign(value) * Math.min(1, scaled);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class InputManager {
  private canvas: HTMLCanvasElement | null = null;
  private settings: GameSettings;
  private callbacks: InputCallbacks = {};

  private keys = new Set<string>();
  private pointerLocked = false;
  private isPlaying = false;
  private isReplayActive = false;

  // Accumulated mouse deltas since last poll
  private pendingMouseX = 0;
  private pendingMouseY = 0;
  // Smoothed virtual stick from mouse movement
  private mouseRoll = 0;
  private mousePitch = 0;

  // Keyboard throttle state (hover-centered with snappy 6S W/S control, or throttle-hold for fixed-wing/jets)
  private hoverThrottle = DEFAULT_HOVER_THROTTLE;
  private keyThrottle = DEFAULT_HOVER_THROTTLE;
  private throttleHoldMode = false;
  private platformCategory: PlatformCategory = 'fpv';
  private holdInitialThrottle = 0.58;
  private gamepadThrottleActive = false;
  private mouseFireHeld = false;
  private freeLookHeld = false;
  private pendingFreeLookX = 0;
  private pendingFreeLookY = 0;
  private lastGimbalDx = 0;
  private lastGimbalDy = 0;

  // Touch control state (virtual dual sticks + fire button)
  private touchYaw = 0;
  private touchPitch = 0;
  private touchRoll = 0;
  private touchThrottleHeld = false;
  private touchRightActive = false;
  private touchFireHeld = false;

  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundMouseMove: (e: MouseEvent) => void;
  private boundPointerLockChange: () => void;
  private boundBlur: () => void;
  private boundMouseDown: (e: MouseEvent) => void;
  private boundMouseUp: (e: MouseEvent) => void;
  private boundWheel: (e: WheelEvent) => void;
  private boundContextMenu: (e: MouseEvent) => void;

  constructor(initialSettings: GameSettings) {
    this.settings = { ...initialSettings };

    this.boundKeyDown = this.handleKeyDown.bind(this);
    this.boundKeyUp = this.handleKeyUp.bind(this);
    this.boundMouseMove = this.handleMouseMove.bind(this);
    this.boundPointerLockChange = this.handlePointerLockChange.bind(this);
    this.boundBlur = this.handleBlur.bind(this);
    this.boundMouseDown = this.handleMouseDown.bind(this);
    this.boundMouseUp = this.handleMouseUp.bind(this);
    this.boundWheel = this.handleWheel.bind(this);
    this.boundContextMenu = this.handleContextMenu.bind(this);
  }

  public setCallbacks(callbacks: InputCallbacks): void {
    this.callbacks = callbacks;
  }

  public setPlaying(playing: boolean): void {
    this.isPlaying = playing;
    if (!playing) {
      this.isReplayActive = false;
      this.pendingMouseX = 0;
      this.pendingMouseY = 0;
      this.mouseRoll = 0;
      this.mousePitch = 0;
      this.freeLookHeld = false;
      this.pendingFreeLookX = 0;
      this.pendingFreeLookY = 0;
      this.clearTouchDeflection();
    }
  }

  public setReplayActive(active: boolean): void {
    this.isReplayActive = active;
    if (active) {
      this.pendingMouseX = 0;
      this.pendingMouseY = 0;
      this.mouseRoll = 0;
      this.mousePitch = 0;
      this.clearTouchDeflection();
    }
  }

  public updateSettings(settings: GameSettings): void {
    this.settings = { ...settings };
  }

  public setHoverThrottle(hover: number): void {
    this.hoverThrottle = clamp(hover, 0.1, 0.85);
  }

  public configureForPlatform(
    category: PlatformCategory,
    throttleHoldMode: boolean,
    initialThrottle: number,
    hoverThrottle: number
  ): void {
    this.platformCategory = category;
    this.throttleHoldMode = throttleHoldMode;
    this.hoverThrottle = clamp(hoverThrottle, 0.1, 0.85);
    this.holdInitialThrottle = clamp(initialThrottle, 0, 1);
    this.keys.clear();
    this.pendingMouseX = 0;
    this.pendingMouseY = 0;
    this.mouseRoll = 0;
    this.mousePitch = 0;
    this.mouseFireHeld = false;
    this.freeLookHeld = false;
    this.pendingFreeLookX = 0;
    this.pendingFreeLookY = 0;
    this.lastGimbalDx = 0;
    this.lastGimbalDy = 0;
    this.gamepadThrottleActive = false;
    this.clearTouchDeflection();
    this.touchThrottleHeld = false;
    this.keyThrottle = throttleHoldMode ? this.holdInitialThrottle : this.hoverThrottle;
  }

  public setThrottleHoldMode(hold: boolean, initialThrottle = 0.58): void {
    this.throttleHoldMode = hold;
    this.holdInitialThrottle = clamp(initialThrottle, 0, 1);
    if (hold) {
      this.keyThrottle = this.holdInitialThrottle;
    }
  }

  public reset(): void {
    this.keyThrottle = this.throttleHoldMode ? this.holdInitialThrottle : this.hoverThrottle;
    this.pendingMouseX = 0;
    this.pendingMouseY = 0;
    this.mouseRoll = 0;
    this.mousePitch = 0;
    this.mouseFireHeld = false;
    this.freeLookHeld = false;
    this.pendingFreeLookX = 0;
    this.pendingFreeLookY = 0;
    this.lastGimbalDx = 0;
    this.lastGimbalDy = 0;
    this.gamepadThrottleActive = false;
    this.clearTouchDeflection();
    this.touchThrottleHeld = false;
  }

  public attach(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas) return;
    this.detach();
    this.canvas = canvas;

    window.addEventListener('keydown', this.boundKeyDown, { passive: false });
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('mousemove', this.boundMouseMove);
    window.addEventListener('mouseup', this.boundMouseUp);
    window.addEventListener('blur', this.boundBlur);
    document.addEventListener('pointerlockchange', this.boundPointerLockChange);
    canvas.addEventListener('mousedown', this.boundMouseDown);
    canvas.addEventListener('wheel', this.boundWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.boundContextMenu);
  }

  public detach(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('mousemove', this.boundMouseMove);
    window.removeEventListener('mouseup', this.boundMouseUp);
    window.removeEventListener('blur', this.boundBlur);
    document.removeEventListener('pointerlockchange', this.boundPointerLockChange);
    if (this.canvas) {
      this.canvas.removeEventListener('mousedown', this.boundMouseDown);
      this.canvas.removeEventListener('wheel', this.boundWheel);
      this.canvas.removeEventListener('contextmenu', this.boundContextMenu);
    }
    this.exitPointerLock();
    this.canvas = null;
    this.freeLookHeld = false;
    this.pendingFreeLookX = 0;
    this.pendingFreeLookY = 0;
    this.clearTouchDeflection();
    this.touchThrottleHeld = false;
    this.keys.clear();
  }

  private clearTouchDeflection(): void {
    this.touchYaw = 0;
    this.touchPitch = 0;
    this.touchRoll = 0;
    this.touchRightActive = false;
    this.touchFireHeld = false;
  }

  public notifyUserGesture(): void {
    this.callbacks.onUserGesture?.();
  }

  public getTargetThrottle(): number {
    return this.keyThrottle;
  }

  public getHoverThrottleValue(): number {
    return this.hoverThrottle;
  }

  public isThrottleHoldActive(): boolean {
    return this.throttleHoldMode;
  }

  public setTouchLeftStick(throttle: number, yaw: number, active: boolean): void {
    this.keyThrottle = clamp(throttle, 0, 1);
    this.touchThrottleHeld = true;
    this.gamepadThrottleActive = false;
    const dz = clamp(this.settings.gamepadDeadzone ?? 0.08, 0.02, 0.25);
    this.touchYaw = active ? applyDeadzone(clamp(yaw, -1, 1), dz) : 0;
  }

  public releaseTouchLeftStick(): void {
    this.touchYaw = 0;
  }

  public setTouchRightStick(pitchUp: number, rollRight: number, active: boolean): void {
    this.touchRightActive = active;
    const dz = clamp(this.settings.gamepadDeadzone ?? 0.08, 0.02, 0.25);
    this.touchPitch = active ? applyDeadzone(clamp(pitchUp, -1, 1), dz) : 0;
    this.touchRoll = active ? applyDeadzone(clamp(rollRight, -1, 1), dz) : 0;
  }

  public releaseTouchRightStick(): void {
    this.touchRightActive = false;
    this.touchPitch = 0;
    this.touchRoll = 0;
  }

  public setTouchFire(held: boolean): void {
    if (held) {
      this.callbacks.onUserGesture?.();
      const wasHeld = this.touchFireHeld;
      this.touchFireHeld = true;
      if (
        !wasHeld &&
        this.isPlaying &&
        !this.isReplayActive &&
        (this.platformCategory === 'siha' || this.platformCategory === 'jet')
      ) {
        this.callbacks.onDropBomb?.();
      }
    } else {
      this.touchFireHeld = false;
    }
  }

  public triggerCameraCycle(): void {
    this.callbacks.onUserGesture?.();
    if (this.isPlaying) {
      this.callbacks.onCycleCamera?.();
    }
  }

  public triggerZoomCycle(): void {
    this.callbacks.onUserGesture?.();
    if (!this.isPlaying) return;
    if (this.callbacks.onCycleOpticalZoom) {
      this.callbacks.onCycleOpticalZoom();
    } else {
      this.callbacks.onCycleGimbalZoom?.();
    }
  }

  public triggerGimbalToggle(): void {
    this.callbacks.onUserGesture?.();
    if (this.isPlaying && !this.isReplayActive && this.platformCategory === 'siha') {
      this.callbacks.onToggleGimbal?.();
    }
  }

  public triggerWeaponCycle(): void {
    this.callbacks.onUserGesture?.();
    if (
      this.isPlaying &&
      !this.isReplayActive &&
      (this.platformCategory === 'siha' || this.platformCategory === 'jet')
    ) {
      this.callbacks.onCycleWeapon?.();
    }
  }

  public triggerFlare(): void {
    this.callbacks.onUserGesture?.();
    if (
      this.isPlaying &&
      !this.isReplayActive &&
      (this.platformCategory === 'siha' || this.platformCategory === 'jet')
    ) {
      this.callbacks.onDeployFlares?.();
    }
  }

  public triggerTargetLock(): void {
    this.callbacks.onUserGesture?.();
    if (
      this.isPlaying &&
      !this.isReplayActive &&
      (this.platformCategory === 'siha' || this.platformCategory === 'jet')
    ) {
      this.callbacks.onLockTarget?.();
    }
  }

  public triggerFlirToggle(): void {
    this.callbacks.onUserGesture?.();
    if (
      this.isPlaying &&
      !this.isReplayActive &&
      (this.platformCategory === 'siha' || this.platformCategory === 'jet')
    ) {
      this.callbacks.onToggleFlir?.();
    }
  }

  public triggerPause(): void {
    this.callbacks.onUserGesture?.();
    this.callbacks.onPause?.();
  }

  public requestPointerLock(): void {
    if (!this.canvas) return;
    this.callbacks.onUserGesture?.();
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches
    ) {
      return;
    }
    if (document.pointerLockElement !== this.canvas && typeof this.canvas.requestPointerLock === 'function') {
      try {
        const result = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            // Pointer lock can be rejected if triggered outside a direct gesture; ignore safely
          });
        }
      } catch {
        // Ignore browser pointer lock exceptions
      }
    }
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore
      }
    }
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  public isFreeLookActive(): boolean {
    return this.freeLookHeld;
  }

  public consumeFreeLookDelta(): { dx: number; dy: number } {
    const dx = this.pendingFreeLookX;
    const dy = this.pendingFreeLookY;
    this.pendingFreeLookX = 0;
    this.pendingFreeLookY = 0;
    return { dx, dy };
  }

  private handleContextMenu(e: MouseEvent): void {
    e.preventDefault();
  }

  private handleMouseDown(e: MouseEvent): void {
    this.callbacks.onUserGesture?.();
    if (!this.isPlaying && !this.isReplayActive) return;

    if (e.button === 2) {
      e.preventDefault();
      this.freeLookHeld = true;
      return;
    }

    if (this.isReplayActive) return;

    if (e.button === 0) {
      if (!this.pointerLocked) {
        this.requestPointerLock();
      } else if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
        this.mouseFireHeld = true;
        this.callbacks.onDropBomb?.();
      }
    }
  }

  private handleMouseUp(e: MouseEvent): void {
    if (e.button === 0) {
      this.mouseFireHeld = false;
    } else if (e.button === 2) {
      this.freeLookHeld = false;
    }
  }

  private handleWheel(e: WheelEvent): void {
    if (this.isPlaying || this.isReplayActive) {
      e.preventDefault();
      this.callbacks.onWheelZoom?.(e.deltaY);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.code === 'F1') {
      e.preventDefault();
      if (!e.repeat && (this.isPlaying || this.isReplayActive)) {
        this.callbacks.onToggleHud?.();
      }
      return;
    }

    const t = e.target;
    if (
      t instanceof HTMLInputElement ||
      t instanceof HTMLTextAreaElement ||
      t instanceof HTMLSelectElement ||
      (t instanceof HTMLElement && t.isContentEditable)
    ) {
      return;
    }

    this.callbacks.onUserGesture?.();

    // Prevent arrow keys / space / F1 from scrolling or opening browser help
    if (
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'Space' ||
      e.code === 'F1'
    ) {
      e.preventDefault();
    }

    if (!e.repeat) {
      if (e.code === 'KeyY' && (this.isPlaying || this.isReplayActive)) {
        e.preventDefault();
        this.callbacks.onToggleHud?.();
        return;
      }
      if (e.code === 'KeyR') {
        this.callbacks.onRestart?.();
        return;
      }
      if (e.code === 'Escape') {
        this.callbacks.onPause?.();
        return;
      }
      if (e.code === 'KeyM' && this.isPlaying) {
        if (this.platformCategory === 'fpv' || this.platformCategory === 'kamikaze') {
          this.callbacks.onToggleFlightMode?.();
        }
        return;
      }
      if (e.code === 'KeyT' && this.isPlaying) {
        if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
          this.callbacks.onToggleFlir?.();
        } else {
          this.callbacks.onSaveSpawn?.();
        }
        return;
      }
      if (e.code === 'KeyL' && this.isPlaying) {
        if (this.platformCategory === 'siha') {
          this.callbacks.onToggleLoiter?.();
        } else {
          this.callbacks.onCycleLighting?.();
        }
        return;
      }
      if ((e.code === 'KeyC' || e.code === 'KeyV') && (this.isPlaying || this.isReplayActive)) {
        this.callbacks.onCycleCamera?.();
        return;
      }
      if (e.code === 'KeyQ' && this.isPlaying) {
        if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
          this.callbacks.onCycleWeapon?.();
        }
        return;
      }
      if (e.code === 'Digit1' && this.isPlaying) {
        if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
          this.callbacks.onSelectWeaponSlot?.(0);
        }
        return;
      }
      if (e.code === 'Digit2' && this.isPlaying) {
        if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
          this.callbacks.onSelectWeaponSlot?.(1);
        }
        return;
      }
      if (e.code === 'Digit3' && this.isPlaying) {
        if (this.platformCategory === 'jet') {
          this.callbacks.onSelectWeaponSlot?.(2);
        }
        return;
      }
      if (e.code === 'Digit4' && this.isPlaying) {
        if (this.platformCategory === 'jet') {
          this.callbacks.onSelectWeaponSlot?.(3);
        }
        return;
      }
      if (e.code === 'KeyF' && this.isPlaying) {
        if (this.platformCategory === 'jet' || this.platformCategory === 'siha') {
          this.callbacks.onDeployFlares?.();
        } else if (this.platformCategory === 'fpv' || this.platformCategory === 'kamikaze') {
          this.callbacks.onToggleHeadlight?.();
        }
        return;
      }
      if (e.code === 'KeyZ' && this.isPlaying) {
        if (this.platformCategory === 'siha') {
          this.callbacks.onCycleGimbalZoom?.();
        } else if (this.platformCategory === 'fpv' || this.platformCategory === 'kamikaze') {
          this.callbacks.onAdjustCameraTilt?.(-5);
        }
        return;
      }
      if (e.code === 'KeyX' && this.isPlaying) {
        if (this.platformCategory === 'jet') {
          this.callbacks.onDeployFlares?.();
        } else if (this.platformCategory === 'siha') {
          this.callbacks.onToggleLaser?.();
        } else if (this.platformCategory === 'fpv' || this.platformCategory === 'kamikaze') {
          this.callbacks.onAdjustCameraTilt?.(5);
        }
        return;
      }
      if (e.code === 'KeyG' && this.isPlaying && !this.isReplayActive) {
        if (this.platformCategory === 'siha') {
          this.callbacks.onToggleGimbal?.();
        }
        return;
      }
      if ((e.code === 'KeyB' || e.code === 'KeyE') && this.isPlaying && !this.isReplayActive) {
        if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
          this.callbacks.onDropBomb?.();
        }
        return;
      }
      if (e.code === 'KeyP') {
        this.callbacks.onToggleReplay?.();
        return;
      }
      if (e.code === 'Space' && this.isReplayActive) {
        this.callbacks.onToggleReplayPause?.();
        return;
      }
      if (e.code === 'Space' && this.isPlaying) {
        if (this.platformCategory === 'siha' || this.platformCategory === 'jet') {
          this.callbacks.onDropBomb?.();
        }
        return;
      }
    }

    this.keys.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private handleMouseMove(e: MouseEvent): void {
    if (!this.isPlaying && !this.isReplayActive) return;
    const dx = clamp(e.movementX, -120, 120);
    const dy = clamp(e.movementY, -120, 120);
    if (this.freeLookHeld) {
      this.pendingFreeLookX += dx;
      this.pendingFreeLookY += dy;
      return;
    }
    if (!this.pointerLocked) return;
    this.pendingMouseX += dx;
    this.pendingMouseY += dy;
  }

  private handlePointerLockChange(): void {
    const locked = this.canvas !== null && document.pointerLockElement === this.canvas;
    const wasLocked = this.pointerLocked;
    this.pointerLocked = locked;

    if (!locked) {
      this.pendingMouseX = 0;
      this.pendingMouseY = 0;
      this.mouseRoll = 0;
      this.mousePitch = 0;
    }

    this.callbacks.onPointerLockChange?.(locked);

    if (wasLocked && !locked && this.isPlaying && !this.isReplayActive) {
      this.callbacks.onPause?.();
    }
  }

  private handleBlur(): void {
    this.keys.clear();
    this.pendingMouseX = 0;
    this.pendingMouseY = 0;
    this.mouseRoll = 0;
    this.mousePitch = 0;
    this.mouseFireHeld = false;
    this.freeLookHeld = false;
    this.pendingFreeLookX = 0;
    this.pendingFreeLookY = 0;
    this.clearTouchDeflection();
  }

  private pollGamepad(): {
    connected: boolean;
    throttle: number;
    yaw: number;
    pitch: number;
    roll: number;
    throttleMoved: boolean;
  } {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return { connected: false, throttle: 0, yaw: 0, pitch: 0, roll: 0, throttleMoved: false };
    }

    const pads = navigator.getGamepads();
    let activePad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (pad && pad.connected) {
        activePad = pad;
        break;
      }
    }

    if (!activePad) {
      this.gamepadThrottleActive = false;
      return { connected: false, throttle: 0, yaw: 0, pitch: 0, roll: 0, throttleMoved: false };
    }

    const deadzone = clamp(this.settings.gamepadDeadzone ?? 0.08, 0.01, 0.45);

    // Standard Gamepad Mode 2 mapping:
    // Left stick X (axis 0): Yaw (-1 left, +1 right)
    // Left stick Y (axis 1): Throttle (-1 up, +1 down)
    // Right stick X (axis 2): Roll (-1 left, +1 right)
    // Right stick Y (axis 3): Pitch (-1 up = forward, +1 down = back)
    const rawYaw = activePad.axes[0] ?? 0;
    const rawThrottleAxis = activePad.axes[1] ?? 0;
    const rawRoll = activePad.axes[2] ?? 0;
    const rawPitchAxis = activePad.axes[3] ?? 0;

    const yaw = applyDeadzone(rawYaw, deadzone);
    const roll = applyDeadzone(rawRoll, deadzone);
    const pitchInvert = this.settings.invertY ? -1 : 1;
    const pitch = applyDeadzone(-rawPitchAxis, deadzone) * pitchInvert;

    const throttleStick = applyDeadzone(-rawThrottleAxis, deadzone);
    if (Math.abs(throttleStick) > 0.01) {
      this.gamepadThrottleActive = true;
    }

    const throttle =
      throttleStick >= 0
        ? this.hoverThrottle + throttleStick * (1 - this.hoverThrottle)
        : this.hoverThrottle * (1 + throttleStick);

    return {
      connected: true,
      throttle: clamp(throttle, 0, 1),
      yaw,
      pitch,
      roll,
      throttleMoved: this.gamepadThrottleActive,
    };
  }

  public poll(dt: number): ControlInput {
    const safeDt = Math.max(0.001, Math.min(dt, 0.05));

    // 1. Keyboard inputs (Mode 2 + WASD)
    const wDown = this.keys.has('KeyW');
    const sDown = this.keys.has('KeyS');
    const aDown = this.keys.has('KeyA');
    const dDown = this.keys.has('KeyD');

    const upDown = this.keys.has('ArrowUp');
    const downDown = this.keys.has('ArrowDown');
    const leftDown = this.keys.has('ArrowLeft');
    const rightDown = this.keys.has('ArrowRight');

    if (wDown && !sDown) {
      const rate = this.throttleHoldMode ? 1.25 : 3.6;
      this.keyThrottle = clamp(this.keyThrottle + rate * safeDt, 0, 1);
      this.touchThrottleHeld = false;
      this.gamepadThrottleActive = false;
    } else if (sDown && !wDown) {
      const rate = this.throttleHoldMode ? 1.25 : 3.4;
      this.keyThrottle = clamp(this.keyThrottle - rate * safeDt, 0, 1);
      this.touchThrottleHeld = false;
      this.gamepadThrottleActive = false;
    } else if (!this.throttleHoldMode && !this.touchThrottleHeld) {
      const returnAlpha = 1 - Math.exp(-3.2 * safeDt);
      this.keyThrottle += (this.hoverThrottle - this.keyThrottle) * returnAlpha;
    }

    const keyYaw = (dDown ? 1 : 0) - (aDown ? 1 : 0);
    const keyPitch = (upDown ? 1 : 0) - (downDown ? 1 : 0);
    const keyRoll = (rightDown ? 1 : 0) - (leftDown ? 1 : 0);
    const touchPitchVal = this.touchPitch * (this.settings.invertY ? -1 : 1);

    // 2. Mouse input (Pointer Lock)
    const sens = clamp(this.settings.mouseSensitivity, 0.2, 2.5);
    this.lastGimbalDx = 0;
    this.lastGimbalDy = 0;
    if (this.pointerLocked && this.isPlaying) {
      const dx = this.pendingMouseX;
      const dy = this.pendingMouseY;
      this.lastGimbalDx = dx;
      this.lastGimbalDy = dy;
      this.pendingMouseX = 0;
      this.pendingMouseY = 0;

      const scale = 22 / sens;
      const instantRoll = clamp(dx / scale, -1, 1);
      const ySign = this.settings.invertY ? 1 : -1;
      const instantPitch = clamp((dy * ySign) / scale, -1, 1);

      const response = 1 - Math.exp(-24 * safeDt);
      const decay = Math.exp(-16 * safeDt);

      this.mouseRoll = Math.abs(dx) > 0.01 ? this.mouseRoll + (instantRoll - this.mouseRoll) * response : this.mouseRoll * decay;
      this.mousePitch = Math.abs(dy) > 0.01 ? this.mousePitch + (instantPitch - this.mousePitch) * response : this.mousePitch * decay;

      if (Math.abs(this.mouseRoll) < 0.002) this.mouseRoll = 0;
      if (Math.abs(this.mousePitch) < 0.002) this.mousePitch = 0;
    } else {
      this.pendingMouseX = 0;
      this.pendingMouseY = 0;
      this.mouseRoll = 0;
      this.mousePitch = 0;
      if (this.isPlaying && this.touchRightActive) {
        const gimbalSpeed = 450 * sens;
        this.lastGimbalDx = this.touchRoll * gimbalSpeed * safeDt;
        this.lastGimbalDy = -touchPitchVal * gimbalSpeed * safeDt;
      }
    }

    // 3. Gamepad input
    const gp = this.pollGamepad();

    const throttle = gp.connected && gp.throttleMoved ? gp.throttle : this.keyThrottle;
    const yaw = clamp(keyYaw + gp.yaw + this.touchYaw, -1, 1);
    const pitch = clamp(keyPitch + this.mousePitch + gp.pitch + touchPitchVal, -1, 1);
    const roll = clamp(keyRoll + this.mouseRoll + gp.roll + this.touchRoll, -1, 1);

    const fireHeld =
      this.isPlaying &&
      !this.isReplayActive &&
      (this.platformCategory === 'siha' || this.platformCategory === 'jet') &&
      ((this.pointerLocked && this.mouseFireHeld) ||
        this.touchFireHeld ||
        this.keys.has('Space'));

    return {
      throttle,
      yaw,
      pitch,
      roll,
      fireHeld,
      mouseDeltaX: this.lastGimbalDx,
      mouseDeltaY: this.lastGimbalDy,
      pointerLocked: this.pointerLocked,
      gamepadConnected: gp.connected,
    };
  }
}
