/**
 * @fileoverview Pure Canvas 2D top-down armored vehicle renderer featuring 9 distinct
 * military & classic silhouettes (`classic` + 8 iconic real-world tanks), engineered
 * as cleanly separated hull (`drawTankHull2D`) and independently rotating turret
 * (`drawTankTurret2D`) layers with directional architectural lighting and cast shadows.
 *
 * Zero DOM or `node:*` dependencies — works identically in browser canvas, OffscreenCanvas,
 * video export, and headless Node.js mocks.
 */

const TWO_PI = Math.PI * 2;

export const TANK_CHASSIS_STYLE_IDS = Object.freeze([
  'classic',
  'abrams',
  'leopard',
  't90m',
  'ztz99a',
  'tiger',
  'merkava',
  'challenger',
  'leclerc',
]);

const LEGACY_STYLE_MAP = Object.freeze({
  vanguard: 'abrams',
  colossus: 'tiger',
  viper: 'leclerc',
  mortar: 'challenger',
  prism: 'ztz99a',
  diesel: 't90m',
  shogun: 'leopard',
  aegis: 'merkava',
});

/**
 * Resolves any concrete or legacy chassis ID into one of the 9 canonical model IDs.
 *
 * @param {unknown} rawStyle
 * @returns {string}
 */
export function resolveRenderChassisId(rawStyle) {
  if (typeof rawStyle !== 'string') return 'abrams';
  const clean = rawStyle.trim().toLowerCase();
  const mapped = LEGACY_STYLE_MAP[clean] || clean;
  return TANK_CHASSIS_STYLE_IDS.includes(mapped) ? mapped : 'abrams';
}

function traceRoundedRect(c, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + w - rr, y);
  c.quadraticCurveTo(x + w, y, x + w, y + rr);
  c.lineTo(x + w, y + h - rr);
  c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  c.lineTo(x + rr, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - rr);
  c.lineTo(x, y + rr);
  c.quadraticCurveTo(x, y, x + rr, y);
  c.closePath();
}

function tracePolygon(c, pts) {
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) {
    c.lineTo(pts[i][0], pts[i][1]);
  }
  c.closePath();
}

/**
 * Draws dark gunmetal caterpillar tracks with recessed grouser cleats along both hull flanks.
 */
function drawTracks(c, x, w, outerY, trackH, cleatStep = 4.2, trackColor = '#272a2e') {
  c.fillStyle = trackColor;
  traceRoundedRect(c, x, -outerY, w, trackH, 1.5);
  c.fill();
  traceRoundedRect(c, x, outerY - trackH, w, trackH, 1.5);
  c.fill();

  // Recessed steel track grousers
  c.fillStyle = 'rgba(244, 241, 234, 0.16)';
  for (let rx = x + 2.2; rx < x + w - 2.2; rx += cleatStep) {
    c.fillRect(rx, -outerY + 0.65, 1.25, trackH - 1.3);
    c.fillRect(rx, outerY - trackH + 0.65, 1.25, trackH - 1.3);
  }
}

/**
 * Draws clean engine deck cooling louvers (dark slats framed in subtle bevel).
 */
function drawEngineLouvers(c, x, y, w, h, slatCount = 4) {
  c.fillStyle = 'rgba(20, 22, 25, 0.42)';
  traceRoundedRect(c, x, y, w, h, 1.0);
  c.fill();
  c.fillStyle = 'rgba(255, 252, 245, 0.14)';
  const step = h / (slatCount + 1);
  for (let i = 1; i <= slatCount; i += 1) {
    c.fillRect(x + 0.7, y + step * i - 0.35, w - 1.4, 0.65);
  }
}

/**
 * Draws a precision gun barrel with subtle cylindrical top highlight and optional bore evacuator / muzzle brake.
 */
