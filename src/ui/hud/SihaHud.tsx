import React, { useEffect, useRef, useState } from 'react';
import type { TelemetryData } from '../../engine/types';

export function SihaGimbalOverlay({ isGimbal }: { isGimbal: boolean }): React.ReactElement | null {
  if (!isGimbal) return null;
  return (
    <>
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(16, 185, 129, 0.04) 45%, rgba(2, 20, 14, 0.42) 100%)',
        }}
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          opacity: 0.09,
          backgroundImage:
            'repeating-linear-gradient(0deg, rgba(16,185,129,0.5) 0px, rgba(16,185,129,0.5) 1px, transparent 1px, transparent 4px)',
        }}
      />
      <div className="pointer-events-none absolute inset-6 sm:inset-10">
        <div className="absolute top-0 left-0 w-7 h-7 border-t-2 border-l-2 border-emerald-300/65" />
        <div className="absolute top-0 right-0 w-7 h-7 border-t-2 border-r-2 border-emerald-300/65" />
        <div className="absolute bottom-0 left-0 w-7 h-7 border-b-2 border-l-2 border-emerald-300/65" />
        <div className="absolute bottom-0 right-0 w-7 h-7 border-b-2 border-r-2 border-emerald-300/65" />
      </div>
    </>
  );
}

