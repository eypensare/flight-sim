import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  Box,
  Eye,
  Plane,
  RotateCcw,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  CustomDroneYawDeg,
  GameSettings,
  GraphicsQuality,
  RendererBackendKind,
} from '../engine/types';

const DRONE_YAW_OPTIONS: CustomDroneYawDeg[] = [0, 90, 180, 270];
import {
  DroneProfilePicker,
  GAMEPAD_REFERENCE,
  GLASS_PANEL,
  KEY_REFERENCE,
  KeyReferenceList,
  LIGHTING_OPTIONS,
  SectionLabel,
  Segmented,
  SliderRow,
  ToggleRow,
} from './primitives';

type SettingsTab = 'drone' | 'visual' | 'audio';

const DRONE_MODEL_EXTENSIONS = ['.glb', '.gltf'];

function isValidDroneFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return DRONE_MODEL_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

interface SettingsPanelProps {
  settings: GameSettings;
  onChange: (next: GameSettings) => void;
  onReset: () => void;
  onBack: () => void;
  backLabel?: string;
  customDroneName?: string | null;
  isDroneModelLoading?: boolean;
  droneModelError?: string | null;
  onUploadDroneModel?: (file: File) => void | Promise<void>;
  onResetDroneModel?: () => void | Promise<void>;
  rendererBackend?: RendererBackendKind | null;
}

const TABS: Array<{
  id: SettingsTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'drone', label: 'Drone & Uçuş', icon: Plane },
  { id: 'visual', label: 'Görsel & Ortam', icon: Eye },
  { id: 'audio', label: 'Ses & Kontroller', icon: Volume2 },
];

