import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STARTER_TEMPLATES } from '../src/shared/builtin-bots.js';
import {
  GARAGE_STORAGE_KEY,
  GARAGE_PALETTE,
  loadGarage,
  saveGarage,
  getActiveSlot,
  createSlot,
  cloneSlot,
  deleteSlot,
  updateSlot,
  setActiveSlot,
  reconcileGarageWithRoom,
  hydrateGarageFromAccount,
  openInspectedBotInGarage,
  serializeSlotToJsFile,
  parseJsFileToSlotPatch,
  buildUniqueTankName,
  findDuplicateNameConflict,
  hasUnsyncedLocalChanges,
} from '../src/web/public/garage-store.js';
import { computeTankContentSignature } from '../src/shared/factions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../src/web/public');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

const SIMPLE_BOT_CODE = `function onTick(state, memory, utils) {
  return { throttle: 0.4, turn: 0.2, shoot: false };
}`;

describe('garage-store constants and browser-safety invariants', () => {
  it('exports exact storage key and 10 curated unique hex color pairs', () => {
    assert.equal(GARAGE_STORAGE_KEY, 'tca_garage_v2');
    assert.equal(GARAGE_PALETTE.length, 10);

    const seenColors = new Set();
    const hexRe = /^#[0-9a-f]{6}$/;
    for (const pair of GARAGE_PALETTE) {
      assert.match(pair.color, hexRe);
      assert.match(pair.accentColor, hexRe);
      assert.equal(seenColors.has(pair.color), false, `Duplicate palette color ${pair.color}`);
      seenColors.add(pair.color);
    }
  });

  it('contains zero node:* imports or external CDN URLs in browser public modules', () => {
    for (const filename of ['garage-store.js', 'local-sandbox-worker.js']) {
      const src = fs.readFileSync(path.join(PUBLIC_DIR, filename), 'utf8');
      assert.doesNotMatch(src, /['"]node:/, `${filename} must not import node:* modules`);
      assert.doesNotMatch(src, /https?:\/\//i, `${filename} must not embed external URLs`);
    }
  });
});

describe('loadGarage, legacy v1 migration, and saveGarage', () => {
  it('seeds slot #1 from starterTemplates[0] when storage is empty', () => {
    const storage = createMemoryStorage();
    const state = loadGarage(storage, STARTER_TEMPLATES);

    assert.equal(state.version, 2);
    assert.equal(state.slots.length, 1);
    assert.equal(state.activeSlotId, state.slots[0].slotId);
    assert.equal(state.slots[0].code, STARTER_TEMPLATES[0].code);
    assert.equal(state.slots[0].color, GARAGE_PALETTE[0].color);
    assert.equal(state.slots[0].accentColor, GARAGE_PALETTE[0].accentColor);
    assert.equal(state.slots[0].chassisStyle, 'auto');
    assert.equal(state.slots[0].treadStyle, 'auto');
    assert.equal(state.slots[0].barrelColor, '');
    assert.equal(state.slots[0].bulletColor, '');
    assert.equal(state.slots[0].treadColor, '');
    assert.equal(state.slots[0].remoteBotId, null);
    assert.equal(state.slots[0].editToken, null);
    assert.equal(state.slots[0].enabled, true);
    assert.equal(state.slots[0].sparringIncluded, true);
  });

  it('falls back to safe inline starter code when starterTemplates is empty', () => {
    const state = loadGarage(null, []);
    assert.equal(state.version, 2);
    assert.equal(state.slots.length, 1);
    assert.match(state.slots[0].code, /function onTick/);
  });

  it('migrates legacy v1 draft + botId + editToken into slot #1 preserving code and remote binding', () => {
    const legacyDraft = {
      name: '传承几何号',
      author: '老车手',
      color: '#06b6d4',
      accentColor: '#a5f3fc',
      introTaunt: '老兵不死',
      killTaunt: '精准打击',
      code: SIMPLE_BOT_CODE,
    };
    const storage = createMemoryStorage({
      tca_workbench_draft_v1: JSON.stringify(legacyDraft),
      tca_bot_id_v1: 'bot-legacy-01',
      tca_bot_edit_token_v1: 'secret-token-xyz',
    });

    const state = loadGarage(storage, STARTER_TEMPLATES);
    assert.equal(state.version, 2);
    assert.equal(state.slots.length, 1);
    const slot = state.slots[0];
    assert.equal(state.activeSlotId, slot.slotId);
    assert.equal(slot.name, '传承几何号');
    assert.equal(slot.author, '老车手');
    assert.equal(slot.color, '#06b6d4');
    assert.equal(slot.accentColor, '#a5f3fc');
    assert.equal(slot.introTaunt, '老兵不死');
    assert.equal(slot.killTaunt, '精准打击');
    assert.equal(slot.code, SIMPLE_BOT_CODE);
    assert.equal(slot.remoteBotId, 'bot-legacy-01');
    assert.equal(slot.editToken, 'secret-token-xyz');
    assert.equal(slot.enabled, true);
    assert.equal(slot.sparringIncluded, true);
  });

  it('normalizes persisted v2 slots, repairs invalid activeSlotId, and handles saveGarage errors', () => {
    const storage = createMemoryStorage({
      [GARAGE_STORAGE_KEY]: JSON.stringify({
        version: 2,
        activeSlotId: 'nonexistent-id',
        slots: [
          {
            slotId: 'slot-a',
            name: '超长名称一二三四五六七八九十一二三四五六七八九十',
            color: 'invalid-color',
            accentColor: '#ABCDEF',
            code: SIMPLE_BOT_CODE,
            remoteBotId: 'bot-1',
            editToken: 'tok-1',
            enabled: false,
            sparringIncluded: false,
          },
          {
            slotId: 'slot-a', // duplicate ID must be deduplicated
            name: '二号机',
            code: '',
          },
        ],
      }),
    });

    const loaded = loadGarage(storage, STARTER_TEMPLATES);
    assert.equal(loaded.slots.length, 2);
    assert.equal(loaded.activeSlotId, 'slot-a');
    assert.equal(loaded.slots[0].name.length, 24);
    assert.equal(loaded.slots[0].color, GARAGE_PALETTE[0].color);
    assert.equal(loaded.slots[0].accentColor, '#abcdef');
    assert.equal(loaded.slots[0].enabled, false);
    assert.equal(loaded.slots[0].sparringIncluded, false);
    assert.notEqual(loaded.slots[1].slotId, loaded.slots[0].slotId);
    assert.equal(loaded.slots[1].code, STARTER_TEMPLATES[0].code);

    assert.equal(saveGarage(storage, loaded), true);
    const reloaded = loadGarage(storage, STARTER_TEMPLATES);
    assert.equal(reloaded.slots.length, 2);
    assert.equal(reloaded.slots[0].remoteBotId, 'bot-1');

    const failingStorage = {
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    assert.equal(saveGarage(failingStorage, loaded), false);
    assert.equal(saveGarage(null, loaded), false);
  });
});

describe('garage slot CRUD: createSlot, cloneSlot, deleteSlot, updateSlot, setActiveSlot, getActiveSlot', () => {
  it('createSlot picks unused palette colors sequentially and keeps state immutable', () => {
    let state = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const initialSnapshot = structuredClone(state);
    const seenColors = new Set([state.slots[0].color]);

    for (let i = 1; i < GARAGE_PALETTE.length; i++) {
      const res = createSlot(state, {}, STARTER_TEMPLATES);
      assert.equal(res.slot.remoteBotId, null);
      assert.equal(res.slot.editToken, null);
      assert.equal(res.slot.enabled, true);
      assert.equal(res.slot.sparringIncluded, true);
      assert.equal(res.state.activeSlotId, res.slot.slotId);
      assert.equal(seenColors.has(res.slot.color), false);
      seenColors.add(res.slot.color);
      state = res.state;
    }

    assert.equal(state.slots.length, 10);
    assert.equal(seenColors.size, 10);
    // Original state must remain untouched.
    assert.equal(initialSnapshot.slots.length, 1);
  });

  it('cloneSlot creates an independent slot with cleared remote tokens and clean capped names', () => {
    let state = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const origId = state.slots[0].slotId;
    state = updateSlot(state, origId, {
      name: '幻影狙击',
      author: '机甲师',
      color: '#8b5cf6',
      accentColor: '#ddd6fe',
      chassisStyle: 'shogun',
      treadStyle: 'neon',
      barrelColor: '#e2e8f0',
      bulletColor: '#f472b6',
      treadColor: '#38bdf8',
      introTaunt: '锁定目标',
      killTaunt: '一发入魂',
      code: SIMPLE_BOT_CODE,
      remoteBotId: 'remote-99',
      editToken: 'tok-99',
      enabled: false,
    });

    const firstClone = cloneSlot(state, origId);
    assert.equal(firstClone.slot.name, '幻影狙击 副本');
    assert.equal(firstClone.slot.author, '机甲师');
    assert.equal(firstClone.slot.color, '#8b5cf6');
    assert.equal(firstClone.slot.accentColor, '#ddd6fe');
    assert.equal(firstClone.slot.chassisStyle, 'leopard');
    assert.equal(firstClone.slot.treadStyle, 'neon');
    assert.equal(firstClone.slot.barrelColor, '#e2e8f0');
    assert.equal(firstClone.slot.bulletColor, '#f472b6');
    assert.equal(firstClone.slot.treadColor, '#38bdf8');
    assert.equal(firstClone.slot.code, SIMPLE_BOT_CODE);
    assert.equal(firstClone.slot.remoteBotId, null);
    assert.equal(firstClone.slot.editToken, null);
    assert.equal(firstClone.slot.enabled, true);
    assert.equal(firstClone.slot.sparringIncluded, true);
    assert.equal(firstClone.state.activeSlotId, firstClone.slot.slotId);
    assert.notEqual(firstClone.slot.slotId, origId);

    const secondClone = cloneSlot(firstClone.state, origId);
    assert.equal(secondClone.slot.name, '幻影狙击 #2');

    const thirdClone = cloneSlot(secondClone.state, firstClone.slot.slotId);
    assert.equal(thirdClone.slot.name, '幻影狙击 #3');

    // Test 24-character cap when cloning a max-length name.
    const longBase = '一二三四五六七八九十一二三四五六七八九十一二三四';
    assert.equal(longBase.length, 24);
    const longCreated = createSlot(thirdClone.state, { name: longBase }, STARTER_TEMPLATES);
    const longClone1 = cloneSlot(longCreated.state, longCreated.slot.slotId);
    const longClone2 = cloneSlot(longClone1.state, longCreated.slot.slotId);
    assert.ok(longClone1.slot.name.length <= 24);
    assert.ok(longClone1.slot.name.endsWith(' 副本'));
    assert.ok(longClone2.slot.name.length <= 24);
    assert.ok(longClone2.slot.name.endsWith(' #2'));
  });

  it('deleteSlot maintains >= 1 slot invariant and adjusts activeSlotId cleanly', () => {
    let state = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const s1 = state.slots[0].slotId;
    const c2 = createSlot(state, { name: '二号' }, STARTER_TEMPLATES);
    state = c2.state;
    const s2 = c2.slot.slotId;

    // Delete active slot s2 -> switches back to s1.
    const delActive = deleteSlot(state, s2, STARTER_TEMPLATES);
    assert.equal(delActive.removedSlot?.slotId, s2);
    assert.equal(delActive.state.slots.length, 1);
    assert.equal(delActive.state.activeSlotId, s1);

    // Delete last remaining slot s1 -> seeds 1 fresh default slot.
    const delLast = deleteSlot(delActive.state, s1, STARTER_TEMPLATES);
    assert.equal(delLast.removedSlot?.slotId, s1);
    assert.equal(delLast.state.slots.length, 1);
    assert.notEqual(delLast.state.slots[0].slotId, s1);
    assert.equal(delLast.state.activeSlotId, delLast.state.slots[0].slotId);
    assert.equal(delLast.state.slots[0].code, STARTER_TEMPLATES[0].code);

    // Unknown ID returns removedSlot: null.
    const delMissing = deleteSlot(delLast.state, 'does-not-exist', STARTER_TEMPLATES);
    assert.equal(delMissing.removedSlot, null);
    assert.equal(delMissing.state.slots.length, 1);
  });

  it('updateSlot, setActiveSlot, and getActiveSlot enforce immutability and validation', () => {
    let state = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const s1 = state.slots[0].slotId;
    const c2 = createSlot(state, { name: '测试机' }, STARTER_TEMPLATES);
    state = c2.state;
    const s2 = c2.slot.slotId;

    assert.equal(getActiveSlot(state).slotId, s2);
    const switched = setActiveSlot(state, s1);
    assert.equal(getActiveSlot(switched).slotId, s1);
    assert.equal(setActiveSlot(switched, 'bad-id'), switched);

    const prevUpdatedAt = switched.slots[0].updatedAt;
    const updated = updateSlot(switched, s1, {
      name: '新名称',
      color: 'not-hex',
      accentColor: '#112233',
      chassisStyle: 'prism',
      treadStyle: 'frost',
      barrelColor: '#ABCDEF',
      bulletColor: '#FF5500',
      treadColor: '#22D3EE',
      introTaunt: '一二三四五六七八九十一二三四五六',
    });
    assert.notEqual(updated, switched);
    assert.equal(updated.slots[0].name, '新名称');
    assert.equal(updated.slots[0].color, switched.slots[0].color);
    assert.equal(updated.slots[0].accentColor, '#112233');
    assert.equal(updated.slots[0].chassisStyle, 'ztz99a');
    assert.equal(updated.slots[0].treadStyle, 'frost');
    assert.equal(updated.slots[0].barrelColor, '#abcdef');
    assert.equal(updated.slots[0].bulletColor, '#ff5500');
    assert.equal(updated.slots[0].treadColor, '#22d3ee');
    assert.equal(updated.slots[0].introTaunt.length, 14);
    const badStyle = updateSlot(updated, s1, {
      chassisStyle: 'invalid-hull',
      treadStyle: 'invalid-tread',
      barrelColor: 'auto',
      bulletColor: 'bad-hex',
      treadColor: '',
    });
    assert.equal(badStyle.slots[0].chassisStyle, 'auto');
    assert.equal(badStyle.slots[0].treadStyle, 'auto');
    assert.equal(badStyle.slots[0].barrelColor, '');
    assert.equal(badStyle.slots[0].bulletColor, '');
    assert.equal(badStyle.slots[0].treadColor, '');
    assert.ok(updated.slots[0].updatedAt >= prevUpdatedAt);
    // Original remained untouched.
    assert.notEqual(switched.slots[0].name, '新名称');
  });
});

describe('reconcileGarageWithRoom', () => {
  it('syncs live enabled/telemetry metadata and detaches deleted or restarted bots', () => {
    let state = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const s1 = state.slots[0].slotId;
    state = updateSlot(state, s1, {
      remoteBotId: 'bot-live-1',
      editToken: 'tok-live-1',
      enabled: true,
    });

    const c2 = createSlot(state, { name: '已失联号' }, STARTER_TEMPLATES);
    const s2 = c2.slot.slotId;
    state = updateSlot(c2.state, s2, {
      remoteBotId: 'bot-gone-2',
      editToken: 'tok-gone-2',
      enabled: true,
    });

    const c3 = createSlot(state, { name: '纯草稿号' }, STARTER_TEMPLATES);
    const s3 = c3.slot.slotId;
    state = c3.state;

    const roomBots = [
      {
        id: 'bot-live-1',
        enabled: false,
        score: 12,
        wins: 3,
        kills: 7,
        hasPendingCode: true,
        overheated: false,
        avgTickMs: 0.42,
      },
    ];

    const firstPass = reconcileGarageWithRoom(state, roomBots);
    assert.equal(firstPass.changed, true);

    const slot1 = firstPass.state.slots.find((s) => s.slotId === s1);
    const slot2 = firstPass.state.slots.find((s) => s.slotId === s2);
    const slot3 = firstPass.state.slots.find((s) => s.slotId === s3);

    assert.equal(slot1.remoteBotId, 'bot-live-1');
    assert.equal(slot1.editToken, 'tok-live-1');
    assert.equal(slot1.enabled, false);
    assert.deepEqual(firstPass.metaBySlotId, {
      [s1]: {
        id: 'bot-live-1',
        enabled: false,
        score: 12,
        wins: 3,
        kills: 7,
        hasPendingCode: true,
        overheated: false,
        avgTickMs: 0.42,
      },
      [s2]: null,
      [s3]: null,
    });

    // Detached bot cleared cleanly.
    assert.equal(slot2.remoteBotId, null);
    assert.equal(slot2.editToken, null);

    // Local draft untouched.
    assert.equal(slot3.remoteBotId, null);

    // Second pass with identical roomBots produces changed: false.
    const secondPass = reconcileGarageWithRoom(firstPass.state, roomBots);
    assert.equal(secondPass.changed, false);
    assert.equal(secondPass.state, firstPass.state);
    assert.equal(secondPass.metaBySlotId[s1].score, 12);
  });
});

describe('serializeSlotToJsFile and parseJsFileToSlotPatch', () => {
  it('round-trips slot metadata and strips @tca-meta header cleanly', () => {
    const slot = {
      name: '暗影折跃',
      author: '战术官',
      color: '#f43f5e',
      accentColor: '#fda4af',
      chassisStyle: 'viper',
      treadStyle: 'flame',
      barrelColor: '#fef08a',
      bulletColor: '#fb7185',
      treadColor: '#f97316',
      introTaunt: '看准死角！',
      killTaunt: '干净利落',
      code: SIMPLE_BOT_CODE,
    };

    const fileText = serializeSlotToJsFile(slot);
    assert.ok(fileText.startsWith('// @tca-meta {'));
    assert.ok(fileText.endsWith('\n'));

    const parsed = parseJsFileToSlotPatch('ignored-name.js', fileText);
    assert.equal(parsed.name, '暗影折跃');
    assert.equal(parsed.author, '战术官');
    assert.equal(parsed.color, '#f43f5e');
    assert.equal(parsed.accentColor, '#fda4af');
    assert.equal(parsed.chassisStyle, 'leclerc');
    assert.equal(parsed.treadStyle, 'flame');
    assert.equal(parsed.barrelColor, '#fef08a');
    assert.equal(parsed.bulletColor, '#fb7185');
    assert.equal(parsed.treadColor, '#f97316');
    assert.equal(parsed.introTaunt, '看准死角！');
    assert.equal(parsed.killTaunt, '干净利落');
    assert.equal(parsed.code, SIMPLE_BOT_CODE);
    assert.equal(parsed.code.includes('@tca-meta'), false);
  });

  it('parses plain .js files without @tca-meta using sanitized filename stem', () => {
    const raw = `\uFEFFfunction onTick(state, memory, utils) {\r\n  return { throttle: 1, turn: 0, shoot: false };\r\n}\r\n`;
    const parsed = parseJsFileToSlotPatch('C:\\Bots\\laser-viper_01.js', raw);
    assert.equal(parsed.name, 'laser-viper_01');
    assert.equal(parsed.color, undefined);
    assert.equal(parsed.accentColor, undefined);
    assert.equal(parsed.code, `function onTick(state, memory, utils) {\n  return { throttle: 1, turn: 0, shoot: false };\n}`);
  });

  it('validates hex colors, clamps lengths, tolerates malformed meta JSON, and rejects empty code', () => {
    const withBadColor = `// @tca-meta {"color":"red","accentColor":"#123","introTaunt":"一二三四五六七八九十一二三四五六"}\n${SIMPLE_BOT_CODE}\n`;
    const parsed = parseJsFileToSlotPatch('fallback_tank.js', withBadColor);
    assert.equal(parsed.name, 'fallback_tank');
    assert.equal(parsed.color, undefined);
    assert.equal(parsed.accentColor, undefined);
    assert.equal(parsed.introTaunt.length, 14);
    assert.equal(parsed.code, SIMPLE_BOT_CODE);

    const withMalformedHeader = `// @tca-meta {bad json\n${SIMPLE_BOT_CODE}`;
    const parsedFallback = parseJsFileToSlotPatch('safe-bot.js', withMalformedHeader);
    assert.equal(parsedFallback.name, 'safe-bot');
    assert.match(parsedFallback.code, /function onTick/);

    assert.throws(
      () => parseJsFileToSlotPatch('empty.js', '   \n\t  '),
      /脚本代码为空/
    );
    assert.throws(
      () => parseJsFileToSlotPatch('meta-only.js', '// @tca-meta {"name":"空壳"}\n   \n'),
      /脚本代码为空/
    );
  });
});

describe('local-sandbox-worker.js Node E2E (garage_brawl and vs_builtin)', () => {
  async function loadWorkerHarness() {
    const messages = [];
    const mockSelf = {
      onmessage: null,
      postMessage(msg) {
        messages.push(msg);
      },
    };
    const prevSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
    Object.defineProperty(globalThis, 'self', {
      value: mockSelf,
      configurable: true,
      writable: true,
    });

    const modUrl = new URL(
      `../src/web/public/local-sandbox-worker.js?test=${Date.now()}-${Math.random()}`,
      import.meta.url
    );
    await import(modUrl.href);

    return {
      messages,
      send(data) {
        mockSelf.onmessage({ data });
      },
      restore() {
        if (prevSelf) {
          Object.defineProperty(globalThis, 'self', prevSelf);
        } else {
          delete globalThis.self;
        }
      },
    };
  }

  it('runs garage_brawl with 3 custom garage bots and steps cleanly without re-sending map', async () => {
    const worker = await loadWorkerHarness();
    try {
      worker.send({
        type: 'init',
        seq: 1,
        seed: 202601,
        sparringMode: 'garage_brawl',
        garageBots: [
          {
            id: 'slot-1',
            name: '绿影一号',
            author: 'A',
            color: '#22c55e',
            accentColor: '#bef264',
            chassisStyle: 'diesel',
            treadStyle: 'spark',
            barrelColor: '#f8fafc',
            bulletColor: '#4ade80',
            treadColor: '#facc15',
            code: STARTER_TEMPLATES[0].code,
            isActiveDraft: true,
          },
          {
            id: 'slot-2',
            name: '青电二号',
            author: 'A',
            color: '#06b6d4',
            accentColor: '#a5f3fc',
            code: STARTER_TEMPLATES[1].code,
            isActiveDraft: false,
          },
          {
            id: 'slot-3',
            name: '猩红三号',
            author: 'A',
            color: '#f43f5e',
            accentColor: '#fda4af',
            code: STARTER_TEMPLATES[2].code,
            isActiveDraft: false,
          },
        ],
      });

      assert.equal(worker.messages.length, 1);
      const ready = worker.messages[0];
      assert.equal(ready.type, 'ready');
      assert.equal(ready.seq, 1);
      assert.equal(ready.sparringMode, 'garage_brawl');
      assert.equal(ready.autoFilledBuiltin, false);
      assert.ok(ready.snapshot.map, 'ready snapshot must include map');
      assert.equal(ready.snapshot.tanks.length, 3);
      assert.deepEqual(
        ready.snapshot.tanks.map((t) => t.name),
        ['绿影一号', '青电二号', '猩红三号']
      );
      assert.equal(ready.snapshot.tanks[0].chassisStyle, 't90m');
      assert.equal(ready.snapshot.tanks[0].treadStyle, 'spark');
      assert.equal(ready.snapshot.tanks[0].barrelColor, '#f8fafc');
      assert.equal(ready.snapshot.tanks[0].bulletColor, '#4ade80');
      assert.equal(ready.snapshot.tanks[0].treadColor, '#facc15');
      assert.ok(typeof ready.snapshot.tanks[1].chassisStyle === 'string');
      assert.ok(typeof ready.snapshot.tanks[1].treadStyle === 'string');
      assert.equal('diorama' in ready.snapshot.map, false);
      assert.equal('solidCells' in ready.snapshot.map, false);
      assert.equal(ready.snapshot.map.style, 'classic');

      worker.send({ type: 'step', seq: 2, steps: 3 });
      assert.equal(worker.messages.length, 2);
      const frame = worker.messages[1];
      assert.equal(frame.type, 'frame');
      assert.equal(frame.seq, 2);
      assert.equal(frame.stepsExecuted, 3);
      assert.equal(frame.snapshot.map, undefined);
      assert.equal(frame.draftError, null);
    } finally {
      worker.restore();
    }
  });

  it('auto-fills 1 built-in opponent and sets autoFilledBuiltin=true when < 2 garage bots are provided', async () => {
    const worker = await loadWorkerHarness();
    try {
      worker.send({
        type: 'init',
        seq: 10,
        seed: 77,
        sparringMode: 'garage_brawl',
        garageBots: [
          {
            id: 'slot-solo',
            name: '独行侠',
            color: '#f59e0b',
            accentColor: '#fde68a',
            code: SIMPLE_BOT_CODE,
            isActiveDraft: true,
          },
        ],
      });

      const ready = worker.messages[0];
      assert.equal(ready.type, 'ready');
      assert.equal(ready.autoFilledBuiltin, true);
      assert.equal(ready.snapshot.tanks.length, 2);
      assert.equal(ready.snapshot.tanks[0].name, '独行侠');
    } finally {
      worker.restore();
    }
  });

  it('caps garage_brawl combatants at 12 bots and formats compile and runtime errors with bot names', async () => {
    const worker = await loadWorkerHarness();
    try {
      // 14 garage bots -> capped to 12.
      const fourteenBots = Array.from({ length: 14 }, (_, idx) => ({
        id: `slot-${idx + 1}`,
        name: `车库机-${idx + 1}`,
        color: GARAGE_PALETTE[idx % GARAGE_PALETTE.length].color,
        accentColor: GARAGE_PALETTE[idx % GARAGE_PALETTE.length].accentColor,
        code: SIMPLE_BOT_CODE,
        isActiveDraft: idx === 0,
      }));
      worker.send({
        type: 'init',
        seq: 20,
        seed: 99,
        sparringMode: 'garage_brawl',
        garageBots: fourteenBots,
      });
      assert.equal(worker.messages[0].type, 'ready');
      assert.equal(worker.messages[0].snapshot.tanks.length, 12);

      // Compile error prefixes bot name.
      worker.send({
        type: 'init',
        seq: 21,
        seed: 99,
        sparringMode: 'garage_brawl',
        garageBots: [
          { id: 'ok', name: '正常机', code: SIMPLE_BOT_CODE, isActiveDraft: true },
          { id: 'bad', name: '语法故障机', code: 'function onTick( {', isActiveDraft: false },
        ],
      });
      const compileErr = worker.messages[1];
      assert.equal(compileErr.type, 'compile_error');
      assert.equal(compileErr.seq, 21);
      assert.match(compileErr.error, /^\[语法故障机\] /);

      // Runtime error in a non-active garage bot still surfaces in draftError with bot name prefix.
      worker.send({
        type: 'init',
        seq: 22,
        seed: 99,
        sparringMode: 'garage_brawl',
        config: { warmupSeconds: 0 },
        garageBots: [
          { id: 'active', name: '主力机', code: SIMPLE_BOT_CODE, isActiveDraft: true },
          {
            id: 'crash',
            name: '爆裂副机',
            code: 'function onTick() { throw new Error("传感器炸了"); }',
            isActiveDraft: false,
          },
        ],
      });
      assert.equal(worker.messages[2].type, 'ready');

      worker.send({ type: 'step', seq: 23, steps: 2 });
      const frame = worker.messages[3];
      assert.equal(frame.type, 'frame');
      assert.equal(frame.draftError, '[爆裂副机] 传感器炸了');
    } finally {
      worker.restore();
    }
  });

  it('preserves 100% backward compatibility for vs_builtin draftBot + opponentCount mode', async () => {
    const worker = await loadWorkerHarness();
    try {
      worker.send({
        type: 'init',
        seq: 30,
        seed: 1234,
        draftBot: {
          name: '经典草稿',
          author: '本地玩家',
          color: '#22c55e',
          accentColor: '#bef264',
          code: SIMPLE_BOT_CODE,
        },
        opponentCount: 2,
      });

      const ready = worker.messages[0];
      assert.equal(ready.type, 'ready');
      assert.equal(ready.sparringMode, 'vs_builtin');
      assert.equal(ready.autoFilledBuiltin, false);
      assert.equal(ready.snapshot.tanks.length, 3);
      assert.equal(ready.snapshot.tanks[0].id, 'draft-player');
      assert.equal(ready.snapshot.tanks[0].name, '经典草稿');

      worker.send({ type: 'step', seq: 31, steps: 2 });
      const frame = worker.messages[1];
      assert.equal(frame.type, 'frame');
      assert.equal(frame.draftError, null);
    } finally {
      worker.restore();
    }
  });
});

describe('host account hydration & click-to-inspect bot loading', () => {
  it('hydrates garage slots from host account and opens inspected remote bots for editing or cloning', () => {
    const localGarage = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const hostGarage = {
      activeSlotId: 'host-slot-2',
      slots: [
        {
          slotId: 'host-slot-1',
          name: '经典一号',
          chassisStyle: 'classic',
          treadStyle: 'classic',
          color: '#2f6f4e',
          accentColor: '#8fbc94',
          code: SIMPLE_BOT_CODE,
          remoteBotId: 'bot-classic-1',
          editToken: 'tok-host-1',
        },
        {
          slotId: 'host-slot-2',
          name: '99A 主力',
          chassisStyle: 'ztz99a',
          treadStyle: 'neon',
          color: '#235789',
          accentColor: '#c9ddf0',
          code: SIMPLE_BOT_CODE,
          remoteBotId: 'bot-99a-2',
          editToken: 'tok-host-2',
        },
      ],
    };

    const hydrated = hydrateGarageFromAccount(hostGarage, STARTER_TEMPLATES, localGarage);
    assert.equal(hydrated.slots.length, 2);
    assert.equal(hydrated.activeSlotId, 'host-slot-2');
    assert.equal(hydrated.slots[0].chassisStyle, 'classic');
    assert.equal(hydrated.slots[1].chassisStyle, 'ztz99a');

    // Editable remote bot binds directly to existing slot if matched, or creates bound slot if new
    const inspectedEditable = openInspectedBotInGarage(
      hydrated,
      {
        editable: true,
        editToken: 'tok-new-99',
        code: `${SIMPLE_BOT_CODE}\n// edited`,
        bot: {
          id: 'bot-host-new',
          name: '虎式重坦',
          author: '老王',
          chassisStyle: 'tiger',
          treadStyle: 'flame',
          color: '#c93424',
          accentColor: '#f2d3a8',
          enabled: true,
        },
      },
      STARTER_TEMPLATES
    );
    assert.equal(inspectedEditable.slot.remoteBotId, 'bot-host-new');
    assert.equal(inspectedEditable.slot.editToken, 'tok-new-99');
    assert.equal(inspectedEditable.slot.chassisStyle, 'tiger');
    assert.equal(inspectedEditable.state.activeSlotId, inspectedEditable.slot.slotId);

    // Non-editable (PIN-protected other player's bot) opens as an unbound local editable clone
    const inspectedReadonly = openInspectedBotInGarage(
      inspectedEditable.state,
      {
        editable: false,
        code: SIMPLE_BOT_CODE,
        bot: {
          id: 'bot-locked-3',
          name: '别人家豹2',
          author: '队友',
          chassisStyle: 'leopard',
          color: '#5b6844',
          accentColor: '#d2d9b8',
        },
      },
      STARTER_TEMPLATES
    );
    assert.equal(inspectedReadonly.slot.remoteBotId, null);
    assert.equal(inspectedReadonly.slot.editToken, null);
    assert.equal(inspectedReadonly.slot.chassisStyle, 'leopard');
    assert.ok(inspectedReadonly.slot.name.includes('副本'));
  });

  it('enforces unique tank names, detects dirty edits, auto-rebinds by slotId, and avoids duplicate inspect slots', () => {
    const initial = loadGarage(createMemoryStorage(), STARTER_TEMPLATES);
    const s1 = initial.slots[0].slotId;
    let state = updateSlot(initial, s1, { name: 'Neno', code: SIMPLE_BOT_CODE });

    // 1. createSlot & cloneSlot automatically avoid both garage and live arena names
    const created = createSlot(state, { name: 'Neno' }, STARTER_TEMPLATES, ['Neno #2']);
    assert.equal(created.slot.name, 'Neno #3');
    state = created.state;

    // 2. findDuplicateNameConflict detects case-insensitive garage and arena conflicts
    const garageDup = findDuplicateNameConflict(state, created.slot.slotId, '  neno  ', []);
    assert.equal(garageDup.conflict, true);
    assert.equal(garageDup.scope, 'garage');

    const arenaDup = findDuplicateNameConflict(state, created.slot.slotId, '自由之翼', [
      { id: 'bot-other', name: '自由之翼', author: '队友' },
    ]);
    assert.equal(arenaDup.conflict, true);
    assert.equal(arenaDup.scope, 'arena');

    // 3. hasUnsyncedLocalChanges flips true on local edit and clears when deployedSignature matches
    const sig = computeTankContentSignature(state.slots[0]);
    state = updateSlot(state, s1, {
      remoteBotId: 'bot-neno',
      editToken: 'tok-neno',
      deployedSignature: sig,
    });
    assert.equal(hasUnsyncedLocalChanges(state.slots[0]), false);

    state = updateSlot(state, s1, { code: `${SIMPLE_BOT_CODE}\n// tweaked` });
    assert.equal(hasUnsyncedLocalChanges(state.slots[0]), true);

    // 4. reconcileGarageWithRoom auto-rebinds unbound slot when accountId + slotId match live bot
    let unboundState = updateSlot(state, s1, { remoteBotId: null, editToken: null });
    assert.equal(unboundState.slots[0].remoteBotId, null);
    const rebound = reconcileGarageWithRoom(
      unboundState,
      [{ id: 'bot-neno', slotId: s1, accountId: 'acc-1', name: 'Neno', enabled: true }],
      { accountId: 'acc-1' }
    );
    assert.equal(rebound.changed, true);
    assert.equal(rebound.state.slots[0].remoteBotId, 'bot-neno');

    // 5. openInspectedBotInGarage reuses unbound same-name slot instead of spawning a duplicate twin
    const countBefore = unboundState.slots.length;
    const inspected = openInspectedBotInGarage(
      unboundState,
      {
        editable: true,
        editToken: 'tok-rebound',
        code: SIMPLE_BOT_CODE,
        bot: {
          id: 'bot-neno',
          slotId: s1,
          name: 'Neno',
          author: 'FJC',
          color: '#c93424',
          accentColor: '#f2d3a8',
          chassisStyle: 'ztz99a',
          enabled: true,
        },
      },
      STARTER_TEMPLATES
    );
    assert.equal(inspected.linkedExisting, true);
    assert.equal(inspected.state.slots.length, countBefore);
    assert.equal(inspected.slot.slotId, s1);
    assert.equal(inspected.slot.remoteBotId, 'bot-neno');
    assert.equal(buildUniqueTankName('Neno', inspected.state.slots), 'Neno #2');
  });
});
