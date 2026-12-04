/**
 * @fileoverview Zero-asset procedural Web Audio synthesizer for Tank Cricket Arena.
 * Generates all combat sound effects offline without external audio files.
 */

const MIN_THROTTLE_MS = 28;

/**
 * Creates a procedural Web Audio synthesizer with mute control and safe gesture resume.
 * Gracefully degrades to no-ops when Web Audio API is unavailable (e.g. headless tests).
 *
 * @param {object} [options]
 * @param {boolean} [options.initialMuted=false] Initial mute state.
 * @returns {{
 *   resume: () => Promise<boolean>,
 *   setMuted: (muted: boolean) => boolean,
 *   isMuted: () => boolean,
 *   getAudioStream: () => MediaStream | null,
 *   playShoot: (weapon?: string) => void,
 *   playLaserCharge: () => void,
 *   playBounce: (bounceCount?: number) => void,
 *   playShieldBreak: () => void,
 *   playExplosion: () => void,
 *   playSuddenDeathZap: () => void,
 *   playPickup: () => void,
 *   playAmmoPickup: () => void,
 *   playCloak: () => void,
 *   playShockwave: () => void,
 *   playBreacherBlast: () => void,
 *   playEmpPulse: () => void,
 *   playOverdrive: () => void,
 *   playBulletTime: () => void,
 *   playRoundVictory: () => void,
 *   playCountdownTick: (urgent?: boolean) => void,
 *   bindUnlockGesture: (target?: EventTarget) => void,
 *   dispose: () => void,
 * }}
 */
