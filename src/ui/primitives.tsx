import React from 'react';
import type {
  DifficultyMode,
  DroneProfile,
  FlightMode,
  LightingPreset,
} from '../engine/types';

/* ------------------------------------------------------------------ */
/* Shared constants                                                    */
/* ------------------------------------------------------------------ */

export const LIGHTING_OPTIONS: Array<{ id: LightingPreset; label: string }> = [
  { id: 'daylight', label: 'Gündüz' },
  { id: 'sunset', label: 'Gün Batımı' },
  { id: 'overcast', label: 'Kapalı' },
  { id: 'night', label: 'Gece' },
];

export const DIFFICULTY_OPTIONS: Array<{
  id: DifficultyMode;
  label: string;
  shortLabel: string;
}> = [
  { id: 'realistic', label: 'Gerçekçi (Hasarlı)', shortLabel: 'Gerçekçi' },
  { id: 'easy', label: 'Kolay (Hasarsız)', shortLabel: 'Kolay' },
];

export const DRONE_PROFILE_OPTIONS: Array<{
  id: DroneProfile;
  title: string;
  trait: string;
  spec: string;
}> = [
  {
    id: 'cinewhoop',
    title: 'Cinewhoop',
    trait: 'İç Mekân / Yumuşak',
    spec: '3" Ducted',
  },
  {
    id: 'freestyle',
    title: 'Freestyle',
    trait: 'Dengeli / Çok Yönlü',
    spec: '6S 5"',
  },
  {
    id: 'racing',
    title: 'Racing',
    trait: 'Yüksek Hız / Keskin',
    spec: '5" Race',
  },
];

export const FLIGHT_MODE_OPTIONS: Array<{
  id: FlightMode;
  title: string;
  note: string;
}> = [
  { id: 'ACRO', title: 'ACRO', note: 'Serbest Açı' },
  { id: 'ANGLE', title: 'ANGLE', note: 'Otomatik Denge' },
];

export const KEY_REFERENCE: Array<{ keys: string; label: string }> = [
  { keys: 'W / S', label: 'Gaz / Afterburner' },
  { keys: 'A / D', label: 'Yaw' },
  { keys: 'Mouse / Oklar', label: 'Pitch / Roll' },
  { keys: 'C / V', label: 'Kamera Değiştir' },
  { keys: 'Sağ Tık + Fare', label: 'Serbest Bakış (Free Look)' },
  { keys: 'Scroll', label: 'Optik Zoom' },
  { keys: 'F1 / Y', label: 'HUD Gizle (Sinematik Mod)' },
  { keys: 'G', label: 'SİHA Alt Gimbal Kamera' },
  { keys: 'X', label: 'SİHA Lazer İşaretleme / Tilt +' },
  { keys: 'Sol Tık / Space / B', label: 'Ateş Et / Mühimmat Bırak' },
  { keys: 'Z / X', label: 'Kamera eğimi (Tilt) / Gimbal Zoom' },
  { keys: 'P', label: 'Anlık tekrar (Instant Replay)' },
  { keys: 'Space', label: 'Tekrarı oynat / duraklat' },
  { keys: 'M', label: 'Uçuş modu (ACRO / ANGLE)' },
  { keys: 'L', label: 'Işık modu / SİHA Loiter' },
  { keys: 'F', label: 'Far' },
  { keys: 'T', label: 'Spawn kaydet / FLIR' },
  { keys: 'R', label: 'Yeniden başlat' },
  { keys: 'H', label: 'Kısayol dock\'u aç / kapat' },
  { keys: 'Esc', label: 'Duraklat / Devam' },
];

export const GAMEPAD_REFERENCE: Array<{ keys: string; label: string }> = [
  { keys: 'Sol Çubuk ↕', label: 'Gaz' },
  { keys: 'Sol Çubuk ↔', label: 'Yaw' },
  { keys: 'Sağ Çubuk ↕', label: 'Pitch' },
  { keys: 'Sağ Çubuk ↔', label: 'Roll' },
];

/* ------------------------------------------------------------------ */
/* Small building blocks                                               */
/* ------------------------------------------------------------------ */

export const GLASS_PANEL =
  'bg-zinc-950/75 backdrop-blur-xl border border-white/10 shadow-2xl';

export function Kbd({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <kbd className="inline-flex items-center px-1.5 py-0.5 rounded border border-white/15 bg-white/[0.06] font-mono text-[10px] leading-none text-zinc-200">
      {children}
    </kbd>
  );
}

