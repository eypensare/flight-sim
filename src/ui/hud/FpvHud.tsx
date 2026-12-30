import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TelemetryData } from '../../engine/types';

interface FpvHudProps {
  telemetry: TelemetryData;
  isFpv: boolean;
  isReplay: boolean;
  isTouchDevice?: boolean;
}

export function FpvAnalogOverlay({
  telemetry,
  isFpv,
  isTouchDevice = false,
}: {
  telemetry: TelemetryData;
  isFpv: boolean;
  isTouchDevice?: boolean;
}): React.ReactElement | null {
  const health = Math.min(100, Math.max(0, Math.round(telemetry.healthPct)));
  const isMotorCut = !telemetry.motorsArmed || health <= 0;
  const impactBoost = Math.min(1, Math.max(0, telemetry.lastImpactStrength));
  const baseStatic = Math.min(1, Math.max(0, telemetry.staticIntensity));
  const combinedStatic = !isFpv
    ? 0
    : isMotorCut
      ? Math.max(0.78, baseStatic)
      : Math.min(1, baseStatic + impactBoost * 0.55);

  const noiseSeed = Math.floor(telemetry.flightTimeSec * 30) % 1000;

  const glitchBands = useMemo(() => {
    if (!isFpv || combinedStatic < 0.12) return [];
    const tick = Math.floor(telemetry.flightTimeSec * 24);
    const count = combinedStatic > 0.6 ? 4 : combinedStatic > 0.3 ? 3 : 2;
    const bands: Array<{ top: number; height: number; shiftX: number; opacity: number }> = [];
    for (let i = 0; i < count; i++) {
      const seed = (tick * 37 + i * 97) % 100;
      const top = (seed * 0.88 + i * 19) % 92;
      const height = 2 + ((seed + i * 13) % (combinedStatic > 0.5 ? 14 : 6));
      const shiftX = (((seed * 7) % 24) - 12) * combinedStatic;
      const opacity = Math.min(0.65, combinedStatic * (0.35 + (i % 2) * 0.25));
      bands.push({ top, height, shiftX, opacity });
    }
    return bands;
  }, [isFpv, combinedStatic, telemetry.flightTimeSec]);

  if (!isFpv) return null;

  return (
    <>
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(0,0,0,0) 62%, rgba(0,0,0,0.48) 100%)',
        }}
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          opacity: 0.06 + combinedStatic * 0.34,
          backgroundImage:
            'repeating-linear-gradient(0deg, rgba(0,0,0,0.65) 0px, rgba(0,0,0,0.65) 1px, transparent 1px, transparent 3px)',
        }}
      />
      {!isTouchDevice && combinedStatic > 0.03 && (
        <svg
          className="pointer-events-none absolute inset-0 w-full h-full mix-blend-screen"
          style={{ opacity: Math.min(0.72, combinedStatic * 0.68) }}
          aria-hidden="true"
        >
          <filter id="fpv-analog-noise">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.82"
              numOctaves="2"
              seed={noiseSeed}
              stitchTiles="stitch"
            />
            <feColorMatrix type="saturate" values="0" />
          </filter>
          <rect width="100%" height="100%" filter="url(#fpv-analog-noise)" />
        </svg>
      )}
      {isTouchDevice && combinedStatic > 0.05 && (
        <div
          className="pointer-events-none absolute inset-0 bg-zinc-200"
          style={{ opacity: Math.min(0.28, combinedStatic * 0.25) }}
        />
      )}
      {glitchBands.map((band, idx) => (
        <div
          key={idx}
          className="pointer-events-none absolute left-0 right-0"
          style={{
            top: `${band.top}%`,
            height: `${band.height}px`,
            opacity: band.opacity,
            transform: `translateX(${band.shiftX}px)`,
            background:
              'linear-gradient(90deg, transparent 0%, rgba(241,245,249,0.55) 18%, rgba(255,255,255,0.85) 50%, rgba(241,245,249,0.4) 82%, transparent 100%)',
          }}
        />
      ))}
      {impactBoost > 0.08 && (
        <div
          className="pointer-events-none absolute inset-0 border-4 border-white/60"
          style={{ opacity: Math.min(0.65, impactBoost * 0.7) }}
        />
      )}
    </>
  );
}

