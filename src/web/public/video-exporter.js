/**
 * @fileoverview Zero-dependency, 100% offline HD (1080p / 2K @ 60fps) bout replay video exporter.
 *
 * Renders an archived or imported `ReplayPackage` onto a dedicated fixed-resolution Canvas 2D
 * surface using the shared `tactical-renderer.js`, muxes silent procedural Web Audio SFX via
 * `MediaStreamAudioDestinationNode`, paints a clean broadcast HUD + victory end-card, and
 * encodes directly to native HD MP4 (H.264) or WebM (VP9/VP8) using `MediaRecorder`.
 *
 * Pure helper exports (`VIDEO_QUALITY_PRESETS`, `selectBestVideoMimeType`, `buildVideoFilename`,
 * `computeReplayDurationSec`, `formatBytes`) have zero DOM dependencies and are Node-testable.
 */

import { createTacticalRenderer } from './tactical-renderer.js';
import { createAudioSynth } from './audio-synth.js';

export const END_CARD_SECONDS = 2.2;

export const VIDEO_QUALITY_PRESETS = Object.freeze({
  '1080p': Object.freeze({
    id: '1080p',
    label: '1080p 高清 (1920×1080 · 60fps)',
    shortLabel: '1080p60',
    width: 1920,
    height: 1080,
    fps: 60,
    videoBitsPerSecond: 14_000_000,
    audioBitsPerSecond: 192_000,
  }),
  '1440p': Object.freeze({
    id: '1440p',
    label: '2K 超清 (2560×1440 · 60fps)',
    shortLabel: '2K60',
    width: 2560,
    height: 1440,
    fps: 60,
    videoBitsPerSecond: 22_000_000,
    audioBitsPerSecond: 192_000,
  }),
});

