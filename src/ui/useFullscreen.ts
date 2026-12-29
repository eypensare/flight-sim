import { useCallback, useEffect, useState } from 'react';

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenEnabled?: boolean;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const displayStandalone =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches);
  const iosStandalone =
    typeof navigator !== 'undefined' &&
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return Boolean(displayStandalone || iosStandalone);
}

export function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as FullscreenDocument;
  const el = document.documentElement as FullscreenElement;
  const hasRequest =
    typeof el?.requestFullscreen === 'function' ||
    typeof el?.webkitRequestFullscreen === 'function';
  if (!hasRequest) return false;
  if (typeof doc.fullscreenEnabled === 'boolean' && !doc.fullscreenEnabled) {
    if (typeof doc.webkitFullscreenEnabled !== 'boolean' || !doc.webkitFullscreenEnabled) {
      return false;
    }
  }
  return true;
}

export function getFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export async function enterFullscreen(): Promise<void> {
  if (typeof document === 'undefined') return;
  const el = document.documentElement as FullscreenElement;
  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
    }
  } catch {
    // Ignore browser rejection (e.g. missing user gesture or policy restriction)
  }
}

export async function exitFullscreen(): Promise<void> {
  if (typeof document === 'undefined') return;
  const doc = document as FullscreenDocument;
  try {
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
    } else if (typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
    }
  } catch {
    // Ignore browser rejection
  }
}

export async function toggleFullscreen(): Promise<void> {
  if (getFullscreenElement()) {
    await exitFullscreen();
  } else {
    await enterFullscreen();
  }
}

export interface UseFullscreenResult {
  supported: boolean;
  standalone: boolean;
  isFullscreen: boolean;
  canShowButton: boolean;
  toggle: () => void;
}

export function useFullscreen(): UseFullscreenResult {
  const [supported] = useState<boolean>(() => isFullscreenSupported());
  const [standalone, setStandalone] = useState<boolean>(() => isStandalonePwa());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(getFullscreenElement()));

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const handleChange = () => {
      setIsFullscreen(Boolean(getFullscreenElement()));
      setStandalone(isStandalonePwa());
    };

    handleChange();
    document.addEventListener('fullscreenchange', handleChange);
    document.addEventListener('webkitfullscreenchange', handleChange);

    const mqStandalone =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    if (mqStandalone) {
      if (typeof mqStandalone.addEventListener === 'function') {
        mqStandalone.addEventListener('change', handleChange);
      } else if (typeof mqStandalone.addListener === 'function') {
        mqStandalone.addListener(handleChange);
      }
    }

    return () => {
      document.removeEventListener('fullscreenchange', handleChange);
      document.removeEventListener('webkitfullscreenchange', handleChange);
      if (mqStandalone) {
        if (typeof mqStandalone.removeEventListener === 'function') {
          mqStandalone.removeEventListener('change', handleChange);
        } else if (typeof mqStandalone.removeListener === 'function') {
          mqStandalone.removeListener(handleChange);
        }
      }
    };
  }, []);

  const toggle = useCallback(() => {
    void toggleFullscreen();
  }, []);

  return {
    supported,
    standalone,
    isFullscreen,
    canShowButton: supported && !standalone,
    toggle,
  };
}