function drawGunBarrel(c, x, length, width, barrelColor, opts = {}) {
  const halfW = width * 0.5;
  const r = Math.min(1.4, halfW * 0.85);

  // Subtle barrel cast shadow onto glacis/ground
  c.fillStyle = 'rgba(18, 20, 22, 0.22)';
  traceRoundedRect(c, x + 0.8, -halfW + 1.3, length + (opts.brakeW || 0), width, r);
  c.fill();

  // Main barrel tube
  c.fillStyle = barrelColor;
  c.strokeStyle = 'rgba(20, 22, 25, 0.72)';
  c.lineWidth = 0.85;
  traceRoundedRect(c, x, -halfW, length, width, r);
  c.fill();
  c.stroke();

  // Cylindrical top specular line
  c.fillStyle = 'rgba(255, 252, 245, 0.30)';
  c.fillRect(x + 1.0, -halfW + 0.55, Math.max(2, length - 2.0), Math.max(0.7, width * 0.26));

  // Optional mid-barrel bore evacuator (fume extractor)
  if (opts.evacOffset !== undefined) {
    const ew = opts.evacW || 4.0;
    const eh = width + (opts.evacExtraH || 1.6);
    c.fillStyle = barrelColor;
    c.strokeStyle = 'rgba(20, 22, 25, 0.72)';
    c.lineWidth = 0.85;
    traceRoundedRect(c, x + opts.evacOffset, -eh * 0.5, ew, eh, 1.1);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 252, 245, 0.25)';
    c.fillRect(x + opts.evacOffset + 0.6, -eh * 0.5 + 0.5, ew - 1.2, 0.75);
  }

  // Optional collar band (classic / rifled thermal band)
  if (opts.collarOffset !== undefined) {
    const cw = opts.collarW || 2.8;
    const ch = width + 1.0;
    c.fillStyle = opts.collarColor || '#1e2226';
    c.fillRect(x + opts.collarOffset, -ch * 0.5, cw, ch);
  }

  // Optional heavy muzzle brake (Tiger 88mm)
  if (opts.muzzleBrake) {
    const bw = opts.brakeW || 3.8;
    const bh = width + 2.6;
    const bx = x + length - 0.8;
    c.fillStyle = barrelColor;
    c.strokeStyle = 'rgba(20, 22, 25, 0.80)';
    c.lineWidth = 0.9;
    traceRoundedRect(c, bx, -bh * 0.5, bw, bh, 1.0);
    c.fill();
    c.stroke();
    // Brake side gas baffles
    c.fillStyle = '#1e2226';
    c.fillRect(bx + 1.1, -bh * 0.5 + 0.55, 1.35, 1.35);
    c.fillRect(bx + 1.1, bh * 0.5 - 1.9, 1.35, 1.35);
  }
}

/**
 * Draws the hull/chassis layer centered at `(0, 0)` facing `+X` (caller rotates by hull `angle`).
 *
 * @param {CanvasRenderingContext2D} c
 * @param {string} rawStyle
 * @param {string} hullColor
 * @param {string} accentColor
 * @param {boolean} overheated
 */
