import React, { useEffect, useState } from 'react';
import { RotateCw, Smartphone } from 'lucide-react';

export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const hasTouchEvent = 'ontouchstart' in window;
  const hasTouchPoints =
    typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return Boolean(coarse || hasTouchEvent || hasTouchPoints);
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

  if (!isTouch || !isPortrait) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center p-6 bg-[#05070d]/95 backdrop-blur-xl text-center select-none pointer-events-auto"
      role="alert"
      aria-live="assertive"
    >
      <div className="flex flex-col items-center gap-5 max-w-xs rounded-2xl bg-zinc-950/80 border border-white/15 px-7 py-8 shadow-2xl">
        <div className="relative flex items-center justify-center w-20 h-20 rounded-2xl bg-white/[0.04] border border-white/10">
          <Smartphone className="w-10 h-10 text-zinc-200 rotate-90 transition-transform duration-700" />
          <RotateCw className="absolute -top-2 -right-2 w-6 h-6 text-sky-400 animate-spin" style={{ animationDuration: '4s' }} />
        </div>
        <div className="space-y-2">
          <h2 className="text-lg font-semibold tracking-wide text-white">
            Lütfen ekranı yatay çevirin
          </h2>
          <p className="text-xs leading-relaxed text-zinc-400">
            Uçuş kontrolleri ve HUD arayüzü yatay (landscape) ekran düzeni için optimize edilmiştir.
          </p>
        </div>
      </div>
    </div>
  );
}