export function createAudioSynth({ initialMuted = false, captureStream = false } = {}) {
  let ctx = null;
  let masterGain = null;
  let compressor = null;
  let streamDest = null;
  let silentKeepAlive = null;
  let noiseBuffer = null;
  let muted = Boolean(initialMuted);
  let disposed = false;
  const lastPlayedAt = new Map();

  function getAudioContextClass() {
    if (typeof globalThis === 'undefined') return null;
    return globalThis.AudioContext || globalThis.webkitAudioContext || null;
  }

  function ensureContext() {
    if (disposed) return null;
    if (ctx) return ctx;
    const AudioCtx = getAudioContextClass();
    if (!AudioCtx) return null;

    ctx = new AudioCtx();
    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, ctx.currentTime);
    compressor.knee.setValueAtTime(18, ctx.currentTime);
    compressor.ratio.setValueAtTime(6, ctx.currentTime);
    compressor.attack.setValueAtTime(0.004, ctx.currentTime);
    compressor.release.setValueAtTime(0.14, ctx.currentTime);

    masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(muted ? 0 : 0.72, ctx.currentTime);

    compressor.connect(masterGain);
    if (captureStream && typeof ctx.createMediaStreamDestination === 'function') {
      streamDest = ctx.createMediaStreamDestination();
      masterGain.connect(streamDest);
      // Feed continuous digital silence so Chromium MediaRecorder never stalls during quiet periods.
      if (typeof ctx.createConstantSource === 'function') {
        try {
          silentKeepAlive = ctx.createConstantSource();
          silentKeepAlive.offset.setValueAtTime(0, ctx.currentTime);
          silentKeepAlive.connect(masterGain);
          silentKeepAlive.start();
        } catch {
          silentKeepAlive = null;
        }
      }
    } else {
      masterGain.connect(ctx.destination);
    }
    noiseBuffer = buildNoiseBuffer(ctx);
    return ctx;
  }

  function getAudioStream() {
    const audioCtx = ensureContext();
    if (!audioCtx || !streamDest) return null;
    return streamDest.stream || null;
  }

  function buildNoiseBuffer(audioCtx) {
    const length = Math.floor(audioCtx.sampleRate * 0.6);
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function canPlay(key, throttleMs = MIN_THROTTLE_MS) {
    if (muted || disposed) return false;
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state !== 'running') return false;
    const now = performance.now();
    const prev = lastPlayedAt.get(key);
    if (prev !== undefined && now - prev < throttleMs) return false;
    lastPlayedAt.set(key, now);
    return true;
  }

  function playNoiseBurst({ startTime, duration, filterType = 'bandpass', freqStart = 900, freqEnd = 300, gainPeak = 0.25, q = 1.2 }) {
    if (!ctx || !noiseBuffer || !compressor) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(Math.max(40, freqStart), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(compressor);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  function playTone({ type = 'sine', startTime, duration, freqStart, freqEnd, gainPeak = 0.22, attack = 0.006 }) {
    if (!ctx || !compressor) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), startTime);
    if (freqEnd && freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(compressor);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  async function resume() {
    if (disposed) return false;
    const audioCtx = ensureContext();
    if (!audioCtx) return false;
    if (audioCtx.state === 'suspended') {
      try {
        await audioCtx.resume();
      } catch {
        return false;
      }
    }
    return audioCtx.state === 'running';
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    if (ctx && masterGain) {
      masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, ctx.currentTime, 0.015);
    }
    if (!muted) {
      void resume();
    }
    return muted;
  }

  function isMuted() {
    return muted;
  }

  function playShoot(weapon = 'NORMAL') {
    if (!canPlay(`shoot:${weapon}`, 36)) return;
    const now = ctx.currentTime;
    if (weapon === 'LASER') {
      // Dramatic high-energy refracting prism beam zap: layered sawtooth sweep + crystalline shimmer + plasma crackle
      playTone({ type: 'sawtooth', startTime: now, duration: 0.24, freqStart: 1640, freqEnd: 210, gainPeak: 0.2, attack: 0.003 });
      playTone({ type: 'triangle', startTime: now, duration: 0.19, freqStart: 620, freqEnd: 135, gainPeak: 0.16, attack: 0.004 });
      playTone({ type: 'sine', startTime: now + 0.018, duration: 0.22, freqStart: 2480, freqEnd: 1320, gainPeak: 0.11, attack: 0.004 });
      playTone({ type: 'sine', startTime: now + 0.055, duration: 0.18, freqStart: 3120, freqEnd: 1760, gainPeak: 0.085, attack: 0.005 });
      playNoiseBurst({ startTime: now, duration: 0.11, filterType: 'bandpass', freqStart: 3600, freqEnd: 1400, gainPeak: 0.18, q: 2.1 });
      return;
    }
    if (weapon === 'HOMING') {
      // Guided missile lock-on chirp + ignition thruster whoosh
      playTone({ type: 'sine', startTime: now, duration: 0.055, freqStart: 1180, freqEnd: 1580, gainPeak: 0.14, attack: 0.003 });
      playTone({ type: 'sine', startTime: now + 0.048, duration: 0.065, freqStart: 1580, freqEnd: 2040, gainPeak: 0.13, attack: 0.003 });
      playTone({ type: 'sawtooth', startTime: now + 0.02, duration: 0.2, freqStart: 185, freqEnd: 340, gainPeak: 0.12, attack: 0.015 });
      playNoiseBurst({ startTime: now + 0.02, duration: 0.24, filterType: 'bandpass', freqStart: 420, freqEnd: 1950, gainPeak: 0.24, q: 1.1 });
      return;
    }
    if (weapon === 'BREACHER') {
      // Heavy siege bunker-buster launch thump
      playTone({ type: 'triangle', startTime: now, duration: 0.2, freqStart: 165, freqEnd: 38, gainPeak: 0.36, attack: 0.004 });
      playTone({ type: 'sawtooth', startTime: now, duration: 0.14, freqStart: 120, freqEnd: 48, gainPeak: 0.16, attack: 0.004 });
      playNoiseBurst({ startTime: now, duration: 0.16, filterType: 'lowpass', freqStart: 1200, freqEnd: 260, gainPeak: 0.28, q: 1.0 });
      return;
    }
    if (weapon === 'SCATTER') {
      playTone({ type: 'triangle', startTime: now, duration: 0.14, freqStart: 270, freqEnd: 62, gainPeak: 0.28 });
      playNoiseBurst({ startTime: now, duration: 0.12, filterType: 'bandpass', freqStart: 1500, freqEnd: 380, gainPeak: 0.24 });
      return;
    }
    playTone({ type: 'triangle', startTime: now, duration: 0.12, freqStart: 225, freqEnd: 54, gainPeak: 0.26 });
    playNoiseBurst({ startTime: now, duration: 0.075, filterType: 'bandpass', freqStart: 1100, freqEnd: 320, gainPeak: 0.18 });
  }

  function playBounce(bounceCount = 1) {
    if (!canPlay('bounce', 22)) return;
    const step = Math.max(1, Math.min(12, Number(bounceCount) || 1));
    const baseFreq = 340 * Math.pow(1.16, step - 1);
    const now = ctx.currentTime;
    playTone({ type: 'sine', startTime: now, duration: 0.075, freqStart: baseFreq, freqEnd: baseFreq * 1.18, gainPeak: 0.16, attack: 0.003 });
    playTone({ type: 'triangle', startTime: now, duration: 0.05, freqStart: baseFreq * 1.5, freqEnd: baseFreq * 1.25, gainPeak: 0.07, attack: 0.003 });
  }

  function playShieldBreak() {
    if (!canPlay('shield_break', 90)) return;
    const now = ctx.currentTime;
    playTone({ type: 'sawtooth', startTime: now, duration: 0.24, freqStart: 980, freqEnd: 190, gainPeak: 0.2 });
    playTone({ type: 'sine', startTime: now + 0.03, duration: 0.2, freqStart: 1320, freqEnd: 280, gainPeak: 0.14 });
    playNoiseBurst({ startTime: now, duration: 0.22, filterType: 'highpass', freqStart: 2400, freqEnd: 650, gainPeak: 0.22, q: 1.5 });
  }

  function playExplosion() {
    if (!canPlay('explosion', 70)) return;
    const now = ctx.currentTime;
    playTone({ type: 'triangle', startTime: now, duration: 0.3, freqStart: 155, freqEnd: 34, gainPeak: 0.34 });
    playNoiseBurst({ startTime: now, duration: 0.32, filterType: 'lowpass', freqStart: 1400, freqEnd: 190, gainPeak: 0.28, q: 0.9 });
  }

  function playSuddenDeathZap() {
    if (!canPlay('sudden_death_zap', 110)) return;
    const now = ctx.currentTime;
    playTone({ type: 'square', startTime: now, duration: 0.09, freqStart: 780, freqEnd: 1320, gainPeak: 0.13, attack: 0.004 });
    playTone({ type: 'sawtooth', startTime: now + 0.055, duration: 0.11, freqStart: 1120, freqEnd: 420, gainPeak: 0.15, attack: 0.004 });
    playNoiseBurst({ startTime: now, duration: 0.14, filterType: 'bandpass', freqStart: 2800, freqEnd: 1200, gainPeak: 0.14, q: 2.2 });
  }

  function playPickup() {
    if (!canPlay('pickup', 60)) return;
    const now = ctx.currentTime;
    playTone({ type: 'triangle', startTime: now, duration: 0.09, freqStart: 523.25, freqEnd: 587.33, gainPeak: 0.18 });
    playTone({ type: 'triangle', startTime: now + 0.075, duration: 0.13, freqStart: 783.99, freqEnd: 1046.5, gainPeak: 0.2 });
  }

  function playAmmoPickup() {
    if (!canPlay('ammo_pickup', 70)) return;
    const now = ctx.currentTime;
    // Crisp metallic magazine lock click-clack + rising brass confirmation chime
    playNoiseBurst({ startTime: now, duration: 0.045, filterType: 'highpass', freqStart: 2400, freqEnd: 1200, gainPeak: 0.18, q: 2.0 });
    playTone({ type: 'square', startTime: now + 0.02, duration: 0.055, freqStart: 420, freqEnd: 680, gainPeak: 0.11, attack: 0.003 });
    playNoiseBurst({ startTime: now + 0.065, duration: 0.05, filterType: 'bandpass', freqStart: 3000, freqEnd: 1800, gainPeak: 0.16, q: 2.4 });
    playTone({ type: 'triangle', startTime: now + 0.085, duration: 0.14, freqStart: 660, freqEnd: 990, gainPeak: 0.2, attack: 0.005 });
  }

  function playCloak() {
    if (!canPlay('cloak', 120)) return;
    const now = ctx.currentTime;
    // Sleek optical phase-shift stealth shimmer sweep
    playTone({ type: 'sine', startTime: now, duration: 0.28, freqStart: 1240, freqEnd: 310, gainPeak: 0.16, attack: 0.01 });
    playTone({ type: 'triangle', startTime: now + 0.03, duration: 0.3, freqStart: 1860, freqEnd: 620, gainPeak: 0.1, attack: 0.015 });
    playNoiseBurst({ startTime: now + 0.01, duration: 0.26, filterType: 'bandpass', freqStart: 3400, freqEnd: 780, gainPeak: 0.14, q: 2.8 });
  }

  function playShockwave() {
    if (!canPlay('shockwave', 100)) return;
    const now = ctx.currentTime;
    // Kinetic repulsion bass punch + bright metallic parry deflection ring
    playTone({ type: 'sine', startTime: now, duration: 0.34, freqStart: 220, freqEnd: 42, gainPeak: 0.38, attack: 0.004 });
    playTone({ type: 'triangle', startTime: now + 0.01, duration: 0.24, freqStart: 540, freqEnd: 140, gainPeak: 0.2, attack: 0.004 });
    playTone({ type: 'sine', startTime: now + 0.015, duration: 0.26, freqStart: 980, freqEnd: 1480, gainPeak: 0.13, attack: 0.004 });
    playNoiseBurst({ startTime: now, duration: 0.22, filterType: 'bandpass', freqStart: 1800, freqEnd: 420, gainPeak: 0.24, q: 1.4 });
  }

  function playBreacherBlast() {
    if (!canPlay('breacher_blast', 90)) return;
    const now = ctx.currentTime;
    // Heavy bunker-buster low-end demolition thump + roaring concussive crackle
    playTone({ type: 'sine', startTime: now, duration: 0.46, freqStart: 135, freqEnd: 26, gainPeak: 0.44, attack: 0.004 });
    playTone({ type: 'sawtooth', startTime: now, duration: 0.3, freqStart: 110, freqEnd: 34, gainPeak: 0.22, attack: 0.005 });
    playNoiseBurst({ startTime: now, duration: 0.48, filterType: 'lowpass', freqStart: 1650, freqEnd: 140, gainPeak: 0.36, q: 0.9 });
    playNoiseBurst({ startTime: now + 0.03, duration: 0.24, filterType: 'bandpass', freqStart: 2200, freqEnd: 520, gainPeak: 0.2, q: 1.2 });
  }

  function playEmpPulse() {
    if (!canPlay('emp_pulse', 120)) return;
    const now = ctx.currentTime;
    // Deep sci-fi sub-bass drop + resonant arc sweep + filtered static shockwave
    playTone({ type: 'sine', startTime: now, duration: 0.48, freqStart: 145, freqEnd: 32, gainPeak: 0.38, attack: 0.006 });
    playTone({ type: 'triangle', startTime: now, duration: 0.34, freqStart: 290, freqEnd: 48, gainPeak: 0.2, attack: 0.005 });
    playTone({ type: 'sawtooth', startTime: now + 0.015, duration: 0.24, freqStart: 1120, freqEnd: 180, gainPeak: 0.13, attack: 0.004 });
    playNoiseBurst({ startTime: now, duration: 0.42, filterType: 'bandpass', freqStart: 3200, freqEnd: 240, gainPeak: 0.28, q: 1.8 });
  }

  function playOverdrive() {
    if (!canPlay('overdrive', 140)) return;
    const now = ctx.currentTime;
    // Rising dual-oscillator turbine spool-up + harmonic engagement peak
    playTone({ type: 'sawtooth', startTime: now, duration: 0.36, freqStart: 220, freqEnd: 880, gainPeak: 0.16, attack: 0.02 });
    playTone({ type: 'triangle', startTime: now + 0.015, duration: 0.38, freqStart: 330, freqEnd: 1320, gainPeak: 0.15, attack: 0.025 });
    playTone({ type: 'sine', startTime: now + 0.22, duration: 0.2, freqStart: 1046.5, freqEnd: 1567.98, gainPeak: 0.14, attack: 0.01 });
    playNoiseBurst({ startTime: now + 0.04, duration: 0.28, filterType: 'highpass', freqStart: 600, freqEnd: 2600, gainPeak: 0.11, q: 1.3 });
  }

  function playBulletTime() {
    if (!canPlay('bullet_time', 600)) return;
    const now = ctx.currentTime;
    playTone({ type: 'sine', startTime: now, duration: 0.45, freqStart: 175, freqEnd: 46, gainPeak: 0.32 });
    playTone({ type: 'triangle', startTime: now, duration: 0.38, freqStart: 350, freqEnd: 92, gainPeak: 0.12 });
  }

  function playRoundVictory() {
    if (!canPlay('victory', 500)) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const offset = idx * 0.09;
      const duration = idx === notes.length - 1 ? 0.38 : 0.14;
      playTone({ type: 'triangle', startTime: now + offset, duration, freqStart: freq, freqEnd: freq, gainPeak: 0.2, attack: 0.01 });
      playTone({ type: 'sine', startTime: now + offset, duration, freqStart: freq * 0.5, freqEnd: freq * 0.5, gainPeak: 0.1, attack: 0.01 });
    });
  }

  function playLaserCharge() {
    if (!canPlay('laser_charge', 90)) return;
    const now = ctx.currentTime;
    // Snappy 0.23s rising infrared lock-on whine matching the 15-tick (0.25s) laser charge-up
    playTone({ type: 'sine', startTime: now, duration: 0.23, freqStart: 360, freqEnd: 1520, gainPeak: 0.14, attack: 0.01 });
    playTone({ type: 'triangle', startTime: now + 0.025, duration: 0.2, freqStart: 720, freqEnd: 2160, gainPeak: 0.085, attack: 0.015 });
  }

  function playCountdownTick(urgent = false) {
    if (!canPlay('countdown', 250)) return;
    const now = ctx.currentTime;
    playTone({
      type: 'sine',
      startTime: now,
      duration: urgent ? 0.1 : 0.06,
      freqStart: urgent ? 880 : 520,
      freqEnd: urgent ? 660 : 520,
      gainPeak: urgent ? 0.16 : 0.1,
    });
  }

  function bindUnlockGesture(target = globalThis.window) {
    if (!target || typeof target.addEventListener !== 'function') return;
    const unlock = () => {
      void resume();
    };
    target.addEventListener('pointerdown', unlock, { once: true, passive: true });
    target.addEventListener('keydown', unlock, { once: true, passive: true });
  }

  function dispose() {
    disposed = true;
    if (silentKeepAlive) {
      try {
        silentKeepAlive.stop();
      } catch {
        // Ignore already-stopped keep-alive node.
      }
      silentKeepAlive = null;
    }
    if (ctx && typeof ctx.close === 'function') {
      void ctx.close().catch(() => {});
    }
    ctx = null;
    masterGain = null;
    compressor = null;
    streamDest = null;
    noiseBuffer = null;
  }

  return {
    resume,
    setMuted,
    isMuted,
    getAudioStream,
    playShoot,
    playLaserCharge,
    playBounce,
    playShieldBreak,
    playExplosion,
    playSuddenDeathZap,
    playPickup,
    playAmmoPickup,
    playCloak,
    playShockwave,
    playBreacherBlast,
    playEmpPulse,
    playOverdrive,
    playBulletTime,
    playRoundVictory,
    playCountdownTick,
    bindUnlockGesture,
    dispose,
  };
}