const MIME_CANDIDATES_WITH_AUDIO = Object.freeze([
  Object.freeze({ mimeType: 'video/mp4;codecs=avc1.640028,mp4a.40.2', extension: 'mp4', codecLabel: 'MP4 · H.264' }),
  Object.freeze({ mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4', codecLabel: 'MP4 · H.264' }),
  Object.freeze({ mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4', codecLabel: 'MP4 · H.264' }),
  Object.freeze({ mimeType: 'video/mp4', extension: 'mp4', codecLabel: 'MP4' }),
  Object.freeze({ mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm', codecLabel: 'WebM · VP9' }),
  Object.freeze({ mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm', codecLabel: 'WebM · VP8' }),
  Object.freeze({ mimeType: 'video/webm;codecs=vp9', extension: 'webm', codecLabel: 'WebM · VP9' }),
  Object.freeze({ mimeType: 'video/webm', extension: 'webm', codecLabel: 'WebM' }),
]);

const MIME_CANDIDATES_VIDEO_ONLY = Object.freeze([
  Object.freeze({ mimeType: 'video/mp4;codecs=avc1.640028', extension: 'mp4', codecLabel: 'MP4 · H.264' }),
  Object.freeze({ mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4', codecLabel: 'MP4 · H.264' }),
  Object.freeze({ mimeType: 'video/mp4', extension: 'mp4', codecLabel: 'MP4' }),
  Object.freeze({ mimeType: 'video/webm;codecs=vp9', extension: 'webm', codecLabel: 'WebM · VP9' }),
  Object.freeze({ mimeType: 'video/webm;codecs=vp8', extension: 'webm', codecLabel: 'WebM · VP8' }),
  Object.freeze({ mimeType: 'video/webm', extension: 'webm', codecLabel: 'WebM' }),
]);

const FACTION_LABELS = Object.freeze({
  red: { name: '红队', short: '红', color: '#c93424' },
  blue: { name: '蓝队', short: '蓝', color: '#235789' },
  gold: { name: '金队', short: '金', color: '#b87314' },
  green: { name: '绿队', short: '绿', color: '#2f6f4e' },
  purple: { name: '紫队', short: '紫', color: '#6b4984' },
  orange: { name: '橙队', short: '橙', color: '#c85a17' },
});

const AWARD_TITLES = Object.freeze({
  geometry_prof: '几何学教授',
  boomerang_master: '回旋镖大师',
  evasion_god: '凌波微步',
  stormtrooper: '人体描边大师',
});

function listSupportedVideoMimeTypes({ hasAudio = true, isTypeSupported } = {}) {
  const checker =
    typeof isTypeSupported === 'function'
      ? isTypeSupported
      : typeof globalThis !== 'undefined' &&
          typeof globalThis.MediaRecorder?.isTypeSupported === 'function'
        ? (mime) => globalThis.MediaRecorder.isTypeSupported(mime)
        : null;

  if (!checker) {
    return [];
  }

  const list = hasAudio ? MIME_CANDIDATES_WITH_AUDIO : MIME_CANDIDATES_VIDEO_ONLY;
  const supported = [];
  for (let i = 0; i < list.length; i += 1) {
    const candidate = list[i];
    try {
      if (checker(candidate.mimeType)) {
        supported.push(candidate);
      }
    } catch {
      // Ignore browser-specific MIME probe exceptions and continue to next candidate.
    }
  }
  return supported;
}

/**
 * Selects the highest-quality native `MediaRecorder` MIME type supported by the current browser.
 * Prefers HD H.264 MP4 when natively supported, falling back cleanly to VP9/VP8 WebM.
 *
 * @param {{ hasAudio?: boolean, isTypeSupported?: (mime: string) => boolean }} [options={}]
 * @returns {{ mimeType: string, extension: 'mp4' | 'webm', codecLabel: string } | null}
 */
export function selectBestVideoMimeType({ hasAudio = true, isTypeSupported } = {}) {
  const supported = listSupportedVideoMimeTypes({ hasAudio, isTypeSupported });
  return supported.length > 0 ? supported[0] : null;
}

/**
 * Builds a clean, filesystem-safe download filename for an exported bout video.
 *
 * @param {object | null | undefined} replayPkg
 * @param {'1080p' | '1440p' | string} [qualityId='1080p']
 * @param {'mp4' | 'webm' | string} [extension='webm']
 * @returns {string}
 */
export function buildVideoFilename(replayPkg, qualityId = '1080p', extension = 'webm') {
  const preset = VIDEO_QUALITY_PRESETS[qualityId] || VIDEO_QUALITY_PRESETS['1080p'];
  const rawId = String(replayPkg?.id || `bout-${Date.now()}`)
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const safeExt = extension === 'mp4' ? 'mp4' : 'webm';
  return `tank-cricket-${preset.shortLabel}-${rawId || 'replay'}.${safeExt}`;
}

/**
 * Computes total combat duration and full video duration (including victory end-card) in seconds.
 *
 * @param {object | null | undefined} replayPkg
 * @returns {{ combatSec: number, totalSec: number, startTick: number, endTick: number }}
 */
export function computeReplayDurationSec(replayPkg) {
  const frames = Array.isArray(replayPkg?.frames) ? replayPkg.frames : [];
  if (frames.length === 0) {
    return { combatSec: 0, totalSec: 0, startTick: 0, endTick: 0 };
  }
  const first = frames[0];
  const last = frames[frames.length - 1];
  const startTick = Number.isFinite(Number(first?.tick)) ? Number(first.tick) : 0;
  const endTick = Number.isFinite(Number(last?.tick))
    ? Number(last.tick)
    : startTick + Math.max(0, frames.length - 1) * 2;
  const tickSpan = Math.max(1, endTick - startTick);
  const combatSec = tickSpan / 60;
  return {
    combatSec,
    totalSec: combatSec + END_CARD_SECONDS,
    startTick,
    endTick,
  };
}

/**
 * Formats byte counts cleanly for status messages (KB / MB).
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) {
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function formatClock(sec) {
  const clamped = Math.max(0, Math.ceil(Number(sec) || 0));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawVideoBroadcastHud(ctx, width, height, replayPkg, snap, opts = {}) {
  if (opts.nameOnly) return;
  const scale = width / 1920;
  const topBandH = Math.round(height * 0.068);
  const padX = Math.round(28 * scale);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // Dedicated unobstructed architectural top bar sitting OUTSIDE the rendered map area
  ctx.fillStyle = '#f5f1e7';
  ctx.fillRect(0, 0, width, topBandH);
  ctx.fillStyle = '#cfc7b8';
  ctx.fillRect(0, topBandH - Math.max(1, Math.round(1.5 * scale)), width, Math.max(1, Math.round(1.5 * scale)));

  // Small vermilion Bauhaus registration mark
  ctx.fillStyle = '#c93424';
  ctx.fillRect(padX, Math.round(topBandH * 0.28), Math.round(6 * scale), Math.round(topBandH * 0.44));

  const label = String(replayPkg?.matchLabel || '电子斗蛐蛐 · 战术桌面录像').slice(0, 44);
  const clockText = formatClock(snap?.timeRemaining ?? 0);
  const mutatorText = replayPkg?.activeMutator?.name
    ? `${replayPkg.activeMutator.icon || ''} ${replayPkg.activeMutator.name}`.trim()
    : '';

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#191b1e';
  ctx.font = `700 ${Math.round(20 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
  const titleX = padX + Math.round(16 * scale);
  ctx.fillText(label, titleX, topBandH * 0.5, width * 0.34);
  const titleW = Math.min(width * 0.34, ctx.measureText(label).width);

  // Crisp monospace clock capsule
  ctx.font = `800 ${Math.round(18 * scale)}px "Cascadia Code", Consolas, monospace`;
  const clockW = Math.round(ctx.measureText(clockText).width + 24 * scale);
  const clockH = Math.round(34 * scale);
  const clockX = titleX + titleW + Math.round(18 * scale);
  const clockY = Math.round((topBandH - clockH) * 0.5);
  drawRoundedRectPath(ctx, clockX, clockY, clockW, clockH, 6 * scale);
  ctx.fillStyle = snap?.suddenDeathRect?.active ? '#c93424' : '#191b1e';
  ctx.fill();
  ctx.fillStyle = '#f7f4ec';
  ctx.textAlign = 'center';
  ctx.fillText(clockText, clockX + clockW * 0.5, topBandH * 0.5);

  if (mutatorText) {
    ctx.font = `700 ${Math.round(15 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
    const mw = Math.round(ctx.measureText(mutatorText).width + 24 * scale);
    const mx = clockX + clockW + Math.round(12 * scale);
    if (mx + mw < width * 0.62) {
      drawRoundedRectPath(ctx, mx, clockY + 2 * scale, mw, clockH - 4 * scale, 6 * scale);
      ctx.fillStyle = '#efeae0';
      ctx.fill();
      ctx.strokeStyle = '#b87314';
      ctx.lineWidth = Math.max(1, 1.3 * scale);
      ctx.stroke();
      ctx.fillStyle = '#8a5308';
      ctx.textAlign = 'center';
      ctx.fillText(mutatorText, mx + mw * 0.5, topBandH * 0.5);
    }
  }

  // Right side of the dedicated top bar: compact combatant roster chips
  const tanks = Array.isArray(snap?.tanks) ? snap.tanks : [];
  if (tanks.length > 0 && tanks.length <= 10) {
    const chipH = Math.round(32 * scale);
    const chipGap = Math.round(8 * scale);
    const chipY = Math.round((topBandH - chipH) * 0.5);
    ctx.font = `700 ${Math.round(14 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
    let cursorX = width - padX;
    const maxShow = Math.min(tanks.length, 6);
    for (let i = maxShow - 1; i >= 0; i -= 1) {
      const t = tanks[i];
      const fMeta = t.team ? FACTION_LABELS[t.team] : null;
      const prefix = fMeta ? `[${fMeta.short}] ` : '';
      const txt = `${prefix}${String(t.name || '坦克').slice(0, 10)}`;
      const tw = ctx.measureText(txt).width;
      const chipW = Math.round(tw + 36 * scale);
      const cx = cursorX - chipW;
      if (cx < width * 0.56) break;

      ctx.globalAlpha = t.alive === false ? 0.42 : 1;
      drawRoundedRectPath(ctx, cx, chipY, chipW, chipH, 6 * scale);
      ctx.fillStyle = '#ebe6dc';
      ctx.fill();
      ctx.strokeStyle = fMeta ? fMeta.color : '#c2b9a8';
      ctx.lineWidth = Math.max(1, 1.2 * scale);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx + 14 * scale, chipY + chipH * 0.5, 4.8 * scale, 0, Math.PI * 2);
      ctx.fillStyle = t.color || '#c93424';
      ctx.fill();

      ctx.fillStyle = '#191b1e';
      ctx.textAlign = 'left';
      ctx.fillText(txt, cx + 24 * scale, chipY + chipH * 0.5);
      cursorX = cx - chipGap;
    }
    ctx.globalAlpha = 1;
  }

  // Dedicated slim bottom status margin (OUTSIDE map) for Bullet-Time / Sudden-Death alerts
  const bottomBandH = Math.round(height * 0.048);
  if (snap?.bulletTimeActive || snap?.suddenDeathRect?.active) {
    const isBt = Boolean(snap?.bulletTimeActive);
    const text = isBt ? 'BULLET TIME · 0.25x 决胜慢放' : '绝杀边界收缩中 · 请尽快移回安全区';
    ctx.font = `700 ${Math.round(15 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
    const bw = Math.round(ctx.measureText(text).width + 32 * scale);
    const bh = Math.round(30 * scale);
    const bx = (width - bw) * 0.5;
    const by = height - bottomBandH + Math.round((bottomBandH - bh) * 0.5);
    drawRoundedRectPath(ctx, bx, by, bw, bh, 6 * scale);
    ctx.fillStyle = isBt ? '#191b1e' : '#c93424';
    ctx.fill();
    ctx.fillStyle = isBt ? '#f0c975' : '#fdfbf7';
    ctx.textAlign = 'center';
    ctx.fillText(text, width * 0.5, by + bh * 0.5);
  }

  ctx.restore();
}

function drawVictoryEndCard(ctx, width, height, replayPkg, fadeAlpha) {
  const alpha = Math.max(0, Math.min(1, fadeAlpha));
  if (alpha <= 0.01) return;
  const scale = width / 1920;
  const result = replayPkg?.result || {};
  const fMeta = result.winnerTeam ? FACTION_LABELS[result.winnerTeam] : null;
  const headline = result.isDraw
    ? '平局收场 · 双方同归于尽'
    : fMeta
      ? `${fMeta.name}阵营获胜`
      : `胜者 · ${result.winnerName || result.winnerId || '未知勇士'}`;
  const subline =
    fMeta && result.winnerName
      ? `本局 MVP：${result.winnerName} · ${replayPkg?.matchLabel || ''}`
      : String(replayPkg?.matchLabel || '电子斗蛐蛐 · Tank Cricket Arena');

  const rawAwards = result.awards;
  const awardChips = [];
  if (Array.isArray(rawAwards)) {
    for (const a of rawAwards) {
      if (a && (a.botName || a.name)) {
        awardChips.push({
          title: AWARD_TITLES[a.key] || a.title || a.key || '荣誉',
          winner: a.botName || a.name,
        });
      }
    }
  } else if (rawAwards && typeof rawAwards === 'object') {
    for (const [k, a] of Object.entries(rawAwards)) {
      if (a && (a.botName || a.name)) {
        awardChips.push({
          title: AWARD_TITLES[k] || a.title || k,
          winner: a.botName || a.name,
        });
      }
    }
  }

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;

  // Warm charcoal dim backdrop
  ctx.fillStyle = 'rgba(20, 21, 23, 0.54)';
  ctx.fillRect(0, 0, width, height);

  const cardW = Math.round(Math.min(width * 0.62, 920 * scale));
  const cardH = Math.round((awardChips.length > 0 ? 276 : 192) * scale);
  const cx = (width - cardW) * 0.5;
  const cy = (height - cardH) * 0.5;

  // Archival paper editorial plaque
  drawRoundedRectPath(ctx, cx, cy, cardW, cardH, 12 * scale);
  ctx.fillStyle = '#f7f4ec';
  ctx.fill();
  ctx.strokeStyle = fMeta ? fMeta.color : '#191b1e';
  ctx.lineWidth = Math.max(1.5, 2.2 * scale);
  ctx.stroke();

  // Top vermilion Bauhaus accent bar
  ctx.fillStyle = fMeta ? fMeta.color : '#c93424';
  ctx.fillRect(cx + 32 * scale, cy + 16 * scale, 64 * scale, 4 * scale);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = '#5d5c58';
  ctx.font = `700 ${Math.round(15 * scale)}px "Cascadia Code", Consolas, monospace`;
  ctx.fillText('MATCH RESULT · 战役结算', width * 0.5, cy + 44 * scale);

  ctx.fillStyle = '#191b1e';
  ctx.font = `800 ${Math.round(42 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
  ctx.fillText(headline, width * 0.5, cy + 102 * scale, cardW - 64 * scale);

  ctx.fillStyle = '#5d5c58';
  ctx.font = `600 ${Math.round(19 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
  ctx.fillText(subline, width * 0.5, cy + 150 * scale, cardW - 64 * scale);

  if (awardChips.length > 0) {
    const showCount = Math.min(4, awardChips.length);
    const gap = Math.round(14 * scale);
    const chipW = Math.round((cardW - 64 * scale - gap * (showCount - 1)) / showCount);
    const chipH = Math.round(64 * scale);
    const startX = cx + 32 * scale;
    const chipY = cy + 186 * scale;

    for (let i = 0; i < showCount; i += 1) {
      const item = awardChips[i];
      const bx = startX + i * (chipW + gap);
      drawRoundedRectPath(ctx, bx, chipY, chipW, chipH, 8 * scale);
      ctx.fillStyle = '#ebe6dc';
      ctx.fill();
      ctx.strokeStyle = '#c8c0b1';
      ctx.lineWidth = Math.max(1, 1.2 * scale);
      ctx.stroke();

      ctx.fillStyle = '#5d5c58';
      ctx.font = `600 ${Math.round(13 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
      ctx.fillText(item.title, bx + chipW * 0.5, chipY + 21 * scale, chipW - 16 * scale);

      ctx.fillStyle = '#191b1e';
      ctx.font = `700 ${Math.round(16 * scale)}px "Microsoft YaHei UI", system-ui, sans-serif`;
      ctx.fillText(item.winner, bx + chipW * 0.5, chipY + 45 * scale, chipW - 16 * scale);
    }
  }

  ctx.restore();
}

/**
 * Triggers a browser file download for a generated video Blob.
 *
 * @param {Blob} blob
 * @param {string} filename
 */
export function triggerBlobDownload(blob, filename) {
  if (!blob || typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'tank-cricket-hd.webm';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Exports a full `ReplayPackage` into a crisp 1080p/2K 60fps video file (with optional silent
 * procedural Web Audio SFX muxing and a victory end-card).
 *
 * @param {object} replayPkg Full replay package containing `map`, `frames`, and `result`.
 * @param {object} [options={}]
 * @param {'1080p' | '1440p'} [options.quality='1080p'] Resolution & bitrate preset.
 * @param {boolean} [options.includeAudio=true] Mux procedural Web Audio combat SFX.
 * @param {boolean} [options.brainOverlay=false] Include AI debugDraw overlay.
 * @param {boolean} [options.nameOnly=false] Clean mode without broadcast HUD bar.
 * @param {HTMLCanvasElement | null} [options.previewCanvas=null] Optional live miniature preview canvas.
 * @param {AbortSignal | null} [options.signal=null] Cancellation signal.
 * @param {(info: { percent: number, phaseLabel: string, currentSec: number, totalSec: number, codecLabel: string }) => void} [options.onProgress]
 * @returns {Promise<{ blob: Blob, filename: string, mimeType: string, extension: string, codecLabel: string, width: number, height: number, fps: number, durationSec: number, sizeBytes: number }>}
 */
export async function exportReplayToHdVideo(replayPkg, options = {}) {
  const frames = Array.isArray(replayPkg?.frames) ? replayPkg.frames : [];
  if (frames.length === 0) {
    throw new Error('回放缺少帧数据，无法生成视频');
  }
  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器不支持 MediaRecorder 离线视频编码');
  }

  const preset = VIDEO_QUALITY_PRESETS[options.quality] || VIDEO_QUALITY_PRESETS['1080p'];
  const signal = options.signal || null;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const previewCanvas = options.previewCanvas || null;
  const previewCtx = previewCanvas?.getContext?.('2d') || null;

  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = preset.width;
  exportCanvas.height = preset.height;
  if (typeof exportCanvas.captureStream !== 'function') {
    throw new Error('当前浏览器不支持 Canvas 实时视频流捕获 (captureStream)');
  }
  const exportCtx = exportCanvas.getContext('2d', { alpha: false });
  if (!exportCtx) {
    throw new Error('无法初始化高清视频画布上下文');
  }

  // Optional silent procedural audio capture muxed directly into the MediaRecorder stream
  let synth = null;
  let audioTracks = [];
  if (options.includeAudio !== false) {
    try {
      synth = createAudioSynth({ initialMuted: false, captureStream: true });
      await synth.resume();
      const audioStream = synth.getAudioStream?.();
      if (audioStream && typeof audioStream.getAudioTracks === 'function') {
        audioTracks = audioStream.getAudioTracks();
      }
    } catch {
      synth?.dispose?.();
      synth = null;
      audioTracks = [];
    }
  }

  const supportedCandidates = listSupportedVideoMimeTypes({ hasAudio: audioTracks.length > 0 });
  if (supportedCandidates.length === 0) {
    synth?.dispose?.();
    throw new Error('当前浏览器未提供兼容的高清视频编码器 (MP4 / WebM)');
  }

  const handleRendererEvents = (events) => {
    if (!synth || !Array.isArray(events)) return;
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      if (ev.type === 'shoot') synth.playShoot(ev.weapon || 'NORMAL');
      else if (ev.type === 'laser_charge') synth.playLaserCharge?.();
      else if (ev.type === 'wall_bounce' || ev.type === 'bounce') synth.playBounce(ev.bounces ?? 1);
      else if (ev.type === 'shield_break') synth.playShieldBreak();
      else if (ev.type === 'ammo_refill') synth.playAmmoPickup?.();
      else if (ev.type === 'cloak_engage') synth.playCloak?.();
      else if (ev.type === 'shockwave_pulse') synth.playShockwave?.();
      else if (ev.type === 'breacher_blast') synth.playBreacherBlast?.();
      else if (ev.type === 'emp_pulse') synth.playEmpPulse();
      else if (ev.type === 'overdrive') synth.playOverdrive();
      else if (ev.type === 'kill' || ev.type === 'self_kill') synth.playExplosion();
      else if (ev.type === 'sudden_death' || ev.type === 'sudden_death_kill') synth.playSuddenDeathZap();
      else if (ev.type === 'pickup' || ev.type === 'powerup_pickup') synth.playPickup();
    }
  };

  const renderer = createTacticalRenderer(exportCanvas, {
    fixedViewport: { width: preset.width, height: preset.height, dpr: 1 },
    showFpsHud: false,
    padding: options.nameOnly
      ? Math.round(preset.height * 0.03)
      : {
          top: Math.round(preset.height * 0.082),
          bottom: Math.round(preset.height * 0.06),
          left: Math.round(preset.width * 0.024),
          right: Math.round(preset.width * 0.024),
        },
    onEvents: handleRendererEvents,
  });

  const replayMap = replayPkg.map || frames[0]?.map || null;
  if (replayMap) {
    renderer.setMap(replayMap);
  }

  const durationInfo = computeReplayDurationSec(replayPkg);
  const videoStream = exportCanvas.captureStream(preset.fps);
  const combinedTracks = [...videoStream.getVideoTracks(), ...audioTracks];
  const combinedStream = new MediaStream(combinedTracks);

  const cleanup = () => {
    try {
      for (const track of combinedStream.getTracks()) {
        track.stop();
      }
    } catch {
      // Ignore track stop errors.
    }
    renderer.dispose();
    synth?.dispose?.();
  };

  let mimeInfo = supportedCandidates[0];
  let recorder = null;
  let lastRecorderErr = null;
  for (let i = 0; i < supportedCandidates.length; i += 1) {
    const candidate = supportedCandidates[i];
    const recorderOptions = {
      mimeType: candidate.mimeType,
      videoBitsPerSecond: preset.videoBitsPerSecond,
      ...(audioTracks.length > 0 ? { audioBitsPerSecond: preset.audioBitsPerSecond } : {}),
    };
    try {
      recorder = new MediaRecorder(combinedStream, recorderOptions);
      mimeInfo = candidate;
      break;
    } catch {
      try {
        recorder = new MediaRecorder(combinedStream, { mimeType: candidate.mimeType });
        mimeInfo = candidate;
        break;
      } catch (err) {
        lastRecorderErr = err;
      }
    }
  }
  if (!recorder) {
    cleanup();
    throw lastRecorderErr || new Error('无法初始化高清视频编码器');
  }

  const chunks = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let rafHandle = null;
    let fallbackTimer = null;
    let frameIdx = 0;
    let accumMs = 0;
    let lastWallMs = 0;
    let inEndCard = false;
    let endCardElapsedMs = 0;
    let endCardVictoryPlayed = false;
    let lastBulletTime = false;
    let lastProgressReportMs = 0;

    const clearTimers = () => {
      if (rafHandle !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    };

    const failWith = (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch {
        // Ignore stop errors.
      }
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      failWith(new DOMException('用户取消了高清视频导出', 'AbortError'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    recorder.onerror = (ev) => {
      signal?.removeEventListener?.('abort', onAbort);
      failWith(ev?.error || new Error('视频编码器发生异常'));
    };

    recorder.onstop = () => {
      signal?.removeEventListener?.('abort', onAbort);
      if (settled) return;
      settled = true;
      clearTimers();
      cleanup();
      const blob = new Blob(chunks, { type: mimeInfo.mimeType });
      const filename = buildVideoFilename(replayPkg, preset.id, mimeInfo.extension);
      onProgress?.({
        percent: 100,
        phaseLabel: '高清视频封装完成',
        currentSec: durationInfo.totalSec,
        totalSec: durationInfo.totalSec,
        codecLabel: mimeInfo.codecLabel,
      });
      resolve({
        blob,
        filename,
        mimeType: mimeInfo.mimeType,
        extension: mimeInfo.extension,
        codecLabel: mimeInfo.codecLabel,
        width: preset.width,
        height: preset.height,
        fps: preset.fps,
        durationSec: durationInfo.totalSec,
        sizeBytes: blob.size,
      });
    };

    const mirrorToPreview = () => {
      if (!previewCtx || !previewCanvas) return;
      if (previewCanvas.width <= 0 || previewCanvas.height <= 0) return;
      previewCtx.drawImage(exportCanvas, 0, 0, previewCanvas.width, previewCanvas.height);
    };

    const renderCurrent = (wallNow) => {
      const snap = frames[Math.min(frameIdx, frames.length - 1)];
      renderer.renderFrame(wallNow, {
        brainOverlay: Boolean(options.brainOverlay),
        nameOnly: Boolean(options.nameOnly),
        showFpsHud: false,
      });
      drawVideoBroadcastHud(exportCtx, preset.width, preset.height, replayPkg, snap, {
        nameOnly: Boolean(options.nameOnly),
      });
      if (inEndCard) {
        drawVictoryEndCard(
          exportCtx,
          preset.width,
          preset.height,
          replayPkg,
          Math.min(1, endCardElapsedMs / 380)
        );
      }
      mirrorToPreview();
    };

    const scheduleNextTick = () => {
      if (settled) return;
      if (typeof requestAnimationFrame === 'function' && (typeof document === 'undefined' || !document.hidden)) {
        rafHandle = requestAnimationFrame(stepExportFrame);
      } else {
        fallbackTimer = setTimeout(() => stepExportFrame(performance.now()), 1000 / preset.fps);
      }
    };

    const stepExportFrame = (now) => {
      rafHandle = null;
      fallbackTimer = null;
      if (settled) return;

      const wallNow = Number.isFinite(now) ? now : performance.now();
      const dtMs = lastWallMs > 0 ? Math.min(80, Math.max(1, wallNow - lastWallMs)) : 1000 / preset.fps;
      lastWallMs = wallNow;

      if (!inEndCard) {
        accumMs += dtMs;
        while (frameIdx < frames.length - 1) {
          const curFrame = frames[frameIdx];
          const nextFrame = frames[frameIdx + 1];
          const tickGap =
            curFrame?.tick !== undefined && nextFrame?.tick !== undefined
              ? Math.max(1, nextFrame.tick - curFrame.tick)
              : 2;
          const speedFactor = curFrame?.bulletTimeActive ? 0.35 : 1;
          const frameIntervalMs = (tickGap * (1000 / 60)) / speedFactor;
          if (accumMs < frameIntervalMs) break;
          accumMs -= frameIntervalMs;
          frameIdx += 1;

          const snap = frames[frameIdx];
          renderer.pushSnapshot(snap, {
            intervalMs: frameIntervalMs,
            now: wallNow,
          });
          if (snap?.bulletTimeActive && !lastBulletTime) {
            synth?.playBulletTime?.();
          }
          lastBulletTime = Boolean(snap?.bulletTimeActive);
        }

        if (frameIdx >= frames.length - 1) {
          inEndCard = true;
          endCardElapsedMs = 0;
        }
      } else {
        endCardElapsedMs += dtMs;
        if (!endCardVictoryPlayed) {
          endCardVictoryPlayed = true;
          synth?.playRoundVictory?.();
        }
      }

      renderCurrent(wallNow);

      const curFrame = frames[Math.min(frameIdx, frames.length - 1)];
      const curTick = Number.isFinite(Number(curFrame?.tick))
        ? Number(curFrame.tick)
        : durationInfo.startTick + frameIdx * 2;
      const elapsedCombatSec = Math.max(0, (curTick - durationInfo.startTick) / 60);
      const currentSec = inEndCard
        ? durationInfo.combatSec + endCardElapsedMs / 1000
        : elapsedCombatSec;

      if (wallNow - lastProgressReportMs >= 80 || inEndCard) {
        lastProgressReportMs = wallNow;
        const pct = durationInfo.totalSec > 0
          ? Math.min(99, Math.round((currentSec / durationInfo.totalSec) * 100))
          : 99;
        onProgress?.({
          percent: pct,
          phaseLabel: inEndCard ? '正在合成高清结算片尾...' : '正在实时渲染高清战局帧...',
          currentSec,
          totalSec: durationInfo.totalSec,
          codecLabel: mimeInfo.codecLabel,
        });
      }

      if (inEndCard && endCardElapsedMs >= END_CARD_SECONDS * 1000) {
        onProgress?.({
          percent: 99,
          phaseLabel: '正在写入视频封装...',
          currentSec: durationInfo.totalSec,
          totalSec: durationInfo.totalSec,
          codecLabel: mimeInfo.codecLabel,
        });
        try {
          recorder.requestData?.();
          recorder.stop();
        } catch (err) {
          failWith(err);
        }
        return;
      }

      scheduleNextTick();
    };

    // Prime frame 0 onto canvas before starting recording so video opens cleanly on frame 0
    const startNow = performance.now();
    renderer.pushSnapshot(frames[0], { immediate: true, suppressEvents: true, now: startNow });
    renderCurrent(startNow);
    lastWallMs = startNow;

    onProgress?.({
      percent: 0,
      phaseLabel: '初始化高清视频编码器...',
      currentSec: 0,
      totalSec: durationInfo.totalSec,
      codecLabel: mimeInfo.codecLabel,
    });

    try {
      recorder.start(250);
    } catch (err) {
      failWith(err);
      return;
    }

    scheduleNextTick();
  });
}

export { exportReplayToHdVideo as exportReplayVideo };
