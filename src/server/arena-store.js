/**
 * @fileoverview Zero-dependency host-side persistence store for user accounts,
 * cloud-synced multi-tank garages, and deployed arena bots.
 *
 * Persists atomically to a single JSON file on the host machine (e.g. `data/arena-store.json`)
 * so changing the host LAN IP, switching browsers, or restarting the server never loses
 * saved tanks, accounts, or combat code. When `storePath` is `null` (default in unit tests),
 * operates purely in memory with zero filesystem side effects.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  normalizeChassisStyle,
  normalizeTreadStyle,
  normalizeOptionalHexColor,
  normalizeFactionId,
  normalizeTankNameKey,
  computeTankContentSignature,
} from '../shared/factions.js';

const STORE_VERSION = 1;
const MAX_USERNAME_LEN = 24;
const MAX_PIN_LEN = 16;
const MAX_SLOTS_PER_ACCOUNT = 32;
const MAX_PERSISTED_SESSIONS = 64;
const MAX_NAME_LEN = 24;
const MAX_AUTHOR_LEN = 24;
const MAX_TAUNT_LEN = 14;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeHex(value, fallback) {
  if (typeof value === 'string' && HEX_COLOR_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_USERNAME_LEN);
}

function normalizeUsernameKey(username) {
  return normalizeUsername(username).toLowerCase();
}

function normalizePin(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_PIN_LEN);
}

function hashPin(pin, salt) {
  if (!pin) return null;
  const s = salt || crypto.randomBytes(8).toString('hex');
  const digest = crypto.createHash('sha256').update(`${s}:${pin}`, 'utf8').digest('hex');
  return `${s}:${digest}`;
}

function verifyPinHash(pin, storedHash) {
  if (!storedHash) return true;
  if (!pin) return false;
  const colonIdx = String(storedHash).indexOf(':');
  if (colonIdx <= 0) return false;
  const salt = storedHash.slice(0, colonIdx);
  const candidate = hashPin(pin, salt);
  if (!candidate || candidate.length !== storedHash.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(candidate, 'utf8'), Buffer.from(storedHash, 'utf8'));
  } catch {
    return candidate === storedHash;
  }
}

function sanitizeSlot(raw, index, usedIds, fallbackAuthor) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  let slotId = typeof obj.slotId === 'string' ? obj.slotId.trim().slice(0, 64) : '';
  if (!slotId || usedIds.has(slotId)) {
    slotId = `slot-${crypto.randomUUID().slice(0, 8)}`;
  }
  usedIds.add(slotId);

  const name =
    (typeof obj.name === 'string' ? obj.name.replace(/[\r\n\t]+/g, ' ').trim() : '').slice(0, MAX_NAME_LEN) ||
    `战车 #${index + 1}`;
  const author =
    (typeof obj.author === 'string' ? obj.author.replace(/[\r\n\t]+/g, ' ').trim() : '').slice(0, MAX_AUTHOR_LEN) ||
    fallbackAuthor ||
    '工坊车手';
  const code = typeof obj.code === 'string' ? obj.code : '';
  const remoteBotId =
    typeof obj.remoteBotId === 'string' && obj.remoteBotId.trim()
      ? obj.remoteBotId.trim().slice(0, 64)
      : null;
  const editToken =
    remoteBotId && typeof obj.editToken === 'string' && obj.editToken.trim()
      ? obj.editToken.trim().slice(0, 96)
      : null;
  const deployedSignature =
    remoteBotId && typeof obj.deployedSignature === 'string' && obj.deployedSignature.trim()
      ? obj.deployedSignature.trim().slice(0, 64)
      : null;

  return {
    slotId,
    name,
    author,
    color: normalizeHex(obj.color, '#c93424'),
    accentColor: normalizeHex(obj.accentColor, '#f2d3a8'),
    chassisStyle: normalizeChassisStyle(obj.chassisStyle),
    treadStyle: normalizeTreadStyle(obj.treadStyle),
    barrelColor: normalizeOptionalHexColor(obj.barrelColor),
    bulletColor: normalizeOptionalHexColor(obj.bulletColor),
    treadColor: normalizeOptionalHexColor(obj.treadColor),
    team: normalizeFactionId(obj.team),
    introTaunt: typeof obj.introTaunt === 'string' ? obj.introTaunt.trim().slice(0, MAX_TAUNT_LEN) : '',
    killTaunt: typeof obj.killTaunt === 'string' ? obj.killTaunt.trim().slice(0, MAX_TAUNT_LEN) : '',
    code,
    remoteBotId,
    editToken,
    deployedSignature,
    enabled: obj.enabled !== false,
    sparringIncluded: obj.sparringIncluded !== false,
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
  };
}

function sanitizeDeployedBot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '';
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_NAME_LEN) : '';
  const code = typeof raw.code === 'string' ? raw.code : '';
  if (!id || !name || !code.trim()) return null;

  return {
    id,
    slotId:
      typeof raw.slotId === 'string' && raw.slotId.trim()
        ? raw.slotId.trim().slice(0, 64)
        : null,
    accountId:
      typeof raw.accountId === 'string' && raw.accountId.trim()
        ? raw.accountId.trim().slice(0, 64)
        : null,
    ownerUsername:
      typeof raw.ownerUsername === 'string' && raw.ownerUsername.trim()
        ? raw.ownerUsername.trim().slice(0, MAX_USERNAME_LEN)
        : null,
    name,
    author:
      (typeof raw.author === 'string' ? raw.author.trim() : '').slice(0, MAX_AUTHOR_LEN) || '匿名车手',
    color: normalizeHex(raw.color, '#c93424'),
    accentColor: normalizeHex(raw.accentColor, '#f2d3a8'),
    chassisStyle: normalizeChassisStyle(raw.chassisStyle),
    treadStyle: normalizeTreadStyle(raw.treadStyle),
    barrelColor: normalizeOptionalHexColor(raw.barrelColor),
    bulletColor: normalizeOptionalHexColor(raw.bulletColor),
    treadColor: normalizeOptionalHexColor(raw.treadColor),
    introTaunt: typeof raw.introTaunt === 'string' ? raw.introTaunt.trim().slice(0, MAX_TAUNT_LEN) : '',
    killTaunt: typeof raw.killTaunt === 'string' ? raw.killTaunt.trim().slice(0, MAX_TAUNT_LEN) : '',
    code,
    enabled: raw.enabled !== false,
    team: normalizeFactionId(raw.team),
    editToken:
      typeof raw.editToken === 'string' && raw.editToken.trim()
        ? raw.editToken.trim().slice(0, 96)
        : crypto.randomBytes(16).toString('hex'),
  };
}

/**
 * Creates a host persistence store managing accounts, synced garages, and deployed arena bots.
 *
 * @param {{ storePath?: string | null }} [options={}]
 * @returns {object} Store controller API.
 */
