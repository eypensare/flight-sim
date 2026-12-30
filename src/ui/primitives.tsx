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
  { keys: 'T', label: 'EO/FLIR Termal (Jet/SİHA) · Spawn Kaydet' },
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
  'bg-[#0c0f14]/94 border border-[#262e38] shadow-[0_18px_48px_rgba(0,0,0,0.85)]';

export const TACTICAL_PANEL = GLASS_PANEL;

export function Kbd({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <kbd className="inline-flex items-center px-1.5 py-0.5 rounded-[2px] border border-[#303946] bg-[#161b24] font-mono text-[10px] leading-none text-zinc-200 tabular-nums">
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
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-300">
        <span className="w-1 h-2.5 bg-[#e5951a] shrink-0" />
        <span>{children}</span>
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
      className="grid gap-1 p-0.5 rounded-[2px] bg-[#080a0e] border border-[#242c36]"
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
            } px-2.5 rounded-[2px] border font-medium transition-colors duration-150 cursor-pointer truncate ${
              active
                ? 'bg-[#1a222d] border-[#d97706]/85 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-[#131820]'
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
        className="w-full accent-[#e5951a] h-1 bg-[#222933] rounded-[1px] cursor-pointer"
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
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-[2px] border transition-colors duration-150 cursor-pointer ${
          checked
            ? 'bg-[#d97706]/25 border-[#e5951a]'
            : 'bg-[#0b0e13] border-[#2a3340]'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-[1px] transition-transform duration-150 ${
            checked ? 'translate-x-4 bg-[#f59e0b]' : 'translate-x-0.5 bg-zinc-500'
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
            className={`text-left rounded-[2px] border transition-colors duration-150 cursor-pointer ${
              layout === 'card' ? 'p-2.5' : 'px-3 py-2'
            } ${
              active
                ? 'bg-[#181f29] border-[#d97706]/85 text-white'
                : 'bg-[#0e1218] border-[#242c36] text-zinc-300 hover:bg-[#141a22] hover:border-[#364152]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">{p.title}</span>
              <span
                className={`font-mono text-[10px] tabular-nums ${
                  active ? 'text-amber-300' : 'text-zinc-500'
                }`}
              >
                {p.spec}
              </span>
            </div>
            <div
              className={`mt-0.5 text-[11px] ${
                active ? 'text-zinc-300' : 'text-zinc-400'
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
            className={`rounded-[2px] border px-3 py-2 text-left transition-colors duration-150 cursor-pointer ${
              active
                ? 'bg-[#181f29] border-[#d97706]/85 text-white'
                : 'bg-[#0e1218] border-[#242c36] text-zinc-300 hover:bg-[#141a22] hover:border-[#364152]'
            }`}
          >
            <div
              className={`font-mono text-xs font-semibold tracking-wider ${
                active ? 'text-amber-300' : 'text-zinc-200'
              }`}
            >
              {m.title}
            </div>
            <div
              className={`text-[11px] ${
                active ? 'text-zinc-300' : 'text-zinc-400'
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
