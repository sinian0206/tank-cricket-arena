import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  attachNumericParamGuard,
  initAllNumericParamGuards,
} from '../src/web/public/input-guards.js';
import {
  setupDialog,
  openModalDialog,
} from '../src/web/public/dialog-utils.js';
import { createAudioSynth } from '../src/web/public/audio-synth.js';
import {
  interpolateSnapshots,
  formatTankDisplayLabel,
} from '../src/web/public/tactical-renderer.js';
import { initTabs } from '../src/web/public/tabs-utils.js';
import {
  END_CARD_SECONDS,
  VIDEO_QUALITY_PRESETS,
  selectBestVideoMimeType,
  buildVideoFilename,
  computeReplayDurationSec,
  formatBytes,
} from '../src/web/public/video-exporter.js';
import { createArenaServer } from '../src/server/main.js';

/**
 * Creates a lightweight mock HTMLInputElement for testing DOM event guards in Node.
 *
 * @param {object} [opts]
 * @param {string} [opts.value='75']
 * @param {Record<string, string>} [opts.dataset={}]
 * @returns {object}
 */
function createMockInput({ value = '75', dataset = {} } = {}) {
  const listeners = new Map();
  const attributes = new Map();
  let customValidity = '';
  let selectCount = 0;

  return {
    value,
    dataset,
    selectionStart: 0,
    selectionEnd: 0,
    listenerOptions: new Map(),
    addEventListener(type, fn, options) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      this.listenerOptions.set(type, options);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter((item) => item !== fn));
    },
    dispatch(type, event = {}) {
      const list = listeners.get(type) || [];
      for (const fn of list) {
        fn(event);
      }
    },
    select() {
      selectCount += 1;
      this.selectionStart = 0;
      this.selectionEnd = String(this.value).length;
    },
    getSelectCount() {
      return selectCount;
    },
    setCustomValidity(message) {
      customValidity = String(message ?? '');
    },
    getCustomValidity() {
      return customValidity;
    },
    setAttribute(name, val) {
      attributes.set(name, String(val));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
  };
}

/**
 * Creates a lightweight mock HTMLDialogElement for testing dialog-utils in Node.
 *
 * @returns {object}
 */
function createMockDialog() {
  const listeners = new Map();
  return {
    open: false,
    returnValue: 'ok',
    rect: { left: 100, right: 500, top: 100, bottom: 400 },
    showModalCalls: 0,
    closeCalls: 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) {
        fn(event);
      }
    },
    getAttribute(name) {
      return name === 'closedby' ? 'any' : null;
    },
    getBoundingClientRect() {
      return this.rect;
    },
    showModal() {
      this.open = true;
      this.showModalCalls += 1;
    },
    close() {
      this.open = false;
      this.closeCalls += 1;
      this.dispatch('close', {});
    },
  };
}

/**
 * Creates a lightweight mock DOM node for testing `initTabs` in Node without a browser.
 *
 * @param {object} [opts]
 * @param {string} [opts.id='']
 * @param {Record<string, string>} [opts.attrs={}]
 * @param {boolean} [opts.hasFocusable=false]
 * @returns {object}
 */
function createMockTabNode({ id = '', attrs = {}, hasFocusable = false } = {}) {
  const listeners = new Map();
  const attributes = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));

  return {
    id,
    focusCalls: 0,
    scrollCalls: 0,
    ownerDocument: null,
    parentElement: null,
    get hidden() {
      const val = attributes.get('hidden');
      if (val === undefined) return false;
      return val === 'until-found' ? 'until-found' : true;
    },
    set hidden(val) {
      if (val === false || val === null || val === undefined) {
        attributes.delete('hidden');
      } else if (val === 'until-found') {
        attributes.set('hidden', 'until-found');
      } else {
        attributes.set('hidden', '');
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent(event) {
      const list = listeners.get(event.type) || [];
      for (const fn of list) {
        fn(event);
      }
      return true;
    },
    setAttribute(name, val) {
      attributes.set(name, String(val));
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    focus() {
      this.focusCalls += 1;
    },
    scrollIntoView() {
      this.scrollCalls += 1;
    },
    querySelector() {
      return hasFocusable ? {} : null;
    },
  };
}

describe('input-guards.js numeric parameter behavior', () => {
  it('blocks mouse wheel changes with preventDefault() and leaves pure digit value intact', () => {
    const input = createMockInput({ value: '75' });
    const ctrl = attachNumericParamGuard(input, { min: 15, max: 300, label: '单局时长' });
    assert.ok(ctrl, 'attachNumericParamGuard should return a controller');

    assert.deepEqual(input.listenerOptions.get('wheel'), { passive: false });

    let prevented = false;
    input.dispatch('wheel', {
      deltaY: -120,
      preventDefault() {
        prevented = true;
      },
    });

    assert.equal(prevented, true);
    assert.equal(input.value, '75');
    assert.match(input.value, /^\d+$/, 'input value must hold pure digits without unit suffix');
  });

  it('selects pure digits on focus and click without selecting when a drag selection already exists', () => {
    const input = createMockInput({ value: '135' });
    attachNumericParamGuard(input, { min: 40, max: 300, label: '坦克速度' });

    input.dispatch('focus');
    assert.equal(input.getSelectCount(), 1);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, 3);
    assert.equal(input.value, '135');

    // Reset cursor to collapsed state (no drag selection), click should select digits
    input.selectionStart = 1;
    input.selectionEnd = 1;
    input.dispatch('click');
    assert.equal(input.getSelectCount(), 2);

    // Simulate active drag selection (selectionStart !== selectionEnd), click must NOT overwrite
    input.selectionStart = 0;
    input.selectionEnd = 2;
    input.dispatch('click');
    assert.equal(input.getSelectCount(), 2);
  });

  it('blocks native dragstart/drop and collapses full selection on mousedown so dragging never opens a search tab', () => {
    const input = createMockInput({ value: '135' });
    input.setSelectionRange = (s, e) => {
      input.selectionStart = s;
      input.selectionEnd = e;
    };
    attachNumericParamGuard(input, { min: 40, max: 300, label: '坦克速度' });

    assert.equal(input.draggable, false);
    assert.equal(input.getAttribute('draggable'), 'false');

    // Simulate focus selecting all digits, then user presses mousedown to drag-select/edit
    input.dispatch('focus');
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, 3);

    input.dispatch('mousedown', { button: 0, detail: 1 });
    assert.equal(
      input.selectionStart,
      input.selectionEnd,
      'mousedown on fully selected digits must collapse selection to avoid HTML5 text drag-to-search'
    );

    let dragPrevented = false;
    let dragStopped = false;
    input.dispatch('dragstart', {
      preventDefault() { dragPrevented = true; },
      stopPropagation() { dragStopped = true; },
    });
    assert.equal(dragPrevented, true);
    assert.equal(dragStopped, true);

    let dropPrevented = false;
    input.dispatch('drop', {
      preventDefault() { dropPrevented = true; },
      stopPropagation() {},
    });
    assert.equal(dropPrevented, true);
  });

  it('validates [min, max] integer bounds on blur and clears errors on input', () => {
    const input = createMockInput({ value: '999' });
    attachNumericParamGuard(input, { min: 1, max: 12, label: '弹匣上限' });

    input.dispatch('blur');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getCustomValidity().length > 0);

    input.value = '5';
    input.dispatch('input');
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(input.getCustomValidity(), '');

    // Non-numeric / unit-contaminated input is rejected on blur
    input.value = '5发';
    input.dispatch('blur');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getCustomValidity().includes('1'));
  });

  it('discovers and guards all numeric inputs via initAllNumericParamGuards', () => {
    const a = createMockInput({ value: '5', dataset: { min: '1', max: '25', label: '局数' } });
    const b = createMockInput({ value: '8', dataset: { min: '0', max: '60', label: '竞猜时长' } });
    const root = {
      querySelectorAll(selector) {
        assert.match(selector, /param-numeric-input/);
        return [a, b];
      },
    };

    const ctrls = initAllNumericParamGuards(root);
    assert.equal(ctrls.length, 2);
    assert.equal(ctrls[0].validate(), true);
    b.value = '99';
    assert.equal(ctrls[1].validate(), false);
  });
});