export function drawTankHull2D(c, rawStyle, hullColor, accentColor, overheated) {
  const style = resolveRenderChassisId(rawStyle);
  const seamStroke = overheated ? '#d9381e' : 'rgba(20, 23, 26, 0.78)';
  const seamWidth = overheated ? 1.85 : 1.25;

  // Grounded soft directional tabletop contact shadow (top-left light -> bottom-right shadow)
  c.fillStyle = 'rgba(22, 20, 18, 0.24)';
  traceRoundedRect(c, -13.2, -10.8, 28.4, 24.4, 4.5);
  c.fill();

  if (style === 'classic') {
    // 1. CLASSIC — Faithful restoration of the beloved original Tank Cricket silhouette
    c.fillStyle = '#202429';
    c.fillRect(-13.5, -12.5, 27, 5);
    c.fillRect(-13.5, 7.5, 27, 5);
    c.fillStyle = 'rgba(235, 232, 224, 0.22)';
    for (let rx = -10; rx <= 10; rx += 5) {
      c.fillRect(rx, -12, 1.5, 4);
      c.fillRect(rx, 8, 1.5, 4);
    }

    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = overheated ? 2.1 : 1.65;
    traceRoundedRect(c, -12, -9, 24, 18, 4.5);
    c.fill();
    c.stroke();

    // Signature original top bevel highlight
    c.fillStyle = 'rgba(255, 255, 255, 0.18)';
    traceRoundedRect(c, -9.5, -7, 19, 4.5, 2);
    c.fill();

    // Subtle turret ring collar on hull roof
    c.strokeStyle = 'rgba(20, 23, 26, 0.22)';
    c.lineWidth = 0.9;
    c.beginPath();
    c.arc(0, 0, 7.0, 0, TWO_PI);
    c.stroke();
    return;
  }

  if (style === 'tiger') {
    // 6. TIGER I — Iconic WWII boxy wide-track heavy Panzer hull with rear twin Feifel exhausts
    drawTracks(c, -14.2, 28.4, 13.4, 5.4, 3.8, '#25282c');

    // Boxy heavy vertical-armor hull
    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth + 0.2;
    traceRoundedRect(c, -13.0, -9.6, 26.2, 19.2, 1.6);
    c.fill();
    c.stroke();

    // Top directional armor lighting strip
    c.fillStyle = 'rgba(255, 252, 244, 0.16)';
    c.fillRect(-11.8, -8.6, 23.6, 3.8);

    // Front heavy glacis armor step + driver visor slit & MG port
    c.fillStyle = 'rgba(20, 23, 26, 0.16)';
    c.fillRect(7.4, -9.0, 5.2, 18.0);
    c.fillStyle = '#1f2326';
    c.fillRect(9.2, -5.8, 1.8, 3.6);
    c.beginPath();
    c.arc(10.0, 4.0, 1.3, 0, TWO_PI);
    c.fill();

    // Rear engine deck twin rectangular intake grilles
    drawEngineLouvers(c, -11.6, -7.2, 4.8, 5.8, 3);
    drawEngineLouvers(c, -11.6, 1.4, 4.8, 5.8, 3);

    // Signature twin rear exhaust mufflers
    c.fillStyle = '#383a3d';
    c.strokeStyle = 'rgba(20, 23, 26, 0.72)';
    c.lineWidth = 0.85;
    traceRoundedRect(c, -14.6, -4.6, 2.1, 3.0, 0.8);
    c.fill();
    c.stroke();
    traceRoundedRect(c, -14.6, 1.6, 2.1, 3.0, 0.8);
    c.fill();
    c.stroke();

    // Subtle accent fender trim
    c.fillStyle = accentColor;
    c.fillRect(10.6, -12.8, 2.2, 3.0);
    c.fillRect(10.6, 9.8, 2.2, 3.0);
    return;
  }

  if (style === 't90m') {
    // 4. T-90M PRORYV — Compact Soviet/Russian low hull, side ERA skirts & twin rear fuel drums
    drawTracks(c, -13.2, 26.8, 12.2, 4.4, 4.0, '#26292d');

    // Armored side ERA skirts
    c.fillStyle = accentColor;
    c.strokeStyle = 'rgba(20, 23, 26, 0.65)';
    c.lineWidth = 0.8;
    for (let sx = -9.5; sx <= 6.5; sx += 5.4) {
      c.fillRect(sx, -11.8, 4.5, 2.0);
      c.strokeRect(sx, -11.8, 4.5, 2.0);
      c.fillRect(sx, 9.8, 4.5, 2.0);
      c.strokeRect(sx, 9.8, 4.5, 2.0);
    }

    // Compact chamfered hull
    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth;
    tracePolygon(c, [
      [13.4, -6.4],
      [13.4, 6.4],
      [10.2, 9.6],
      [-11.8, 9.6],
      [-12.8, 7.6],
      [-12.8, -7.6],
      [-11.8, -9.6],
      [10.2, -9.6],
    ]);
    c.fill();
    c.stroke();

    // Front glacis V-splash guard & lighting highlight
    c.strokeStyle = accentColor;
    c.lineWidth = 1.25;
    c.beginPath();
    c.moveTo(8.2, -6.6);
    c.lineTo(11.4, 0);
    c.lineTo(8.2, 6.6);
    c.stroke();

    c.fillStyle = 'rgba(255, 252, 245, 0.15)';
    c.fillRect(-8.5, -8.2, 17.5, 3.4);

    // Rear engine grille
    drawEngineLouvers(c, -11.2, -5.8, 3.8, 11.6, 4);

    // Iconic twin cylindrical external rear fuel drums
    c.fillStyle = accentColor;
    c.strokeStyle = 'rgba(20, 23, 26, 0.72)';
    c.lineWidth = 0.85;
    traceRoundedRect(c, -14.8, -6.8, 2.6, 5.4, 1.1);
    c.fill();
    c.stroke();
    traceRoundedRect(c, -14.8, 1.4, 2.6, 5.4, 1.1);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'merkava') {
    // 7. MERKAVA MK.4 — Front-engine Israeli hull with front-right louvers & sloped flanks
    drawTracks(c, -14.0, 28.2, 12.6, 4.6, 4.2, '#25282c');

    // Deeply sloped armored chassis with armored side skirts
    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth;
    tracePolygon(c, [
      [14.2, -4.6],
      [14.2, 4.6],
      [10.6, 10.6],
      [-12.6, 10.6],
      [-13.8, 8.0],
      [-13.8, -8.0],
      [-12.6, -10.6],
      [10.6, -10.6],
    ]);
    c.fill();
    c.stroke();

    // Signature front-mounted engine cooling louvers on front-right glacis!
    drawEngineLouvers(c, 4.4, 1.4, 7.0, 6.4, 4);
    // Driver periscope hatch front-left
    c.fillStyle = accentColor;
    c.strokeStyle = 'rgba(20, 23, 26, 0.65)';
    c.lineWidth = 0.8;
    traceRoundedRect(c, 5.8, -6.8, 4.2, 3.4, 1.0);
    c.fill();
    c.stroke();

    // Sloped hull seam lines
    c.fillStyle = 'rgba(255, 252, 245, 0.15)';
    c.fillRect(-10.5, -9.2, 19.5, 3.2);

    // Rear infantry/ammo door step
    c.fillStyle = 'rgba(20, 23, 26, 0.25)';
    c.fillRect(-13.4, -4.4, 2.2, 8.8);
    return;
  }

  if (style === 'leopard') {
    // 3. LEOPARD 2A7 — Long crisp German hull with twin circular rear radiator fans
    drawTracks(c, -14.6, 29.2, 12.6, 4.6, 4.2, '#24272b');

    // Heavy armored front side skirts
    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth;
    tracePolygon(c, [
      [14.4, -7.2],
      [14.4, 7.2],
      [11.4, 10.4],
      [-13.4, 10.4],
      [-14.2, 8.4],
      [-14.2, -8.4],
      [-13.4, -10.4],
      [11.4, -10.4],
    ]);
    c.fill();
    c.stroke();

    // Segmented side skirt accent bar
    c.fillStyle = accentColor;
    c.fillRect(-10.5, -10.2, 21.0, 1.6);
    c.fillRect(-10.5, 8.6, 21.0, 1.6);

    // Top-left glacis highlight
    c.fillStyle = 'rgba(255, 252, 245, 0.16)';
    c.fillRect(-8.5, -7.8, 20.5, 3.4);

    // Signature Leopard 2 twin circular rear radiator grilles
    c.fillStyle = 'rgba(20, 23, 26, 0.42)';
    c.strokeStyle = 'rgba(255, 252, 245, 0.16)';
    c.lineWidth = 0.8;
    c.beginPath();
    c.arc(-10.4, -4.4, 2.6, 0, TWO_PI);
    c.fill();
    c.stroke();
    c.beginPath();
    c.arc(-10.4, 4.4, 2.6, 0, TWO_PI);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'ztz99a') {
    // 5. ZTZ-99A — Long modern Chinese MBT hull with front ERA glacis & dual rectangular rear vents
    drawTracks(c, -14.2, 28.6, 12.5, 4.6, 4.0, '#25282c');

    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth;
    tracePolygon(c, [
      [14.2, -6.2],
      [14.2, 6.2],
      [10.8, 10.2],
      [-13.0, 10.2],
      [-14.0, 7.8],
      [-14.0, -7.8],
      [-13.0, -10.2],
      [10.8, -10.2],
    ]);
    c.fill();
    c.stroke();

    // Front glacis modular ERA tiles
    c.fillStyle = accentColor;
    c.globalAlpha = 0.85;
    c.fillRect(8.4, -6.2, 2.8, 3.6);
    c.fillRect(8.4, -1.8, 2.8, 3.6);
    c.fillRect(8.4, 2.6, 2.8, 3.6);
    c.globalAlpha = 1;

    // Top directional highlight
    c.fillStyle = 'rgba(255, 252, 245, 0.16)';
    c.fillRect(-9.2, -8.4, 17.5, 3.2);

    // Dual rectangular engine exhaust grilles
    drawEngineLouvers(c, -12.4, -6.8, 4.6, 5.4, 3);
    drawEngineLouvers(c, -12.4, 1.4, 4.6, 5.4, 3);
    return;
  }

  if (style === 'challenger') {
    // 8. CHALLENGER 2 — Heavy British Dorchester composite hull with thick side skirt plates
    drawTracks(c, -14.6, 29.2, 13.0, 4.8, 4.2, '#24272b');

    // Broad armored Chobham chassis
    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth + 0.15;
    traceRoundedRect(c, -13.8, -10.6, 27.6, 21.2, 2.4);
    c.fill();
    c.stroke();

    // Thick heavy Dorchester side skirt panel seams
    c.fillStyle = accentColor;
    c.strokeStyle = 'rgba(20, 23, 26, 0.6)';
    c.lineWidth = 0.75;
    c.fillRect(-11.8, -10.5, 22.8, 2.1);
    c.strokeRect(-11.8, -10.5, 22.8, 2.1);
    c.fillRect(-11.8, 8.4, 22.8, 2.1);
    c.strokeRect(-11.8, 8.4, 22.8, 2.1);

    // Top highlight + rear louvers
    c.fillStyle = 'rgba(255, 252, 245, 0.15)';
    c.fillRect(-8.2, -7.8, 19.6, 3.2);
    drawEngineLouvers(c, -12.4, -6.6, 4.6, 13.2, 5);
    return;
  }

  if (style === 'leclerc') {
    // 9. LECLERC — Agile compact French MBT with crisp modular faceted glacis & side skirts
    drawTracks(c, -13.4, 27.0, 12.2, 4.4, 4.0, '#25282c');

    c.fillStyle = hullColor;
    c.strokeStyle = seamStroke;
    c.lineWidth = seamWidth;
    tracePolygon(c, [
      [13.6, -5.8],
      [13.6, 5.8],
      [9.8, 9.8],
      [-12.2, 9.8],
      [-13.2, 7.2],
      [-13.2, -7.2],
      [-12.2, -9.8],
      [9.8, -9.8],
    ]);
    c.fill();
    c.stroke();

    // Accent racing/tactical front chevrons & modular skirt trim
    c.fillStyle = accentColor;
    c.fillRect(-9.2, -9.5, 17.6, 1.5);
    c.fillRect(-9.2, 8.0, 17.6, 1.5);

    c.fillStyle = 'rgba(255, 252, 245, 0.17)';
    c.fillRect(-8.0, -7.4, 18.4, 3.2);
    drawEngineLouvers(c, -11.6, -6.0, 4.2, 12.0, 4);
    return;
  }

  // 2. ABRAMS M1A2 (Default) — Wide sloped US MBT hull with heavy armored skirts & turbine louvers
  drawTracks(c, -14.4, 28.8, 12.8, 4.8, 4.2, '#24272b');

  // Heavy ballistic side skirts
  c.fillStyle = accentColor;
  c.strokeStyle = 'rgba(20, 23, 26, 0.65)';
  c.lineWidth = 0.75;
  c.fillRect(-12.2, -11.4, 24.0, 1.9);
  c.strokeRect(-12.2, -11.4, 24.0, 1.9);
  c.fillRect(-12.2, 9.5, 24.0, 1.9);
  c.strokeRect(-12.2, 9.5, 24.0, 1.9);

  // Broad sloped Abrams hull
  c.fillStyle = hullColor;
  c.strokeStyle = seamStroke;
  c.lineWidth = seamWidth;
  tracePolygon(c, [
    [14.0, -6.8],
    [14.0, 6.8],
    [10.6, 10.0],
    [-13.2, 10.0],
    [-14.0, 7.6],
    [-14.0, -7.6],
    [-13.2, -10.0],
    [10.6, -10.0],
  ]);
  c.fill();
  c.stroke();

  // Sloped front glacis light plane + center driver hatch
  c.fillStyle = 'rgba(255, 252, 245, 0.16)';
  c.fillRect(-8.4, -8.2, 20.0, 3.6);
  c.fillStyle = 'rgba(20, 23, 26, 0.24)';
  traceRoundedRect(c, 8.6, -2.4, 3.0, 4.8, 1.0);
  c.fill();

  // Wide rear AGT1500 gas-turbine exhaust deck grilles
  drawEngineLouvers(c, -12.6, -7.2, 4.4, 14.4, 5);
}

