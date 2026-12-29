import React from 'react';
import { Kbd } from '../primitives';

export interface ShortcutDockItem {
  label: string;
  keys: string[];
}

export interface ShortcutDockGroup {
  title: string;
  accentClass: string;
  items: ShortcutDockItem[];
}

interface ShortcutDockProps {
  open: boolean;
  onToggle: () => void;
  groups: ShortcutDockGroup[];
}

export function ShortcutDock({
  open,
  onToggle,
  groups,
}: ShortcutDockProps): React.ReactElement {
  return (
    <div
      className="fixed bottom-3 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center pointer-events-none select-none font-sans"
      style={{ textShadow: 'none' }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Upward-expanding tactical glassmorphism drawer */}
      <div
        aria-hidden={!open}
        className={`mb-2 w-[min(94vw,860px)] rounded-xl bg-zinc-950/86 backdrop-blur-2xl border border-white/15 shadow-[0_18px_50px_rgba(0,0,0,0.85)] p-3.5 sm:p-4 origin-bottom transition-all duration-250 ease-out ${
          open
            ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto'
            : 'opacity-0 translate-y-3 scale-95 pointer-events-none'
        }`}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
          {groups.map((group) => (
            <div key={group.title} className="min-w-0 space-y-2">
              <div
                className={`font-mono text-[10px] font-bold tracking-[0.2em] uppercase border-b border-white/10 pb-1.5 ${group.accentClass}`}
              >
                {group.title}
              </div>
              <div className="space-y-1.5">
                {group.items.map((item) => (
                  <div
                    key={group.title + item.label}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="text-zinc-300 truncate">{item.label}</span>
                    <span className="inline-flex items-center gap-1 shrink-0">
                      {item.keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Minimal bottom-center handle pill */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        aria-expanded={open}
        aria-label="Kısayollar (H)"
        className="pointer-events-auto inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-zinc-950/68 hover:bg-zinc-900/88 backdrop-blur-xl border border-white/15 hover:border-white/30 shadow-[0_4px_18px_rgba(0,0,0,0.65)] font-mono text-[10px] font-semibold tracking-[0.18em] uppercase text-zinc-300 hover:text-white transition-all duration-200 cursor-pointer"
      >
        <span className="text-[11px] leading-none text-zinc-400">
          {open ? '▾' : '▴'}
        </span>
        <span>KISAYOLLAR</span>
        <span className="text-zinc-600">·</span>
        <Kbd>H</Kbd>
      </button>
    </div>
  );
}