describe('dialog-utils.js modal & light-dismiss helpers', () => {
  it('opens modal, clears returnValue on close, and ignores inside-to-outside drags', () => {
    const dlg = createMockDialog();
    setupDialog(dlg);
    openModalDialog(dlg);

    assert.equal(dlg.open, true);
    assert.equal(dlg.showModalCalls, 1);

    // Drag starting inside rect and releasing outside rect should NOT dismiss
    dlg.dispatch('pointerdown', { target: dlg, clientX: 250, clientY: 250 });
    dlg.dispatch('pointerup', { target: dlg, clientX: 20, clientY: 20 });
    assert.equal(dlg.open, true);

    // Click starting and ending on backdrop outside rect SHOULD dismiss & reset returnValue
    dlg.dispatch('pointerdown', { target: dlg, clientX: 20, clientY: 20 });
    dlg.dispatch('pointerup', { target: dlg, clientX: 20, clientY: 20 });
    assert.equal(dlg.open, false);
    assert.equal(dlg.returnValue, '');
  });
});

describe('tactical-renderer.js snapshot interpolation', () => {
  it('interpolates midpoint tank positions, shortest-arc angles, and snaps bounced bullets', () => {
    const prevSnap = {
      tick: 10,
      tanks: [
        { id: 't1', x: 100, y: 200, angle: Math.PI * 0.8, alive: true },
        { id: 't2', x: 300, y: 100, angle: 0, alive: false },
      ],
      bullets: [
        { id: 'b1', x: 10, y: 20, bounces: 1 },
        { id: 'b2', x: 50, y: 60, bounces: 0 },
      ],
    };
    const currSnap = {
      tick: 11,
      tanks: [
        { id: 't1', x: 120, y: 240, angle: -Math.PI * 0.7, alive: true },
        { id: 't2', x: 320, y: 120, angle: 1, alive: false },
      ],
      bullets: [
        { id: 'b1', x: 30, y: 40, bounces: 1 },
        { id: 'b2', x: 90, y: 100, bounces: 1 },
      ],
    };

    const mid = interpolateSnapshots(prevSnap, currSnap, 0.5);
    assert.equal(mid.tanks[0].x, 110);
    assert.equal(mid.tanks[0].y, 220);
    // Shortest arc from +0.8*PI to -0.7*PI is +0.5*PI; halfway is +1.05*PI => wrapped to -0.95*PI
    assert.ok(
      Math.abs(mid.tanks[0].angle - (-Math.PI * 0.95)) < 1e-9,
      `Expected shortest-arc midpoint ~${-Math.PI * 0.95}, got ${mid.tanks[0].angle}`
    );

    // Dead tanks must not interpolate
    assert.equal(mid.tanks[1].x, 320);

    // Continuous-flight bullet (bounces unchanged) interpolates linearly
    assert.equal(mid.bullets[0].x, 20);
    assert.equal(mid.bullets[0].y, 30);

    // Bounced bullet (bounces changed 0 -> 1) snaps to currBullet to avoid wall clipping
    assert.equal(mid.bullets[1].x, 90);
    assert.equal(mid.bullets[1].y, 100);

    // Alpha clamping outside [0, 1]
    const clampedLow = interpolateSnapshots(prevSnap, currSnap, -0.4);
    assert.equal(clampedLow.tanks[0].x, 100);
    const clampedHigh = interpolateSnapshots(prevSnap, currSnap, 2.5);
    assert.equal(clampedHigh.tanks[0].x, 120);
  });

  it('formatTankDisplayLabel strips weapon and overheat tags in nameOnly mode while preserving them otherwise', () => {
    const laserHeatedTank = {
      id: 'bot-1',
      name: '  闪电几何号  ',
      specialWeapon: 'LASER',
      overheated: true,
    };
    assert.equal(formatTankDisplayLabel(laserHeatedTank, { nameOnly: true }), '闪电几何号');
    assert.equal(
      formatTankDisplayLabel(
        { id: 'bot-2', name: '暴走炮手', specialWeapon: 'SCATTER', overheated: false },
        { nameOnly: true }
      ),
      '暴走炮手'
    );
    assert.equal(
      formatTankDisplayLabel(
        { id: 'bot-3', name: '电磁工兵', weapon: 'EMP', overheated: true },
        { nameOnly: true }
      ),
      '电磁工兵'
    );
    assert.equal(formatTankDisplayLabel({ id: 'fallback-tank', name: '' }, { nameOnly: true }), 'fallback-tank');
    assert.equal(formatTankDisplayLabel(null, { nameOnly: true }), '');

    assert.equal(
      formatTankDisplayLabel({ id: 'bot-1', name: '闪电几何号', specialWeapon: 'LASER', overheated: true }),
      '闪电几何号 [LASER] 🔥过热'
    );
    assert.equal(
      formatTankDisplayLabel(
        { id: 'bot-2', name: '暴走炮手', specialWeapon: 'SCATTER', overheated: false },
        { nameOnly: false }
      ),
      '暴走炮手 [SCATTER]'
    );
    assert.equal(
      formatTankDisplayLabel(
        { id: 'bot-3', name: '电磁工兵', weapon: 'EMP', overheated: true },
        { nameOnly: false }
      ),
      '电磁工兵 [EMP] 🔥过热'
    );
    assert.equal(
      formatTankDisplayLabel({ id: 'bot-4', name: '游侠', specialWeapon: 'NORMAL', overheated: false }),
      '游侠'
    );
    assert.equal(
      formatTankDisplayLabel({ id: 'bot-5', name: '脉冲手', specialWeapon: 'LASER', tacticalItem: 'EMP', overheated: false }),
      '脉冲手 [LASER] [+EMP]'
    );
  });
});

