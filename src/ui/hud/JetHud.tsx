import React, { useEffect, useRef, useState } from 'react';
import type { AircraftTelemetry, TelemetryData, WeaponType } from '../../engine/types';
import { formatFlightTime } from './BaseHud';

const HUD_GREEN = '#86efac';
const HUD_AMBER = '#fbbf24';
const HUD_RED = '#f87171';
const HUD_TEXT_SHADOW = '0 1px 2px rgba(0, 0, 0, 0.94), 0 0 1.5px rgba(0, 0, 0, 0.88)';

const VIEW_W = 680;
const VIEW_H = 420;
const CAGE_RX = 148;
const CAGE_RY = 132;
const PITCH_UNIT_PER_DEG = 3.0;
const PITCH_ANGLES = [0, 10, 20, 30, 40, 50, -10, -20, -30, -40, -50] as const;
const BANK_TICKS = [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60] as const;

const WEAPON_SHORT_LABELS: Record<WeaponType, string> = {
  gun_20mm: '20MM',
  gun_30mm: '30MM',
  gbu12: 'GBU-12',
  mk82: 'MK-82',
  gbu31: 'GBU-31',
  maverick: 'AGM-65',
  hellfire: 'AGM-114',
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatPinDistance(distM: number): string {
  const safe = Math.max(0, distM);
  if (safe >= 1000) return `${(safe / 1000).toFixed(1)}km`;
  return `${Math.round(safe)}m`;
}

function getCardinalShort(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  if (norm === 0) return 'N';
  if (norm === 90) return 'E';
  if (norm === 180) return 'S';
  if (norm === 270) return 'W';
  return String(norm).padStart(3, '0');
}

function formatCompactWeapon(ac?: AircraftTelemetry): string {
  if (!ac?.activeWeapon) return 'NO WPN';
  const slot = ac.weapons?.find((w) => w.id === ac.activeWeapon);
  const tag = WEAPON_SHORT_LABELS[ac.activeWeapon] ?? ac.activeWeapon.toUpperCase();
  return slot ? `${tag} ${slot.ammo}` : tag;
}

function sampleEllipseArcPath(
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
  bottom: boolean,
  steps = 28
): string {
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const rad = ((startDeg + (endDeg - startDeg) * t) * Math.PI) / 180;
    const x = rx * Math.sin(rad);
    const y = (bottom ? ry : -ry) * Math.cos(rad);
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return pts.join(' ');
}

function ellipseOutwardNormal(rx: number, ry: number, rad: number, bottom: boolean): [number, number] {
  const nx = ry * Math.sin(rad);
  const ny = (bottom ? rx : -rx) * Math.cos(rad);
  const len = Math.hypot(nx, ny) || 1;
  return [nx / len, ny / len];
}

const HEADING_ARC_PATH = sampleEllipseArcPath(CAGE_RX, CAGE_RY, -46, 46, false, 30);
const LEFT_ORBIT_PATH = sampleEllipseArcPath(CAGE_RX, CAGE_RY, -118, -48, false, 24);
const RIGHT_ORBIT_PATH = sampleEllipseArcPath(CAGE_RX, CAGE_RY, 48, 118, false, 24);
const BANK_ARC_PATH = sampleEllipseArcPath(CAGE_RX, CAGE_RY, -60, 60, true, 32);

export function JetHud({
  telemetry,
  isTouchDevice = false,
}: {
  telemetry: TelemetryData;
  isTouchDevice?: boolean;
}): React.ReactElement {
  const ac = telemetry.aircraft;
  const siha = telemetry.siha;

  const [viewport, setViewport] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1920,
    h: typeof window !== 'undefined' ? window.innerHeight : 1080,
  }));

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Transient bottom-center weapon switch toast (never triggers on initial mount)
  const activeWeaponId = ac?.activeWeapon;
  const activeWeaponToastName = (() => {
    if (!activeWeaponId) return '';
    const slot = ac?.weapons?.find((w) => w.id === activeWeaponId);
    return (slot?.label ?? ac?.activeWeaponLabel ?? WEAPON_SHORT_LABELS[activeWeaponId]).toUpperCase();
  })();
  const prevWeaponRef = useRef<WeaponType | undefined>(activeWeaponId);
  const [weaponToast, setWeaponToast] = useState<{ text: string; fading: boolean } | null>(null);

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

  useEffect(() => {
    const prev = prevWeaponRef.current;
    prevWeaponRef.current = activeWeaponId;
    if (!prev || !activeWeaponId || prev === activeWeaponId) return;

    setWeaponToast({ text: activeWeaponToastName, fading: false });
    const fadeTimer = window.setTimeout(() => {
      setWeaponToast((curr) => (curr ? { ...curr, fading: true } : null));
    }, 1200);
    const clearTimer = window.setTimeout(() => {
      setWeaponToast(null);
    }, 1700);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(clearTimer);
    };
  }, [activeWeaponId, activeWeaponToastName]);

  const throttle = Math.min(100, Math.max(0, Math.round(telemetry.throttlePct)));
  const abPct = Math.min(100, Math.max(0, ac?.afterburnerPct ?? 0));
  const altitude = Math.max(0, telemetry.altitudeM);
  const kts = ac?.airspeedKts ?? Math.round(telemetry.speedKmh / 1.852);
  const mach = (ac?.mach ?? 0).toFixed(2);
  const gForceVal = ac?.gForce ?? 1;
  const gForce = gForceVal.toFixed(1);
  const aoaVal = ac?.aoaDeg ?? 0;
  const aoaDeg = aoaVal.toFixed(1);

  const rawHeading = telemetry.headingDeg;
  const normHeading = ((rawHeading % 360) + 360) % 360;
  const displayHeading = ((Math.round(rawHeading) % 360) + 360) % 360;

  const isCockpit = telemetry.cameraMode === 'fpv';
  const clampedPitch = clamp(telemetry.pitchDeg, -55, 55);
  const rollAngle = -telemetry.rollDeg;
  const clampedRoll = clamp(telemetry.rollDeg, -60, 60);
  const sideslipDeg = ac?.fpm?.sideslipDeg ?? 0;

  const gColor = gForceVal >= 7.5 ? HUD_RED : gForceVal >= 5.5 ? HUD_AMBER : HUD_GREEN;
  const aoaColor = Math.abs(aoaVal) >= 18 ? HUD_RED : Math.abs(aoaVal) >= 13 ? HUD_AMBER : HUD_GREEN;

  const isGun = ac?.activeWeapon === 'gun_20mm' || ac?.activeWeapon === 'gun_30mm';
  const isMissile = ac?.activeWeapon === 'maverick' || ac?.activeWeapon === 'hellfire';
  const lockState = ac?.missileLockState ?? 'NONE';
  const lockProgress = ac?.missileLockProgress ?? 0;
  const ccipVisible = Boolean(ac?.ccipScreen?.visible);
  const ccipX = ac?.ccipScreen?.x ?? 50;
  const ccipY = ac?.ccipScreen?.y ?? 50;
  const ccipInRange = Boolean(ac?.ccipScreen?.inRange);

  // Stage geometry (~50% center cone on desktop, scaled cleanly on mobile/short landscape)
  const isCompactViewport = isTouchDevice || viewport.w < 900 || viewport.h < 500;
  const stageW = isCompactViewport
    ? Math.min(viewport.w * 0.66, viewport.h * 0.70 * (VIEW_W / VIEW_H))
    : Math.min(viewport.w * 0.92, Math.max(500, viewport.w * 0.50));
  const stageH = stageW * (VIEW_H / VIEW_W);
  const centerYPct = 50;

  // Heading ticks (±35° smoothly scrolled along top elliptical crown)
  const hdgBase = Math.floor(normHeading / 5) * 5;
  const hdgTicks: Array<{ val: number; diff: number; isMajor: boolean }> = [];
  for (let d = -40; d <= 40; d += 5) {
    const val = ((hdgBase + d) % 360 + 360) % 360;
    const diff = ((val - normHeading + 540) % 360) - 180;
    if (Math.abs(diff) <= 35.5) {
      hdgTicks.push({ val, diff, isMajor: val % 10 === 0 });
    }
  }

  // Gray Zone Warfare tactical target waypoint pin riding upper edge of the elliptical compass arc
  const hasTargetBearing = Boolean(siha && siha.targetsRemaining > 0);
  const rawBearingDeg = siha?.bearingDeg ?? 0;
  const bearingInArc = Math.abs(rawBearingDeg) <= 35;
  const clampedBearingDeg = clamp(rawBearingDeg, -35, 35);
  const bearingThetaDeg = hasTargetBearing ? (clampedBearingDeg / 35) * 46 : 0;
  const bearingRad = (bearingThetaDeg * Math.PI) / 180;
  const bearingArcX = CAGE_RX * Math.sin(bearingRad);
  const bearingArcY = -CAGE_RY * Math.cos(bearingRad);
  const [bearingNx, bearingNy] = ellipseOutwardNormal(CAGE_RX, CAGE_RY, bearingRad, false);
  const centerAvoid = Math.max(0, 1 - Math.abs(bearingThetaDeg) / 13) * 12;
  const pinLabelDist = 23 + centerAvoid;
  const pinLabelX = bearingArcX + bearingNx * pinLabelDist;
  const pinLabelY = bearingArcY + bearingNy * pinLabelDist;
  const pinDistText = hasTargetBearing && siha ? formatPinDistance(siha.distanceM) : '';
  const pinOffLeft = hasTargetBearing && !bearingInArc && rawBearingDeg < -35;
  const pinOffRight = hasTargetBearing && !bearingInArc && rawBearingDeg > 35;

  // Scrolling speed tape ticks (every 20 KTS)
  const ktsBase = Math.floor(kts / 20) * 20;
  const ktsTicks: number[] = [];
  for (let v = ktsBase - 80; v <= ktsBase + 80; v += 20) {
    if (v >= 0) ktsTicks.push(v);
  }

  // Scrolling altitude tape ticks (every 50 m)
  const altBase = Math.floor(altitude / 50) * 50;
  const altTicks: number[] = [];
  for (let v = altBase - 200; v <= altBase + 200; v += 50) {
    if (v >= 0) altTicks.push(v);
  }

  // Flight Path Marker (velocity vector)
  const fpmAz = ac?.fpm?.azDeg ?? 0;
  const fpmEl = ac?.fpm?.elDeg ?? (isCockpit ? -aoaVal : telemetry.pitchDeg - aoaVal);
  let rawFpmX = 0;
  let rawFpmY = 0;
  if (isCockpit) {
    rawFpmX = fpmAz * PITCH_UNIT_PER_DEG;
    rawFpmY = -fpmEl * PITCH_UNIT_PER_DEG;
  } else if (telemetry.cameraMode === 'chase') {
    rawFpmX = fpmAz * 3.5;
    rawFpmY = -46 - fpmEl * 1.6;
  } else {
    rawFpmX = fpmAz * 3.0;
    rawFpmY = -fpmEl * 3.0;
    const len = Math.hypot(rawFpmX, rawFpmY);
    if (len < 44) {
      if (len < 0.001) {
        rawFpmX = 0;
        rawFpmY = -44;
      } else {
        const push = 44 / len;
        rawFpmX *= push;
        rawFpmY *= push;
      }
    }
  }

  const MAX_FPM_RX = 114;
  const MAX_FPM_RY = 98;
  const normFpmR = Math.hypot(rawFpmX / MAX_FPM_RX, rawFpmY / MAX_FPM_RY);
  const fpmScale = normFpmR > 0.001 ? Math.tanh(normFpmR) / normFpmR : 1;
  const fpmX = rawFpmX * fpmScale;
  const fpmY = rawFpmY * fpmScale;

  let fpmOpacity = 0.94;
  if (!isCockpit) {
    const bodyDist = Math.hypot(fpmX / 76, (fpmY - 16) / 54);
    fpmOpacity = bodyDist < 1 ? 0.30 + 0.62 * (bodyDist * bodyDist) : 0.92;
  }

  // Exact screen % coordinates of FPM for bomb fall line
  const fpmScreenX = ((viewport.w * 0.5 + (fpmX / VIEW_W) * stageW) / Math.max(1, viewport.w)) * 100;
  const fpmScreenY =
    ((viewport.h * (centerYPct / 100) + (fpmY / VIEW_H) * stageH) / Math.max(1, viewport.h)) * 100;

  // Bank arc moving pointer position
  const rollRad = (clampedRoll * Math.PI) / 180;
  const [rollNx, rollNy] = ellipseOutwardNormal(CAGE_RX, CAGE_RY, rollRad, true);
  const rollPx = CAGE_RX * Math.sin(rollRad);
  const rollPy = CAGE_RY * Math.cos(rollRad);
  const rollTipX = rollPx - rollNx * 1.5;
  const rollTipY = rollPy - rollNy * 1.5;
  const rollBaseX = rollPx - rollNx * 8.5;
  const rollBaseY = rollPy - rollNy * 8.5;
  const rollTanX = -rollNy;
  const rollTanY = rollNx;

  // Right-side mirrored block status & telemetry
  const weaponReadout = formatCompactWeapon(ac);
  const flareReadout = ac?.flareAmmo !== undefined ? `FLR ${ac.flareAmmo}` : '';
  let statusText = 'ARM';
  let statusColor = HUD_GREEN;
  let statusOpacity = 0.92;
  if (ac?.stallWarning) {
    statusText = 'STALL';
    statusColor = HUD_RED;
  } else if (!telemetry.motorsArmed) {
    statusText = 'SAFE';
    statusColor = HUD_GREEN;
    statusOpacity = 0.7;
  } else if (isMissile) {
    if (lockState === 'LOCKED') {
      statusText = 'LOCK RDY';
      statusColor = HUD_AMBER;
    } else if (lockState === 'ACQ') {
      statusText = 'ACQ...';
      statusColor = HUD_AMBER;
    } else {
      statusText = 'SEEK';
      statusColor = HUD_GREEN;
    }
  } else if (ccipVisible && ccipInRange) {
    statusText = 'IN RNG';
    statusColor = HUD_AMBER;
  }

  const hasTargets = (siha?.targetsRemaining ?? 0) > 0 || Boolean(ac?.lockedTargetScreen?.visible);
  const nearestRangeM =
    siha && siha.targetsRemaining > 0 ? siha.distanceM : ac?.lockedTargetScreen?.distanceM;
  const rangeText = hasTargets && nearestRangeM !== undefined ? `R ${nearestRangeM}m` : 'R ---m';
  const killTimeText = `İMHA ${siha?.destroyedCount ?? 0}/${siha?.targetsTotal ?? 0} · ${formatFlightTime(telemetry.flightTimeSec)}`;

  // Target lock diamond distance label opacity fade near reticle center
  const lockScreen = ac?.lockedTargetScreen;
  let lockLabelOpacity = 0.92;
  if (lockScreen?.visible) {
    const distFromReticle = Math.hypot(lockScreen.x - 50, lockScreen.y - centerYPct);
    lockLabelOpacity =
      distFromReticle <= 5
        ? 0.43
        : distFromReticle < 11
          ? 0.43 + ((distFromReticle - 5) / 6) * 0.49
          : 0.92;
  }

  const equatorSag = clamp(clampedPitch * 0.55, -26, 26);
  const meridianCurve = clamp(-sideslipDeg * 2.4, -28, 28);
  const throttleBarW = (throttle / 100) * 26;
  const throttleBarColor = abPct > 5 ? HUD_AMBER : HUD_GREEN;

  return (
    <div className="pointer-events-none select-none" style={{ textShadow: 'none' }}>
      {/* Centered ~50% FOV 3-Axis Elliptical Attitude Cage & Symmetrical Data Blocks */}
      <div
        className="fixed left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none select-none"
        style={{
          top: `${centerYPct}%`,
          width: `${stageW}px`,
          height: `${stageH}px`,
        }}
      >
        <svg
          viewBox={`${-VIEW_W / 2} ${-VIEW_H / 2} ${VIEW_W} ${VIEW_H}`}
          className="w-full h-full overflow-visible"
          aria-hidden="true"
        >
          <defs>
            {!isTouchDevice && (
              <filter id="jet-hud-contrast" x="-18%" y="-18%" width="136%" height="136%">
                <feDropShadow dx="0" dy="0.85" stdDeviation="0.75" floodColor="#000000" floodOpacity="0.9" />
              </filter>
            )}
            <clipPath id="jet-pitch-clip-fpv">
              <ellipse cx="0" cy="0" rx="142" ry="120" />
            </clipPath>
            <mask id="jet-pitch-mask-chase">
              <rect x="-200" y="-200" width="400" height="400" fill="black" />
              <ellipse cx="0" cy="0" rx="144" ry="122" fill="white" />
              <ellipse cx="0" cy="14" rx="94" ry="78" fill="black" />
            </mask>
            <clipPath id="jet-kts-tape-clip">
              <rect x="-188" y="-100" width="30" height="120" />
            </clipPath>
            <clipPath id="jet-alt-tape-clip">
              <rect x="158" y="-100" width="30" height="120" />
            </clipPath>
          </defs>

          <g filter={isTouchDevice ? undefined : 'url(#jet-hud-contrast)'} fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">
            {/* Shared Elliptical Orbital Frame (Left & Right Outer Perimeter Arcs) */}
            <path d={LEFT_ORBIT_PATH} fill="none" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.30" />
            <path d={RIGHT_ORBIT_PATH} fill="none" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.30" />

            {/* Subtle 3D Spherical Meridian/Equator + Curved Pitch Ladder (X Axis) */}
            <g
              clipPath={isCockpit ? 'url(#jet-pitch-clip-fpv)' : undefined}
              mask={!isCockpit ? 'url(#jet-pitch-mask-chase)' : undefined}
            >
              {/* Inner 3D spherical attitude meridian & equator */}
              <g fill="none" stroke={HUD_GREEN} strokeWidth="0.9" strokeOpacity="0.18" strokeDasharray="3 5">
                <g transform={`rotate(${rollAngle})`}>
                  <path d={`M -142,0 Q 0,${equatorSag.toFixed(1)} 142,0`} />
                </g>
                <path d={`M 0,-124 Q ${meridianCurve.toFixed(1)},0 0,124`} />
              </g>

              {/* Dynamic Perspective-Curved Pitch Ladder (±10°..±50° + Horizon) */}
              <g transform={`rotate(${rollAngle})`}>
                {PITCH_ANGLES.map((deg) => {
                  const yRel = (clampedPitch - deg) * PITCH_UNIT_PER_DEG;
                  if (Math.abs(yRel) > 132) return null;

                  const sphereScale = Math.sqrt(Math.max(0.30, 1 - Math.min(0.92, (yRel / 142) ** 2)));
                  const edgeDrop = -yRel * 0.11;

                  let xIn: number;
                  let xOut: number;
                  if (isCockpit) {
                    if (deg === 0) {
                      xIn = 26;
                      xOut = 108 * sphereScale;
                    } else {
                      xIn = 22;
                      xOut = (Math.abs(deg) === 20 ? 64 : 56) * sphereScale;
                    }
                  } else {
                    xIn = 96 * Math.max(0.82, sphereScale);
                    xOut = (deg === 0 ? 136 : 124) * sphereScale;
                  }

                  if (xOut - xIn < 10) return null;

                  const isHorizon = deg === 0;
                  const isNeg = deg < 0;
                  const hookDir = deg > 0 ? 6.5 : -6.5;
                  const outerTickDir = deg > 0 ? 3.5 : -3.5;
                  const midX = (xIn + xOut) * 0.5;
                  const midY = yRel + edgeDrop * 0.35;
                  const endY = yRel + edgeDrop;
                  const rungOpacity = isHorizon ? 0.92 : Math.abs(deg) >= 40 ? 0.62 : 0.84;

                  return (
                    <g key={deg} opacity={rungOpacity}>
                      <path
                        d={`M ${(-xOut).toFixed(1)},${endY.toFixed(1)} Q ${(-midX).toFixed(1)},${midY.toFixed(1)} ${(-xIn).toFixed(1)},${yRel.toFixed(1)}`}
                        fill="none"
                        stroke={HUD_GREEN}
                        strokeWidth={isHorizon ? 1.45 : 1.2}
                        strokeDasharray={isNeg ? '5 3' : undefined}
                      />
                      <path
                        d={`M ${xIn.toFixed(1)},${yRel.toFixed(1)} Q ${midX.toFixed(1)},${midY.toFixed(1)} ${xOut.toFixed(1)},${endY.toFixed(1)}`}
                        fill="none"
                        stroke={HUD_GREEN}
                        strokeWidth={isHorizon ? 1.45 : 1.2}
                        strokeDasharray={isNeg ? '5 3' : undefined}
                      />
                      {isHorizon ? (
                        <>
                          <line x1={-xOut} y1={endY} x2={-xOut} y2={endY + 4} stroke={HUD_GREEN} strokeWidth="1.2" />
                          <line x1={xOut} y1={endY} x2={xOut} y2={endY + 4} stroke={HUD_GREEN} strokeWidth="1.2" />
                        </>
                      ) : (
                        <>
                          {/* Inner unmistakable climb/dive hooks pointing toward horizon */}
                          <line x1={-xIn} y1={yRel} x2={-xIn} y2={yRel + hookDir} stroke={HUD_GREEN} strokeWidth="1.2" />
                          <line x1={xIn} y1={yRel} x2={xIn} y2={yRel + hookDir} stroke={HUD_GREEN} strokeWidth="1.2" />
                          {/* Subtle outer end ticks */}
                          <line x1={-xOut} y1={endY} x2={-xOut} y2={endY + outerTickDir} stroke={HUD_GREEN} strokeWidth="1.0" strokeOpacity="0.72" />
                          <line x1={xOut} y1={endY} x2={xOut} y2={endY + outerTickDir} stroke={HUD_GREEN} strokeWidth="1.0" strokeOpacity="0.72" />
                          <text
                            x={-xOut - 5}
                            y={endY + 2.8}
                            fill={HUD_GREEN}
                            fontSize="8"
                            fontWeight="600"
                            textAnchor="end"
                          >
                            {Math.abs(deg)}
                          </text>
                          <text
                            x={xOut + 5}
                            y={endY + 2.8}
                            fill={HUD_GREEN}
                            fontSize="8"
                            fontWeight="600"
                            textAnchor="start"
                          >
                            {Math.abs(deg)}
                          </text>
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            </g>

            {/* Y Axis (Yaw): Top Elliptical Heading Compass Arc */}
            <g>
              <path d={HEADING_ARC_PATH} fill="none" stroke={HUD_GREEN} strokeWidth="1.1" strokeOpacity="0.42" />

              {hdgTicks.map(({ val, diff, isMajor }) => {
                const thetaDeg = (diff / 35) * 46;
                const rad = (thetaDeg * Math.PI) / 180;
                const px = CAGE_RX * Math.sin(rad);
                const py = -CAGE_RY * Math.cos(rad);
                const [nx, ny] = ellipseOutwardNormal(CAGE_RX, CAGE_RY, rad, false);
                const tickLen = isMajor ? 6.5 : 3.8;
                const lx = (CAGE_RX + 14) * Math.sin(rad);
                const ly = -(CAGE_RY + 14) * Math.cos(rad);
                const label = getCardinalShort(val);
                const isCardinal = val % 90 === 0;

                return (
                  <g key={val}>
                    <line
                      x1={px}
                      y1={py}
                      x2={px + nx * tickLen}
                      y2={py + ny * tickLen}
                      stroke={HUD_GREEN}
                      strokeWidth={isMajor ? 1.25 : 0.95}
                      strokeOpacity={isMajor ? 0.85 : 0.45}
                    />
                    {isMajor && (
                      <text
                        x={lx}
                        y={ly}
                        fill={HUD_GREEN}
                        fillOpacity={isCardinal ? 0.98 : 0.80}
                        fontSize="8.5"
                        fontWeight={isCardinal ? '700' : '600'}
                        textAnchor="middle"
                        dominantBaseline="middle"
                        transform={`rotate(${(thetaDeg * 0.62).toFixed(1)} ${lx.toFixed(1)} ${ly.toFixed(1)})`}
                      >
                        {label}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Gray Zone Warfare Tactical Target Waypoint Pin riding outer upper edge of compass arc */}
              {hasTargetBearing && (
                <g>
                  <g
                    transform={`translate(${bearingArcX.toFixed(1)} ${bearingArcY.toFixed(1)}) rotate(${(bearingThetaDeg * 0.68).toFixed(1)})`}
                  >
                    <line
                      x1="0"
                      y1="-1"
                      x2="0"
                      y2="-14"
                      stroke={HUD_AMBER}
                      strokeWidth="1.0"
                      strokeOpacity="0.85"
                    />
                    <polygon
                      points="0,-1.5 -4.2,-9.5 -1.5,-8.2 -1.5,-13.2 1.5,-13.2 1.5,-8.2 4.2,-9.5"
                      fill={HUD_AMBER}
                      fillOpacity={bearingInArc ? 0.96 : 0.78}
                      stroke="#0a0a0a"
                      strokeWidth="0.65"
                      strokeLinejoin="round"
                    />
                  </g>
                  <text
                    x={pinLabelX.toFixed(1)}
                    y={pinLabelY.toFixed(1)}
                    fill={HUD_AMBER}
                    fillOpacity={bearingInArc ? 0.98 : 0.95}
                    fontSize="8.8"
                    fontWeight="700"
                    textAnchor="middle"
                    dominantBaseline="middle"
                    letterSpacing="0.04em"
                  >
                    {pinOffLeft ? `◂ ${pinDistText}` : pinOffRight ? `${pinDistText} ▸` : pinDistText}
                  </text>
                  {pinOffLeft && (
                    <text
                      x={(bearingArcX - 11).toFixed(1)}
                      y={(bearingArcY + 2).toFixed(1)}
                      fill={HUD_AMBER}
                      fontSize="11"
                      fontWeight="700"
                      textAnchor="end"
                      dominantBaseline="middle"
                    >
                      ◂
                    </text>
                  )}
                  {pinOffRight && (
                    <text
                      x={(bearingArcX + 11).toFixed(1)}
                      y={(bearingArcY + 2).toFixed(1)}
                      fill={HUD_AMBER}
                      fontSize="11"
                      fontWeight="700"
                      textAnchor="start"
                      dominantBaseline="middle"
                    >
                      ▸
                    </text>
                  )}
                </g>
              )}

              {/* Fixed Center Heading Lubber Caret & Frameless Readout */}
              <polygon points="0,-133 -3.5,-139 3.5,-139" fill={HUD_GREEN} />
              <line x1="-22" y1="-160" x2="-17" y2="-160" stroke={HUD_GREEN} strokeWidth="1" strokeOpacity="0.6" />
              <line x1="17" y1="-160" x2="22" y2="-160" stroke={HUD_GREEN} strokeWidth="1" strokeOpacity="0.6" />
              <text
                x="0"
                y="-156"
                fill={HUD_GREEN}
                fontSize="11"
                fontWeight="700"
                textAnchor="middle"
                letterSpacing="0.06em"
              >
                {String(displayHeading).padStart(3, '0')}°
              </text>
            </g>

            {/* Z Axis (Roll): Bottom Elliptical Bank Arc */}
            <g>
              <path d={BANK_ARC_PATH} fill="none" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.40" />

              {BANK_TICKS.map((deg) => {
                const rad = (deg * Math.PI) / 180;
                const px = CAGE_RX * Math.sin(rad);
                const py = CAGE_RY * Math.cos(rad);
                const [nx, ny] = ellipseOutwardNormal(CAGE_RX, CAGE_RY, rad, true);
                const absDeg = Math.abs(deg);
                const isMajor = deg === 0 || absDeg === 30 || absDeg === 60;
                const isMid = absDeg === 45;
                const tickLen = isMajor ? 7 : isMid ? 5.5 : 4;
                const opacity = isMajor ? 0.85 : isMid ? 0.72 : 0.52;

                return (
                  <g key={deg}>
                    <line
                      x1={px}
                      y1={py}
                      x2={px + nx * tickLen}
                      y2={py + ny * tickLen}
                      stroke={HUD_GREEN}
                      strokeWidth={isMajor ? 1.3 : isMid ? 1.15 : 1.0}
                      strokeOpacity={opacity}
                    />
                    {isMid && (
                      <polygon
                        points={`${(px + nx * 8.5).toFixed(1)},${(py + ny * 8.5).toFixed(1)} ${(px + nx * 6.5 - ny * 2).toFixed(1)},${(py + ny * 6.5 + nx * 2).toFixed(1)} ${(px + nx * 4.5).toFixed(1)},${(py + ny * 4.5).toFixed(1)} ${(px + nx * 6.5 + ny * 2).toFixed(1)},${(py + ny * 6.5 - nx * 2).toFixed(1)}`}
                        fill="none"
                        stroke={HUD_GREEN}
                        strokeWidth="0.9"
                        strokeOpacity="0.7"
                      />
                    )}
                  </g>
                );
              })}

              {/* Moving Bank Pointer Triangle */}
              <polygon
                points={`${rollTipX.toFixed(1)},${rollTipY.toFixed(1)} ${(rollBaseX + rollTanX * 3.8).toFixed(1)},${(rollBaseY + rollTanY * 3.8).toFixed(1)} ${(rollBaseX - rollTanX * 3.8).toFixed(1)},${(rollBaseY - rollTanY * 3.8).toFixed(1)}`}
                fill={HUD_GREEN}
                stroke={HUD_GREEN}
                strokeWidth="0.8"
              />
            </g>

            {/* Fixed Nose Waterline Boresight Cross (cockpit or active gun) */}
            {(isCockpit || isGun) && (
              <g stroke={HUD_GREEN} strokeOpacity={isGun ? 0.5 : 0.38} strokeWidth="1">
                <line x1="-8" y1="0" x2="-2.5" y2="0" />
                <line x1="2.5" y1="0" x2="8" y2="0" />
                <line x1="0" y1="-8" x2="0" y2="-2.5" />
                <line x1="0" y1="2.5" x2="0" y2="8" />
              </g>
            )}

            {/* Flight Path Marker (Velocity Vector ─○─) */}
            <g
              transform={`translate(${fpmX.toFixed(1)} ${fpmY.toFixed(1)})`}
              stroke={HUD_GREEN}
              strokeWidth="1.4"
              strokeOpacity={fpmOpacity}
              fill="none"
            >
              <circle cx="0" cy="0" r="6" />
              <line x1="-17" y1="0" x2="-6" y2="0" />
              <line x1="6" y1="0" x2="17" y2="0" />
              <line x1="0" y1="-6" x2="0" y2="-12" />
            </g>

            {/* LEFT CENTER BLOCK: Thin Vertical Speed Tape + [ KTS ] + 4 Stacked Rows */}
            <g>
              {/* Vertical Speed Tape */}
              <line x1="-162" y1="-100" x2="-162" y2="20" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.45" />
              <line x1="-166" y1="-100" x2="-162" y2="-100" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.45" />
              <line x1="-166" y1="20" x2="-162" y2="20" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.45" />
              <g clipPath="url(#jet-kts-tape-clip)">
                {ktsTicks.map((v) => {
                  const y = -40 + (kts - v) * 0.95;
                  const isMajor = v % 40 === 0;
                  return (
                    <g key={v}>
                      <line
                        x1={isMajor ? -168.5 : -165.8}
                        y1={y}
                        x2="-162"
                        y2={y}
                        stroke={HUD_GREEN}
                        strokeWidth={isMajor ? 1.15 : 0.9}
                        strokeOpacity={isMajor ? 0.78 : 0.42}
                      />
                      {isMajor && (
                        <text
                          x="-171"
                          y={y + 2.8}
                          fill={HUD_GREEN}
                          fillOpacity="0.65"
                          fontSize="8"
                          fontWeight="600"
                          textAnchor="end"
                        >
                          {v}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>

              {/* Thin-Framed [ KTS ] Readout Box */}
              <text
                x="-192"
                y="-60"
                fill={HUD_GREEN}
                fillOpacity="0.78"
                fontSize="8.5"
                fontWeight="600"
                textAnchor="end"
                letterSpacing="0.16em"
              >
                KTS
              </text>
              <rect
                x="-264"
                y="-55"
                width="72"
                height="28"
                rx="2"
                fill="none"
                stroke={HUD_GREEN}
                strokeWidth="1.2"
                strokeOpacity="0.85"
              />
              <polyline
                points="-192,-44 -186,-41 -192,-38"
                fill="none"
                stroke={HUD_GREEN}
                strokeWidth="1.2"
                strokeOpacity="0.85"
              />
              <text
                x="-199"
                y="-36"
                fill={HUD_GREEN}
                fontSize="16.5"
                fontWeight="700"
                textAnchor="end"
                letterSpacing="0.04em"
              >
                {String(kts).padStart(3, '0')}
              </text>

              {/* 4 Short Stacked Rows */}
              <text x="-192" y="-7" fill={HUD_GREEN} fontSize="10.5" fontWeight="600" textAnchor="end">
                M {mach}
              </text>
              <g>
                {/* Inline thin throttle/AB bar */}
                <rect
                  x="-274"
                  y="8.5"
                  width="26"
                  height="3.5"
                  fill="none"
                  stroke={HUD_GREEN}
                  strokeWidth="0.9"
                  strokeOpacity="0.65"
                />
                <line
                  x1={-274 + 26 * 0.8}
                  y1="7.5"
                  x2={-274 + 26 * 0.8}
                  y2="13"
                  stroke={HUD_AMBER}
                  strokeWidth="0.8"
                  strokeOpacity="0.75"
                />
                <rect
                  x="-274"
                  y="8.5"
                  width={throttleBarW}
                  height="3.5"
                  fill={throttleBarColor}
                  fillOpacity="0.88"
                />
                <text
                  x="-192"
                  y="12"
                  fill={abPct > 5 ? HUD_AMBER : HUD_GREEN}
                  fontSize="10.5"
                  fontWeight="600"
                  textAnchor="end"
                >
                  {abPct > 5 ? 'AB' : 'THR'} {throttle}%
                </text>
              </g>
              <text x="-192" y="31" fill={gColor} fontSize="10.5" fontWeight="600" textAnchor="end">
                G {gForce}
              </text>
              <text x="-192" y="50" fill={aoaColor} fontSize="10.5" fontWeight="600" textAnchor="end">
                α {aoaDeg}°
              </text>
            </g>

            {/* RIGHT CENTER BLOCK (EXACT MIRROR): Thin Vertical Altitude Tape + [ ALT ] + 4 Stacked Rows */}
            <g>
              {/* Vertical Altitude Tape */}
              <line x1="162" y1="-100" x2="162" y2="20" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.45" />
              <line x1="162" y1="-100" x2="166" y2="-100" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.45" />
              <line x1="162" y1="20" x2="166" y2="20" stroke={HUD_GREEN} strokeWidth="1.05" strokeOpacity="0.45" />
              <g clipPath="url(#jet-alt-tape-clip)">
                {altTicks.map((v) => {
                  const y = -40 + (altitude - v) * 0.48;
                  const isMajor = v % 100 === 0;
                  return (
                    <g key={v}>
                      <line
                        x1="162"
                        y1={y}
                        x2={isMajor ? 168.5 : 165.8}
                        y2={y}
                        stroke={HUD_GREEN}
                        strokeWidth={isMajor ? 1.15 : 0.9}
                        strokeOpacity={isMajor ? 0.78 : 0.42}
                      />
                      {isMajor && (
                        <text
                          x="171"
                          y={y + 2.8}
                          fill={HUD_GREEN}
                          fillOpacity="0.65"
                          fontSize="8"
                          fontWeight="600"
                          textAnchor="start"
                        >
                          {v}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>

              {/* Thin-Framed [ ALT ] Readout Box */}
              <text
                x="192"
                y="-60"
                fill={HUD_GREEN}
                fillOpacity="0.78"
                fontSize="8.5"
                fontWeight="600"
                textAnchor="start"
                letterSpacing="0.16em"
              >
                ALT
              </text>
              <rect
                x="192"
                y="-55"
                width="72"
                height="28"
                rx="2"
                fill="none"
                stroke={HUD_GREEN}
                strokeWidth="1.2"
                strokeOpacity="0.85"
              />
              <polyline
                points="192,-44 186,-41 192,-38"
                fill="none"
                stroke={HUD_GREEN}
                strokeWidth="1.2"
                strokeOpacity="0.85"
              />
              <text
                x="199"
                y="-36"
                fill={HUD_GREEN}
                fontSize="16.5"
                fontWeight="700"
                textAnchor="start"
                letterSpacing="0.04em"
              >
                {altitude.toFixed(0)}
              </text>

              {/* 4 Short Stacked Rows (Mirror Aligned) */}
              <text x="192" y="-7" fill={HUD_GREEN} fontSize="10.5" fontWeight="600" textAnchor="start">
                {weaponReadout}
              </text>
              <text
                x="192"
                y="12"
                fill={statusColor}
                fillOpacity={statusOpacity}
                fontSize="10.5"
                fontWeight="600"
                textAnchor="start"
              >
                {statusText}{flareReadout ? ` · ${flareReadout}` : ''}
              </text>
              <text x="192" y="31" fill={HUD_GREEN} fontSize="10.5" fontWeight="600" textAnchor="start">
                {rangeText}
              </text>
              <text x="192" y="50" fill={HUD_GREEN} fontSize="10.5" fontWeight="600" textAnchor="start">
                {killTimeText}
              </text>
            </g>

            {/* Frameless Stall Alert */}
            {ac?.stallWarning && (
              <text
                x="0"
                y="108"
                fill={HUD_RED}
                fontSize="11"
                fontWeight="700"
                textAnchor="middle"
                letterSpacing="0.24em"
                className="animate-pulse"
              >
                STALL
              </text>
            )}
          </g>
        </svg>
      </div>

      {/* Bomb Fall Line connecting exact FPM screen coordinates to CCIP pipper (cockpit camera, non-missile) */}
      {isCockpit && ccipVisible && !isGun && !isMissile && (
        <svg className="fixed inset-0 w-full h-full pointer-events-none" aria-hidden="true">
          {!isTouchDevice && (
            <defs>
              <filter id="jet-fall-line-shadow" x="-10%" y="-10%" width="120%" height="120%">
                <feDropShadow dx="0" dy="0.8" stdDeviation="0.7" floodColor="#000000" floodOpacity="0.9" />
              </filter>
            </defs>
          )}
          <line
            x1={`${fpmScreenX}%`}
            y1={`${fpmScreenY}%`}
            x2={`${ccipX}%`}
            y2={`${ccipY}%`}
            stroke={ccipInRange ? HUD_AMBER : HUD_GREEN}
            strokeOpacity="0.52"
            strokeWidth="1.15"
            strokeDasharray="5 4"
            filter={isTouchDevice ? undefined : 'url(#jet-fall-line-shadow)'}
          />
        </svg>
      )}

      {/* Projected 2D CCIP Pipper (hidden for guided missiles which use the tactical lock box) */}
      {ccipVisible && !isMissile && (
        <div
          className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none"
          style={{ left: `${ccipX}%`, top: `${ccipY}%` }}
        >
          <svg
            key={firePulseKey > 0 ? `ccip-r-${firePulseKey}` : 'ccip-idle'}
            viewBox="-20 -20 40 40"
            className={`w-10 h-10 overflow-visible ${firePulseKey > 0 ? 'reticle-recoil' : ''}`}
            aria-hidden="true"
          >
            {!isTouchDevice && (
              <defs>
                <filter id="jet-ccip-shadow" x="-25%" y="-25%" width="150%" height="150%">
                  <feDropShadow dx="0" dy="0.8" stdDeviation="0.7" floodColor="#000000" floodOpacity="0.9" />
                </filter>
              </defs>
            )}
            <g
              stroke={ccipInRange ? HUD_AMBER : HUD_GREEN}
              strokeWidth="1.35"
              fill="none"
              filter={isTouchDevice ? undefined : 'url(#jet-ccip-shadow)'}
            >
              {isGun ? (
                <>
                  <circle cx="0" cy="0" r="13" strokeDasharray="7 5" />
                  <line x1="-17" y1="0" x2="-8" y2="0" />
                  <line x1="8" y1="0" x2="17" y2="0" />
                  <line x1="0" y1="-17" x2="0" y2="-8" />
                  <line x1="0" y1="8" x2="0" y2="17" />
                  <circle cx="0" cy="0" r="1.6" fill={ccipInRange ? HUD_AMBER : HUD_GREEN} stroke="none" />
                </>
              ) : (
                <>
                  <circle cx="0" cy="0" r="11.5" />
                  <line x1="-16" y1="0" x2="-11.5" y2="0" />
                  <line x1="11.5" y1="0" x2="16" y2="0" />
                  <line x1="0" y1="-16" x2="0" y2="-11.5" />
                  <line x1="0" y1="11.5" x2="0" y2="16" />
                  <circle cx="0" cy="0" r="1.8" fill={ccipInRange ? HUD_AMBER : HUD_GREEN} stroke="none" />
                </>
              )}
            </g>
          </svg>
        </div>
      )}

      {/* AGM-65 Maverick / Guided Missile Central SEEK FOV Bracket (no target locked yet) */}
      {isMissile && lockState === 'SEEK' && (
        <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center">
          <svg viewBox="-46 -46 92 92" className="w-24 h-24 overflow-visible" aria-hidden="true">
            <g stroke={HUD_GREEN} strokeWidth="1.35" strokeOpacity="0.82" fill="none">
              <path d="M -36,-22 L -36,-36 L -22,-36" />
              <path d="M 22,-36 L 36,-36 L 36,-22" />
              <path d="M -36,22 L -36,36 L -22,36" />
              <path d="M 22,36 L 36,36 L 36,22" />
              <circle cx="0" cy="0" r="2.2" fill={HUD_GREEN} stroke="none" />
            </g>
          </svg>
          <span
            className="mt-1 text-[10px] font-mono font-bold tracking-[0.22em]"
            style={{ color: HUD_GREEN, textShadow: HUD_TEXT_SHADOW }}
          >
            SEEK
          </span>
        </div>
      )}

      {/* Projected Target Lock Box (AGM-65 ACQ / LOCK·RDY) OR Standard Target Diamond */}
      {lockScreen?.visible && (
        isMissile && (lockState === 'ACQ' || lockState === 'LOCKED') ? (
          <div
            className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            style={{ left: `${lockScreen.x}%`, top: `${lockScreen.y}%` }}
          >
            <div className="relative flex flex-col items-center">
              <span
                className="mb-1 px-1.5 py-0.5 rounded-sm bg-black/55 border text-[9px] font-mono font-bold tracking-[0.18em] leading-none whitespace-nowrap"
                style={{
                  color: HUD_AMBER,
                  borderColor: lockState === 'LOCKED' ? 'rgba(251,191,36,0.9)' : 'rgba(251,191,36,0.45)',
                  textShadow: HUD_TEXT_SHADOW,
                }}
              >
                {lockState === 'LOCKED' ? 'LOCK · RDY' : 'ACQ'}
              </span>
              {(() => {
                const half = lockState === 'LOCKED' ? 15 : 26 - Math.max(0, Math.min(1, lockProgress)) * 11;
                const corner = 7;
                return (
                  <svg
                    key={lockPulseKey > 0 ? `lk-s-${lockPulseKey}` : 'lk-idle'}
                    viewBox="-32 -32 64 64"
                    className={`w-16 h-16 overflow-visible ${lockPulseKey > 0 ? 'reticle-lock-snap' : ''}`}
                    aria-hidden="true"
                  >
                    {!isTouchDevice && (
                      <defs>
                        <filter id="jet-lock-shadow" x="-30%" y="-30%" width="160%" height="160%">
                          <feDropShadow dx="0" dy="0.8" stdDeviation="0.7" floodColor="#000000" floodOpacity="0.9" />
                        </filter>
                      </defs>
                    )}
                    <g
                      stroke={HUD_AMBER}
                      strokeWidth={lockState === 'LOCKED' ? '1.8' : '1.4'}
                      fill="none"
                      filter={isTouchDevice ? undefined : 'url(#jet-lock-shadow)'}
                    >
                      {lockState === 'LOCKED' ? (
                        <>
                          <rect x={-half} y={-half} width={half * 2} height={half * 2} />
                          <line x1={-half - 7} y1="0" x2={-half} y2="0" />
                          <line x1={half} y1="0" x2={half + 7} y2="0" />
                          <line x1="0" y1={-half - 7} x2="0" y2={-half} />
                          <line x1="0" y1={half} x2="0" y2={half + 7} />
                          <polygon points="0,-5 5,0 0,5 -5,0" strokeWidth="1.2" />
                        </>
                      ) : (
                        <>
                          <path d={`M ${-half},${-half + corner} L ${-half},${-half} L ${-half + corner},${-half}`} />
                          <path d={`M ${half - corner},${-half} L ${half},${-half} L ${half},${-half + corner}`} />
                          <path d={`M ${-half},${half - corner} L ${-half},${half} L ${-half + corner},${half}`} />
                          <path d={`M ${half - corner},${half} L ${half},${half} L ${half},${half - corner}`} />
                        </>
                      )}
                    </g>
                  </svg>
                );
              })()}
              <span
                className="mt-0.5 text-[10px] font-mono font-bold tabular-nums leading-none whitespace-nowrap"
                style={{
                  color: HUD_AMBER,
                  textShadow: HUD_TEXT_SHADOW,
                }}
              >
                {lockScreen.distanceM}m
              </span>
            </div>
          </div>
        ) : (
          <div
            className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            style={{ left: `${lockScreen.x}%`, top: `${lockScreen.y}%` }}
          >
            <div className="relative w-7 h-7">
              <svg viewBox="-14 -14 28 28" className="w-7 h-7 overflow-visible" aria-hidden="true">
                {!isTouchDevice && (
                  <defs>
                    <filter id="jet-lock-shadow" x="-30%" y="-30%" width="160%" height="160%">
                      <feDropShadow dx="0" dy="0.8" stdDeviation="0.7" floodColor="#000000" floodOpacity="0.9" />
                    </filter>
                  </defs>
                )}
                <polygon
                  points="0,-11 11,0 0,11 -11,0"
                  fill="none"
                  stroke={ccipInRange ? HUD_AMBER : HUD_GREEN}
                  strokeWidth="1.35"
                  filter={isTouchDevice ? undefined : 'url(#jet-lock-shadow)'}
                />
              </svg>
              <span
                className="absolute left-1/2 top-1/2 translate-x-[9px] translate-y-[6px] text-[10px] font-mono font-semibold tabular-nums leading-none whitespace-nowrap"
                style={{
                  color: ccipInRange ? HUD_AMBER : HUD_GREEN,
                  opacity: lockLabelOpacity,
                  textShadow: HUD_TEXT_SHADOW,
                }}
              >
                {lockScreen.distanceM}m
              </span>
            </div>
          </div>
        )
      )}

      {/* Tactical Hit-Marker (×) Flash on Target Hit / Kill */}
      {hitMarker && (
        <div
          key={`hm-${hitMarker.id}`}
          className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none reticle-hit-flash"
          style={{
            left: `${ccipVisible && !isMissile ? ccipX : lockScreen?.visible ? lockScreen.x : 50}%`,
            top: `${ccipVisible && !isMissile ? ccipY : lockScreen?.visible ? lockScreen.y : 50}%`,
          }}
        >
          <svg viewBox="-20 -20 40 40" className="w-11 h-11 overflow-visible" aria-hidden="true">
            <g stroke={hitMarker.kill ? '#f87171' : HUD_AMBER} strokeWidth="2.2" strokeLinecap="square">
              <line x1="-13" y1="-13" x2="-5" y2="-5" />
              <line x1="13" y1="-13" x2="5" y2="-5" />
              <line x1="-13" y1="13" x2="-5" y2="5" />
              <line x1="13" y1="13" x2="5" y2="5" />
            </g>
          </svg>
        </div>
      )}

      {/* Transient Bottom-Center Weapon Switch Toast */}
      {weaponToast && (
        <div
          className={`fixed bottom-14 left-1/2 -translate-x-1/2 pointer-events-none text-xs font-mono font-semibold tracking-[0.22em] uppercase whitespace-nowrap transition-opacity duration-500 ${
            weaponToast.fading ? 'opacity-0' : 'opacity-90'
          }`}
          style={{ color: HUD_GREEN, textShadow: HUD_TEXT_SHADOW }}
        >
          [ {weaponToast.text} ]
        </div>
      )}
    </div>
  );
}
