import React from 'react';
import type { RendererBackendKind } from '../engine/types';

export interface LoadingOverlayProps {
  visible: boolean;
  stage?: string;
  progress: number; // 0..100
  title?: string;
  subtitle?: string;
  rendererBackend?: RendererBackendKind | null;
}

const DEFAULT_STAGE = 'Grafik motoru başlatılıyor…';

export function LoadingOverlay(props: LoadingOverlayProps): React.ReactElement | null {
  const {
    visible,
    stage,
    progress,
    title = 'Flight Simulator',
    subtitle = 'with NyxLabs',
    rendererBackend = null,
  } = props;
  if (!visible) return null;

  const displayStage = stage && stage.trim().length > 0 ? stage : DEFAULT_STAGE;
  const clamped = Math.max(0, Math.min(100, Number.isFinite(progress) ? progress : 0));
  const isGpuInit = displayStage.toLowerCase().includes('grafik motoru');

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0a0d12]/94 font-sans text-zinc-100"
      role="status"
      aria-live="polite"
    >
      <div className="w-[min(86vw,380px)] text-center">
        <div className="text-2xl font-semibold tracking-tight">{title}</div>
        <div className="mt-1 flex items-center justify-center gap-2 text-sm text-zinc-400">
          <span>{subtitle}</span>
          {rendererBackend && (
            <span
              className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider ${
                rendererBackend === 'webgpu'
                  ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-400/35 bg-amber-500/10 text-amber-300'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  rendererBackend === 'webgpu' ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              {rendererBackend === 'webgpu' ? 'WebGPU' : 'WebGL 2'}
            </span>
          )}
        </div>
        <div className="mt-8 h-[3px] w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ease-out ${
              isGpuInit ? 'bg-[#e5951a] animate-pulse' : 'bg-white'
            }`}
            style={{ width: `${Math.max(clamped, isGpuInit ? 8 : clamped)}%` }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3 text-xs text-zinc-400">
          <span className="truncate text-left">{displayStage}</span>
          <span className="shrink-0 font-mono tabular-nums">{`${Math.round(clamped)}%`}</span>
        </div>
      </div>
    </div>
  );
}

export default LoadingOverlay;
