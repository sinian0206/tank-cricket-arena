import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  BOT_API_VERSION,
  RULES_DOC,
  STATE_SCHEMA,
  UTILS_SPEC,
  ACTION_SCHEMA,
  PITFALLS,
  STRATEGY_TIPS,
} from '../src/shared/bot-api-spec.js';
import {
  BUILTIN_BOTS,
  STARTER_TEMPLATES,
  buildAiPromptText,
} from '../src/shared/builtin-bots.js';
import {
  DEFAULT_SIM_CONFIG,
  buildPublicRules,
  createBoutSimulation,
} from '../src/shared/simulation.js';
import { createArenaUtils } from '../src/shared/geometry-utils.js';
import { runBotBenchmark } from '../src/shared/bot-benchmark.js';

function compileBot(code) {
  const factory = new Function(`${code}; return onTick;`);
  const fn = factory();
  assert.equal(typeof fn, 'function');
  return fn;
}

function extractReferenceStrategyFromPrompt(prompt) {
  const match = prompt.match(/```javascript\s*([\s\S]*?)```/);
  assert.ok(match && match[1], 'Expected fenced ```javascript reference strategy in prompt');
  return match[1].trim();
}

describe('bot-api-spec single-source parity', () => {
  it('keeps src/shared/bot-api-spec.js and src/shared/builtin-bots.js free of node:* imports', () => {
    for (const rel of ['src/shared/bot-api-spec.js', 'src/shared/builtin-bots.js']) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.equal(/['"]node:[^'"]+['"]/.test(src), false, `Forbidden node:* import in ${rel}`);
    }
  });

  it('matches every enumerable member of createArenaUtils() bidirectionally in UTILS_SPEC', () => {
    assert.equal(BOT_API_VERSION, 2);
    const utils = createArenaUtils();
    const runtimeKeys = new Set(Object.keys(utils));
    const specKeys = new Set(UTILS_SPEC.map((u) => u.name));

    assert.equal(UTILS_SPEC.length, specKeys.size, 'UTILS_SPEC must not contain duplicate names');
    assert.equal(runtimeKeys.has('__beginTick'), false, '__beginTick must stay non-enumerable');
    assert.equal(specKeys.has('__beginTick'), false, '__beginTick must not be listed as enumerable util');

    const missingInSpec = [...runtimeKeys].filter((k) => !specKeys.has(k));
    const extraInSpec = [...specKeys].filter((k) => !runtimeKeys.has(k));
    assert.deepEqual(missingInSpec, [], `Utils missing from UTILS_SPEC: ${missingInSpec.join(', ')}`);
    assert.deepEqual(extraInSpec, [], `Stale utils in UTILS_SPEC: ${extraInSpec.join(', ')}`);

    for (const item of UTILS_SPEC) {
      assert.ok(item.signature && item.returns && item.desc);
      assert.ok(item.since === 1 || item.since === 2);
    }
  });

  it('matches every key of buildPublicRules(DEFAULT_SIM_CONFIG) bidirectionally in RULES_DOC', () => {
    const publicRules = buildPublicRules(DEFAULT_SIM_CONFIG);
    const runtimeRuleKeys = new Set(Object.keys(publicRules));
    const docRuleKeys = new Set(Object.keys(RULES_DOC));

    const missingInDoc = [...runtimeRuleKeys].filter((k) => !docRuleKeys.has(k));
    const extraInDoc = [...docRuleKeys].filter((k) => !runtimeRuleKeys.has(k));
    assert.deepEqual(missingInDoc, [], `Rules missing from RULES_DOC: ${missingInDoc.join(', ')}`);
    assert.deepEqual(extraInDoc, [], `Stale rules in RULES_DOC: ${extraInDoc.join(', ')}`);

    for (const key of docRuleKeys) {
      assert.equal(typeof RULES_DOC[key].unit, 'string');
      assert.ok(RULES_DOC[key].desc.length > 0);
    }

    assert.equal(runtimeRuleKeys.size, 40, 'Expected exact 40 public rule keys');
    assert.equal(publicRules.turretTurnSpeed, 5.4);
    assert.equal(publicRules.laserBounces, 3);
    assert.equal(publicRules.laserChargeTicks, 10);
    assert.equal(publicRules.laserCooldownTicks, 30);
    assert.equal(publicRules.laserMaxRange, null);
    assert.equal(publicRules.laserHitRadius, 2);
    assert.equal(publicRules.overdriveTicks, 300);
    assert.equal(publicRules.overdriveSpeedMultiplier, 1.45);
    assert.equal(publicRules.empRadius, 165);
    assert.equal(publicRules.homingTurnRate, 2.35);
    assert.equal(publicRules.ammoBoostTicks, 300);
    assert.equal(publicRules.ammoCapBoostTicks, 600);
    assert.equal(publicRules.ammoCapBonus, 2);
    assert.equal(publicRules.tacticalItemTicks, 600);
    assert.equal(publicRules.cloakTicks, 270);
    assert.equal(publicRules.cloakRevealRadius, 115);
    assert.equal(publicRules.shockwaveRadius, 155);
    assert.equal(publicRules.breacherSpeed, 440);
    assert.equal(publicRules.breacherBounces, 2);
    assert.equal(publicRules.breacherBlastRadius, 46);
    assert.equal('lightningStunTicks' in publicRules, false);
    assert.equal('mineArmTicks' in publicRules, false);
    assert.equal('mineTriggerRadius' in publicRules, false);
    assert.equal('mineVisibleRadius' in publicRules, false);
  });

  it('documents every live public state field returned by getPublicStateForBot in STATE_SCHEMA', () => {
    const schemaPaths = new Set(STATE_SCHEMA.map((s) => s.path));
    assert.equal(STATE_SCHEMA.length, schemaPaths.size, 'STATE_SCHEMA must not contain duplicates');

    const sim = createBoutSimulation(
      { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0, roundSeconds: 10 },
      BUILTIN_BOTS.slice(0, 2),
      42
    );
    // Step a couple of ticks firing so bullets exist too.
    sim.step({
      [BUILTIN_BOTS[0].id]: { throttle: 0, turn: 0, shoot: true },
      [BUILTIN_BOTS[1].id]: { throttle: 0, turn: 0, shoot: false },
    });
    const st = sim.getPublicStateForBot(BUILTIN_BOTS[0].id);

    for (const topKey of Object.keys(st)) {
      assert.ok(schemaPaths.has(`state.${topKey}`), `Missing state.${topKey} in STATE_SCHEMA`);
    }
    for (const meKey of Object.keys(st.me)) {
      assert.ok(schemaPaths.has(`state.me.${meKey}`), `Missing state.me.${meKey} in STATE_SCHEMA`);
    }
    for (const enemyKey of Object.keys(st.enemies[0])) {
      assert.ok(
        schemaPaths.has(`state.enemies[].${enemyKey}`),
        `Missing state.enemies[].${enemyKey} in STATE_SCHEMA`
      );
    }
    assert.ok(st.bullets.length >= 1);
    for (const bulletKey of Object.keys(st.bullets[0])) {
      assert.ok(
        schemaPaths.has(`state.bullets[].${bulletKey}`),
        `Missing state.bullets[].${bulletKey} in STATE_SCHEMA`
      );
    }
    for (const mapKey of Object.keys(st.map)) {
      assert.ok(schemaPaths.has(`state.map.${mapKey}`), `Missing state.map.${mapKey} in STATE_SCHEMA`);
    }
    assert.equal(schemaPaths.has('state.mines'), false, 'Removed state.mines must not exist in STATE_SCHEMA');
    assert.equal(schemaPaths.has('state.weather'), false, 'Removed state.weather must not exist in STATE_SCHEMA');
    assert.equal(schemaPaths.has('state.destroyedWallIds'), false, 'Removed state.destroyedWallIds must not exist in STATE_SCHEMA');
    assert.equal(schemaPaths.has('state.damagedWalls'), false, 'Removed state.damagedWalls must not exist in STATE_SCHEMA');
    assert.equal(schemaPaths.has('state.map.solidCells'), false, 'Removed state.map.solidCells must not exist in STATE_SCHEMA');
    assert.equal(schemaPaths.has('state.me.stunTicks'), false, 'Removed state.me.stunTicks must not exist in STATE_SCHEMA');
    assert.equal(schemaPaths.has('state.me.surfaceZone'), false, 'Removed state.me.surfaceZone must not exist in STATE_SCHEMA');

    assert.ok(ACTION_SCHEMA.length >= 5);
    assert.ok(PITFALLS.length >= 5);
    assert.ok(STRATEGY_TIPS.length >= 3);
  });
});