export function FpvHud({
  telemetry,
  isFpv,
  isReplay,
  isTouchDevice = false,
}: FpvHudProps): React.ReactElement {
  const speed = Math.max(0, Math.round(telemetry.speedKmh));
  const altitude = Math.max(0, telemetry.altitudeM);
  const throttle = Math.min(100, Math.max(0, Math.round(telemetry.throttlePct)));
  const heading = ((Math.round(telemetry.headingDeg) % 360) + 360) % 360;
  const health = Math.min(100, Math.max(0, Math.round(telemetry.healthPct)));
  const isMotorCut = !telemetry.motorsArmed || health <= 0;
  const clampedPitch = Math.max(-50, Math.min(50, telemetry.pitchDeg));
  const pitchOffsetPx = clampedPitch * 2.2;
  const rollAngle = -telemetry.rollDeg;

  // Impact reticle feedback (e.g. Kamikaze strike hit-marker ×)
  const hitSeq = telemetry.combatFeedback?.hitSeq ?? 0;
  const prevHitRef = useRef<number>(hitSeq);
  const [hitMarkerId, setHitMarkerId] = useState<number>(0);

  useEffect(() => {
    if (hitSeq === prevHitRef.current) return;
    prevHitRef.current = hitSeq;
    setHitMarkerId(hitSeq);
    const t = window.setTimeout(() => setHitMarkerId(0), 270);
    return () => window.clearTimeout(t);
  }, [hitSeq]);

  return (
    <div className="relative flex-1 flex items-center justify-between my-2">
      {/* LEFT: Throttle Bar + Speed */}
      <div
        className={`flex items-center border border-[#28303a] rounded-[3px] shadow-[0_4px_16px_rgba(0,0,0,0.55)] hud-mobile-scale origin-left ${
          isTouchDevice
            ? 'gap-2.5 px-2.5 py-1.5 bg-[#0b0e13]/72'
            : 'gap-3.5 px-3 py-2.5 bg-[#0b0e13]/82'
        }`}
      >
        <div className="flex flex-col items-center gap-1">
          <span className="text-[10px] tracking-widest text-zinc-200 font-semibold">THR</span>
          <div className={`relative w-2.5 border border-white/75 bg-black/45 ${isTouchDevice ? 'h-20' : 'h-28 sm:h-36'}`}>
            <div
              className="absolute bottom-0 left-0 right-0 bg-slate-100 transition-[height] duration-75"
              style={{ height: `${throttle}%` }}
            />
          </div>
          <span className="text-[11px] tabular-nums text-white font-semibold">{String(throttle).padStart(2, '0')}%</span>
        </div>

        <div className="flex flex-col items-start">
          <span className="text-[10px] tracking-[0.2em] text-zinc-200 font-semibold">SPD</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl sm:text-3xl font-bold tabular-nums leading-none text-white">
              {String(speed).padStart(3, '0')}
            </span>
            <span className="text-[11px] text-zinc-200">KM/H</span>
          </div>
        </div>
      </div>

      {/* CENTER: Artificial Horizon (1st-person FPV only) */}
      {isFpv && (
        <div
          className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center ${
            isTouchDevice ? 'w-40 h-40' : 'w-48 h-48 sm:w-56 sm:h-56 md:w-72 md:h-72'
          }`}
        >
          <svg viewBox="-140 -140 280 280" className="w-full h-full overflow-visible" aria-hidden="true">
            <defs>
              <clipPath id="ahi-clip">
                <rect x="-110" y="-95" width="220" height="190" />
              </clipPath>
              {!isTouchDevice && (
                <filter id="osd-shadow" x="-20%" y="-20%" width="140%" height="140%">
                  <feDropShadow dx="0" dy="1" stdDeviation="1" floodColor="#000000" floodOpacity="0.95" />
                </filter>
              )}
            </defs>
            <g clipPath="url(#ahi-clip)" filter={isTouchDevice ? undefined : 'url(#osd-shadow)'}>
              <g transform={`rotate(${rollAngle}) translate(0, ${pitchOffsetPx})`}>
                <line x1="-92" y1="0" x2="-26" y2="0" stroke="#f1f5f9" strokeWidth="1.6" strokeOpacity="0.92" />
                <line x1="26" y1="0" x2="92" y2="0" stroke="#f1f5f9" strokeWidth="1.6" strokeOpacity="0.92" />
                {[10, 20, 30].map((deg) => {
                  const y = -deg * 2.2;
                  const halfW = deg === 10 ? 34 : deg === 20 ? 44 : 30;
                  return (
                    <g key={`p-${deg}`} stroke="#f1f5f9" strokeWidth="1.2" strokeOpacity="0.78">
                      <line x1={-halfW} y1={y} x2={-16} y2={y} />
                      <line x1={-halfW} y1={y} x2={-halfW} y2={y + 5} />
                      <line x1={16} y1={y} x2={halfW} y2={y} />
                      <line x1={halfW} y1={y} x2={halfW} y2={y + 5} />
                    </g>
                  );
                })}
                {[-10, -20, -30].map((deg) => {
                  const y = -deg * 2.2;
                  const halfW = deg === -10 ? 34 : deg === -20 ? 44 : 30;
                  return (
                    <g key={`n-${deg}`} stroke="#f1f5f9" strokeWidth="1.2" strokeOpacity="0.72" strokeDasharray="4 3">
                      <line x1={-halfW} y1={y} x2={-16} y2={y} />
                      <line x1={16} y1={y} x2={halfW} y2={y} />
                    </g>
                  );
                })}
              </g>
            </g>
            <g filter={isTouchDevice ? undefined : 'url(#osd-shadow)'} stroke="#f1f5f9" strokeWidth="2" fill="none">
              <line x1="-22" y1="0" x2="-9" y2="0" />
              <polyline points="-6,-2 0,5 6,-2" />
              <line x1="9" y1="0" x2="22" y2="0" />
              <circle cx="0" cy="0" r="1.2" fill="#f1f5f9" stroke="none" />
            </g>
          </svg>
        </div>
      )}

      {isMotorCut && !isReplay && (
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex justify-center">
          <div
            className={`px-4 py-2 rounded-md border border-white/40 bg-black/80 text-center animate-pulse ${
              isTouchDevice ? '' : 'backdrop-blur-md'
            }`}
          >
            <div className="text-sm sm:text-base font-bold tracking-[0.22em] whitespace-nowrap">
              NO SIGNAL // MOTOR CUT
            </div>
          </div>
        </div>
      )}

      {hitMarkerId > 0 && (
        <div
          key={`fpv-hm-${hitMarkerId}`}
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none reticle-hit-flash"
        >
          <svg viewBox="-20 -20 40 40" className="w-12 h-12 overflow-visible" aria-hidden="true">
            <g stroke="#f87171" strokeWidth="2.4" strokeLinecap="square">
              <line x1="-13" y1="-13" x2="-5" y2="-5" />
              <line x1="13" y1="-13" x2="5" y2="-5" />
              <line x1="-13" y1="13" x2="-5" y2="5" />
              <line x1="13" y1="13" x2="5" y2="5" />
            </g>
          </svg>
        </div>
      )}

      {/* RIGHT: Altitude & Heading */}
      <div
        className={`flex flex-col items-end border border-[#28303a] rounded-[3px] shadow-[0_4px_16px_rgba(0,0,0,0.55)] hud-mobile-scale origin-right ${
          isTouchDevice
            ? 'gap-2 px-2.5 py-1.5 bg-[#0b0e13]/72'
            : 'gap-3 px-3 py-2.5 bg-[#0b0e13]/82'
        }`}
      >
        <div className="flex flex-col items-end">
          <span className="text-[10px] tracking-[0.2em] text-zinc-200 font-semibold">ALT</span>
          <div className="flex items-baseline gap-1">
            <span className="text-2xl sm:text-3xl font-bold tabular-nums leading-none text-white">
              {altitude.toFixed(1)}
            </span>
            <span className="text-[11px] text-zinc-200">m</span>
          </div>
        </div>
        <div className="flex flex-col items-end">
          <span className="text-[10px] tracking-[0.2em] text-zinc-200 font-semibold">HDG</span>
          <div className="text-sm sm:text-base font-bold tabular-nums text-white">
            {String(heading).padStart(3, '0')}°
          </div>
        </div>
      </div>
    </div>
  );
}