export function createArenaStore(options = {}) {
  const storePath =
    typeof options.storePath === 'string' && options.storePath.trim()
      ? path.resolve(options.storePath.trim())
      : null;

  /** @type {Map<string, object>} */
  const accountsById = new Map();
  /** @type {Map<string, string>} */
  const accountIdByKey = new Map();
  /** @type {Map<string, string>} sessionToken -> accountId */
  const sessions = new Map();
  /** @type {Array<object>} */
  let persistedDeployedBots = [];
  /** @type {object | null} */
  let persistedSettings = null;

  let writeChain = Promise.resolve();
  let dirty = false;

  // Synchronous initial load during server boot so room & routes hydrate immediately.
  if (storePath) {
    try {
      if (fs.existsSync(storePath)) {
        const rawText = fs.readFileSync(storePath, 'utf8');
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.accounts)) {
            for (const rawAcc of parsed.accounts) {
              if (!rawAcc || typeof rawAcc !== 'object') continue;
              const username = normalizeUsername(rawAcc.username);
              const key = normalizeUsernameKey(username);
              if (!username || !key || accountIdByKey.has(key)) continue;
              const accountId =
                typeof rawAcc.accountId === 'string' && rawAcc.accountId.trim()
                  ? rawAcc.accountId.trim().slice(0, 64)
                  : `acc-${crypto.randomUUID().slice(0, 8)}`;
              const usedSlotIds = new Set();
              const rawSlots = Array.isArray(rawAcc.slots)
                ? rawAcc.slots.slice(0, MAX_SLOTS_PER_ACCOUNT)
                : [];
              const slots = rawSlots.map((s, idx) => sanitizeSlot(s, idx, usedSlotIds, username));
              const activeSlotId = slots.some((s) => s.slotId === rawAcc.activeSlotId)
                ? rawAcc.activeSlotId
                : slots[0]?.slotId || null;

              const acc = {
                accountId,
                username,
                normalizedName: key,
                pinHash: typeof rawAcc.pinHash === 'string' && rawAcc.pinHash ? rawAcc.pinHash : null,
                createdAt: Number.isFinite(rawAcc.createdAt) ? rawAcc.createdAt : Date.now(),
                updatedAt: Number.isFinite(rawAcc.updatedAt) ? rawAcc.updatedAt : Date.now(),
                activeSlotId,
                slots,
              };
              accountsById.set(accountId, acc);
              accountIdByKey.set(key, accountId);
            }
          }

          if (Array.isArray(parsed.deployedBots)) {
            const seenBotIds = new Set();
            for (const rawBot of parsed.deployedBots) {
              const bot = sanitizeDeployedBot(rawBot);
              if (bot && !seenBotIds.has(bot.id)) {
                seenBotIds.add(bot.id);
                persistedDeployedBots.push(bot);
              }
            }
          }

          if (Array.isArray(parsed.sessions)) {
            for (const rawSess of parsed.sessions.slice(-MAX_PERSISTED_SESSIONS)) {
              const token = typeof rawSess?.token === 'string' ? rawSess.token.trim() : '';
              const accountId = typeof rawSess?.accountId === 'string' ? rawSess.accountId.trim() : '';
              if (token && accountId && accountsById.has(accountId)) {
                sessions.set(token, accountId);
              }
            }
          }

          if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
            persistedSettings = { ...parsed.settings };
          }
        }
      }
    } catch {
      // Corrupt or unreadable store file: start cleanly without crashing server startup.
    }
  }

  function serializeState() {
    const validSessions = [];
    for (const [token, accountId] of sessions.entries()) {
      if (accountsById.has(accountId)) {
        validSessions.push({ token, accountId });
      }
    }
    return JSON.stringify(
      {
        version: STORE_VERSION,
        savedAt: Date.now(),
        accounts: Array.from(accountsById.values()),
        deployedBots: persistedDeployedBots,
        sessions: validSessions.slice(-MAX_PERSISTED_SESSIONS),
        settings: persistedSettings,
      },
      null,
      2
    );
  }

  async function writeSnapshotToDisk() {
    if (!storePath) return;
    const payload = serializeState();
    const dir = path.dirname(storePath);
    await fsp.mkdir(dir, { recursive: true });
    const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fsp.writeFile(tmpPath, payload, 'utf8');
      await fsp.rename(tmpPath, storePath);
    } catch {
      try {
        await fsp.unlink(tmpPath);
      } catch {
        // ignore cleanup errors
      }
      await fsp.writeFile(storePath, payload, 'utf8');
    }
  }

  function schedulePersist() {
    if (!storePath) return writeChain;
    dirty = true;
    writeChain = writeChain
      .then(async () => {
        if (!dirty) return;
        dirty = false;
        await writeSnapshotToDisk();
      })
      .catch(() => {
        // Keep queue alive even if a transient disk error occurs.
      });
    return writeChain;
  }

  /**
   * Ensures every deployed arena bot owned by `acc` is represented and cleanly bound in `acc.slots`
   * so logging in immediately surfaces all of the account's tanks with zero missing cars or broken links.
   */
  function reconcileAccountWithDeployedBots(acc) {
    if (!acc || !Array.isArray(acc.slots)) return false;
    let mutated = false;

    const liveBotById = new Map(persistedDeployedBots.map((b) => [b.id, b]));
    const ownedLiveBots = persistedDeployedBots.filter((b) => b.accountId === acc.accountId);

    // Deduplicate any duplicate remoteBotId bindings and backfill missing signatures on live slots.
    const seenRemoteIds = new Set();
    for (const slot of acc.slots) {
      if (!slot.remoteBotId) continue;
      if (seenRemoteIds.has(slot.remoteBotId)) {
        slot.remoteBotId = null;
        slot.editToken = null;
        slot.deployedSignature = null;
        mutated = true;
        continue;
      }
      seenRemoteIds.add(slot.remoteBotId);
      const live = liveBotById.get(slot.remoteBotId);
      if (live) {
        if (!slot.editToken && live.editToken) {
          slot.editToken = live.editToken;
          mutated = true;
        }
        if (!slot.deployedSignature) {
          slot.deployedSignature = computeTankContentSignature(live);
          mutated = true;
        }
        if (slot.enabled !== (live.enabled !== false)) {
          slot.enabled = live.enabled !== false;
          mutated = true;
        }
      }
    }

    const usedSlotIds = new Set(acc.slots.map((s) => s.slotId));
    for (const bot of ownedLiveBots) {
      let matched = acc.slots.find((s) => s.remoteBotId === bot.id);
      if (!matched && bot.slotId) {
        matched = acc.slots.find((s) => s.slotId === bot.slotId && !s.remoteBotId);
      }
      if (!matched) {
        const botNameKey = normalizeTankNameKey(bot.name);
        matched = acc.slots.find(
          (s) => !s.remoteBotId && normalizeTankNameKey(s.name) === botNameKey
        );
      }

      const liveSig = computeTankContentSignature(bot);
      if (matched) {
        if (matched.remoteBotId !== bot.id) {
          matched.remoteBotId = bot.id;
          mutated = true;
        }
        if (bot.editToken && matched.editToken !== bot.editToken) {
          matched.editToken = bot.editToken;
          mutated = true;
        }
        if (!matched.deployedSignature) {
          matched.deployedSignature = liveSig;
          mutated = true;
        }
        if (!bot.slotId) {
          bot.slotId = matched.slotId;
        }
      } else if (acc.slots.length < MAX_SLOTS_PER_ACCOUNT) {
        const candidateSlotId =
          bot.slotId && !usedSlotIds.has(bot.slotId)
            ? bot.slotId
            : `slot-${crypto.randomUUID().slice(0, 8)}`;
        usedSlotIds.add(candidateSlotId);
        acc.slots.push(
          sanitizeSlot(
            {
              slotId: candidateSlotId,
              name: bot.name,
              author: bot.author || acc.username,
              color: bot.color,
              accentColor: bot.accentColor,
              chassisStyle: bot.chassisStyle,
              treadStyle: bot.treadStyle,
              barrelColor: bot.barrelColor,
              bulletColor: bot.bulletColor,
              treadColor: bot.treadColor,
              team: bot.team,
              introTaunt: bot.introTaunt,
              killTaunt: bot.killTaunt,
              code: bot.code,
              remoteBotId: bot.id,
              editToken: bot.editToken,
              deployedSignature: liveSig,
              enabled: bot.enabled !== false,
              sparringIncluded: true,
              updatedAt: Date.now(),
            },
            acc.slots.length,
            new Set(acc.slots.map((s) => s.slotId)),
            acc.username
          )
        );
        mutated = true;
      }
    }

    if (acc.slots.length > 0 && !acc.slots.some((s) => s.slotId === acc.activeSlotId)) {
      acc.activeSlotId = acc.slots[0].slotId;
      mutated = true;
    }

    return mutated;
  }

  function toPublicAccountSummary(acc) {
    reconcileAccountWithDeployedBots(acc);
    const deployedCount = acc.slots.filter((s) => Boolean(s.remoteBotId)).length;
    return {
      accountId: acc.accountId,
      username: acc.username,
      hasPin: Boolean(acc.pinHash),
      tankCount: acc.slots.length,
      deployedCount,
      updatedAt: acc.updatedAt,
      tanksPreview: acc.slots.slice(0, 6).map((s) => ({
        slotId: s.slotId,
        name: s.name,
        color: s.color,
        accentColor: s.accentColor,
        chassisStyle: s.chassisStyle,
        remoteBotId: s.remoteBotId,
      })),
    };
  }

  function toPrivateAccountPayload(acc) {
    if (reconcileAccountWithDeployedBots(acc)) {
      schedulePersist();
    }
    return {
      accountId: acc.accountId,
      username: acc.username,
      hasPin: Boolean(acc.pinHash),
      activeSlotId: acc.activeSlotId,
      slots: acc.slots.map((s) => ({ ...s })),
      createdAt: acc.createdAt,
      updatedAt: acc.updatedAt,
    };
  }

  function issueSessionToken(accountId) {
    const token = `sess-${crypto.randomBytes(18).toString('hex')}`;
    sessions.set(token, accountId);
    while (sessions.size > MAX_PERSISTED_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (oldestKey === undefined) break;
      sessions.delete(oldestKey);
    }
    schedulePersist();
    return token;
  }

  function authenticateSession(accountId, sessionToken) {
    if (!accountId || !sessionToken) return null;
    const ownerId = sessions.get(String(sessionToken).trim());
    if (!ownerId || ownerId !== accountId) return null;
    return accountsById.get(ownerId) || null;
  }

  return {
    storePath,

    /**
     * Returns all accounts as safe public summaries (never exposing code or edit tokens).
     */
    listAccounts() {
      return Array.from(accountsById.values())
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .map(toPublicAccountSummary);
    },

    /**
     * Signs into an existing host account or creates a new one if `username` is unseen.
     *
     * @param {{ username?: string, pin?: string, createOnly?: boolean }} [payload={}]
     */
    loginOrCreateAccount(payload = {}) {
      const username = normalizeUsername(payload.username);
      const key = normalizeUsernameKey(username);
      if (!username || !key) {
        return { status: 400, body: { ok: false, error: '账户名不能为空（最多 24 个字符）' } };
      }
      const pin = normalizePin(payload.pin);

      const existingId = accountIdByKey.get(key);
      if (existingId) {
        if (payload.createOnly === true) {
          return { status: 409, body: { ok: false, error: `账户「${username}」已存在，请直接登录` } };
        }
        const existing = accountsById.get(existingId);
        if (!existing) {
          accountIdByKey.delete(key);
        } else {
          if (existing.pinHash && !verifyPinHash(pin, existing.pinHash)) {
            return {
              status: 403,
              body: {
                ok: false,
                requiresPin: true,
                error: pin ? '账户口令错误，请重试' : `账户「${existing.username}」已设口令，请输入口令登录`,
              },
            };
          }
          existing.updatedAt = Date.now();
          const sessionToken = issueSessionToken(existing.accountId);
          schedulePersist();
          return {
            status: 200,
            body: {
              ok: true,
              created: false,
              sessionToken,
              account: toPrivateAccountPayload(existing),
              accounts: this.listAccounts(),
            },
          };
        }
      }

      const accountId = `acc-${crypto.randomUUID().slice(0, 8)}`;
      const now = Date.now();
      const acc = {
        accountId,
        username,
        normalizedName: key,
        pinHash: pin ? hashPin(pin) : null,
        createdAt: now,
        updatedAt: now,
        activeSlotId: null,
        slots: [],
      };
      accountsById.set(accountId, acc);
      accountIdByKey.set(key, accountId);
      const sessionToken = issueSessionToken(accountId);
      schedulePersist();

      return {
        status: 200,
        body: {
          ok: true,
          created: true,
          sessionToken,
          account: toPrivateAccountPayload(acc),
          accounts: this.listAccounts(),
        },
      };
    },

    /**
     * Reads the authenticated account's garage directly from the host store.
     */
    getAccountGarage(accountId, sessionToken) {
      const acc = authenticateSession(accountId, sessionToken);
      if (!acc) {
        // Also allow keyless restore for un-PINned accounts by accountId so IP switches are frictionless.
        const fallbackAcc = typeof accountId === 'string' ? accountsById.get(accountId.trim()) : null;
        if (fallbackAcc && !fallbackAcc.pinHash) {
          const freshToken = issueSessionToken(fallbackAcc.accountId);
          return {
            status: 200,
            body: {
              ok: true,
              sessionToken: freshToken,
              account: toPrivateAccountPayload(fallbackAcc),
              accounts: this.listAccounts(),
            },
          };
        }
        return {
          status: 401,
          body: { ok: false, error: '账户会话已过期或需要口令验证，请重新登录账户' },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          sessionToken,
          account: toPrivateAccountPayload(acc),
          accounts: this.listAccounts(),
        },
      };
    },

    /**
     * Replaces and persists the authenticated account's garage slots on the host.
     */
    saveAccountGarage(payload = {}) {
      const accountId = typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
      const sessionToken = typeof payload.sessionToken === 'string' ? payload.sessionToken.trim() : '';
      let acc = authenticateSession(accountId, sessionToken);
      let issuedToken = sessionToken;
      if (!acc) {
        const candidate = accountsById.get(accountId);
        if (candidate && !candidate.pinHash) {
          acc = candidate;
          issuedToken = issueSessionToken(candidate.accountId);
        }
      }
      if (!acc) {
        return { status: 401, body: { ok: false, error: '账户未验证，无法保存到主机车库' } };
      }

      const rawSlots = Array.isArray(payload.slots)
        ? payload.slots.slice(0, MAX_SLOTS_PER_ACCOUNT)
        : [];
      const usedIds = new Set();
      const normalizedSlots = rawSlots.map((slot, idx) =>
        sanitizeSlot(slot, idx, usedIds, acc.username)
      );

      const requestedActive = typeof payload.activeSlotId === 'string' ? payload.activeSlotId.trim() : '';
      const activeSlotId = normalizedSlots.some((s) => s.slotId === requestedActive)
        ? requestedActive
        : normalizedSlots[0]?.slotId || null;

      acc.slots = normalizedSlots;
      acc.activeSlotId = activeSlotId;
      acc.updatedAt = Date.now();
      schedulePersist();

      return {
        status: 200,
        body: {
          ok: true,
          sessionToken: issuedToken,
          account: toPrivateAccountPayload(acc),
          accounts: this.listAccounts(),
        },
      };
    },

    /**
     * Updates or clears an account's optional PIN.
     */
    updateAccountPin(payload = {}) {
      const accountId = typeof payload.accountId === 'string' ? payload.accountId.trim() : '';
      const sessionToken = typeof payload.sessionToken === 'string' ? payload.sessionToken.trim() : '';
      const acc = authenticateSession(accountId, sessionToken);
      if (!acc) {
        return { status: 401, body: { ok: false, error: '请先登录该账户再修改口令' } };
      }
      const nextPin = normalizePin(payload.pin);
      acc.pinHash = nextPin ? hashPin(nextPin) : null;
      acc.updatedAt = Date.now();
      schedulePersist();
      return {
        status: 200,
        body: {
          ok: true,
          hasPin: Boolean(acc.pinHash),
          accounts: this.listAccounts(),
        },
      };
    },

    /**
     * Resolves verified account metadata for bot ownership checks.
     */
    resolveAccountAuth(accountId, sessionToken) {
      if (!accountId) return null;
      const cleanId = String(accountId).trim();
      const acc = accountsById.get(cleanId);
      if (!acc) return null;
      const verified = Boolean(authenticateSession(cleanId, sessionToken)) || !acc.pinHash;
      return {
        accountId: acc.accountId,
        username: acc.username,
        hasPin: Boolean(acc.pinHash),
        verified,
      };
    },

    /**
     * Returns whether an account exists and is protected by a PIN.
     */
    isAccountPinProtected(accountId) {
      if (!accountId) return false;
      const acc = accountsById.get(String(accountId).trim());
      return Boolean(acc?.pinHash);
    },

    /**
     * Returns initial deployed bots loaded from disk at startup.
     */
    getInitialDeployedBots() {
      return persistedDeployedBots.map((b) => ({ ...b }));
    },

    /**
     * Returns initial persisted room settings loaded from disk at startup.
     */
    getInitialSettings() {
      return persistedSettings ? { ...persistedSettings } : null;
    },

    /**
     * Immediately mirrors a newly deployed or hot-updated arena bot back into the owning
     * account's persisted garage slot so a tab close or concurrent client sync can never
     * lose the tank or its `remoteBotId` binding.
     *
     * @param {string} accountId
     * @param {object} botEntry
     */
    syncDeployedBotToAccount(accountId, botEntry) {
      if (!accountId || !botEntry || !botEntry.id) return false;
      const acc = accountsById.get(String(accountId).trim());
      if (!acc) return false;

      const meta = botEntry.hasPendingCode && botEntry.pendingMeta ? botEntry.pendingMeta : botEntry;
      const effectiveCode =
        botEntry.hasPendingCode && typeof botEntry.pendingCode === 'string'
          ? botEntry.pendingCode
          : botEntry.code;
      const effectiveTank = {
        name: meta.name || botEntry.name,
        author: meta.author || botEntry.author || acc.username,
        color: meta.color || botEntry.color,
        accentColor: meta.accentColor || botEntry.accentColor,
        chassisStyle: meta.chassisStyle ?? botEntry.chassisStyle,
        treadStyle: meta.treadStyle ?? botEntry.treadStyle,
        barrelColor: meta.barrelColor ?? botEntry.barrelColor,
        bulletColor: meta.bulletColor ?? botEntry.bulletColor,
        treadColor: meta.treadColor ?? botEntry.treadColor,
        team: botEntry.team ?? null,
        introTaunt: meta.introTaunt ?? botEntry.introTaunt ?? '',
        killTaunt: meta.killTaunt ?? botEntry.killTaunt ?? '',
        code: effectiveCode,
      };
      const deployedSignature = computeTankContentSignature(effectiveTank);

      let matched = acc.slots.find((s) => s.remoteBotId === botEntry.id);
      if (!matched && botEntry.slotId) {
        matched = acc.slots.find((s) => s.slotId === botEntry.slotId);
      }
      if (!matched) {
        const nameKey = normalizeTankNameKey(effectiveTank.name);
        matched = acc.slots.find((s) => !s.remoteBotId && normalizeTankNameKey(s.name) === nameKey);
      }

      if (matched) {
        matched.name = effectiveTank.name;
        matched.author = effectiveTank.author;
        matched.color = normalizeHex(effectiveTank.color, matched.color);
        matched.accentColor = normalizeHex(effectiveTank.accentColor, matched.accentColor);
        matched.chassisStyle = normalizeChassisStyle(effectiveTank.chassisStyle);
        matched.treadStyle = normalizeTreadStyle(effectiveTank.treadStyle);
        matched.barrelColor = normalizeOptionalHexColor(effectiveTank.barrelColor);
        matched.bulletColor = normalizeOptionalHexColor(effectiveTank.bulletColor);
        matched.treadColor = normalizeOptionalHexColor(effectiveTank.treadColor);
        matched.team = normalizeFactionId(effectiveTank.team);
        matched.introTaunt = String(effectiveTank.introTaunt || '').slice(0, MAX_TAUNT_LEN);
        matched.killTaunt = String(effectiveTank.killTaunt || '').slice(0, MAX_TAUNT_LEN);
        matched.code = String(effectiveTank.code || '');
        matched.remoteBotId = botEntry.id;
        matched.editToken = botEntry.editToken || matched.editToken;
        matched.deployedSignature = deployedSignature;
        matched.enabled = botEntry.enabled !== false;
        matched.updatedAt = Date.now();
        if (!botEntry.slotId) {
          botEntry.slotId = matched.slotId;
        }
      } else if (acc.slots.length < MAX_SLOTS_PER_ACCOUNT) {
        const usedIds = new Set(acc.slots.map((s) => s.slotId));
        const slot = sanitizeSlot(
          {
            slotId: botEntry.slotId && !usedIds.has(botEntry.slotId) ? botEntry.slotId : undefined,
            ...effectiveTank,
            remoteBotId: botEntry.id,
            editToken: botEntry.editToken || null,
            deployedSignature,
            enabled: botEntry.enabled !== false,
            sparringIncluded: true,
            updatedAt: Date.now(),
          },
          acc.slots.length,
          usedIds,
          acc.username
        );
        acc.slots.push(slot);
        if (!acc.activeSlotId) {
          acc.activeSlotId = slot.slotId;
        }
        if (!botEntry.slotId) {
          botEntry.slotId = slot.slotId;
        }
      }

      acc.updatedAt = Date.now();
      schedulePersist();
      return true;
    },

    /**
     * Detaches a deleted arena bot from any persisted account garage slots while keeping
     * the player's local tank script safely preserved as a draft.
     *
     * @param {string} botId
     */
    detachDeployedBotFromAccounts(botId) {
      if (!botId) return false;
      let touched = false;
      for (const acc of accountsById.values()) {
        for (const slot of acc.slots) {
          if (slot.remoteBotId === botId) {
            slot.remoteBotId = null;
            slot.editToken = null;
            slot.deployedSignature = null;
            slot.updatedAt = Date.now();
            acc.updatedAt = Date.now();
            touched = true;
          }
        }
      }
      if (touched) {
        schedulePersist();
      }
      return touched;
    },

    /**
     * Updates the persisted deployed-bots snapshot and flushes asynchronously to disk.
     *
     * @param {Iterable<object>} botEntries
     */
    saveDeployedBots(botEntries) {
      const next = [];
      for (const entry of botEntries) {
        if (!entry || entry.isBuiltin) continue;
        const clean = sanitizeDeployedBot(entry);
        if (clean) next.push(clean);
      }
      persistedDeployedBots = next;
      return schedulePersist();
    },

    /**
     * Updates persisted room settings and flushes asynchronously to disk.
     */
    saveSettings(nextSettings) {
      if (!nextSettings || typeof nextSettings !== 'object') return writeChain;
      persistedSettings = {
        mode: nextSettings.mode,
        mazeScale: nextSettings.mazeScale,
        mapStyle: nextSettings.mapStyle,
        mapTheme: nextSettings.mapTheme,
        roundSeconds: nextSettings.roundSeconds,
        totalRounds: nextSettings.totalRounds,
        bettingSeconds: nextSettings.bettingSeconds,
        maxBotsPerBout: nextSettings.maxBotsPerBout,
        maxAmmo: nextSettings.maxAmmo,
        maxBounces: nextSettings.maxBounces,
        tankSpeed: nextSettings.tankSpeed,
        tickBudgetMs: nextSettings.tickBudgetMs,
        randomMutators: Boolean(nextSettings.randomMutators),
      };
      return schedulePersist();
    },

    /**
     * Awaits all queued disk writes (used on graceful shutdown and in persistence tests).
     */
    async flush() {
      await writeChain;
    },
  };
}
