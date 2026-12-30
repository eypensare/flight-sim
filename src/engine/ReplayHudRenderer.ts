import { AIRCRAFT_CATALOG, type TelemetryData, type WeaponType } from './types';

const JET_WEAPON_SHORT: Record<WeaponType, string> = {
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

function strokeEllipseArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
  bottom: boolean,
  steps = 30
): void {
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const rad = ((startDeg + (endDeg - startDeg) * t) * Math.PI) / 180;
    const x = cx + rx * Math.sin(rad);
    const y = cy + (bottom ? ry : -ry) * Math.cos(rad);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function ellipseOutwardNormal(rx: number, ry: number, rad: number, bottom: boolean): [number, number] {
  const nx = ry * Math.sin(rad);
  const ny = (bottom ? rx : -rx) * Math.cos(rad);
  const len = Math.hypot(nx, ny) || 1;
  return [nx / len, ny / len];
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function getCardinal(headingDeg: number): string {
  const norm = ((headingDeg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(norm / 45) % 8];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  stroke = 'rgba(255,255,255,0.14)',
  fill = 'rgba(9,9,11,0.68)'
): void {
  drawRoundedRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1, r * 0.1);
  ctx.stroke();
}

export function renderHudToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  telemetry: TelemetryData
): void {
  if (telemetry.cameraMode === 'gopro' || telemetry.hudHidden) return;

  const s = height / 1080;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const pad = 28 * s;

  const aircraftId = telemetry.aircraftId ?? 'drone';
  const isJet =
    telemetry.mode === 'jet' ||
    aircraftId === 'f16c' ||
    aircraftId === 'f22a' ||
    aircraftId === 'a10c';
  const isSiha = telemetry.mode === 'siha' || aircraftId === 'mq9_reaper';
  const isKamikaze = telemetry.mode === 'kamikaze' || Boolean(telemetry.kamikaze?.active);
  const heading = ((Math.round(telemetry.headingDeg) % 360) + 360) % 360;

  ctx.save();
  ctx.textBaseline = 'middle';

  // Top-left platform badge & top-center flight time (skipped for Jet HUD so corners stay clean)
  if (!isJet) {
    const modeTag = isSiha
      ? 'MQ-9 SİHA'
      : isKamikaze
        ? 'SB-600'
        : telemetry.flightMode;
    ctx.font = `700 ${Math.round(18 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const tagW = Math.max(110 * s, ctx.measureText(modeTag).width + 26 * s);
    drawPanel(
      ctx,
      pad,
      pad,
      tagW,
      36 * s,
      6 * s,
      isSiha ? 'rgba(52,211,153,0.45)' : 'rgba(255,255,255,0.28)',
      'rgba(9,9,11,0.72)'
    );
    ctx.fillStyle = isSiha ? '#a7f3d0' : '#f4f4f5';
    ctx.textAlign = 'center';
    ctx.fillText(modeTag, pad + tagW * 0.5, pad + 18 * s);

    // Top-center flight time
    const timeText = formatTime(telemetry.flightTimeSec);
    drawPanel(ctx, cx - 58 * s, pad, 116 * s, 36 * s, 6 * s);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(20 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillText(timeText, cx, pad + 18 * s);
  }
  void AIRCRAFT_CATALOG;

  if (isJet) {
    renderJetHud(ctx, width, height, cx, cy, s, pad, telemetry, heading);
  } else if (isSiha) {
    renderSihaHud(ctx, width, height, cx, cy, s, pad, telemetry, heading);
  } else {
    renderFpvHud(ctx, width, height, cx, cy, s, pad, telemetry, heading, isKamikaze);
  }

  ctx.restore();
}

function renderJetHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  _cy: number,
  s: number,
  _pad: number,
  telemetry: TelemetryData,
  _heading: number
): void {
  const ac = telemetry.aircraft;
  const siha = telemetry.siha;
  const isCockpit = telemetry.cameraMode === 'fpv';

  const hudGreen = '#86efac';
  const hudAmber = '#fbbf24';
  const hudRed = '#f87171';

  const VIEW_W = 680;
  const VIEW_H = 420;
  const stageW = Math.min(width * 0.92, Math.max(500 * s, width * 0.50));
  const stageH = stageW * (VIEW_H / VIEW_W);
  const u = stageW / VIEW_W;
  const centerYPct = 50;
  const hudCy = height * (centerYPct / 100);

  const cageRx = 148 * u;
  const cageRy = 132 * u;
  const pitchUnit = 3.0 * u;

  const kts = ac?.airspeedKts ?? Math.round(telemetry.speedKmh / 1.852);
  const alt = Math.max(0, telemetry.altitudeM);
  const thr = Math.max(0, Math.min(100, Math.round(telemetry.throttlePct)));
  const ab = Math.max(0, Math.min(100, ac?.afterburnerPct ?? 0));
  const mach = (ac?.mach ?? 0).toFixed(2);
  const gForceVal = ac?.gForce ?? 1;
  const aoaVal = ac?.aoaDeg ?? 0;
  const clampedPitch = clamp(telemetry.pitchDeg, -55, 55);
  const rollAngleRad = (-telemetry.rollDeg * Math.PI) / 180;
  const clampedRoll = clamp(telemetry.rollDeg, -60, 60);
  const rawHeading = telemetry.headingDeg;
  const normHeading = ((rawHeading % 360) + 360) % 360;
  const displayHeading = ((Math.round(rawHeading) % 360) + 360) % 360;
  const sideslipDeg = ac?.fpm?.sideslipDeg ?? 0;

  const isGun = ac?.activeWeapon === 'gun_20mm' || ac?.activeWeapon === 'gun_30mm';
  const isMissile = ac?.activeWeapon === 'maverick' || ac?.activeWeapon === 'hellfire';
  const lockState = ac?.missileLockState ?? 'NONE';
  const ccipVisible = Boolean(ac?.ccipScreen?.visible);
  const ccipInRange = Boolean(ac?.ccipScreen?.inRange);

  const monoFont = (sizeU: number, weight = 600) =>
    `${weight} ${Math.max(5.5, sizeU * u).toFixed(1)}px ui-monospace, SFMono-Regular, Menlo, monospace`;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
  ctx.shadowBlur = 2.2 * s;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0.9 * s;
  ctx.textBaseline = 'alphabetic';

  // Shared Elliptical Orbital Frame (Left & Right Outer Perimeter Arcs)
  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = 0.30;
  ctx.lineWidth = 1.05 * u;
  strokeEllipseArc(ctx, cx, hudCy, cageRx, cageRy, -118, -48, false, 24);
  strokeEllipseArc(ctx, cx, hudCy, cageRx, cageRy, 48, 118, false, 24);
  ctx.globalAlpha = 1;

  // X Axis: 3D Spherical Meridian/Equator & Perspective-Curved Pitch Ladder
  ctx.save();
  ctx.beginPath();
  if (isCockpit) {
    ctx.ellipse(cx, hudCy, 142 * u, 120 * u, 0, 0, Math.PI * 2);
    ctx.clip();
  } else {
    ctx.ellipse(cx, hudCy, 144 * u, 122 * u, 0, 0, Math.PI * 2);
    ctx.moveTo(cx + 94 * u, hudCy + 14 * u);
    ctx.ellipse(cx, hudCy + 14 * u, 94 * u, 78 * u, 0, 0, Math.PI * 2);
    ctx.clip('evenodd');
  }

  // Subtle dashed 3D meridian & equator curves
  ctx.strokeStyle = hudGreen;
  ctx.lineWidth = 0.9 * u;
  ctx.globalAlpha = 0.18;
  ctx.setLineDash([3 * u, 5 * u]);
  ctx.save();
  ctx.translate(cx, hudCy);
  ctx.rotate(rollAngleRad);
  const equatorSag = clamp(clampedPitch * 0.55, -26, 26) * u;
  ctx.beginPath();
  ctx.moveTo(-142 * u, 0);
  ctx.quadraticCurveTo(0, equatorSag, 142 * u, 0);
  ctx.stroke();
  ctx.restore();

  const meridianCurve = clamp(-sideslipDeg * 2.4, -28, 28) * u;
  ctx.beginPath();
  ctx.moveTo(cx, hudCy - 124 * u);
  ctx.quadraticCurveTo(cx + meridianCurve, hudCy, cx, hudCy + 124 * u);
  ctx.stroke();
  ctx.setLineDash([]);

  // Pitch ladder rungs
  ctx.save();
  ctx.translate(cx, hudCy);
  ctx.rotate(rollAngleRad);
  ctx.font = monoFont(8, 600);
  ctx.fillStyle = hudGreen;
  const pitchAngles = [0, 10, 20, 30, 40, 50, -10, -20, -30, -40, -50];
  for (const deg of pitchAngles) {
    const yRelUnit = (clampedPitch - deg) * 3.0;
    if (Math.abs(yRelUnit) > 132) continue;

    const sphereScale = Math.sqrt(Math.max(0.30, 1 - Math.min(0.92, (yRelUnit / 142) ** 2)));
    const edgeDropUnit = -yRelUnit * 0.11;

    let xInUnit: number;
    let xOutUnit: number;
    if (isCockpit) {
      if (deg === 0) {
        xInUnit = 26;
        xOutUnit = 108 * sphereScale;
      } else {
        xInUnit = 22;
        xOutUnit = (Math.abs(deg) === 20 ? 64 : 56) * sphereScale;
      }
    } else {
      xInUnit = 96 * Math.max(0.82, sphereScale);
      xOutUnit = (deg === 0 ? 136 : 124) * sphereScale;
    }
    if (xOutUnit - xInUnit < 10) continue;

    const xIn = xInUnit * u;
    const xOut = xOutUnit * u;
    const midX = (xIn + xOut) * 0.5;
    const yRel = yRelUnit * u;
    const midY = (yRelUnit + edgeDropUnit * 0.35) * u;
    const endY = (yRelUnit + edgeDropUnit) * u;
    const isHorizon = deg === 0;
    const isNeg = deg < 0;

    ctx.globalAlpha = isHorizon ? 0.92 : Math.abs(deg) >= 40 ? 0.62 : 0.84;
    ctx.strokeStyle = hudGreen;
    ctx.lineWidth = (isHorizon ? 1.45 : 1.2) * u;
    ctx.setLineDash(isNeg ? [5 * u, 3 * u] : []);

    ctx.beginPath();
    ctx.moveTo(-xOut, endY);
    ctx.quadraticCurveTo(-midX, midY, -xIn, yRel);
    ctx.moveTo(xIn, yRel);
    ctx.quadraticCurveTo(midX, midY, xOut, endY);
    ctx.stroke();
    ctx.setLineDash([]);

    if (isHorizon) {
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.moveTo(-xOut, endY);
      ctx.lineTo(-xOut, endY + 4 * u);
      ctx.moveTo(xOut, endY);
      ctx.lineTo(xOut, endY + 4 * u);
      ctx.stroke();
    } else {
      const hookDir = (deg > 0 ? 6.5 : -6.5) * u;
      const outerDir = (deg > 0 ? 3.5 : -3.5) * u;
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.moveTo(-xIn, yRel);
      ctx.lineTo(-xIn, yRel + hookDir);
      ctx.moveTo(xIn, yRel);
      ctx.lineTo(xIn, yRel + hookDir);
      ctx.stroke();

      ctx.lineWidth = 1.0 * u;
      ctx.beginPath();
      ctx.moveTo(-xOut, endY);
      ctx.lineTo(-xOut, endY + outerDir);
      ctx.moveTo(xOut, endY);
      ctx.lineTo(xOut, endY + outerDir);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.fillText(String(Math.abs(deg)), -xOut - 5 * u, endY + 2.8 * u);
      ctx.textAlign = 'left';
      ctx.fillText(String(Math.abs(deg)), xOut + 5 * u, endY + 2.8 * u);
    }
  }
  ctx.restore();
  ctx.restore();

  // Y Axis: Top Elliptical Heading Compass Arc
  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 1.1 * u;
  strokeEllipseArc(ctx, cx, hudCy, cageRx, cageRy, -46, 46, false, 30);

  const hdgBase = Math.floor(normHeading / 5) * 5;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (let d = -40; d <= 40; d += 5) {
    const val = ((hdgBase + d) % 360 + 360) % 360;
    const diff = ((val - normHeading + 540) % 360) - 180;
    if (Math.abs(diff) > 35.5) continue;

    const isMajor = val % 10 === 0;
    const thetaDeg = (diff / 35) * 46;
    const rad = (thetaDeg * Math.PI) / 180;
    const px = cx + cageRx * Math.sin(rad);
    const py = hudCy - cageRy * Math.cos(rad);
    const [nx, ny] = ellipseOutwardNormal(cageRx, cageRy, rad, false);
    const tickLen = (isMajor ? 6.5 : 3.8) * u;

    ctx.globalAlpha = isMajor ? 0.85 : 0.45;
    ctx.lineWidth = (isMajor ? 1.25 : 0.95) * u;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + nx * tickLen, py + ny * tickLen);
    ctx.stroke();

    if (isMajor) {
      const lx = cx + (cageRx + 14 * u) * Math.sin(rad);
      const ly = hudCy - (cageRy + 14 * u) * Math.cos(rad);
      const isCardinal = val % 90 === 0;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(((thetaDeg * 0.62) * Math.PI) / 180);
      ctx.globalAlpha = isCardinal ? 0.98 : 0.80;
      ctx.fillStyle = hudGreen;
      ctx.font = monoFont(8.5, isCardinal ? 700 : 600);
      ctx.fillText(getCardinalShort(val), 0, 0);
      ctx.restore();
    }
  }

  // Gray Zone Warfare Tactical Target Waypoint Pin riding outer upper edge of compass arc
  if (siha && siha.targetsRemaining > 0) {
    const rawBearingDeg = siha.bearingDeg;
    const inArc = Math.abs(rawBearingDeg) <= 35;
    const bThetaDeg = (clamp(rawBearingDeg, -35, 35) / 35) * 46;
    const bRad = (bThetaDeg * Math.PI) / 180;
    const arcX = cx + cageRx * Math.sin(bRad);
    const arcY = hudCy - cageRy * Math.cos(bRad);
    const [bNx, bNy] = ellipseOutwardNormal(cageRx, cageRy, bRad, false);
    const centerAvoid = Math.max(0, 1 - Math.abs(bThetaDeg) / 13) * 12;
    const labelDist = (23 + centerAvoid) * u;
    const lx = arcX + bNx * labelDist;
    const ly = arcY + bNy * labelDist;
    const distText = formatPinDistance(siha.distanceM);
    const offLeft = !inArc && rawBearingDeg < -35;
    const offRight = !inArc && rawBearingDeg > 35;

    ctx.save();
    ctx.translate(arcX, arcY);
    ctx.rotate(((bThetaDeg * 0.68) * Math.PI) / 180);
    ctx.strokeStyle = hudAmber;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.0 * u;
    ctx.beginPath();
    ctx.moveTo(0, -1 * u);
    ctx.lineTo(0, -14 * u);
    ctx.stroke();

    ctx.globalAlpha = inArc ? 0.96 : 0.78;
    ctx.fillStyle = hudAmber;
    ctx.strokeStyle = '#0a0a0a';
    ctx.lineWidth = 0.65 * u;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -1.5 * u);
    ctx.lineTo(-4.2 * u, -9.5 * u);
    ctx.lineTo(-1.5 * u, -8.2 * u);
    ctx.lineTo(-1.5 * u, -13.2 * u);
    ctx.lineTo(1.5 * u, -13.2 * u);
    ctx.lineTo(1.5 * u, -8.2 * u);
    ctx.lineTo(4.2 * u, -9.5 * u);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.globalAlpha = inArc ? 0.98 : 0.95;
    ctx.fillStyle = hudAmber;
    ctx.font = monoFont(8.8, 700);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      offLeft ? `◂ ${distText}` : offRight ? `${distText} ▸` : distText,
      lx,
      ly
    );

    if (offLeft) {
      ctx.font = monoFont(11, 700);
      ctx.textAlign = 'right';
      ctx.fillText('◂', arcX - 11 * u, arcY + 2 * u);
    } else if (offRight) {
      ctx.font = monoFont(11, 700);
      ctx.textAlign = 'left';
      ctx.fillText('▸', arcX + 11 * u, arcY + 2 * u);
    }
  }

  // Center heading lubber triangle & frameless readout
  ctx.globalAlpha = 1;
  ctx.fillStyle = hudGreen;
  ctx.beginPath();
  ctx.moveTo(cx, hudCy - 133 * u);
  ctx.lineTo(cx - 3.5 * u, hudCy - 139 * u);
  ctx.lineTo(cx + 3.5 * u, hudCy - 139 * u);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 1 * u;
  ctx.beginPath();
  ctx.moveTo(cx - 22 * u, hudCy - 160 * u);
  ctx.lineTo(cx - 17 * u, hudCy - 160 * u);
  ctx.moveTo(cx + 17 * u, hudCy - 160 * u);
  ctx.lineTo(cx + 22 * u, hudCy - 160 * u);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.textBaseline = 'alphabetic';
  ctx.font = monoFont(11, 700);
  ctx.textAlign = 'center';
  ctx.fillText(`${String(displayHeading).padStart(3, '0')}°`, cx, hudCy - 156 * u);

  // Z Axis: Bottom Elliptical Bank Arc
  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = 0.40;
  ctx.lineWidth = 1.05 * u;
  strokeEllipseArc(ctx, cx, hudCy, cageRx, cageRy, -60, 60, true, 32);

  for (const deg of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const rad = (deg * Math.PI) / 180;
    const px = cx + cageRx * Math.sin(rad);
    const py = hudCy + cageRy * Math.cos(rad);
    const [nx, ny] = ellipseOutwardNormal(cageRx, cageRy, rad, true);
    const absDeg = Math.abs(deg);
    const isMajor = deg === 0 || absDeg === 30 || absDeg === 60;
    const isMid = absDeg === 45;
    const tickLen = (isMajor ? 7 : isMid ? 5.5 : 4) * u;

    ctx.globalAlpha = isMajor ? 0.85 : isMid ? 0.72 : 0.52;
    ctx.lineWidth = (isMajor ? 1.3 : isMid ? 1.15 : 1.0) * u;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + nx * tickLen, py + ny * tickLen);
    ctx.stroke();

    if (isMid) {
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 0.9 * u;
      ctx.beginPath();
      ctx.moveTo(px + nx * 8.5 * u, py + ny * 8.5 * u);
      ctx.lineTo(px + (nx * 6.5 - ny * 2) * u, py + (ny * 6.5 + nx * 2) * u);
      ctx.lineTo(px + nx * 4.5 * u, py + ny * 4.5 * u);
      ctx.lineTo(px + (nx * 6.5 + ny * 2) * u, py + (ny * 6.5 - nx * 2) * u);
      ctx.closePath();
      ctx.stroke();
    }
  }

  // Moving roll pointer triangle
  const rRad = (clampedRoll * Math.PI) / 180;
  const [rNx, rNy] = ellipseOutwardNormal(cageRx, cageRy, rRad, true);
  const rPx = cx + cageRx * Math.sin(rRad);
  const rPy = hudCy + cageRy * Math.cos(rRad);
  const rTanX = -rNy;
  const rTanY = rNx;
  ctx.globalAlpha = 1;
  ctx.fillStyle = hudGreen;
  ctx.beginPath();
  ctx.moveTo(rPx - rNx * 1.5 * u, rPy - rNy * 1.5 * u);
  ctx.lineTo(rPx - rNx * 8.5 * u + rTanX * 3.8 * u, rPy - rNy * 8.5 * u + rTanY * 3.8 * u);
  ctx.lineTo(rPx - rNx * 8.5 * u - rTanX * 3.8 * u, rPy - rNy * 8.5 * u - rTanY * 3.8 * u);
  ctx.closePath();
  ctx.fill();

  // Fixed nose waterline boresight cross (cockpit or active gun)
  if (isCockpit || isGun) {
    ctx.strokeStyle = hudGreen;
    ctx.globalAlpha = isGun ? 0.5 : 0.38;
    ctx.lineWidth = 1.0 * u;
    ctx.beginPath();
    ctx.moveTo(cx - 8 * u, hudCy);
    ctx.lineTo(cx - 2.5 * u, hudCy);
    ctx.moveTo(cx + 2.5 * u, hudCy);
    ctx.lineTo(cx + 8 * u, hudCy);
    ctx.moveTo(cx, hudCy - 8 * u);
    ctx.lineTo(cx, hudCy - 2.5 * u);
    ctx.moveTo(cx, hudCy + 2.5 * u);
    ctx.lineTo(cx, hudCy + 8 * u);
    ctx.stroke();
  }

  // Velocity-Vector Flight Path Marker (FPM ─○─)
  const fpmAz = ac?.fpm?.azDeg ?? 0;
  const fpmEl = ac?.fpm?.elDeg ?? (isCockpit ? -aoaVal : telemetry.pitchDeg - aoaVal);
  let rawFpmX = 0;
  let rawFpmY = 0;
  if (isCockpit) {
    rawFpmX = fpmAz * 3.0;
    rawFpmY = -fpmEl * 3.0;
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
  const normFpmR = Math.hypot(rawFpmX / 114, rawFpmY / 98);
  const fpmScale = normFpmR > 0.001 ? Math.tanh(normFpmR) / normFpmR : 1;
  const fpmXUnit = rawFpmX * fpmScale;
  const fpmYUnit = rawFpmY * fpmScale;
  const fpmCanvasX = cx + fpmXUnit * u;
  const fpmCanvasY = hudCy + fpmYUnit * u;

  let fpmAlpha = 0.94;
  if (!isCockpit) {
    const bodyDist = Math.hypot(fpmXUnit / 76, (fpmYUnit - 16) / 54);
    fpmAlpha = bodyDist < 1 ? 0.30 + 0.62 * (bodyDist * bodyDist) : 0.92;
  }
  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = fpmAlpha;
  ctx.lineWidth = 1.4 * u;
  ctx.beginPath();
  ctx.arc(fpmCanvasX, fpmCanvasY, 6 * u, 0, Math.PI * 2);
  ctx.moveTo(fpmCanvasX - 17 * u, fpmCanvasY);
  ctx.lineTo(fpmCanvasX - 6 * u, fpmCanvasY);
  ctx.moveTo(fpmCanvasX + 6 * u, fpmCanvasY);
  ctx.lineTo(fpmCanvasX + 17 * u, fpmCanvasY);
  ctx.moveTo(fpmCanvasX, fpmCanvasY - 6 * u);
  ctx.lineTo(fpmCanvasX, fpmCanvasY - 12 * u);
  ctx.stroke();

  // LEFT CENTER BLOCK: Vertical Speed Tape + [ KTS ] + 4 Stacked Rows
  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1.05 * u;
  ctx.beginPath();
  ctx.moveTo(cx - 162 * u, hudCy - 100 * u);
  ctx.lineTo(cx - 162 * u, hudCy + 20 * u);
  ctx.moveTo(cx - 166 * u, hudCy - 100 * u);
  ctx.lineTo(cx - 162 * u, hudCy - 100 * u);
  ctx.moveTo(cx - 166 * u, hudCy + 20 * u);
  ctx.lineTo(cx - 162 * u, hudCy + 20 * u);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - 188 * u, hudCy - 100 * u, 30 * u, 120 * u);
  ctx.clip();
  ctx.font = monoFont(8, 600);
  ctx.fillStyle = hudGreen;
  ctx.textAlign = 'right';
  const ktsBase = Math.floor(kts / 20) * 20;
  for (let v = ktsBase - 80; v <= ktsBase + 80; v += 20) {
    if (v < 0) continue;
    const y = hudCy + (-40 + (kts - v) * 0.95) * u;
    const isMajor = v % 40 === 0;
    ctx.globalAlpha = isMajor ? 0.78 : 0.42;
    ctx.lineWidth = (isMajor ? 1.15 : 0.9) * u;
    ctx.beginPath();
    ctx.moveTo(cx - (isMajor ? 168.5 : 165.8) * u, y);
    ctx.lineTo(cx - 162 * u, y);
    ctx.stroke();
    if (isMajor) {
      ctx.globalAlpha = 0.65;
      ctx.fillText(String(v), cx - 171 * u, y + 2.8 * u);
    }
  }
  ctx.restore();

  ctx.globalAlpha = 0.78;
  ctx.fillStyle = hudGreen;
  ctx.font = monoFont(8.5, 600);
  ctx.textAlign = 'right';
  ctx.fillText('KTS', cx - 192 * u, hudCy - 60 * u);

  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = hudGreen;
  ctx.lineWidth = 1.2 * u;
  ctx.strokeRect(cx - 264 * u, hudCy - 55 * u, 72 * u, 28 * u);
  ctx.beginPath();
  ctx.moveTo(cx - 192 * u, hudCy - 44 * u);
  ctx.lineTo(cx - 186 * u, hudCy - 41 * u);
  ctx.lineTo(cx - 192 * u, hudCy - 38 * u);
  ctx.stroke();

  ctx.globalAlpha = 1;
  ctx.font = monoFont(16.5, 700);
  ctx.fillText(String(kts).padStart(3, '0'), cx - 199 * u, hudCy - 36 * u);

  ctx.font = monoFont(10.5, 600);
  ctx.fillStyle = hudGreen;
  ctx.fillText(`M ${mach}`, cx - 192 * u, hudCy - 7 * u);

  // Inline thin throttle/AB bar
  ctx.globalAlpha = 0.65;
  ctx.strokeStyle = hudGreen;
  ctx.lineWidth = 0.9 * u;
  ctx.strokeRect(cx - 274 * u, hudCy + 8.5 * u, 26 * u, 3.5 * u);
  ctx.globalAlpha = 0.75;
  ctx.strokeStyle = hudAmber;
  ctx.lineWidth = 0.8 * u;
  ctx.beginPath();
  ctx.moveTo(cx + (-274 + 26 * 0.8) * u, hudCy + 7.5 * u);
  ctx.lineTo(cx + (-274 + 26 * 0.8) * u, hudCy + 13 * u);
  ctx.stroke();
  ctx.globalAlpha = 0.88;
  ctx.fillStyle = ab > 5 ? hudAmber : hudGreen;
  ctx.fillRect(cx - 274 * u, hudCy + 8.5 * u, (thr / 100) * 26 * u, 3.5 * u);

  ctx.globalAlpha = 1;
  ctx.fillStyle = ab > 5 ? hudAmber : hudGreen;
  ctx.fillText(`${ab > 5 ? 'AB' : 'THR'} ${thr}%`, cx - 192 * u, hudCy + 12 * u);

  ctx.fillStyle = gForceVal >= 7.5 ? hudRed : gForceVal >= 5.5 ? hudAmber : hudGreen;
  ctx.fillText(`G ${gForceVal.toFixed(1)}`, cx - 192 * u, hudCy + 31 * u);

  ctx.fillStyle = Math.abs(aoaVal) >= 18 ? hudRed : Math.abs(aoaVal) >= 13 ? hudAmber : hudGreen;
  ctx.fillText(`α ${aoaVal.toFixed(1)}°`, cx - 192 * u, hudCy + 50 * u);

  // RIGHT CENTER BLOCK (Mirror): Vertical Altitude Tape + [ ALT ] + 4 Stacked Rows
  ctx.strokeStyle = hudGreen;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1.05 * u;
  ctx.beginPath();
  ctx.moveTo(cx + 162 * u, hudCy - 100 * u);
  ctx.lineTo(cx + 162 * u, hudCy + 20 * u);
  ctx.moveTo(cx + 162 * u, hudCy - 100 * u);
  ctx.lineTo(cx + 166 * u, hudCy - 100 * u);
  ctx.moveTo(cx + 162 * u, hudCy + 20 * u);
  ctx.lineTo(cx + 166 * u, hudCy + 20 * u);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.rect(cx + 158 * u, hudCy - 100 * u, 30 * u, 120 * u);
  ctx.clip();
  ctx.font = monoFont(8, 600);
  ctx.fillStyle = hudGreen;
  ctx.textAlign = 'left';
  const altBase = Math.floor(alt / 50) * 50;
  for (let v = altBase - 200; v <= altBase + 200; v += 50) {
    if (v < 0) continue;
    const y = hudCy + (-40 + (alt - v) * 0.48) * u;
    const isMajor = v % 100 === 0;
    ctx.globalAlpha = isMajor ? 0.78 : 0.42;
    ctx.lineWidth = (isMajor ? 1.15 : 0.9) * u;
    ctx.beginPath();
    ctx.moveTo(cx + 162 * u, y);
    ctx.lineTo(cx + (isMajor ? 168.5 : 165.8) * u, y);
    ctx.stroke();
    if (isMajor) {
      ctx.globalAlpha = 0.65;
      ctx.fillText(String(v), cx + 171 * u, y + 2.8 * u);
    }
  }
  ctx.restore();

  ctx.globalAlpha = 0.78;
  ctx.fillStyle = hudGreen;
  ctx.font = monoFont(8.5, 600);
  ctx.textAlign = 'left';
  ctx.fillText('ALT', cx + 192 * u, hudCy - 60 * u);

  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = hudGreen;
  ctx.lineWidth = 1.2 * u;
  ctx.strokeRect(cx + 192 * u, hudCy - 55 * u, 72 * u, 28 * u);
  ctx.beginPath();
  ctx.moveTo(cx + 192 * u, hudCy - 44 * u);
  ctx.lineTo(cx + 186 * u, hudCy - 41 * u);
  ctx.lineTo(cx + 192 * u, hudCy - 38 * u);
  ctx.stroke();

  ctx.globalAlpha = 1;
  ctx.font = monoFont(16.5, 700);
  ctx.fillText(alt.toFixed(0), cx + 199 * u, hudCy - 36 * u);

  let weaponReadout = 'NO WPN';
  if (ac?.activeWeapon) {
    const slot = ac.weapons?.find((w) => w.id === ac.activeWeapon);
    const tag = JET_WEAPON_SHORT[ac.activeWeapon] ?? ac.activeWeapon.toUpperCase();
    weaponReadout = slot ? `${tag} ${slot.ammo}` : tag;
  }

  const flareSuffix = ac?.flareAmmo !== undefined ? ` · FLR ${ac.flareAmmo}` : '';
  let statusText = 'ARM';
  let statusColor = hudGreen;
  let statusAlpha = 0.92;
  if (ac?.stallWarning) {
    statusText = 'STALL';
    statusColor = hudRed;
  } else if (!telemetry.motorsArmed) {
    statusText = 'SAFE';
    statusColor = hudGreen;
    statusAlpha = 0.7;
  } else if (isMissile) {
    if (lockState === 'LOCKED') {
      statusText = 'LOCK RDY';
      statusColor = hudAmber;
    } else if (lockState === 'ACQ') {
      statusText = 'ACQ...';
      statusColor = hudAmber;
    } else {
      statusText = 'SEEK';
      statusColor = hudGreen;
    }
  } else if (ccipVisible && ccipInRange) {
    statusText = 'IN RNG';
    statusColor = hudAmber;
  }

  const hasTargets = (siha?.targetsRemaining ?? 0) > 0 || Boolean(ac?.lockedTargetScreen?.visible);
  const nearestRangeM =
    siha && siha.targetsRemaining > 0 ? siha.distanceM : ac?.lockedTargetScreen?.distanceM;
  const rangeText = hasTargets && nearestRangeM !== undefined ? `R ${nearestRangeM}m` : 'R ---m';
  const killTimeText = `İMHA ${siha?.destroyedCount ?? 0}/${siha?.targetsTotal ?? 0} · ${formatTime(telemetry.flightTimeSec)}`;

  ctx.font = monoFont(10.5, 600);
  ctx.fillStyle = hudGreen;
  ctx.fillText(weaponReadout, cx + 192 * u, hudCy - 7 * u);

  ctx.globalAlpha = statusAlpha;
  ctx.fillStyle = statusColor;
  ctx.fillText(`${statusText}${flareSuffix}`, cx + 192 * u, hudCy + 12 * u);

  ctx.globalAlpha = 1;
  ctx.fillStyle = hudGreen;
  ctx.fillText(rangeText, cx + 192 * u, hudCy + 31 * u);
  ctx.fillText(killTimeText, cx + 192 * u, hudCy + 50 * u);

  // Frameless Stall Alert
  if (ac?.stallWarning) {
    ctx.fillStyle = hudRed;
    ctx.textAlign = 'center';
    ctx.font = monoFont(11, 700);
    ctx.fillText('STALL', cx, hudCy + 108 * u);
  }

  // Projected CCIP Reticle & Bomb Fall Line (hidden for guided missiles)
  if (ac?.ccipScreen?.visible && !isMissile) {
    const ccx = (ac.ccipScreen.x / 100) * width;
    const ccy = (ac.ccipScreen.y / 100) * height;
    const ccipColor = ac.ccipScreen.inRange ? hudAmber : hudGreen;
    ctx.strokeStyle = ccipColor;

    if (isCockpit && !isGun) {
      ctx.globalAlpha = 0.52;
      ctx.lineWidth = 1.15 * u;
      ctx.setLineDash([5 * u, 4 * u]);
      ctx.beginPath();
      ctx.moveTo(fpmCanvasX, fpmCanvasY);
      ctx.lineTo(ccx, ccy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.35 * u;
    if (isGun) {
      ctx.setLineDash([7 * u, 5 * u]);
      ctx.beginPath();
      ctx.arc(ccx, ccy, 13 * u, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(ccx - 17 * u, ccy);
      ctx.lineTo(ccx - 8 * u, ccy);
      ctx.moveTo(ccx + 8 * u, ccy);
      ctx.lineTo(ccx + 17 * u, ccy);
      ctx.moveTo(ccx, ccy - 17 * u);
      ctx.lineTo(ccx, ccy - 8 * u);
      ctx.moveTo(ccx, ccy + 8 * u);
      ctx.lineTo(ccx, ccy + 17 * u);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(ccx, ccy, 11.5 * u, 0, Math.PI * 2);
      ctx.moveTo(ccx - 16 * u, ccy);
      ctx.lineTo(ccx - 11.5 * u, ccy);
      ctx.moveTo(ccx + 11.5 * u, ccy);
      ctx.lineTo(ccx + 16 * u, ccy);
      ctx.moveTo(ccx, ccy - 16 * u);
      ctx.lineTo(ccx, ccy - 11.5 * u);
      ctx.moveTo(ccx, ccy + 11.5 * u);
      ctx.lineTo(ccx, ccy + 16 * u);
      ctx.stroke();
    }
    ctx.fillStyle = ccipColor;
    ctx.beginPath();
    ctx.arc(ccx, ccy, 1.8 * u, 0, Math.PI * 2);
    ctx.fill();
  }

  // Missile Target Lock Box (LOCK · RDY) OR Standard Target Diamond
  if (ac?.lockedTargetScreen?.visible) {
    const lxPct = ac.lockedTargetScreen.x;
    const lyPct = ac.lockedTargetScreen.y;
    const lx = (lxPct / 100) * width;
    const ly = (lyPct / 100) * height;

    if (isMissile && (lockState === 'ACQ' || lockState === 'LOCKED')) {
      const half = 15 * u;
      ctx.globalAlpha = 0.96;
      ctx.strokeStyle = hudAmber;
      ctx.lineWidth = 1.75 * u;
      ctx.strokeRect(lx - half, ly - half, half * 2, half * 2);
      ctx.beginPath();
      ctx.moveTo(lx - half - 7 * u, ly);
      ctx.lineTo(lx - half, ly);
      ctx.moveTo(lx + half, ly);
      ctx.lineTo(lx + half + 7 * u, ly);
      ctx.moveTo(lx, ly - half - 7 * u);
      ctx.lineTo(lx, ly - half);
      ctx.moveTo(lx, ly + half);
      ctx.lineTo(lx, ly + half + 7 * u);
      ctx.stroke();

      ctx.fillStyle = hudAmber;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.font = monoFont(9, 700);
      ctx.fillText(lockState === 'LOCKED' ? 'LOCK · RDY' : 'ACQ', lx, ly - half - 9 * u);
      ctx.textBaseline = 'top';
      ctx.font = monoFont(10, 700);
      ctx.fillText(`${ac.lockedTargetScreen.distanceM}m`, lx, ly + half + 9 * u);
    } else {
      const lockColor = ccipInRange ? hudAmber : hudGreen;

      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = lockColor;
      ctx.lineWidth = 1.35 * u;
      ctx.beginPath();
      ctx.moveTo(lx, ly - 11 * u);
      ctx.lineTo(lx + 11 * u, ly);
      ctx.lineTo(lx, ly + 11 * u);
      ctx.lineTo(lx - 11 * u, ly);
      ctx.closePath();
      ctx.stroke();

      const distFromReticle = Math.hypot(lxPct - 50, lyPct - centerYPct);
      const labelAlpha =
        distFromReticle <= 5
          ? 0.43
          : distFromReticle < 11
            ? 0.43 + ((distFromReticle - 5) / 6) * 0.49
            : 0.92;
      ctx.globalAlpha = labelAlpha;
      ctx.fillStyle = lockColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = monoFont(10, 600);
      ctx.fillText(`${ac.lockedTargetScreen.distanceM}m`, lx + 9 * u, ly + 6 * u);
    }
  }

  ctx.restore();
  void pitchUnit;
}

function renderSihaHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  cy: number,
  s: number,
  pad: number,
  telemetry: TelemetryData,
  heading: number
): void {
  const ac = telemetry.aircraft;
  const kts = ac?.airspeedKts ?? Math.round(telemetry.speedKmh / 1.852);
  const alt = Math.max(0, telemetry.altitudeM);
  const isGimbal = telemetry.cameraMode === 'gimbal';
  const accent = ac?.flirEnabled ? '#ffffff' : '#6ee7b7';

  // Top-right compass
  drawPanel(ctx, width - pad - 110 * s, pad, 110 * s, 36 * s, 6 * s);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = `700 ${Math.round(16 * s)}px ui-monospace, monospace`;
  ctx.fillText(`${String(heading).padStart(3, '0')}° ${getCardinal(heading)}`, width - pad - 55 * s, pad + 18 * s);

  // Left IAS / Mode panel
  drawPanel(ctx, pad, cy - 90 * s, 148 * s, 180 * s, 10 * s);
  ctx.fillStyle = '#6ee7b7';
  ctx.textAlign = 'left';
  ctx.font = `600 ${Math.round(13 * s)}px ui-monospace, monospace`;
  ctx.fillText('IAS', pad + 18 * s, cy - 55 * s);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(32 * s)}px ui-monospace, monospace`;
  ctx.fillText(`${String(kts).padStart(3, '0')}`, pad + 18 * s, cy - 22 * s);
  ctx.fillStyle = '#a7f3d0';
  ctx.font = `600 ${Math.round(14 * s)}px ui-monospace, monospace`;
  ctx.fillText(`THR ${Math.round(telemetry.throttlePct)}%`, pad + 18 * s, cy + 20 * s);
  ctx.fillText(ac?.sihaFlightMode ?? 'CRUISE', pad + 18 * s, cy + 52 * s);

  // Right ALT panel
  drawPanel(ctx, width - pad - 138 * s, cy - 90 * s, 138 * s, 180 * s, 10 * s);
  ctx.fillStyle = '#6ee7b7';
  ctx.textAlign = 'right';
  ctx.font = `600 ${Math.round(13 * s)}px ui-monospace, monospace`;
  ctx.fillText('ALT (m)', width - pad - 18 * s, cy - 55 * s);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(32 * s)}px ui-monospace, monospace`;
  ctx.fillText(alt.toFixed(0), width - pad - 18 * s, cy - 22 * s);
  ctx.fillStyle = '#a7f3d0';
  ctx.font = `600 ${Math.round(14 * s)}px ui-monospace, monospace`;
  ctx.fillText(`AOA ${(ac?.aoaDeg ?? 0).toFixed(1)}°`, width - pad - 18 * s, cy + 24 * s);

  if (isGimbal) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.0 * s;
    ctx.beginPath();
    ctx.arc(cx, cy, 56 * s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 120 * s, cy);
    ctx.lineTo(cx - 28 * s, cy);
    ctx.moveTo(cx + 28 * s, cy);
    ctx.lineTo(cx + 120 * s, cy);
    ctx.moveTo(cx, cy - 105 * s);
    ctx.lineTo(cx, cy - 28 * s);
    ctx.moveTo(cx, cy + 28 * s);
    ctx.lineTo(cx, cy + 105 * s);
    ctx.stroke();
    ctx.fillStyle = ac?.laserActive ? '#ff4444' : accent;
    ctx.beginPath();
    ctx.arc(cx, cy, 3 * s, 0, Math.PI * 2);
    ctx.fill();

    const gLabel = `${ac?.flirEnabled ? 'FLIR WHOT' : 'EO OPTIC'} · ${ac?.gimbalZoom ?? 1}X${ac?.laserActive ? ` · LSR ${ac.laserTargetDistM ?? 0}m` : ''}`;
    drawPanel(ctx, cx - 140 * s, cy + 120 * s, 280 * s, 30 * s, 6 * s, 'rgba(52,211,153,0.45)', 'rgba(9,9,11,0.8)');
    ctx.fillStyle = '#d1fae5';
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.round(13 * s)}px ui-monospace, monospace`;
    ctx.fillText(gLabel, cx, cy + 135 * s);
  } else if (ac?.ccipScreen?.visible) {
    const ccx = (ac.ccipScreen.x / 100) * width;
    const ccy = (ac.ccipScreen.y / 100) * height;
    ctx.strokeStyle = ac.ccipScreen.inRange ? '#fb923c' : '#6ee7b7';
    ctx.lineWidth = 2.4 * s;
    ctx.beginPath();
    ctx.arc(ccx, ccy, 18 * s, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function renderFpvHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  cy: number,
  s: number,
  pad: number,
  telemetry: TelemetryData,
  heading: number,
  isKamikaze: boolean
): void {
  const speed = Math.max(0, Math.round(telemetry.speedKmh));
  const alt = Math.max(0, telemetry.altitudeM);
  const thr = Math.max(0, Math.min(100, Math.round(telemetry.throttlePct)));

  // Top-right compass
  drawPanel(ctx, width - pad - 110 * s, pad, 110 * s, 36 * s, 6 * s);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = `700 ${Math.round(16 * s)}px ui-monospace, monospace`;
  ctx.fillText(`${String(heading).padStart(3, '0')}° ${getCardinal(heading)}`, width - pad - 55 * s, pad + 18 * s);

  if (isKamikaze && telemetry.kamikaze) {
    const k = telemetry.kamikaze;
    const text = `DIST ${k.distanceM}m  ·  HEDEF ${k.destroyedCount}/${k.targetCount}  ·  DRONE: ${k.dronesRemaining}/${k.dronesTotal}`;
    ctx.font = `700 ${Math.round(14 * s)}px ui-monospace, monospace`;
    const bw = ctx.measureText(text).width + 36 * s;
    drawPanel(ctx, cx - bw * 0.5, pad + 46 * s, bw, 32 * s, 6 * s, 'rgba(251,146,60,0.45)', 'rgba(9,9,11,0.78)');
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(text, cx, pad + 62 * s);
  }

  // Left Speed & Throttle
  drawPanel(ctx, pad, cy - 82 * s, 148 * s, 164 * s, 10 * s);
  ctx.fillStyle = '#d4d4d8';
  ctx.textAlign = 'left';
  ctx.font = `600 ${Math.round(12 * s)}px ui-monospace, monospace`;
  ctx.fillText('SPD', pad + 18 * s, cy - 42 * s);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(32 * s)}px ui-monospace, monospace`;
  ctx.fillText(String(speed).padStart(3, '0'), pad + 18 * s, cy - 6 * s);
  ctx.fillStyle = '#d4d4d8';
  ctx.font = `600 ${Math.round(14 * s)}px ui-monospace, monospace`;
  ctx.fillText(`THR ${thr}%`, pad + 18 * s, cy + 40 * s);

  // Right Altitude
  drawPanel(ctx, width - pad - 134 * s, cy - 82 * s, 134 * s, 164 * s, 10 * s);
  ctx.fillStyle = '#d4d4d8';
  ctx.textAlign = 'right';
  ctx.font = `600 ${Math.round(12 * s)}px ui-monospace, monospace`;
  ctx.fillText('ALT (m)', width - pad - 18 * s, cy - 42 * s);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(32 * s)}px ui-monospace, monospace`;
  ctx.fillText(alt.toFixed(1), width - pad - 18 * s, cy - 6 * s);
  ctx.fillStyle = '#d4d4d8';
  ctx.font = `600 ${Math.round(14 * s)}px ui-monospace, monospace`;
  ctx.fillText(`HDG ${String(heading).padStart(3, '0')}°`, width - pad - 18 * s, cy + 40 * s);

  // Artificial horizon in FPV camera
  if (telemetry.cameraMode === 'fpv') {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((-telemetry.rollDeg * Math.PI) / 180);
    ctx.translate(0, Math.max(-50, Math.min(50, telemetry.pitchDeg)) * 3.8 * s);
    ctx.strokeStyle = 'rgba(241,245,249,0.85)';
    ctx.lineWidth = 2.0 * s;
    ctx.beginPath();
    ctx.moveTo(-110 * s, 0);
    ctx.lineTo(-30 * s, 0);
    ctx.moveTo(30 * s, 0);
    ctx.lineTo(110 * s, 0);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 2.2 * s;
    ctx.beginPath();
    ctx.moveTo(cx - 26 * s, cy);
    ctx.lineTo(cx - 10 * s, cy);
    ctx.lineTo(cx, cy + 6 * s);
    ctx.lineTo(cx + 10 * s, cy);
    ctx.lineTo(cx + 26 * s, cy);
    ctx.stroke();
  }

  // Bottom-left HP / RSSI
  const hpText = `HP ${Math.max(0, Math.round(telemetry.healthPct))}%  ·  RSSI ${Math.max(0, Math.min(99, Math.round(telemetry.signalPct)))}%`;
  drawPanel(ctx, pad, height - pad - 38 * s, 210 * s, 32 * s, 6 * s);
  ctx.fillStyle = '#f4f4f5';
  ctx.textAlign = 'center';
  ctx.font = `700 ${Math.round(14 * s)}px ui-monospace, monospace`;
  ctx.fillText(hpText, pad + 105 * s, height - pad - 22 * s);
}