/**
 * Draws the independently rotating turret + recoiling gun barrel centered at `(0, 0)` facing `+X`
 * (caller translates to tank center and rotates by `turretAngle`).
 * Includes a crisp soft cast shadow onto the hull roof so independent turret swivel reads unmistakably.
 *
 * @param {CanvasRenderingContext2D} c
 * @param {string} rawStyle
 * @param {string} hullColor
 * @param {string} accentColor
 * @param {string} barrelColor
 * @param {number} recoilAmt
 */
export function drawTankTurret2D(c, rawStyle, hullColor, accentColor, barrelColor, recoilAmt) {
  const style = resolveRenderChassisId(rawStyle);
  const seam = 'rgba(20, 23, 26, 0.80)';

  if (style === 'classic') {
    // 1. CLASSIC — Restored original recoiling cannon barrel + muzzle collar + circular turret dome
    const bx = 2.0 - recoilAmt;
    drawGunBarrel(c, bx, 15.5, 5.0, barrelColor, {
      collarOffset: 12.6,
      collarW: 3.0,
      collarColor: '#1e2226',
    });

    // Subtle cast shadow under classic turret dome
    c.fillStyle = 'rgba(18, 20, 22, 0.26)';
    c.beginPath();
    c.arc(1.1, 1.5, 6.5, 0, TWO_PI);
    c.fill();

    // Circular turret dome
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.35;
    c.beginPath();
    c.arc(0, 0, 6.2, 0, TWO_PI);
    c.fill();
    c.stroke();

    // Subtle dome highlight crescent
    c.fillStyle = 'rgba(255, 255, 255, 0.28)';
    c.beginPath();
    c.arc(-1.4, -1.6, 2.3, 0, TWO_PI);
    c.fill();
    return;
  }

  if (style === 'tiger') {
    // 6. TIGER I — 88mm KwK 36 with iconic heavy muzzle brake + horseshoe turret + cupola
    const bx = 3.2 - recoilAmt;
    drawGunBarrel(c, bx, 15.2, 3.6, barrelColor, {
      muzzleBrake: true,
      brakeW: 3.8,
    });

    // Turret drop shadow on hull roof
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    c.beginPath();
    c.arc(0.4, 1.5, 7.6, 0, TWO_PI);
    c.fill();

    // Heavy front gun mantlet plate
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.1;
    traceRoundedRect(c, 4.6, -5.4, 2.8, 10.8, 1.0);
    c.fill();
    c.stroke();

    // Signature horseshoe heavy turret + rear Rommelkiste stowage box
    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.3;
    c.beginPath();
    c.moveTo(5.6, -5.8);
    c.lineTo(-2.6, -6.8);
    c.quadraticCurveTo(-8.8, -6.2, -9.2, 0);
    c.quadraticCurveTo(-8.8, 6.2, -2.6, 6.8);
    c.lineTo(5.6, 5.8);
    c.closePath();
    c.fill();
    c.stroke();

    // Rear stowage bin (Rommelkiste)
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 0.9;
    traceRoundedRect(c, -10.8, -4.4, 2.4, 8.8, 0.8);
    c.fill();
    c.stroke();

    // Asymmetric left-side Tiger commander cupola + loader hatch
    c.fillStyle = accentColor;
    c.beginPath();
    c.arc(-2.6, -2.9, 2.4, 0, TWO_PI);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 252, 245, 0.25)';
    c.beginPath();
    c.arc(-3.2, -3.5, 0.9, 0, TWO_PI);
    c.fill();
    return;
  }

  if (style === 't90m') {
    // 4. T-90M PRORYV — 125mm gun + angular diamond welded turret with Relikt ERA cheek blocks
    const bx = 3.0 - recoilAmt;
    drawGunBarrel(c, bx, 17.6, 3.2, barrelColor, {
      evacOffset: 6.2,
      evacW: 3.6,
      evacExtraH: 1.5,
    });

    const pts = [
      [6.8, -2.6],
      [6.8, 2.6],
      [1.4, 7.6],
      [-5.6, 6.2],
      [-9.2, 4.4],
      [-9.2, -4.4],
      [-5.6, -6.2],
      [1.4, -7.6],
    ];
    c.save();
    c.translate(1.2, 1.8);
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    tracePolygon(c, pts);
    c.fill();
    c.restore();

    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.25;
    tracePolygon(c, pts);
    c.fill();
    c.stroke();

    // Sloped front Relikt ERA wedge cheek accents
    c.strokeStyle = accentColor;
    c.lineWidth = 1.75;
    c.beginPath();
    c.moveTo(6.2, -2.8);
    c.lineTo(1.6, -6.8);
    c.moveTo(6.2, 2.8);
    c.lineTo(1.6, 6.8);
    c.stroke();

    // Rear bustle ammo box seam
    c.fillStyle = 'rgba(20, 23, 26, 0.24)';
    c.fillRect(-8.8, -3.6, 2.6, 7.2);

    // Twin hatches + commander panoramic sight
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 0.85;
    c.beginPath();
    c.arc(-1.6, -2.6, 2.0, 0, TWO_PI);
    c.arc(-1.6, 2.6, 1.85, 0, TWO_PI);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'leopard') {
    // 3. LEOPARD 2A7 — Extra-long L/55 barrel + iconic sharp arrowhead spaced wedge turret
    const bx = 4.0 - recoilAmt;
    drawGunBarrel(c, bx, 19.2, 3.1, barrelColor, {
      evacOffset: 6.8,
      evacW: 3.8,
      evacExtraH: 1.5,
    });

    const pts = [
      [8.6, -2.0],
      [8.6, 2.0],
      [2.0, 7.2],
      [-9.8, 6.4],
      [-10.8, 4.6],
      [-10.8, -4.6],
      [-9.8, -6.4],
      [2.0, -7.2],
    ];
    c.save();
    c.translate(1.2, 1.8);
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    tracePolygon(c, pts);
    c.fill();
    c.restore();

    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.25;
    tracePolygon(c, pts);
    c.fill();
    c.stroke();

    // Arrowhead spaced wedge armor seam line & top highlight
    c.fillStyle = 'rgba(255, 252, 245, 0.20)';
    tracePolygon(c, [
      [7.8, -1.7],
      [2.2, -6.2],
      [-8.8, -5.6],
      [-8.8, -2.2],
      [3.2, -2.2],
    ]);
    c.fill();

    // Rear turret stowage basket & commander PERI sight
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 0.85;
    c.fillRect(-10.2, -4.4, 2.4, 8.8);
    c.strokeRect(-10.2, -4.4, 2.4, 8.8);
    c.beginPath();
    c.arc(-1.8, 2.3, 1.9, 0, TWO_PI);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'ztz99a') {
    // 5. ZTZ-99A — 125mm gun + steep arrow-wedge composite turret + laser active-protection dome
    const bx = 3.4 - recoilAmt;
    drawGunBarrel(c, bx, 18.2, 3.2, barrelColor, {
      evacOffset: 6.4,
      evacW: 3.8,
      evacExtraH: 1.5,
    });

    const pts = [
      [8.0, -2.2],
      [8.0, 2.2],
      [2.2, 7.4],
      [-6.8, 6.2],
      [-8.8, 4.4],
      [-8.8, -4.4],
      [-6.8, -6.2],
      [2.2, -7.4],
    ];
    c.save();
    c.translate(1.2, 1.8);
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    tracePolygon(c, pts);
    c.fill();
    c.restore();

    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.25;
    tracePolygon(c, pts);
    c.fill();
    c.stroke();

    // Signature arrow-wedge front armor panels
    c.fillStyle = accentColor;
    tracePolygon(c, [
      [7.2, -2.2],
      [2.2, -6.4],
      [0.4, -4.8],
      [4.6, -1.6],
    ]);
    c.fill();
    tracePolygon(c, [
      [7.2, 2.2],
      [2.2, 6.4],
      [0.4, 4.8],
      [4.6, 1.6],
    ]);
    c.fill();

    // Commander roof hatch + distinctive laser dazzler / EO mast on left-rear roof
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 0.85;
    c.beginPath();
    c.arc(-2.0, 2.4, 1.8, 0, TWO_PI);
    c.fill();
    c.stroke();
    c.fillStyle = '#25282c';
    traceRoundedRect(c, -5.6, -4.8, 2.6, 2.4, 0.6);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'merkava') {
    // 7. MERKAVA MK.4 — Low-profile sweeping saucer/dart turret set slightly aft
    const bx = 2.6 - recoilAmt;
    drawGunBarrel(c, bx, 17.8, 3.2, barrelColor, {
      collarOffset: 5.5,
      collarW: 3.4,
      collarColor: accentColor,
    });

    const pts = [
      [7.6, -2.0],
      [7.6, 2.0],
      [0.8, 7.4],
      [-5.6, 7.6],
      [-10.6, 3.8],
      [-10.6, -3.8],
      [-5.6, -7.6],
      [0.8, -7.4],
    ];
    c.save();
    c.translate(1.2, 1.8);
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    tracePolygon(c, pts);
    c.fill();
    c.restore();

    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.25;
    tracePolygon(c, pts);
    c.fill();
    c.stroke();

    // Sculpted sweeping cheek light face
    c.fillStyle = 'rgba(255, 252, 245, 0.18)';
    tracePolygon(c, [
      [6.4, -1.8],
      [0.8, -6.2],
      [-5.2, -6.4],
      [-5.2, -2.0],
    ]);
    c.fill();

    // Rear bustle basket & low-profile twin roof hatches
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 0.85;
    c.beginPath();
    c.arc(-3.6, -2.4, 1.8, 0, TWO_PI);
    c.arc(-3.6, 2.4, 1.8, 0, TWO_PI);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'challenger') {
    // 8. CHALLENGER 2 — Long L30A1 rifled barrel + heavy stepped Chobham armored turret + TOGS pod
    const bx = 3.8 - recoilAmt;
    drawGunBarrel(c, bx, 18.8, 3.3, barrelColor, {
      evacOffset: 5.8,
      evacW: 4.2,
      evacExtraH: 1.4,
    });

    const pts = [
      [7.4, -4.2],
      [7.4, 4.2],
      [3.6, 7.4],
      [-9.6, 6.8],
      [-10.6, 5.0],
      [-10.6, -5.0],
      [-9.6, -6.8],
      [3.6, -7.4],
    ];
    c.save();
    c.translate(1.2, 1.8);
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    tracePolygon(c, pts);
    c.fill();
    c.restore();

    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.3;
    tracePolygon(c, pts);
    c.fill();
    c.stroke();

    // Stepped upper armored roof deck
    c.fillStyle = 'rgba(255, 252, 245, 0.14)';
    traceRoundedRect(c, -7.6, -4.8, 12.6, 9.6, 1.2);
    c.fill();

    // TOGS thermal sight housing above gun mantlet
    c.fillStyle = '#25282c';
    c.strokeStyle = seam;
    c.lineWidth = 0.8;
    traceRoundedRect(c, 5.2, -1.6, 2.6, 3.2, 0.6);
    c.fill();
    c.stroke();

    // Rear bustle storage & commander hatch
    c.fillStyle = accentColor;
    c.fillRect(-10.0, -4.2, 2.2, 8.4);
    c.beginPath();
    c.arc(-2.4, -2.5, 1.9, 0, TWO_PI);
    c.fill();
    c.stroke();
    return;
  }

  if (style === 'leclerc') {
    // 9. LECLERC — Clean sleek 120mm F1 barrel + geometric faceted modular French turret
    const bx = 3.2 - recoilAmt;
    drawGunBarrel(c, bx, 18.0, 3.0, barrelColor, {
      collarOffset: 6.2,
      collarW: 3.0,
      collarColor: accentColor,
    });

    const pts = [
      [7.2, -3.4],
      [7.2, 3.4],
      [2.6, 6.6],
      [-9.4, 6.0],
      [-10.0, 4.4],
      [-10.0, -4.4],
      [-9.4, -6.0],
      [2.6, -6.6],
    ];
    c.save();
    c.translate(1.2, 1.8);
    c.fillStyle = 'rgba(18, 20, 22, 0.28)';
    tracePolygon(c, pts);
    c.fill();
    c.restore();

    c.fillStyle = hullColor;
    c.strokeStyle = seam;
    c.lineWidth = 1.25;
    tracePolygon(c, pts);
    c.fill();
    c.stroke();

    // Modular composite flank highlight & squared autoloader bustle
    c.fillStyle = 'rgba(255, 252, 245, 0.18)';
    c.fillRect(-8.4, -5.0, 13.8, 3.0);
    c.fillStyle = accentColor;
    c.strokeStyle = seam;
    c.lineWidth = 0.8;
    c.fillRect(-9.2, -4.2, 3.2, 8.4);
    c.strokeRect(-9.2, -4.2, 3.2, 8.4);

    // Panoramic optronics head
    c.fillStyle = '#24272b';
    c.beginPath();
    c.arc(0.2, 2.6, 1.6, 0, TWO_PI);
    c.fill();
    return;
  }

  // 2. ABRAMS M1A2 (Default) — Long angular wedge composite turret + blowout bustle panels + 120mm M256
  const bx = 3.6 - recoilAmt;
  drawGunBarrel(c, bx, 18.0, 3.3, barrelColor, {
    evacOffset: 6.2,
    evacW: 4.0,
    evacExtraH: 1.5,
  });

  const pts = [
    [7.8, -3.2],
    [7.8, 3.2],
    [2.4, 7.6],
    [-9.8, 6.8],
    [-11.0, 5.2],
    [-11.0, -5.2],
    [-9.8, -6.8],
    [2.4, -7.6],
  ];
  c.save();
  c.translate(1.3, 1.9);
  c.fillStyle = 'rgba(18, 20, 22, 0.28)';
  tracePolygon(c, pts);
  c.fill();
  c.restore();

  c.fillStyle = hullColor;
  c.strokeStyle = seam;
  c.lineWidth = 1.25;
  tracePolygon(c, pts);
  c.fill();
  c.stroke();

  // Sloped top-left composite armor plane
  c.fillStyle = 'rgba(255, 252, 245, 0.18)';
  tracePolygon(c, [
    [6.8, -2.8],
    [2.2, -6.6],
    [-9.0, -5.8],
    [-9.0, -2.2],
    [3.0, -2.2],
  ]);
  c.fill();

  // Signature Abrams rear ammunition blowout panels
  c.fillStyle = accentColor;
  c.strokeStyle = seam;
  c.lineWidth = 0.8;
  c.fillRect(-10.0, -4.8, 4.2, 4.2);
  c.strokeRect(-10.0, -4.8, 4.2, 4.2);
  c.fillRect(-10.0, 0.6, 4.2, 4.2);
  c.strokeRect(-10.0, 0.6, 4.2, 4.2);

  // Commander cupola + CITV independent thermal viewer
  c.fillStyle = accentColor;
  c.beginPath();
  c.arc(-1.2, 2.8, 1.9, 0, TWO_PI);
  c.fill();
  c.stroke();
  c.fillStyle = '#24272b';
  c.beginPath();
  c.arc(1.2, -2.8, 1.4, 0, TWO_PI);
  c.fill();
}

