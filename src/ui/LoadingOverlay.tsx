import React from 'react';

export interface LoadingOverlayProps {
  visible: boolean;
  stage: string;
  progress: number; // 0..100
  title?: string;
  subtitle?: string;
}

export function LoadingOverlay(props: LoadingOverlayProps): React.ReactElement | null {
  const { visible, stage, progress, title = 'Flight Simulator', subtitle = 'with NyxLabs' } = props;
  if (!visible) return null;
  const clamped = Math.max(0, Math.min(100, Number.isFinite(progress) ? progress : 0));
  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0a0d12]/94 font-sans text-zinc-100"
      role="status"
      aria-live="polite"
    >
      <div className="w-[min(86vw,360px)] text-center">
        <div className="text-2xl font-semibold tracking-tight">{title}</div>
        <div className="mt-1 text-sm text-zinc-400">{subtitle}</div>
        <div className="mt-8 h-[3px] w-full overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-white transition-[width] duration-300 ease-out"
            style={{ width: `${clamped}%` }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between text-xs text-zinc-400">
          <span>{stage}</span>
          <span className="tabular-nums">{`${Math.round(clamped)}%`}</span>
        </div>
      </div>
    </div>
  );
}

export default LoadingOverlay;
