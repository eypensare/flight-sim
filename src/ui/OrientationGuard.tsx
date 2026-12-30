import React, { useEffect, useState } from 'react';
import { RotateCw, X } from 'lucide-react';

export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const hasTouchEvent = 'ontouchstart' in window;
  const hasTouchPoints =
    typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  const compactViewport = window.innerWidth < 900 && window.innerHeight < 500;
  return Boolean(coarse || hasTouchEvent || hasTouchPoints || compactViewport);
}

export function triggerHaptic(pattern: number | number[] = 15): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore vibration API errors on unsupported browsers
  }
}

export function useIsTouchDevice(): boolean {
  const [isTouch, setIsTouch] = useState<boolean>(() => detectTouchDevice());

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)')
        : null;

    const update = () => setIsTouch(detectTouchDevice());
    const onFirstTouch = () => setIsTouch(true);

    update();
    if (mq) {
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', update);
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(update);
      }
    }
    window.addEventListener('resize', update);
    window.addEventListener('touchstart', onFirstTouch, { passive: true });

    return () => {
      if (mq) {
        if (typeof mq.removeEventListener === 'function') {
          mq.removeEventListener('change', update);
        } else if (typeof mq.removeListener === 'function') {
          mq.removeListener(update);
        }
      }
      window.removeEventListener('resize', update);
      window.removeEventListener('touchstart', onFirstTouch);
    };
  }, []);

  return isTouch;
}

function detectPortrait(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerHeight > window.innerWidth;
}

export function OrientationGuard(): React.ReactElement | null {
  const isTouch = useIsTouchDevice();
  const [isPortrait, setIsPortrait] = useState<boolean>(() => detectPortrait());
  const [dismissed, setDismissed] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const updateOrientation = () => setIsPortrait(detectPortrait());

    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    const screenOrientation = window.screen?.orientation;
    screenOrientation?.addEventListener?.('change', updateOrientation);

    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
      screenOrientation?.removeEventListener?.('change', updateOrientation);
    };
  }, []);

  if (!isTouch || !isPortrait || dismissed) return null;

  return (
    <div
      className="fixed inset-x-0 z-50 flex justify-center pointer-events-none px-3 select-none"
      style={{
        top: 'max(10px, calc(env(safe-area-inset-top, 0px) + 8px))',
      }}
      role="status"
      aria-live="polite"
    >
      <div className="pointer-events-auto flex items-center gap-2.5 max-w-sm rounded-[3px] bg-[#0d1117]/94 border border-[#d97706]/60 px-3 py-2 shadow-xl">
        <RotateCw className="w-4 h-4 text-[#f59e0b] shrink-0" />
        <div className="min-w-0">
          <div className="text-[11px] font-medium tracking-wide text-zinc-100 leading-tight">
            Yatay mod önerilir · Rotate device
          </div>
          <div className="font-mono text-[10px] text-zinc-400 leading-tight mt-0.5">
            Tam HUD görünümü için ekranı çevirebilirsiniz.
          </div>
        </div>
        <button
          type="button"
          aria-label="Kapat"
          onClick={() => setDismissed(true)}
          className="ml-1 inline-flex items-center justify-center w-6 h-6 rounded-[2px] border border-[#2a3340] bg-[#161c24] hover:bg-[#1f2833] text-zinc-300 hover:text-white transition-colors shrink-0 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