/**
 * Renders a crisp miniature top-down tank preview onto a small UI canvas (e.g. Hangar card or
 * live appearance customizer), showing the hull and independently slewed turret at a slight angle.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width Logical pixel width.
 * @param {number} height Logical pixel height.
 * @param {{
 *   chassisStyle?: string,
 *   color?: string,
 *   accentColor?: string,
 *   barrelColor?: string,
 *   hullAngle?: number,
 *   turretAngle?: number,
 * }} [spec={}]
 */
export function renderTankPreviewIcon(ctx, width, height, spec = {}) {
  if (!ctx || width <= 0 || height <= 0) return;
  const hullColor = spec.color || '#c93424';
  const accentColor = spec.accentColor || '#f2d3a8';
  const barrelColor = spec.barrelColor || '#3a3d40';
  const style = resolveRenderChassisId(spec.chassisStyle);
  const hullAngle = Number.isFinite(spec.hullAngle) ? spec.hullAngle : -0.34;
  const turretAngle = Number.isFinite(spec.turretAngle) ? spec.turretAngle : 0.14;

  ctx.save();
  ctx.clearRect(0, 0, width, height);
  const scale = Math.min(width, height) / 42;
  ctx.translate(width * 0.48, height * 0.52);
  ctx.scale(scale, scale);

  ctx.save();
  ctx.rotate(hullAngle);
  drawTankHull2D(ctx, style, hullColor, accentColor, false);
  ctx.restore();

  ctx.save();
  ctx.rotate(turretAngle);
  drawTankTurret2D(ctx, style, hullColor, accentColor, barrelColor, 0);
  ctx.restore();

  ctx.restore();
}