export function SectionLabel({
  children,
  right,
}: {
  children: React.ReactNode;
  right?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-400">
        {children}
      </span>
      {right}
    </div>
  );
}

interface SegmentedProps<T extends string> {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  size?: 'sm' | 'md';
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
}: SegmentedProps<T>): React.ReactElement {
  return (
    <div
      className="grid gap-1 p-1 rounded-xl bg-white/[0.04] border border-white/10"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`${
              size === 'sm' ? 'py-1.5 text-[11px]' : 'py-2 text-xs'
            } px-2.5 rounded-lg font-medium transition-all duration-200 cursor-pointer truncate ${
              active
                ? 'bg-white text-zinc-950 shadow-sm'
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.07]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface SliderRowProps {
  label: string;
  valueDisplay: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}

export function SliderRow({
  label,
  valueDisplay,
  min,
  max,
  step,
  value,
  onChange,
}: SliderRowProps): React.ReactElement {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-400">{label}</span>
        <span className="font-mono text-zinc-100 tabular-nums">
          {valueDisplay}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-white h-1 bg-white/15 rounded-full cursor-pointer"
      />
    </div>
  );
}

export function ToggleRow({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs text-zinc-400">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onToggle}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-all duration-200 cursor-pointer ${
          checked ? 'bg-white border-white' : 'bg-white/5 border-white/15'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full transition-transform duration-200 ${
            checked ? 'translate-x-4 bg-zinc-950' : 'translate-x-0.5 bg-zinc-400'
          }`}
        />
      </button>
    </div>
  );
}

interface DroneProfilePickerProps {
  value: DroneProfile;
  onChange: (id: DroneProfile) => void;
  /** 'row' = compact horizontal rows, 'card' = 3-column cards */
  layout?: 'row' | 'card';
}

export function DroneProfilePicker({
  value,
  onChange,
  layout = 'card',
}: DroneProfilePickerProps): React.ReactElement {
  return (
    <div
      className={
        layout === 'card' ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-1 gap-1.5'
      }
    >
      {DRONE_PROFILE_OPTIONS.map((p) => {
        const active = p.id === value;
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => onChange(p.id)}
            className={`text-left rounded-xl border transition-all duration-200 cursor-pointer ${
              layout === 'card' ? 'p-2.5' : 'px-3 py-2'
            } ${
              active
                ? 'bg-white border-white text-zinc-950 shadow-sm'
                : 'bg-white/[0.03] border-white/10 text-zinc-200 hover:bg-white/[0.08] hover:border-white/25'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">{p.title}</span>
              <span
                className={`font-mono text-[10px] ${
                  active ? 'text-zinc-600' : 'text-zinc-500'
                }`}
              >
                {p.spec}
              </span>
            </div>
            <div
              className={`mt-0.5 text-[11px] ${
                active ? 'text-zinc-700' : 'text-zinc-400'
              }`}
            >
              {p.trait}
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function FlightModeSwitch({
  value,
  onChange,
}: {
  value: FlightMode;
  onChange: (mode: FlightMode) => void;
}): React.ReactElement {
  return (
    <div className="grid grid-cols-2 gap-2">
      {FLIGHT_MODE_OPTIONS.map((m) => {
        const active = m.id === value;
        return (
          <button
            key={m.id}
            type="button"
            onClick={() => onChange(m.id)}
            className={`rounded-xl border px-3 py-2 text-left transition-all duration-200 cursor-pointer ${
              active
                ? 'bg-white border-white text-zinc-950 shadow-sm'
                : 'bg-white/[0.03] border-white/10 text-zinc-200 hover:bg-white/[0.08] hover:border-white/25'
            }`}
          >
            <div className="font-mono text-xs font-semibold tracking-wider">
              {m.title}
            </div>
            <div
              className={`text-[11px] ${
                active ? 'text-zinc-700' : 'text-zinc-400'
              }`}
            >
              {m.note}
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function KeyReferenceList({
  items,
  columns = 1,
}: {
  items: Array<{ keys: string; label: string }>;
  columns?: 1 | 2;
}): React.ReactElement {
  return (
    <div
      className={`grid gap-x-6 gap-y-1.5 ${
        columns === 2 ? 'grid-cols-2' : 'grid-cols-1'
      }`}
    >
      {items.map((it) => (
        <div
          key={it.keys + it.label}
          className="flex items-center justify-between gap-3 text-xs"
        >
          <span className="text-zinc-400 truncate">{it.label}</span>
          <Kbd>{it.keys}</Kbd>
        </div>
      ))}
    </div>
  );
}