export function SihaHud({
  telemetry,
  isTouchDevice = false,
}: {
  telemetry: TelemetryData;
  isTouchDevice?: boolean;
}): React.ReactElement {
  const isGimbal = telemetry.cameraMode === 'gimbal';
  const ac = telemetry.aircraft;
  const throttle = Math.min(100, Math.max(0, Math.round(telemetry.throttlePct)));
  const altitude = Math.max(0, telemetry.altitudeM);
  const kts = ac?.airspeedKts ?? Math.round(telemetry.speedKmh / 1.852);
  const flir = Boolean(ac?.flirEnabled);
  const zoom = ac?.gimbalZoom ?? 1;
  const modeLabel = ac?.sihaFlightMode ?? 'CRUISE';
  const laserActive = Boolean(ac?.laserActive);
  const laserDist = ac?.laserTargetDistM ?? 0;
  const isMissile = ac?.activeWeapon === 'hellfire' || ac?.activeWeapon === 'maverick';
  const lockState = ac?.missileLockState ?? 'NONE';
  const lockScreen = ac?.lockedTargetScreen;
  const flareAmmo = ac?.flareAmmo;

  // Combat reticle feedback (recoil / lock snap / hit-marker ×)
  const fireSeq = telemetry.combatFeedback?.fireSeq ?? 0;
  const lockSeq = telemetry.combatFeedback?.lockSeq ?? 0;
  const hitSeq = telemetry.combatFeedback?.hitSeq ?? 0;
  const killSeq = telemetry.combatFeedback?.killSeq ?? 0;
  const prevFireRef = useRef<number>(fireSeq);
  const prevLockRef = useRef<number>(lockSeq);
  const prevHitRef = useRef<number>(hitSeq);
  const [firePulseKey, setFirePulseKey] = useState<number>(0);
  const [lockPulseKey, setLockPulseKey] = useState<number>(0);
  const [hitMarker, setHitMarker] = useState<{ id: number; kill: boolean } | null>(null);

  useEffect(() => {
    if (fireSeq === prevFireRef.current) return;
    prevFireRef.current = fireSeq;
    setFirePulseKey(fireSeq);
    const t = window.setTimeout(() => setFirePulseKey(0), 150);
    return () => window.clearTimeout(t);
  }, [fireSeq]);

  useEffect(() => {
    if (lockSeq === prevLockRef.current) return;
    prevLockRef.current = lockSeq;
    setLockPulseKey(lockSeq);
    const t = window.setTimeout(() => setLockPulseKey(0), 230);
    return () => window.clearTimeout(t);
  }, [lockSeq]);

  useEffect(() => {
    if (hitSeq === prevHitRef.current) return;
    prevHitRef.current = hitSeq;
    setHitMarker({ id: hitSeq, kill: killSeq > 0 });
    const t = window.setTimeout(() => setHitMarker(null), 270);
    return () => window.clearTimeout(t);
  }, [hitSeq, killSeq]);

  return (
    <div className="relative flex-1 flex items-center justify-between my-2">
      {/* LEFT: Throttle, Airspeed (KTS), Autopilot Mode */}
      <div
        className={`flex items-center border border-[#28303a] rounded-[3px] shadow-[0_4px_16px_rgba(0,0,0,0.55)] hud-mobile-scale origin-left ${
          isTouchDevice
            ? 'gap-2.5 px-2.5 py-1.5 bg-[#0b0e13]/72'
            : 'gap-3.5 px-3 py-2.5 bg-[#0b0e13]/82'
        }`}
      >
        <div className="flex flex-col items-center gap-1">
          <span className="text-[10px] tracking-widest text-zinc-200 font-semibold">THR</span>
          <div className={`relative w-2.5 border border-emerald-200/75 bg-black/45 ${isTouchDevice ? 'h-20' : 'h-28 sm:h-36'}`}>
            <div
              className="absolute bottom-0 left-0 right-0 bg-emerald-300 transition-[height] duration-75"
              style={{ height: `${throttle}%` }}
            />
          </div>
          <span className="text-[11px] tabular-nums text-white font-semibold">{throttle}%</span>
        </div>

        <div className="flex flex-col gap-2">
          <div>
            <div className="text-[10px] tracking-[0.2em] text-emerald-200 font-semibold">IAS</div>
            <div className="flex items-baseline gap-1">
              <span className="text-2xl sm:text-3xl font-bold tabular-nums leading-none text-white">
                {String(kts).padStart(3, '0')}
              </span>
              <span className="text-[11px] text-zinc-200">KTS</span>
            </div>
          </div>
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-emerald-300/50 bg-emerald-950/75 text-[10px] font-semibold tracking-[0.16em] text-emerald-100">
            <span>{modeLabel}</span>
            <span className="opacity-50">|</span>
            <span>L</span>
          </div>
        </div>
      </div>

      {/* CENTER: Gimbal EO/FLIR Crosshair OR Projected CCIP Pipper */}
      {isGimbal ? (
        <div
          className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center ${
            isTouchDevice ? 'w-52 h-52' : 'w-64 h-64 sm:w-80 sm:h-80'
          }`}
        >
          <svg
            key={firePulseKey > 0 ? `gmb-r-${firePulseKey}` : 'gmb-idle'}
            viewBox="-150 -150 300 300"
            className={`w-full h-full overflow-visible ${firePulseKey > 0 ? 'reticle-recoil' : ''}`}
            aria-hidden="true"
          >
            {!isTouchDevice && (
              <defs>
                <filter id="siha-hud-shadow" x="-25%" y="-25%" width="150%" height="150%">
                  <feDropShadow dx="0" dy="1" stdDeviation="1.2" floodColor="#000000" floodOpacity="0.95" />
                </filter>
              </defs>
            )}
            <g
              stroke={flir ? '#ffffff' : '#6ee7b7'}
              strokeOpacity="0.92"
              strokeWidth="1.5"
              fill="none"
              filter={isTouchDevice ? undefined : 'url(#siha-hud-shadow)'}
            >
              <circle cx="0" cy="0" r="46" strokeDasharray="6 6" strokeOpacity="0.75" />
              <path d="M -20,-12 L -20,-20 L -12,-20" />
              <path d="M 12,-20 L 20,-20 L 20,-12" />
              <path d="M -20,12 L -20,20 L -12,20" />
              <path d="M 12,20 L 20,20 L 20,12" />
              <line x1="-112" y1="0" x2="-26" y2="0" />
              <line x1="26" y1="0" x2="112" y2="0" />
              <line x1="0" y1="-96" x2="0" y2="-26" />
              <line x1="0" y1="26" x2="0" y2="96" />
              <circle cx="0" cy="0" r="2.2" fill={laserActive ? '#ff4444' : '#a7f3d0'} stroke="none" />
            </g>
          </svg>
          <div className="absolute -bottom-3 flex items-center gap-2 px-2.5 py-0.5 rounded bg-zinc-950/85 border border-emerald-400/50 text-[10px] tracking-[0.18em] text-emerald-100 whitespace-nowrap">
            <span>{flir ? 'FLIR WHOT' : 'EO OPTIC'}</span>
            <span className="opacity-40">·</span>
            <span>{zoom}X</span>
            {laserActive && (
              <>
                <span className="opacity-40">·</span>
                <span className="text-red-300 font-bold">LSR {laserDist}m</span>
              </>
            )}
          </div>
        </div>
      ) : isMissile ? (
        lockScreen?.visible && (lockState === 'ACQ' || lockState === 'LOCKED') ? (
          <div
            className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center"
            style={{ left: `${lockScreen.x}%`, top: `${lockScreen.y}%` }}
          >
            <span className="mb-1 px-1.5 py-0.5 rounded-sm bg-black/60 border border-amber-400/80 text-[9px] font-bold tracking-[0.18em] text-amber-300 leading-none">
              {lockState === 'LOCKED' ? 'LOCK · RDY' : 'ACQ'}
            </span>
            <svg
              key={lockPulseKey > 0 ? `siha-lk-${lockPulseKey}` : 'siha-lk-idle'}
              viewBox="-26 -26 52 52"
              className={`w-12 h-12 overflow-visible ${lockPulseKey > 0 ? 'reticle-lock-snap' : ''}`}
              aria-hidden="true"
            >
              <g stroke="#fbbf24" strokeWidth={lockState === 'LOCKED' ? '1.8' : '1.4'} fill="none">
                <rect x="-14" y="-14" width="28" height="28" />
                <polygon points="0,-5 5,0 0,5 -5,0" strokeWidth="1.2" />
              </g>
            </svg>
            <span className="mt-0.5 text-[10px] font-bold tabular-nums text-amber-300">
              {lockScreen.distanceM}m
            </span>
          </div>
        ) : (
          <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center">
            <svg viewBox="-40 -40 80 80" className="w-20 h-20 overflow-visible" aria-hidden="true">
              <g stroke="#6ee7b7" strokeWidth="1.4" strokeOpacity="0.82" fill="none">
                <path d="M -30,-18 L -30,-30 L -18,-30" />
                <path d="M 18,-30 L 30,-30 L 30,-18" />
                <path d="M -30,18 L -30,30 L -18,30" />
                <path d="M 18,30 L 30,30 L 30,18" />
                <circle cx="0" cy="0" r="2" fill="#6ee7b7" stroke="none" />
              </g>
            </svg>
            <span className="mt-1 text-[10px] font-bold tracking-[0.2em] text-emerald-200">
              SEEK
            </span>
          </div>
        )
      ) : (
        ac?.ccipScreen?.visible && (
          <div
            className="fixed w-8 h-8 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            style={{ left: `${ac.ccipScreen.x}%`, top: `${ac.ccipScreen.y}%` }}
          >
            <svg
              key={firePulseKey > 0 ? `siha-ccip-r-${firePulseKey}` : 'siha-ccip-idle'}
              viewBox="-20 -20 40 40"
              className={`w-full h-full ${firePulseKey > 0 ? 'reticle-recoil' : ''}`}
            >
              {!isTouchDevice && (
                <defs>
                  <filter id="siha-ccip-shadow" x="-30%" y="-30%" width="160%" height="160%">
                    <feDropShadow dx="0" dy="1" stdDeviation="1.1" floodColor="#000000" floodOpacity="0.95" />
                  </filter>
                </defs>
              )}
              <g filter={isTouchDevice ? undefined : 'url(#siha-ccip-shadow)'}>
                <circle
                  cx="0"
                  cy="0"
                  r="13"
                  fill="none"
                  stroke={ac.ccipScreen.inRange ? '#fb923c' : '#6ee7b7'}
                  strokeWidth="2.0"
                />
                <circle
                  cx="0"
                  cy="0"
                  r="2.2"
                  fill={ac.ccipScreen.inRange ? '#fb923c' : '#6ee7b7'}
                />
              </g>
            </svg>
          </div>
        )
      )}

      {/* Tactical Hit-Marker (×) Flash on Target Hit / Kill */}
      {hitMarker && (
        <div
          key={`siha-hm-${hitMarker.id}`}
          className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none reticle-hit-flash"
          style={{
            left: `${isGimbal ? 50 : isMissile && lockScreen?.visible ? lockScreen.x : ac?.ccipScreen?.visible ? ac.ccipScreen.x : 50}%`,
            top: `${isGimbal ? 50 : isMissile && lockScreen?.visible ? lockScreen.y : ac?.ccipScreen?.visible ? ac.ccipScreen.y : 50}%`,
          }}
        >
          <svg viewBox="-20 -20 40 40" className="w-11 h-11 overflow-visible" aria-hidden="true">
            <g stroke={hitMarker.kill ? '#f87171' : '#fbbf24'} strokeWidth="2.2" strokeLinecap="square">
              <line x1="-13" y1="-13" x2="-5" y2="-5" />
              <line x1="13" y1="-13" x2="5" y2="-5" />
              <line x1="-13" y1="13" x2="-5" y2="5" />
              <line x1="13" y1="13" x2="5" y2="5" />
            </g>
          </svg>
        </div>
      )}

      {/* RIGHT: Altitude, AoA, Stall Warning */}
      <div
        className={`flex flex-col items-end border border-[#28303a] rounded-[3px] shadow-[0_4px_16px_rgba(0,0,0,0.55)] hud-mobile-scale origin-right ${
          isTouchDevice
            ? 'gap-1.5 px-2.5 py-1.5 bg-[#0b0e13]/72'
            : 'gap-2.5 px-3 py-2.5 bg-[#0b0e13]/82'
        }`}
      >
        <div className="text-right">
          <div className="text-[10px] tracking-[0.2em] text-emerald-200 font-semibold">ALT</div>
          <div className="flex items-baseline gap-1 justify-end">
            <span className="text-2xl sm:text-3xl font-bold tabular-nums leading-none text-white">
              {altitude.toFixed(0)}
            </span>
            <span className="text-[11px] text-zinc-200">m</span>
          </div>
        </div>
        <div className="text-[11px] tabular-nums text-emerald-100 font-semibold">
          AOA {(ac?.aoaDeg ?? 0).toFixed(1)}°
        </div>
        {flareAmmo !== undefined && (
          <div className="text-[10px] tabular-nums text-amber-200 font-semibold tracking-[0.14em]">
            FLR {flareAmmo}
          </div>
        )}
        {ac?.stallWarning && (
          <div className="px-2 py-0.5 rounded bg-red-600/90 border border-red-200 text-[10px] font-bold tracking-[0.2em] animate-pulse">
            STALL
          </div>
        )}
      </div>
    </div>
  );
}