export function SettingsPanel({
  settings,
  onChange,
  onReset,
  onBack,
  backLabel = 'Geri',
  customDroneName = null,
  isDroneModelLoading = false,
  droneModelError = null,
  onUploadDroneModel,
  onResetDroneModel,
  rendererBackend = null,
}: SettingsPanelProps): React.ReactElement {
  const [activeTab, setActiveTab] = useState<SettingsTab>('drone');
  const [isDraggingDrone, setIsDraggingDrone] = useState<boolean>(false);
  const [localDroneError, setLocalDroneError] = useState<string | null>(null);
  const droneInputRef = useRef<HTMLInputElement | null>(null);

  const update = <K extends keyof GameSettings>(
    key: K,
    value: GameSettings[K]
  ) => {
    onChange({ ...settings, [key]: value });
  };

  const setQuality = (quality: GraphicsQuality) => {
    onChange({ ...settings, quality, bloomEnabled: quality === 'high' });
  };

  const handleDroneFilePicked = (file: File | null | undefined) => {
    if (!file) return;
    setLocalDroneError(null);
    if (!isValidDroneFile(file)) {
      setLocalDroneError(
        'Desteklenmeyen model biçimi. Lütfen .glb veya .gltf dosyası yükleyin.'
      );
      return;
    }
    void onUploadDroneModel?.(file);
  };

  const activeDroneError = localDroneError || droneModelError;

  return (
    <div
      className={`w-full max-w-4xl max-h-[calc(100dvh-1.5rem)] flex flex-col rounded-[3px] ${GLASS_PANEL} overflow-hidden`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-[#222933]">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] bg-[#121720] hover:bg-[#1a222e] border border-[#28313c] text-xs text-zinc-200 transition-colors duration-150 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{backLabel}</span>
          </button>
          <div>
            <div className="font-mono text-[10px] font-semibold tracking-[0.2em] uppercase text-[#e5951a]">
              SYS // SİMÜLASYON AYARLARI
            </div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-100">
              Ayarlar
            </h2>
          </div>
        </div>

        <button
          type="button"
          onClick={onReset}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] bg-[#121720] hover:bg-[#1a222e] border border-[#28313c] text-xs text-zinc-300 hover:text-white transition-colors duration-150 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Varsayılanlara Sıfırla</span>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-4 sm:px-5 pt-2 border-b border-[#222933] overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`shrink-0 flex items-center gap-2 px-4 py-2 -mb-px text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                isActive
                  ? 'border-[#e5951a] text-white'
                  : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        {activeTab === 'drone' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
            {/* Left column */}
            <div className="space-y-4">
              <div className="space-y-2">
                <SectionLabel>Drone Profili</SectionLabel>
                <DroneProfilePicker
                  layout="row"
                  value={settings.droneProfile}
                  onChange={(id) => update('droneProfile', id)}
                />
              </div>

              {/* Custom drone model uploader */}
              <div className="space-y-2">
                <SectionLabel
                  right={
                    <span className="font-mono text-[10px] text-zinc-600">
                      .GLB · .GLTF · 0.35m otomatik ölçek
                    </span>
                  }
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Box className="w-3 h-3" />
                    Özel 3D Drone Modeli
                  </span>
                </SectionLabel>

                <input
                  ref={droneInputRef}
                  type="file"
                  accept=".glb,.gltf"
                  onChange={(e) => {
                    handleDroneFilePicked(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                  className="hidden"
                />

                <div
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDraggingDrone(false);
                    handleDroneFilePicked(e.dataTransfer.files?.[0]);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isDraggingDrone) setIsDraggingDrone(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDraggingDrone(false);
                  }}
                  onClick={() => droneInputRef.current?.click()}
                  className={`rounded-[2px] border border-dashed px-3 py-3 transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                    isDraggingDrone
                      ? 'border-[#e5951a] bg-[#d97706]/10'
                      : customDroneName
                        ? 'border-[#d97706]/60 bg-[#141a22]'
                        : 'border-[#2d3643] bg-[#0f131a] hover:border-[#4b5c72]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Upload className="w-4 h-4 text-zinc-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">
                        {isDroneModelLoading
                          ? '3D Drone modeli yükleniyor...'
                          : customDroneName
                            ? `Aktif: ${customDroneName}`
                            : 'Varsayılan 5" Karbon X-Frame'}
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate">
                        {customDroneName
                          ? 'Değiştirmek için tıklayın veya yeni dosya bırakın'
                          : 'Sürükleyip bırakın veya dosya seçin'}
                      </div>
                    </div>
                  </div>

                  {customDroneName && onResetDroneModel && (
                    <button
                      type="button"
                      disabled={isDroneModelLoading}
                      onClick={(e) => {
                        e.stopPropagation();
                        setLocalDroneError(null);
                        void onResetDroneModel();
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-[11px] font-medium text-zinc-100 transition shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Varsayılan</span>
                    </button>
                  )}
                </div>

                {Boolean(customDroneName) && (
                  <div className="pt-1 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">Model Yönü</span>
                      <span className="font-mono text-zinc-100 tabular-nums">
                        {settings.customDroneYawDeg}°
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1 p-0.5 rounded-[2px] bg-[#080a0e] border border-[#242c36]">
                      {DRONE_YAW_OPTIONS.map((deg) => (
                        <button
                          key={deg}
                          type="button"
                          onClick={() => update('customDroneYawDeg', deg)}
                          className={`py-1.5 text-xs font-mono font-medium rounded-[2px] border tabular-nums transition-colors cursor-pointer ${
                            settings.customDroneYawDeg === deg
                              ? 'bg-[#1a222d] border-[#d97706]/85 text-white'
                              : 'border-transparent text-zinc-400 hover:text-white'
                          }`}
                        >
                          {deg}°
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {activeDroneError && (
                  <div className="rounded-md bg-red-500/10 border border-red-400/30 px-3 py-2 text-xs text-red-200">
                    {activeDroneError}
                  </div>
                )}
              </div>

              <div className="space-y-3 border-t border-white/10 pt-4">
                <SliderRow
                  label="Kamera Açısı / Tilt (uçuşta Z / X)"
                  valueDisplay={`${Math.round(settings.cameraTiltDeg)}°`}
                  min={0}
                  max={60}
                  step={1}
                  value={settings.cameraTiltDeg}
                  onChange={(v) => update('cameraTiltDeg', v)}
                />
                <SliderRow
                  label="Fare Hassasiyeti"
                  valueDisplay={`${settings.mouseSensitivity.toFixed(2)}x`}
                  min={0.2}
                  max={2.5}
                  step={0.05}
                  value={settings.mouseSensitivity}
                  onChange={(v) => update('mouseSensitivity', v)}
                />
                <ToggleRow
                  label="Y Eksenini Ters Çevir (Invert Y)"
                  checked={settings.invertY}
                  onToggle={() => update('invertY', !settings.invertY)}
                />
              </div>
            </div>

            {/* Right column: Betaflight rates */}
            <div className="space-y-3 md:border-l md:border-white/10 md:pl-8">
              <SectionLabel>Betaflight Oranları (Rates &amp; Expo)</SectionLabel>
              <SliderRow
                label="Pitch Rate"
                valueDisplay={`${settings.pitchRate.toFixed(2)}x`}
                min={0.4}
                max={2.0}
                step={0.05}
                value={settings.pitchRate}
                onChange={(v) => update('pitchRate', v)}
              />
              <SliderRow
                label="Roll Rate"
                valueDisplay={`${settings.rollRate.toFixed(2)}x`}
                min={0.4}
                max={2.0}
                step={0.05}
                value={settings.rollRate}
                onChange={(v) => update('rollRate', v)}
              />
              <SliderRow
                label="Yaw Rate"
                valueDisplay={`${settings.yawRate.toFixed(2)}x`}
                min={0.4}
                max={2.0}
                step={0.05}
                value={settings.yawRate}
                onChange={(v) => update('yawRate', v)}
              />
              <SliderRow
                label="Expo"
                valueDisplay={settings.expo.toFixed(2)}
                min={0}
                max={0.85}
                step={0.01}
                value={settings.expo}
                onChange={(v) => update('expo', v)}
              />
              <SliderRow
                label="Gamepad Deadzone"
                valueDisplay={settings.gamepadDeadzone.toFixed(2)}
                min={0.02}
                max={0.3}
                step={0.01}
                value={settings.gamepadDeadzone}
                onChange={(v) => update('gamepadDeadzone', v)}
              />
            </div>
          </div>
        )}

        {activeTab === 'visual' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <SectionLabel
                  right={
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider uppercase ${
                        rendererBackend === 'webgpu'
                          ? 'border-emerald-400/40 bg-emerald-500/12 text-emerald-300'
                          : rendererBackend === 'webgl2'
                            ? 'border-amber-400/40 bg-amber-500/12 text-amber-300'
                            : 'border-[#28313c] bg-[#121720] text-zinc-400'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          rendererBackend === 'webgpu'
                            ? 'bg-emerald-400'
                            : rendererBackend === 'webgl2'
                              ? 'bg-amber-400'
                              : 'bg-zinc-500'
                        }`}
                      />
                      {rendererBackend === 'webgpu'
                        ? 'WebGPU'
                        : rendererBackend === 'webgl2'
                          ? 'WebGL 2 Fallback'
                          : 'Başlatılıyor…'}
                    </span>
                  }
                >
                  Grafik Kalitesi
                </SectionLabel>
                <Segmented
                  options={[
                    { id: 'performance' as GraphicsQuality, label: 'Performans' },
                    { id: 'high' as GraphicsQuality, label: 'Yüksek' },
                  ]}
                  value={settings.quality}
                  onChange={setQuality}
                />
              </div>

              <div className="space-y-1.5">
                <SectionLabel>Işık Modu</SectionLabel>
                <Segmented
                  options={LIGHTING_OPTIONS}
                  value={settings.lightingPreset}
                  onChange={(id) => update('lightingPreset', id)}
                />
              </div>

              <div className="space-y-3 border-t border-white/10 pt-4">
                <ToggleRow
                  label="Gölgeler (Shadows)"
                  checked={settings.shadowsEnabled}
                  onToggle={() =>
                    update('shadowsEnabled', !settings.shadowsEnabled)
                  }
                />
                <ToggleRow
                  label="AO / Temas Gölgesi"
                  checked={settings.aoEnabled}
                  onToggle={() => update('aoEnabled', !settings.aoEnabled)}
                />
                <ToggleRow
                  label="Bloom Işık Parlaması"
                  checked={settings.bloomEnabled}
                  onToggle={() => update('bloomEnabled', !settings.bloomEnabled)}
                />
                <ToggleRow
                  label="Motion Blur"
                  checked={settings.motionBlurEnabled}
                  onToggle={() =>
                    update('motionBlurEnabled', !settings.motionBlurEnabled)
                  }
                />
              </div>

              <div className="space-y-3 border-t border-white/10 pt-4">
                <SliderRow
                  label="Pozlama (Exposure)"
                  valueDisplay={settings.exposure.toFixed(2)}
                  min={0.5}
                  max={2.2}
                  step={0.05}
                  value={settings.exposure}
                  onChange={(v) => update('exposure', v)}
                />
                <SliderRow
                  label="Sis Yoğunluğu"
                  valueDisplay={`${Math.round(settings.fogDensity * 100)}%`}
                  min={0}
                  max={1}
                  step={0.01}
                  value={settings.fogDensity}
                  onChange={(v) => update('fogDensity', v)}
                />
              </div>
            </div>

            <div className="space-y-3 md:border-l md:border-white/10 md:pl-8">
              <SectionLabel>FPV Kamera &amp; Analog Görüntü</SectionLabel>
              <SliderRow
                label="Görüş Açısı (FOV)"
                valueDisplay={`${Math.round(settings.fov)}°`}
                min={85}
                max={120}
                step={1}
                value={settings.fov}
                onChange={(v) => update('fov', v)}
              />
              <SliderRow
                label="Lens Distorsiyonu"
                valueDisplay={`${Math.round(settings.lensDistortion * 100)}%`}
                min={0}
                max={1}
                step={0.02}
                value={settings.lensDistortion}
                onChange={(v) => update('lensDistortion', v)}
              />
              <SliderRow
                label="Analog Parazit Yoğunluğu"
                valueDisplay={`${Math.round(settings.staticMultiplier * 100)}%`}
                min={0}
                max={1.5}
                step={0.05}
                value={settings.staticMultiplier}
                onChange={(v) => update('staticMultiplier', v)}
              />
              <SliderRow
                label="Çizim Mesafesi"
                valueDisplay={`${Math.round(settings.drawDistance)} m`}
                min={200}
                max={1200}
                step={25}
                value={settings.drawDistance}
                onChange={(v) => update('drawDistance', v)}
              />
            </div>
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
            <div className="space-y-4">
              <SectionLabel>Ses</SectionLabel>
              <SliderRow
                label="Ses Seviyesi (Master)"
                valueDisplay={`${Math.round(settings.masterVolume * 100)}%`}
                min={0}
                max={1}
                step={0.01}
                value={settings.masterVolume}
                onChange={(v) => update('masterVolume', v)}
              />
              <SliderRow
                label="Motor Sesi"
                valueDisplay={`${Math.round(settings.motorVolume * 100)}%`}
                min={0}
                max={1}
                step={0.01}
                value={settings.motorVolume}
                onChange={(v) => update('motorVolume', v)}
              />
              <SliderRow
                label="Çarpma / Parazit Sesi"
                valueDisplay={`${Math.round(settings.impactStaticVolume * 100)}%`}
                min={0}
                max={1}
                step={0.01}
                value={settings.impactStaticVolume}
                onChange={(v) => update('impactStaticVolume', v)}
              />

              <div className="space-y-2 border-t border-white/10 pt-4">
                <SectionLabel>Gamepad (Mode 2)</SectionLabel>
                <KeyReferenceList items={GAMEPAD_REFERENCE} />
              </div>
            </div>

            <div className="space-y-2 md:border-l md:border-white/10 md:pl-8">
              <SectionLabel>Klavye &amp; Fare</SectionLabel>
              <KeyReferenceList items={KEY_REFERENCE} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