describe('tabs-utils.js accessible tabs controller', () => {
  it('toggles aria-selected, hidden="until-found", arrow-key selection, and omits aria-controls', () => {
    const tab1 = createMockTabNode({ id: 'tab-standings', attrs: { role: 'tab', 'aria-selected': 'true' } });
    const tab2 = createMockTabNode({ id: 'tab-wager', attrs: { role: 'tab', 'aria-selected': 'false' } });
    const tab3 = createMockTabNode({ id: 'tab-killfeed', attrs: { role: 'tab', 'aria-selected': 'false' } });

    const panel1 = createMockTabNode({ id: 'panel-standings', attrs: { role: 'tabpanel', 'aria-labelledby': 'tab-standings' }, hasFocusable: true });
    const panel2 = createMockTabNode({ id: 'panel-wager', attrs: { role: 'tabpanel', 'aria-labelledby': 'tab-wager', hidden: '' }, hasFocusable: true });
    const panel3 = createMockTabNode({ id: 'panel-killfeed', attrs: { role: 'tabpanel', 'aria-labelledby': 'tab-killfeed', hidden: '' }, hasFocusable: false });

    const tabs = [tab1, tab2, tab3];
    const panels = [panel1, panel2, panel3];

    const docMock = {
      querySelectorAll(selector) {
        if (selector === '[role="tabpanel"]') return panels;
        return [];
      },
    };
    const tablist = createMockTabNode({ id: 'arena-tabs', attrs: { role: 'tablist' } });
    tablist.ownerDocument = docMock;
    tablist.querySelectorAll = (selector) => (selector === '[role="tab"]' ? tabs : []);

    const ctrl = initTabs(tablist);

    // Initial state sync: zero aria-controls, tab1 selected, panels 2 & 3 hidden="until-found"
    for (const tab of tabs) {
      assert.equal(tab.hasAttribute('aria-controls'), false, 'tabs must not use aria-controls');
    }
    assert.equal(ctrl.getSelectedTab(), tab1);
    assert.equal(tab1.getAttribute('aria-selected'), 'true');
    assert.equal(tab1.getAttribute('tabindex'), '0');
    assert.equal(tab1.hasAttribute('focusgroupstart'), true);
    assert.equal(tab2.getAttribute('aria-selected'), 'false');
    assert.equal(tab2.getAttribute('tabindex'), '-1');
    assert.equal(panel1.getAttribute('hidden'), null);
    assert.equal(panel2.getAttribute('hidden'), 'until-found');
    assert.equal(panel3.getAttribute('hidden'), 'until-found');

    // ArrowRight moves selection & focus to tab2
    let prevented = false;
    tablist.dispatchEvent({
      type: 'keydown',
      key: 'ArrowRight',
      isComposing: false,
      target: tab1,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(ctrl.getSelectedTab(), tab2);
    assert.equal(tab2.getAttribute('aria-selected'), 'true');
    assert.equal(tab2.hasAttribute('focusgroupstart'), true);
    assert.equal(tab2.focusCalls, 1);
    assert.equal(tab2.scrollCalls, 1);
    assert.equal(panel1.getAttribute('hidden'), 'until-found');
    assert.equal(panel2.getAttribute('hidden'), null);

    // IME composing keydown must be ignored
    tablist.dispatchEvent({
      type: 'keydown',
      key: 'ArrowRight',
      isComposing: true,
      target: tab2,
      preventDefault() {},
    });
    assert.equal(ctrl.getSelectedTab(), tab2);

    // End jumps to tab3 (which has no focusable children, so panel3 receives tabindex="0")
    tablist.dispatchEvent({
      type: 'keydown',
      key: 'End',
      isComposing: false,
      target: tab2,
      preventDefault() {},
    });
    assert.equal(ctrl.getSelectedTab(), tab3);
    assert.equal(panel3.getAttribute('hidden'), null);
    assert.equal(panel3.getAttribute('tabindex'), '0');

    // beforematch on hidden panel1 brings tab1 back
    panel1.dispatchEvent({ type: 'beforematch' });
    assert.equal(ctrl.getSelectedTab(), tab1);
    assert.equal(panel1.getAttribute('hidden'), null);
    assert.equal(panel3.getAttribute('hidden'), 'until-found');

    ctrl.destroy();
  });
});

describe('audio-synth.js zero-asset procedural Web Audio synth', () => {
  it('supports mute toggle and synthesizes events safely when AudioContext is mocked or absent', async () => {
    // Without AudioContext (Node default)
    const noopSynth = createAudioSynth();
    assert.equal(noopSynth.isMuted(), false);
    assert.equal(noopSynth.setMuted(true), true);
    assert.equal(noopSynth.isMuted(), true);
    assert.equal(await noopSynth.resume(), false);
    noopSynth.playShoot('NORMAL');
    noopSynth.playShoot('LASER');
    noopSynth.playLaserCharge();
    noopSynth.playShoot('HOMING');
    noopSynth.playShoot('SCATTER');
    noopSynth.playShoot('BREACHER');
    noopSynth.playBounce(3);
    noopSynth.playShieldBreak();
    assert.equal('playMineDetonation' in noopSynth, false, 'playMineDetonation must be permanently removed');
    noopSynth.playEmpPulse();
    noopSynth.playOverdrive();
    noopSynth.playAmmoPickup();
    noopSynth.playCloak();
    noopSynth.playShockwave();
    noopSynth.playBreacherBlast();
    assert.equal('playWallBreak' in noopSynth, false, 'playWallBreak must be removed');
    assert.equal('playThunderStrike' in noopSynth, false, 'playThunderStrike must be removed');
    noopSynth.playSuddenDeathZap();
    noopSynth.playRoundVictory();
    noopSynth.dispose();

    // With mocked AudioContext
    const createdOscFrequencies = [];
    let speakerConnections = 0;
    let streamDestConnections = 0;
    let keepAliveStarted = 0;
    let keepAliveStopped = 0;
    class MockAudioParam {
      constructor(initial = 0) {
        this.value = initial;
      }
      setValueAtTime(val) {
        this.value = val;
      }
      linearRampToValueAtTime() {}
      exponentialRampToValueAtTime() {}
      setTargetAtTime(val) {
        this.value = val;
      }
    }
    class MockNode {
      connect() {}
      start() {}
      stop() {}
    }
    class MockAudioContext {
      constructor() {
        this.state = 'suspended';
        this.currentTime = 0;
        this.sampleRate = 44100;
        this.destination = { kind: 'speaker' };
      }
      async resume() {
        this.state = 'running';
      }
      async close() {
        this.state = 'closed';
      }
      createDynamicsCompressor() {
        return {
          threshold: new MockAudioParam(),
          knee: new MockAudioParam(),
          ratio: new MockAudioParam(),
          attack: new MockAudioParam(),
          release: new MockAudioParam(),
          connect() {},
        };
      }
      createGain() {
        return {
          gain: new MockAudioParam(1),
          connect(dest) {
            if (dest?.kind === 'speaker') speakerConnections += 1;
            if (dest?.kind === 'mediaStreamDest') streamDestConnections += 1;
          },
        };
      }
      createMediaStreamDestination() {
        return {
          kind: 'mediaStreamDest',
          stream: { id: 'mock-captured-audio-stream', getAudioTracks: () => [{ kind: 'audio', stop() {} }] },
        };
      }
      createConstantSource() {
        return {
          offset: new MockAudioParam(0),
          connect() {},
          start() {
            keepAliveStarted += 1;
          },
          stop() {
            keepAliveStopped += 1;
          },
        };
      }
      createBuffer(channels, length) {
        return { getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        return new MockNode();
      }
      createBiquadFilter() {
        return {
          type: 'bandpass',
          Q: new MockAudioParam(),
          frequency: new MockAudioParam(),
          connect() {},
        };
      }
      createOscillator() {
        const freqParam = new MockAudioParam();
        createdOscFrequencies.push(freqParam);
        return {
          type: 'sine',
          frequency: freqParam,
          connect() {},
          start() {},
          stop() {},
        };
      }
    }

    const prevAudioCtx = globalThis.AudioContext;
    globalThis.AudioContext = MockAudioContext;
    try {
      const synth = createAudioSynth();
      const resumed = await synth.resume();
      assert.equal(resumed, true);

      synth.playShoot('NORMAL');
      synth.playBounce(1);
      const firstBounceFreq = createdOscFrequencies.at(-2).value;
      const synth2 = createAudioSynth();
      await synth2.resume();
      synth2.playBounce(5);
      const fifthBounceFreq = createdOscFrequencies.at(-2).value;
      assert.ok(fifthBounceFreq > firstBounceFreq, 'higher bounce count should raise pitch');

      synth.playShieldBreak();
      assert.equal(synth.playMineDetonation, undefined, 'playMineDetonation must be permanently removed');
      synth.playSuddenDeathZap();
      synth.playRoundVictory();

      assert.equal(typeof synth.playEmpPulse, 'function', 'audio-synth must expose playEmpPulse()');
      assert.equal(typeof synth.playOverdrive, 'function', 'audio-synth must expose playOverdrive()');

      const beforeLaser = createdOscFrequencies.length;
      synth.playShoot('LASER');
      assert.ok(createdOscFrequencies.length > beforeLaser, 'playShoot(LASER) should synthesize oscillators');

      const beforeLaserCharge = createdOscFrequencies.length;
      assert.equal(typeof synth.playLaserCharge, 'function', 'audio-synth must expose playLaserCharge()');
      synth.playLaserCharge();
      assert.ok(createdOscFrequencies.length > beforeLaserCharge, 'playLaserCharge() should synthesize oscillators');

      const beforeHoming = createdOscFrequencies.length;
      synth.playShoot('HOMING');
      assert.ok(createdOscFrequencies.length > beforeHoming, 'playShoot(HOMING) should synthesize oscillators');

      const beforeEmp = createdOscFrequencies.length;
      synth.playEmpPulse();
      assert.ok(createdOscFrequencies.length > beforeEmp, 'playEmpPulse() should synthesize oscillators');

      const beforeOverdrive = createdOscFrequencies.length;
      synth.playOverdrive();
      assert.ok(createdOscFrequencies.length > beforeOverdrive, 'playOverdrive() should synthesize oscillators');

      // Preserved 10-crate SFX methods (zero weather/destructible/MINE audio voices)
      for (const methodName of [
        'playAmmoPickup',
        'playCloak',
        'playShockwave',
        'playBreacherBlast',
      ]) {
        assert.equal(typeof synth[methodName], 'function', `audio-synth must expose ${methodName}()`);
        synth[methodName]();
      }
      assert.equal(synth.playWallBreak, undefined, 'playWallBreak must be removed');
      assert.equal(synth.playThunderStrike, undefined, 'playThunderStrike must be removed');
      synth.playShoot('BREACHER');

      assert.ok(createdOscFrequencies.length >= 16);
      synth.dispose();
      synth2.dispose();

      // Silent MediaStream capture mode for offline HD video recording
      const prevSpeakers = speakerConnections;
      const captureSynth = createAudioSynth({ initialMuted: false, captureStream: true });
      await captureSynth.resume();
      const capturedStream = captureSynth.getAudioStream();
      assert.equal(capturedStream?.id, 'mock-captured-audio-stream');
      assert.equal(speakerConnections, prevSpeakers, 'captureStream mode must not connect audio to speakers');
      assert.equal(streamDestConnections, 1, 'captureStream mode must route masterGain to MediaStreamDestination');
      assert.equal(keepAliveStarted, 1, 'captureStream mode must start silent keep-alive source');
      captureSynth.dispose();
      assert.equal(keepAliveStopped, 1, 'dispose() must stop silent keep-alive source');
    } finally {
      globalThis.AudioContext = prevAudioCtx;
    }
  });
});

describe('video-exporter.js HD presets, MIME negotiation, and replay duration helpers', () => {
  it('defines 1080p and 2K (1440p) 60fps high-bitrate presets', () => {
    assert.equal(VIDEO_QUALITY_PRESETS['1080p'].width, 1920);
    assert.equal(VIDEO_QUALITY_PRESETS['1080p'].height, 1080);
    assert.equal(VIDEO_QUALITY_PRESETS['1080p'].fps, 60);
    assert.ok(VIDEO_QUALITY_PRESETS['1080p'].videoBitsPerSecond >= 10_000_000);

    assert.equal(VIDEO_QUALITY_PRESETS['1440p'].width, 2560);
    assert.equal(VIDEO_QUALITY_PRESETS['1440p'].height, 1440);
    assert.equal(VIDEO_QUALITY_PRESETS['1440p'].fps, 60);
    assert.ok(VIDEO_QUALITY_PRESETS['1440p'].videoBitsPerSecond > VIDEO_QUALITY_PRESETS['1080p'].videoBitsPerSecond);
  });

  it('negotiates MP4 H.264 first and falls back cleanly to WebM VP9/VP8 or video-only', () => {
    const mp4Pick = selectBestVideoMimeType({
      hasAudio: true,
      isTypeSupported: (mime) => mime.startsWith('video/mp4;codecs=avc1.640028'),
    });
    assert.equal(mp4Pick?.extension, 'mp4');
    assert.match(mp4Pick?.codecLabel || '', /MP4/);

    const webmPick = selectBestVideoMimeType({
      hasAudio: true,
      isTypeSupported: (mime) => mime === 'video/webm;codecs=vp9,opus',
    });
    assert.equal(webmPick?.extension, 'webm');
    assert.equal(webmPick?.mimeType, 'video/webm;codecs=vp9,opus');

    const videoOnlyPick = selectBestVideoMimeType({
      hasAudio: false,
      isTypeSupported: (mime) => mime === 'video/webm;codecs=vp8',
    });
    assert.equal(videoOnlyPick?.extension, 'webm');
    assert.equal(videoOnlyPick?.mimeType, 'video/webm;codecs=vp8');

    const nonePick = selectBestVideoMimeType({
      hasAudio: true,
      isTypeSupported: () => false,
    });
    assert.equal(nonePick, null);
  });

  it('formats filenames, replay durations, and byte sizes deterministically', () => {
    assert.equal(
      buildVideoFilename({ id: 'bout_42/final!test' }, '1080p', 'mp4'),
      'tank-cricket-1080p60-bout_42-final-test.mp4'
    );
    assert.equal(
      buildVideoFilename({ id: 'match-7' }, '1440p', 'webm'),
      'tank-cricket-2K60-match-7.webm'
    );

    const dur = computeReplayDurationSec({
      frames: [{ tick: 0 }, { tick: 60 }, { tick: 360 }],
    });
    assert.equal(dur.combatSec, 6);
    assert.equal(dur.totalSec, 6 + END_CARD_SECONDS);
    assert.equal(computeReplayDurationSec({ frames: [] }).totalSec, 0);

    assert.equal(formatBytes(512 * 1024), '512 KB');
    assert.equal(formatBytes(12.5 * 1024 * 1024), '12.5 MB');
  });
});

describe('HTTP static assets, offline constraints, HTML & CSS guards', () => {
  it('serves all UI assets with HTTP 200, offline compliance, accessible tabs, and CSS guards', async () => {
    const server = await createArenaServer({ port: 0, host: '127.0.0.1' });
    try {
      const baseUrl = server.url || `http://127.0.0.1:${server.port}`;

      const routes = [
        '/',
        '/arena',
        '/styles.css',
        '/workbench.css',
        '/arena.css',
        '/garage-store.js',
        '/workbench.js',
        '/assets-3d/diorama-math.js',
        '/assets-3d/diorama-meshes.js',
        '/assets-3d/diorama-gl-engine.js',
        '/tactical-renderer.js',
        '/tank-models-2d.js',
        '/tabs-utils.js',
        '/theme-utils.js',
        '/shared/simulation.js',
        '/shared/factions.js',
        '/shared/maze.js',
        '/shared/bot-api-spec.js',
        '/shared/battle-report.js',
        '/shared/bot-benchmark.js',
        '/arena-view.js',
        '/audio-synth.js',
        '/video-exporter.js',
        '/input-guards.js',
        '/dialog-utils.js',
      ];

      const bodies = new Map();
      for (const route of routes) {
        const res = await fetch(`${baseUrl}${route}`);
        assert.equal(res.status, 200, `Expected 200 OK for ${route}, got ${res.status}`);
        bodies.set(route, await res.text());
      }

      for (const htmlRoute of ['/', '/arena']) {
        const html = bodies.get(htmlRoute);
        assert.match(html, /<html\b[^>]*lang="zh-CN"/i, `${htmlRoute} must declare <html lang="zh-CN">`);
        assert.match(
          html,
          /<meta\b[^>]*name="color-scheme"[^>]*content="light dark"/i,
          `${htmlRoute} must declare color-scheme meta`
        );
        assert.doesNotMatch(
          html,
          /<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i,
          `${htmlRoute} must contain zero external http(s) script/link URLs`
        );
        assert.match(html, /<dialog\b[^>]*closedby="any"/i, `${htmlRoute} must use <dialog closedby="any">`);
        assert.doesNotMatch(html, /role=["']dialog["']/i, `${htmlRoute} must not set role="dialog" on <dialog>`);
        assert.doesNotMatch(html, /aria-modal=/i, `${htmlRoute} must not set aria-modal on modal <dialog>`);
        const tabTags = html.match(/<(?:button|a)\b[^>]*role=["']tab["'][^>]*>/gi) || [];
        assert.ok(tabTags.length >= 2, `${htmlRoute} must include role="tab" controls`);
        for (const tabTag of tabTags) {
          assert.doesNotMatch(tabTag, /aria-controls=/i, `${htmlRoute} tabs must omit aria-controls: ${tabTag}`);
        }

        // Verify pure-digit .param-numeric-input compliance (Rule #8)
        const numericInputs = html.match(/<input\b[^>]*class="[^"]*param-numeric-input[^"]*"[^>]*>/gi) || [];
        assert.ok(numericInputs.length >= 1, `${htmlRoute} must include guarded .param-numeric-input elements`);
        for (const tag of numericInputs) {
          assert.match(tag, /type="text"/i, `${htmlRoute} numeric param must use type="text": ${tag}`);
          assert.match(tag, /inputmode="numeric"/i, `${htmlRoute} numeric param must use inputmode="numeric": ${tag}`);
          assert.match(tag, /pattern="\[0-9\]\+"/i, `${htmlRoute} numeric param must use pattern="[0-9]+": ${tag}`);
          assert.match(tag, /value="\d+"/i, `${htmlRoute} numeric param default value must contain pure digits: ${tag}`);
        }
      }

      const indexHtml = bodies.get('/');
      for (const requiredId of [
        'open-account-btn',
        'account-dialog',
        'account-list-grid',
        'account-login-form',
        'garage-slots-list',
        'garage-new-btn',
        'garage-clone-btn',
        'import-bot-js-file',
        'export-bot-js-btn',
        'garage-deploy-all-btn',
        'deploy-as-new-btn',
        'toggle-slot-enabled-btn',
        'delete-slot-btn',
        'open-battle-report-btn',
        'battle-report-dialog',
        'copy-report-for-ai-btn',
        'run-benchmark-btn',
        'benchmark-progress',
        'benchmark-progress-text',
        'benchmark-summary-panel',
        'api-dialog-body',
      ]) {
        assert.match(
          indexHtml,
          new RegExp(`id="${requiredId}"`),
          `index.html missing control #${requiredId}`
        );
      }
      assert.match(indexHtml, /value="garage"/, 'index.html missing garage brawl sparring radio option');

      // Accessible native <progress> & battle-report dialog checks
      assert.match(indexHtml, /<label\b[^>]*for="benchmark-progress"/i, 'index.html missing <label for="benchmark-progress">');
      assert.match(
        indexHtml,
        /<progress\b[^>]*id="benchmark-progress"[^>]*max="100"[^>]*><\/progress>/i,
        'index.html <progress id="benchmark-progress"> must be empty inside (zero fallback text)'
      );
      const progressTagMatch = indexHtml.match(/<progress\b[^>]*id="benchmark-progress"[^>]*>/i);
      assert.ok(progressTagMatch, 'index.html missing <progress id="benchmark-progress">');
      assert.doesNotMatch(progressTagMatch[0], /\btabindex=/i, '<progress> must never carry tabindex');
      assert.match(
        indexHtml,
        /<span\b[^>]*id="benchmark-progress-text"[^>]*role="status"[^>]*aria-live="polite"/i,
        'index.html missing live status region #benchmark-progress-text'
      );
      assert.match(
        indexHtml,
        /<dialog\b[^>]*id="battle-report-dialog"[^>]*closedby="any"[^>]*aria-labelledby="battle-report-title"/i,
        'index.html #battle-report-dialog must use closedby="any" and aria-labelledby="battle-report-title"'
      );

      // Verify zero duplicate IDs in index.html
      const indexIds = [...indexHtml.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
      assert.equal(new Set(indexIds).size, indexIds.length, 'index.html must have zero duplicate element IDs');

      // Verify every getElementById in workbench.js exists in index.html
      const workbenchJs = bodies.get('/workbench.js');
      assert.doesNotMatch(workbenchJs, /\.innerHTML\b/, 'workbench.js must never use innerHTML');
      assert.doesNotMatch(workbenchJs, /['"]node:/, 'workbench.js must not import node:* modules');
      const allSevenModes = [
        'free_for_all',
        'duel_bracket',
        'king_of_hill',
        'round_robin',
        'elimination_royale',
        'bounty_blitz',
        'team_clash',
      ];
      for (const modeKey of allSevenModes) {
        assert.match(workbenchJs, new RegExp(`\\b${modeKey}\\s*:`), `workbench.js MODE_LABELS missing ${modeKey}`);
      }
      const workbenchReferencedIds = [
        ...workbenchJs.matchAll(/document\.getElementById\(['"]([a-zA-Z0-9_-]+)['"]\)/g),
      ].map((m) => m[1]);
      assert.ok(workbenchReferencedIds.length >= 30);
      for (const id of workbenchReferencedIds) {
        assert.match(
          indexHtml,
          new RegExp(`id="${id}"`),
          `index.html missing element #${id} referenced in workbench.js`
        );
      }

      const arenaHtml = bodies.get('/arena');
      assert.match(arenaHtml, /<body\b[^>]*class="[^"]*cockpit-body[^"]*"/i);
      assert.match(arenaHtml, /href="\/styles\.css"/);
      assert.match(arenaHtml, /href="\/arena\.css"/);
      assert.match(arenaHtml, /class="[^"]*live-pulse-dot[^"]*"/);
      assert.match(arenaHtml, /id="arena-dock"/);
      assert.match(arenaHtml, /id="name-only-toggle"/);
      assert.match(arenaHtml, /id="toggle-dock-btn"/);
      assert.match(arenaHtml, /id="fullscreen-stage-btn"/);
      assert.match(arenaHtml, /id="restore-dock-btn"/);
      assert.match(arenaHtml, /id="arena-tabs"/);
      assert.match(arenaHtml, /id="fps-telemetry-pill"/);
      assert.match(arenaHtml, /id="combatant-hud-strip"/);
      assert.match(arenaHtml, /id="mutator-banner"/);
      assert.match(arenaHtml, /id="round-robin-card"/);
      assert.match(arenaHtml, /id="robin-progress-badge"/);
      assert.match(arenaHtml, /id="round-robin-body"/);
      assert.match(arenaHtml, /id="royale-card"/);
      assert.match(arenaHtml, /id="royale-alive-badge"/);
      assert.match(arenaHtml, /id="royale-body"/);
      assert.match(arenaHtml, /id="team-clash-card"/);
      assert.match(arenaHtml, /id="team-clash-score-badge"/);
      assert.match(arenaHtml, /id="team-clash-body"/);
      assert.match(arenaHtml, /id="bounty-blitz-card"/);
      assert.match(arenaHtml, /id="bounty-blitz-badge"/);
      assert.match(arenaHtml, /id="bounty-blitz-body"/);
      assert.match(arenaHtml, /id="theme-toggle-btn"/);
      assert.match(arenaHtml, /id="kill-unread-badge"/);
      assert.match(arenaHtml, /id="panel-wager"[^>]*hidden/i);
      assert.match(arenaHtml, /id="panel-killfeed"[^>]*hidden/i);
      assert.match(arenaHtml, /id="settings-dialog"/);
      assert.match(arenaHtml, /id="replay-dialog"/);
      assert.match(arenaHtml, /id="video-export-dialog"/);
      assert.match(arenaHtml, /id="awards-dialog"/);
      assert.match(arenaHtml, /id="aftermath-export-video-btn"/);
      assert.match(arenaHtml, /id="replay-bar-export-video-btn"/);
      assert.match(arenaHtml, /id="export-video-btn"/);
      assert.match(arenaHtml, /id="export-video-quality"/);
      assert.match(arenaHtml, /id="export-video-audio"/);
      assert.match(
        arenaHtml,
        /<dialog\b[^>]*id="video-export-dialog"[^>]*closedby="any"[^>]*aria-labelledby="video-export-title"/i,
        'arena.html #video-export-dialog must use closedby="any" and aria-labelledby="video-export-title"'
      );
      assert.match(arenaHtml, /<label\b[^>]*for="video-export-progress"/i, 'arena.html missing <label for="video-export-progress">');
      assert.match(
        arenaHtml,
        /<progress\b[^>]*id="video-export-progress"[^>]*max="100"[^>]*><\/progress>/i,
        'arena.html <progress id="video-export-progress"> must be empty inside'
      );
      const videoProgressMatch = arenaHtml.match(/<progress\b[^>]*id="video-export-progress"[^>]*>/i);
      assert.ok(videoProgressMatch, 'arena.html missing <progress id="video-export-progress">');
      assert.doesNotMatch(videoProgressMatch[0], /\btabindex=/i, '<progress id="video-export-progress"> must never carry tabindex');
      assert.match(
        arenaHtml,
        /<span\b[^>]*id="video-export-status"[^>]*role="status"[^>]*aria-live="polite"/i,
        'arena.html missing live status region #video-export-status'
      );
      assert.match(arenaHtml, /<span class="param-unit">/);
      assert.match(arenaHtml, /<fieldset\b[\s\S]*<legend>赛制模式<\/legend>/);
      assert.match(arenaHtml, /<fieldset\b[\s\S]*<legend>迷宫规模<\/legend>/);
      assert.match(arenaHtml, /name="mazeScale"\s+value="colossal"/);

      // Verify Wave 6 7-mode <select id="cfg-mode-select"> + #mode-rule-hint + #cfg-random-mutators
      const modeSelectMatch = arenaHtml.match(/<select\b[^>]*id="cfg-mode-select"[^>]*>([\s\S]*?)<\/select>/i);
      assert.ok(modeSelectMatch, 'arena.html missing <select id="cfg-mode-select">');
      assert.match(modeSelectMatch[0], /name="mode"/, '#cfg-mode-select must carry name="mode"');
      for (const modeKey of allSevenModes) {
        assert.match(
          modeSelectMatch[1],
          new RegExp(`<option\\b[^>]*value="${modeKey}"`, 'i'),
          `#cfg-mode-select missing <option value="${modeKey}">`
        );
      }
      assert.match(arenaHtml, /id="mode-rule-hint"/, 'arena.html missing #mode-rule-hint');
      const mutatorCheckMatch = arenaHtml.match(/<input\b[^>]*id="cfg-random-mutators"[^>]*>/i);
      assert.ok(mutatorCheckMatch, 'arena.html missing #cfg-random-mutators checkbox');
      assert.match(mutatorCheckMatch[0], /type="checkbox"/i);
      assert.match(mutatorCheckMatch[0], /name="randomMutators"/);

      const arenaNumericInputs = arenaHtml.match(/<input\b[^>]*class="[^"]*param-numeric-input[^"]*"[^>]*>/gi) || [];
      assert.equal(arenaNumericInputs.length, 9, 'arena.html must preserve all 9 .param-numeric-input fields');

      const maxBotsInputMatch = arenaHtml.match(/<input\b[^>]*id="cfg-max-bots-per-bout"[^>]*>/i);
      assert.ok(maxBotsInputMatch, 'arena.html missing #cfg-max-bots-per-bout numeric param input');
      assert.match(maxBotsInputMatch[0], /name="maxBotsPerBout"/);
      assert.match(maxBotsInputMatch[0], /data-min="2"/);
      assert.match(maxBotsInputMatch[0], /data-max="24"/);

      // Verify zero duplicate IDs in arena.html
      const arenaIds = [...arenaHtml.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
      assert.equal(new Set(arenaIds).size, arenaIds.length, 'arena.html must have zero duplicate element IDs');

      // Verify every getElementById in arena-view.js exists in arena.html
      const arenaViewJs = bodies.get('/arena-view.js');
      assert.doesNotMatch(arenaViewJs, /['"]node:/, 'arena-view.js must not import node:* modules');
      const videoExporterJs = bodies.get('/video-exporter.js');
      assert.doesNotMatch(videoExporterJs, /['"]node:/, 'video-exporter.js must not import node:* modules');
      assert.doesNotMatch(videoExporterJs, /https?:\/\//i, 'video-exporter.js must contain zero external URLs');
      for (const modeKey of allSevenModes) {
        assert.match(arenaViewJs, new RegExp(`\\b${modeKey}\\s*:`), `arena-view.js MODE_LABELS missing ${modeKey}`);
      }
      const referencedIds = [...arenaViewJs.matchAll(/document\.getElementById\(['"]([a-zA-Z0-9_-]+)['"]\)/g)].map(
        (m) => m[1]
      );
      assert.ok(referencedIds.length >= 60);
      for (const id of referencedIds) {
        assert.match(arenaHtml, new RegExp(`id="${id}"`), `arena.html missing element #${id} referenced in arena-view.js`);
      }

      const stylesCss = bodies.get('/styles.css');
      const workbenchCss = bodies.get('/workbench.css');
      const arenaCss = bodies.get('/arena.css');
      const combinedCss = `${stylesCss}\n${workbenchCss}\n${arenaCss}`;

      assert.match(arenaCss, /\.arena-stage-frame\s*\{[^}]*overflow:\s*clip\s*;/);
      assert.match(arenaCss, /\.arena-stage-frame\s+\.arena-canvas\s*\{[^}]*display:\s*block\s*;/);
      assert.match(arenaCss, /body\.dock-collapsed\s+\.arena-dock\s*\{[^}]*display:\s*none\s*;/);
      assert.match(arenaCss, /#arena-stage-frame:fullscreen\s*\{/);
      assert.match(arenaCss, /\.arena-viewport-col\[data-name-only="true"\]/);
      assert.match(arenaCss, /\.stage-broadcast-bar\s*\{/);
      assert.match(arenaCss, /\.stage-combatant-bar\s*\{/);
      // Unobstructed Battlefield Guard: broadcast banners & combatant HUD must sit OUTSIDE #arena-stage-frame!
      const stageFrameMatch = arenaHtml.match(/<div\b[^>]*id="arena-stage-frame"[^>]*>([\s\S]*?)<!-- Dedicated Non-Overlapping Bottom Combatant/i);
      assert.ok(stageFrameMatch, 'arena.html must separate #arena-stage-frame from bottom combatant bar');
      for (const externalHudId of ['match-banner', 'mutator-banner', 'bullet-time-banner', 'sudden-death-banner', 'kill-feed-toasts', 'combatant-hud-strip']) {
        assert.doesNotMatch(
          stageFrameMatch[1],
          new RegExp(`id="${externalHudId}"`),
          `#${externalHudId} must sit OUTSIDE #arena-stage-frame so it never blocks the battlefield map`
        );
      }
      assert.match(arenaCss, /\.mutator-banner-pill\s*\{/);
      assert.match(arenaCss, /\.mode-rule-hint\s*\{/);
      assert.match(arenaCss, /\.mutator-toggle-row\s*\{/);
      assert.match(arenaCss, /\.robin-table\s*\{/);
      assert.match(arenaCss, /\.royale-section\s*\{/);
      assert.match(arenaCss, /\.team-scoreboard\s*\{/);
      assert.match(arenaCss, /\.bounty-leader-card\s*\{/);

      assert.doesNotMatch(
        combinedCss,
        /https?:\/\//i,
        'CSS bundles must contain zero external http(s) URLs'
      );
      assert.match(stylesCss, /:root\s*\{[^}]*color-scheme:\s*light dark\s*;/);
      assert.match(stylesCss, /dialog\[open\]/);
      assert.match(stylesCss, /dialog:modal/);
      assert.match(stylesCss, /:user-invalid/);
      assert.match(stylesCss, /\[role="tab"\]\[aria-selected="true"\]::after/);
      assert.match(combinedCss, /\bcontain:\s*[^;]+;/);
      assert.doesNotMatch(
        combinedCss,
        /(?<!user-):invalid\b/,
        'CSS must use :user-invalid instead of bare :invalid'
      );
      assert.doesNotMatch(
        arenaCss,
        /(?:^|\n)\s*dialog\s*\{[^}]*display\s*:/,
        'arena.css must never set display on bare dialog selector'
      );
      assert.doesNotMatch(
        workbenchCss,
        /(?:^|\n)\s*dialog\s*\{[^}]*display\s*:/,
        'workbench.css must never set display on bare dialog selector'
      );
      assert.match(workbenchCss, /progress::-webkit-progress-value/);
      assert.match(workbenchCss, /progress::-moz-progress-bar/);
      assert.match(arenaCss, /\.video-export-progress::-webkit-progress-value/);
      assert.match(arenaCss, /\.video-export-progress::-moz-progress-bar/);

      // Ensure -webkit- and -moz- pseudo-elements/selectors are never grouped in the same CSS rule
      const strippedCss = combinedCss.replace(/\/\*[\s\S]*?\*\//g, '');
      const selectorHeaders = [...strippedCss.matchAll(/([^{};]+)\{/g)].map((m) => m[1].trim());
      for (const selector of selectorHeaders) {
        assert.equal(
          /-webkit-/.test(selector) && /-moz-/.test(selector),
          false,
          `CSS must never group -webkit- and -moz- selectors in one rule: ${selector}`
        );
      }
      assert.match(stylesCss, /contrast-color\(/);
      assert.match(stylesCss, /color-mix\(in oklab,/);
      assert.match(stylesCss, /@media\s*\(\s*forced-colors:\s*active\s*\)/);
      // Regression guard: code editor textarea must lock dark color-scheme and dark background on focus
      assert.match(stylesCss, /textarea\.code-editor:focus:not\(:disabled\)/);
      assert.match(workbenchCss, /textarea\.code-editor\.code-editor-input:focus:not\(:disabled\)/);
      assert.match(stylesCss, /color-scheme:\s*only dark\s*;/);
      // Verify Wave 7 multi-faction & map-style controls exist
      assert.match(arenaHtml, /id="quick-mode-select"/);
      assert.match(arenaHtml, /id="quick-map-style-select"/);
      assert.match(arenaHtml, /id="quick-map-theme-select"/);
      assert.match(arenaHtml, /id="cfg-map-style-select"/);
      assert.match(arenaHtml, /id="cfg-map-theme-select"/);
      assert.match(indexHtml, /id="bot-team-select"/);
      assert.match(indexHtml, /id="sparring-map-style"/);
      assert.match(indexHtml, /id="sparring-map-theme"/);

      // Verify restored classic 2D map & theme labels (classic default), zero 3D-camera/weather/quality/MINE remnants,
      // preserved 10 crates, and upgraded 2D tank visual customizer controls.
      for (const legacyRoute of ['/diorama-math.js', '/diorama-meshes.js', '/diorama-gl-engine.js']) {
        const legacyRes = await fetch(`${baseUrl}${legacyRoute}`);
        assert.equal(legacyRes.status, 404, `Legacy route ${legacyRoute} should return 404 after migration to /assets-3d/`);
      }

      for (const mapLabel of ['经典迷宫', '十字竞技场', '对称堡垒', '矩阵柱阵', '折光长廊', '开阔乱斗']) {
        assert.ok(arenaHtml.includes(mapLabel), `arena.html missing classic 2D map label: ${mapLabel}`);
        assert.ok(indexHtml.includes(mapLabel), `index.html missing classic 2D map label: ${mapLabel}`);
      }
      for (const themeLabel of ['包豪斯纸台', '北非沙盘', '陆军战术绿', '建筑蓝图', '工业混凝', '暗墨石板']) {
        assert.ok(arenaHtml.includes(themeLabel), `arena.html missing Bauhaus 2D theme label: ${themeLabel}`);
        assert.ok(indexHtml.includes(themeLabel), `index.html missing Bauhaus 2D theme label: ${themeLabel}`);
      }
      assert.match(arenaHtml, /<option\b[^>]*value="classic"[^>]*selected/i, 'arena.html must default map style to classic');
      assert.match(indexHtml, /<option\b[^>]*value="classic"[^>]*selected/i, 'index.html must default sparring map style to classic');

      // New 2D Tank Visual Customizer controls in Workbench (9 real-world + classic chassis, 7 treads, 5 color swatches, random button)
      for (const id of [
        'bot-chassis-style',
        'bot-tread-style',
        'bot-color',
        'bot-accent',
        'bot-barrel-color',
        'bot-bullet-color',
        'bot-tread-color',
        'random-style-btn',
      ]) {
        assert.match(indexHtml, new RegExp(`id="${id}"`), `index.html missing 2D tank customizer control #${id}`);
      }

      const chassisSelectMatch = indexHtml.match(/<select\b[^>]*id="bot-chassis-style"[^>]*>([\s\S]*?)<\/select>/i);
      assert.ok(chassisSelectMatch, 'index.html missing <select id="bot-chassis-style">');
      for (const styleId of ['auto', 'classic', 'abrams', 'leopard', 't90m', 'ztz99a', 'tiger', 'merkava', 'challenger', 'leclerc']) {
        assert.match(
          chassisSelectMatch[1],
          new RegExp(`<option\\b[^>]*value="${styleId}"`, 'i'),
          `#bot-chassis-style missing <option value="${styleId}">`
        );
      }

      const treadSelectMatch = indexHtml.match(/<select\b[^>]*id="bot-tread-style"[^>]*>([\s\S]*?)<\/select>/i);
      assert.ok(treadSelectMatch, 'index.html missing <select id="bot-tread-style">');
      for (const treadId of ['auto', 'classic', 'neon', 'spark', 'frost', 'flame', 'pixel', 'stealth']) {
        assert.match(
          treadSelectMatch[1],
          new RegExp(`<option\\b[^>]*value="${treadId}"`, 'i'),
          `#bot-tread-style missing <option value="${treadId}">`
        );
      }

      for (const colorId of ['bot-color', 'bot-accent', 'bot-barrel-color', 'bot-bullet-color', 'bot-tread-color']) {
        const inputMatch = indexHtml.match(new RegExp(`<input\\b[^>]*id="${colorId}"[^>]*>`, 'i'));
        assert.ok(inputMatch, `index.html missing color input #${colorId}`);
        assert.match(inputMatch[0], /type="color"/i, `#${colorId} must be type="color"`);
        assert.match(inputMatch[0], /value="#[0-9a-f]{6}"/i, `#${colorId} must initialize with valid #rrggbb value`);
      }

      assert.match(indexHtml, /class="[^"]*tank-appearance-dock[^"]*"/);
      assert.match(workbenchCss, /\.tank-appearance-dock\s*\{/);

      // Zero weather / destructible / 3D-camera / render-quality UI remnants
      for (const removedId of [
        'arena-camera-dock',
        'arena-camera-hint',
        'arena-cam-diorama',
        'arena-cam-hero',
        'arena-cam-topdown',
        'arena-cam-orbit',
        'arena-cam-reset',
        'sparring-camera-dock',
        'sparring-cam-diorama',
        'quick-weather-select',
        'cfg-weather-select',
        'sparring-weather',
        'weather-pill',
        'quick-quality-select',
        'sparring-quality',
      ]) {
        assert.doesNotMatch(arenaHtml, new RegExp(`id="${removedId}"`), `arena.html must remove #${removedId}`);
        assert.doesNotMatch(indexHtml, new RegExp(`id="${removedId}"`), `index.html must remove #${removedId}`);
      }

      assert.doesNotMatch(stylesCss, /\.diorama-camera-dock\b/, 'styles.css must remove .diorama-camera-dock');
      assert.doesNotMatch(stylesCss, /cursor:\s*grab\b/, 'styles.css must remove 3D grab cursor');
      assert.doesNotMatch(arenaCss, /\.badge-stun\b|\.weather-pill\b/, 'arena.css must remove weather/stun styles');
      assert.doesNotMatch(
        arenaViewJs,
        /\bplayWallBreak\b|\bplayThunderStrike\b|\bwall_destroyed\b|\blightning_strike\b|雷雨麻痹|\bsetQuality\b|\bcameraState\b/,
        'arena-view.js must contain zero weather/destructible/3D-camera remnants'
      );
      assert.doesNotMatch(
        workbenchJs,
        /\bsetQuality\b|\bsetCameraPreset\b|sparring-weather|sparring-quality|sparring-camera-dock/,
        'workbench.js must contain zero weather/quality/3D-camera remnants'
      );

      // Complete MINE / 地雷 UI & audio removal guards
      for (const route of ['/arena', '/', '/arena.css', '/arena-view.js', '/workbench.js', '/audio-synth.js', '/video-exporter.js']) {
        const body = bodies.get(route);
        assert.doesNotMatch(body, /地雷|playMineDetonation|data-kind="mine"|\bMINE\s*:/, `${route} must contain zero MINE/地雷 references`);
      }

      // Zero node:* imports and zero external http(s):// URLs across active 2D + standby /assets-3d/ modules
      for (const jsRoute of [
        '/assets-3d/diorama-math.js',
        '/assets-3d/diorama-meshes.js',
        '/assets-3d/diorama-gl-engine.js',
        '/tactical-renderer.js',
        '/tank-models-2d.js',
        '/garage-store.js',
        '/tabs-utils.js',
        '/theme-utils.js',
        '/input-guards.js',
        '/dialog-utils.js',
        '/audio-synth.js',
      ]) {
        const body = bodies.get(jsRoute);
        assert.doesNotMatch(body, /['"]node:/, `${jsRoute} must not import node:* modules`);
        assert.doesNotMatch(body, /https?:\/\//i, `${jsRoute} must contain zero external http(s):// URLs`);
      }

      // Preserved all 10 tactical crates (6 original sans MINE + 4 new) & HUD/killfeed styling
      for (const crateKey of [
        'SHIELD',
        'SCATTER',
        'LASER',
        'OVERDRIVE',
        'HOMING',
        'EMP',
        'AMMO_BOX',
        'CLOAK',
        'SHOCKWAVE',
        'BREACHER',
      ]) {
        assert.match(arenaViewJs, new RegExp(`\\b${crateKey}\\b`), `arena-view.js missing crate ${crateKey}`);
        assert.match(workbenchJs, new RegExp(`\\b${crateKey}\\b`), `workbench.js missing crate ${crateKey}`);
      }
      assert.match(arenaCss, /\.kill-toast\[data-kind="breacher"\]/);
      assert.match(arenaCss, /\.stage-broadcast-bar\s*\{/);

      // Verify 3-bounce unlimited laser UI labels & zero stale 四跳 remnants
      assert.ok(arenaViewJs.includes('三跳蓄力激光'), 'arena-view.js must label LASER as 三跳蓄力激光');
      assert.ok(workbenchJs.includes('三跳蓄力激光'), 'workbench.js must label LASER as 三跳蓄力激光');
      for (const route of ['/arena', '/', '/arena-view.js', '/workbench.js']) {
        assert.doesNotMatch(bodies.get(route), /四跳|4跳/, `${route} must contain zero stale 四跳 laser labels`);
      }
    } finally {
      await server.close();
    }
  });
});