describe('buildAiPromptText, starter templates, and v2 reference strategy benchmark', () => {
  it('generates prompt dynamically with all utils, all rules, and custom rule overrides', () => {
    const defaultPrompt = buildAiPromptText();
    assert.ok(defaultPrompt.includes('onTick'));
    assert.ok(defaultPrompt.includes('findBounceShot'));
    assert.ok(defaultPrompt.includes('predictIncomingBullet'));

    for (const util of UTILS_SPEC) {
      assert.ok(
        defaultPrompt.includes(util.name),
        `Prompt must document util ${util.name}`
      );
    }
    for (const ruleKey of Object.keys(RULES_DOC)) {
      assert.ok(
        defaultPrompt.includes(ruleKey),
        `Prompt must document rule ${ruleKey}`
      );
    }
    for (const token of [
      'OVERDRIVE',
      'HOMING',
      'EMP',
      'AMMO_BOX',
      'CLOAK',
      'SHOCKWAVE',
      'BREACHER',
      'useItem',
      'tacticalItem',
      'state.allies',
      'state.laserWarnings',
      'team_clash',
    ]) {
      assert.ok(defaultPrompt.includes(token), `Prompt must document feature ${token}`);
    }
    for (const removedToken of [
      'state.mines',
      'mineArmTicks',
      'mineTriggerRadius',
      'mineVisibleRadius',
      "'MINE'",
      'state.weather',
      'state.destroyedWallIds',
      'state.damagedWalls',
      'state.map.solidCells',
      'lightningStunTicks',
    ]) {
      assert.equal(defaultPrompt.includes(removedToken), false, `Prompt must not reference removed API ${removedToken}`);
    }

    const customPrompt = buildAiPromptText({ rules: { maxAmmo: 8, maxBounces: 9 } });
    assert.ok(customPrompt.includes('maxAmmo = 8'));
    assert.ok(customPrompt.includes('maxBounces = 9'));
    assert.ok(customPrompt.includes('state.rules.maxAmmo = 8'));
    assert.ok(customPrompt.includes('state.rules.maxBounces = 9'));
  });

  it('keeps BUILTIN_BOTS length 4 and STARTER_TEMPLATES length 4 with valid runnable templates', () => {
    assert.equal(BUILTIN_BOTS.length, 4);
    assert.equal(STARTER_TEMPLATES.length, 4);

    for (const tpl of STARTER_TEMPLATES) {
      compileBot(tpl.code);
    }
    // At least one starter template showcases v2 primitives.
    const combinedStarterCode = STARTER_TEMPLATES.map((t) => t.code).join('\n');
    assert.ok(combinedStarterCode.includes('leadShot'));
    assert.ok(combinedStarterCode.includes('threatAt'));
    assert.ok(combinedStarterCode.includes('findPath'));
  });

  it('embeds a valid v2 reference strategy that decisively beats BUILTIN_BOTS across 12 seeds', () => {
    const prompt = buildAiPromptText();
    const refCode = extractReferenceStrategyFromPrompt(prompt);
    compileBot(refCode);

    const result = runBotBenchmark({
      candidate: {
        id: 'v2-reference',
        name: 'v2参考策略',
        color: '#38bdf8',
        accentColor: '#bae6fd',
        code: refCode,
      },
      opponents: BUILTIN_BOTS,
      compile: (code) => compileBot(code),
      seeds: 12,
      mazeScale: 'standard',
    });

    assert.equal(result.rounds.length, 12);
    assert.equal(result.summary.errors, 0);
    assert.ok(
      result.summary.winRate >= 0.4,
      `Expected v2 reference strategy winRate >= 0.40, got ${result.summary.winRate} (wins=${result.summary.wins}, score=${result.summary.score})`
    );
    assert.ok(
      result.summary.score >= 55,
      `Expected v2 reference strategy score >= 55, got ${result.summary.score}`
    );
  });
});
