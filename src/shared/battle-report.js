/**
 * @fileoverview Post-bout telemetry analyzer, 12-rule diagnostic insight engine,
 * and Markdown AI feedback formatter for Bot API v2.
 */

const SEVERITY_ORDER = Object.freeze({
  critical: 0,
  warn: 1,
  info: 2,
});

function roundTo(value, decimals) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 0;
  }
  const factor = 10 ** decimals;
  return Math.round(num * factor) / factor;
}

function normalizeRate(rawRate, numerator, denominator) {
  if (Number.isFinite(Number(numerator)) && Number.isFinite(Number(denominator)) && Number(denominator) > 0) {
    return Number(numerator) / Number(denominator);
  }
  const num = Number(rawRate);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return num > 1 ? num / 100 : Math.max(0, num);
}

function computeFallbackPlacements(statsEntries, winnerId) {
  const sorted = [...statsEntries].sort((a, b) => {
    const aWin = a.botId === winnerId ? 1 : 0;
    const bWin = b.botId === winnerId ? 1 : 0;
    if (aWin !== bWin) return bWin - aWin;

    const aAlive = a.alive ? 1 : 0;
    const bAlive = b.alive ? 1 : 0;
    if (aAlive !== bAlive) return bAlive - aAlive;

    const aSurv = Number(a.survivalTicks ?? 0);
    const bSurv = Number(b.survivalTicks ?? 0);
    if (aSurv !== bSurv) return bSurv - aSurv;

    const aKills = Number(a.kills ?? 0);
    const bKills = Number(b.kills ?? 0);
    if (aKills !== bKills) return bKills - aKills;

    return Number(a.deaths ?? 0) - Number(b.deaths ?? 0);
  });

  const placementMap = new Map();
  let currentRank = 1;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (i > 0) {
      const prev = sorted[i - 1];
      const sameTier =
        (cur.botId === winnerId) === (prev.botId === winnerId) &&
        Boolean(cur.alive) === Boolean(prev.alive) &&
        Number(cur.survivalTicks ?? 0) === Number(prev.survivalTicks ?? 0) &&
        Number(cur.kills ?? 0) === Number(prev.kills ?? 0) &&
        Number(cur.deaths ?? 0) === Number(prev.deaths ?? 0);
      if (!sameTier) {
        currentRank = i + 1;
      }
    }
    placementMap.set(cur.botId, currentRank);
  }
  return placementMap;
}

function resolveTelemetryEntry(botTelemetry, focusBotId) {
  if (!botTelemetry || typeof botTelemetry !== 'object') {
    return {};
  }
  if (focusBotId && botTelemetry[focusBotId] && typeof botTelemetry[focusBotId] === 'object') {
    return botTelemetry[focusBotId];
  }
  if (
    typeof botTelemetry.decisions === 'number' ||
    typeof botTelemetry.totalDecisionMs === 'number' ||
    typeof botTelemetry.errors === 'number' ||
    typeof botTelemetry.overBudgetCount === 'number'
  ) {
    return botTelemetry;
  }
  return {};
}

function resolveDeathCause(focusStats, result, focusBotId) {
  if (focusStats?.deathCause && typeof focusStats.deathCause === 'object') {
    const dc = focusStats.deathCause;
    return {
      cause: dc.cause || 'bullet',
      killerId: dc.killerId ?? null,
      killerName: dc.killerName ?? null,
      selfKill: Boolean(dc.selfKill),
      bounces: Number(dc.bounces ?? 0),
      weapon: dc.weapon || 'NORMAL',
      tick: Number(dc.tick ?? 0),
    };
  }
  const killFeed = Array.isArray(result?.killFeed) ? result.killFeed : [];
  for (let i = killFeed.length - 1; i >= 0; i--) {
    const entry = killFeed[i];
    if (entry && entry.victimId === focusBotId) {
      return {
        cause: entry.cause || 'bullet',
        killerId: entry.killerId ?? null,
        killerName: entry.killerName ?? null,
        selfKill: Boolean(entry.selfKill),
        bounces: Number(entry.bounces ?? 0),
        weapon: entry.weapon || 'NORMAL',
        tick: Number(entry.tick ?? 0),
      };
    }
  }
  return null;
}

function normalizeBenchmark(benchmark) {
  if (!benchmark || typeof benchmark !== 'object') {
    return null;
  }
  const src =
    benchmark.summary && typeof benchmark.summary === 'object' ? benchmark.summary : benchmark;
  const rounds = Number(src.rounds ?? 0);
  if (!Number.isFinite(rounds) || rounds <= 0) {
    return null;
  }
  const wins = Number(src.wins ?? 0);
  const draws = Number(src.draws ?? 0);
  const shotsFired = Number(src.shotsFired ?? 0);
  const shotsHit = Number(src.shotsHit ?? 0);
  return {
    rounds,
    wins,
    draws,
    winRate: roundTo(normalizeRate(src.winRate, wins, rounds), 4),
    avgPlacement: roundTo(Number(src.avgPlacement ?? 0), 2),
    kills: Number(src.kills ?? 0),
    deaths: Number(src.deaths ?? 0),
    selfKills: Number(src.selfKills ?? 0),
    shotsFired,
    shotsHit,
    accuracy: roundTo(normalizeRate(src.accuracy, shotsHit, shotsFired), 4),
    avgSurvivalSec: roundTo(Number(src.avgSurvivalSec ?? 0), 2),
    avgDecisionMs: roundTo(Number(src.avgDecisionMs ?? 0), 3),
    maxDecisionMs: roundTo(Number(src.maxDecisionMs ?? 0), 3),
    errors: Number(src.errors ?? 0),
    score: roundTo(Number(src.score ?? 0), 1),
  };
}

function buildHeadline({ focusName, outcome, placement, kills, accuracy, survivalSec, deathCause }) {
  const accPct = (accuracy * 100).toFixed(0);
  if (outcome === 'win') {
    return kills > 0
      ? `「${focusName}」夺得第 1 名！击杀 ${kills} · 命中率 ${accPct}%`
      : `「${focusName}」夺得第 1 名！（存活 ${survivalSec.toFixed(1)}s）`;
  }
  if (outcome === 'draw') {
    return `平局收场（第 ${placement} 名）：「${focusName}」击杀 ${kills} · 存活 ${survivalSec.toFixed(1)}s`;
  }

  let causeTag = `存活 ${survivalSec.toFixed(1)}s`;
  if (deathCause) {
    if (deathCause.selfKill) {
      causeTag = deathCause.cause === 'mine' ? '踩中自雷自尽' : '反弹自杀';
    } else if (deathCause.cause === 'sudden_death') {
      causeTag = '绝杀电网淘汰';
    } else if (deathCause.cause === 'mine') {
      causeTag = deathCause.killerName
        ? `踩中 ${deathCause.killerName} 的地雷`
        : '触发地雷阵亡';
    } else if ((deathCause.bounces || 0) >= 1) {
      const killer = deathCause.killerName || '对手';
      causeTag = `被 ${killer} ${deathCause.bounces} 跳折射击杀`;
    } else {
      const killer = deathCause.killerName || '对手';
      causeTag = `被 ${killer} 正面击毁`;
    }
  }
  return `「${focusName}」第 ${placement} 名出局（${causeTag}）`;
}

function collectInsights({
  outcome,
  metrics,
  shotsFired,
  deathCause,
  firstError,
  rawWallStuckSec,
  hasExplicitOverBudgetCount,
  tickBudgetMs,
  benchmarkSummary,
}) {
  const insights = [];

  if (metrics.selfKills > 0 || deathCause?.selfKill) {
    const count = Math.max(1, metrics.selfKills);
    insights.push({
      severity: 'critical',
      code: 'SELF_KILL',
      message: `发生 ${count} 次自杀（己方反弹弹道回流或踩中自雷），不仅出局还会倒扣 1 分。`,
      suggestion:
        '开火前使用 utils.simulateBullet(state.me, angle, state.map, { speed: state.rules.bulletSpeed, maxBounces: state.rules.maxBounces, lifetimeTicks: state.rules.bulletLifetimeTicks }) 检查前段弹道是否折返命中自身；对 utils.leadShot / utils.findBounceShot 开启 { avoidSelfHit: true }，并结合 state.bullets[i].canHitOwner 规避已过免疫期的己方流弹。',
    });
  }

  if (deathCause && !deathCause.selfKill) {
    if (deathCause.cause === 'bullet' && (deathCause.bounces || 0) >= 1) {
      const killerSuffix = deathCause.killerName ? `（击杀者：${deathCause.killerName}）` : '';
      insights.push({
        severity: 'critical',
        code: 'DIED_TO_RICOCHET',
        message: `被敌方 ${deathCause.bounces} 次反弹折射弹命中阵亡${killerSuffix}，当前预警前瞻帧数不足以提前规避折射线。`,
        suggestion:
          '增大 utils.threatAt(state.me, state.bullets, state.map, { horizonTicks: 55, radius: state.rules.tankRadius + 4, selfId: state.me.id, tps: state.rules.tps }) 的 horizonTicks 前瞻窗口（建议 45~60 tick），配合 utils.bestEvadeAngle 在反弹命中前向来弹垂线方向倒车或切入拐角掩体。',
      });
    } else if (deathCause.cause === 'bullet') {
      const killerSuffix = deathCause.killerName ? `（${deathCause.killerName} · ${deathCause.weapon || 'NORMAL'}）` : '';
      insights.push({
        severity: 'warn',
        code: 'DIED_TO_DIRECT_SHOT',
        message: `被敌方直射炮火命中阵亡${killerSuffix}，在开阔通道暴露或对枪走位偏慢。`,
        suggestion:
          '保持调用 utils.threatAt(state.me, state.bullets, state.map, { horizonTicks: 40, selfId: state.me.id }) 横向闪避来弹，结合 utils.wallDistance 控制与墙体的安全夹角，并用 utils.leadShot 预判敌方移动提前压制。',
      });
    } else if (deathCause.cause === 'mine') {
      insights.push({
        severity: 'warn',
        code: 'DIED_TO_MINE',
        message: '触发场上已武装地雷阵亡，在狭窄走廊或抢夺能量箱时未绕开可见地雷警戒圈。',
        suggestion:
          '遍历 state.mines（敌方地雷在 state.rules.mineVisibleRadius=95px 内可见），当 utils.distance(state.me, mine) < state.rules.mineTriggerRadius + 32 时立刻转向避让，并使用 utils.findPath 规划替代通道。',
      });
    } else if (deathCause.cause === 'sudden_death') {
      insights.push({
        severity: 'critical',
        code: 'DIED_IN_SUDDEN_DEATH',
        message: '在绝杀电网缩圈阶段未能及时回到安全区内，触发电网触电淘汰。',
        suggestion:
          '监测 state.suddenDeathRect.active 或 state.tick >= state.rules.suddenDeathStartTick - 120，提前计算安全区中心 { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } 并通过 utils.findPath(state.me, center, state.map) 沿最短迷宫路径高速撤回安全区。',
      });
    }
  }

  if (rawWallStuckSec > 3) {
    insights.push({
      severity: 'warn',
      code: 'WALL_STUCK',
      message: `全油门顶墙或卡角累计 ${metrics.wallStuckSec.toFixed(1)} 秒（超过 3s 阈值），大幅损失走位与射击窗口。`,
      suggestion:
        '使用 utils.findPath(state.me, target, state.map) 沿迷宫格子中心导航，切勿死冲直角墙角；同时用 utils.wallDistance(state.me, state.me.angle, state.map) 探测前方墙距，近墙时减速原地转向或倒车脱困。',
    });
  }

  if (shotsFired >= 5 && metrics.accuracy < 0.15) {
    insights.push({
      severity: 'warn',
      code: 'LOW_ACCURACY',
      message: `本局共开火 ${shotsFired} 发但命中率仅 ${(metrics.accuracy * 100).toFixed(1)}%（低于 15%），无效弹药占用弹匣与射击冷却。`,
      suggestion:
        '停止对移动目标直瞄盲射，改用 utils.leadShot(state.me, target, state.map, { bulletSpeed: state.rules.bulletSpeed, tps: state.rules.tps, maxBounces: 2, avoidSelfHit: true }) 计算目标速度提前量拦截角，仅在炮口偏差 < 0.08 rad 时开火。',
    });
  }

  if (shotsFired === 0) {
    insights.push({
      severity: 'warn',
      code: 'NEVER_FIRED',
      message: '整局未发射任何炮弹（开火数为 0），进攻模块或开火判定条件可能未触发。',
      suggestion:
        '当 utils.threatAt 返回 null（无紧急来弹威胁）时，调用 utils.leadShot 或 utils.findBounceShot 寻找可命中射角，并在 |utils.angleDiff(state.me.angle, aim)| < 0.12 且 state.me.fireCooldown === 0 && state.me.ammo > 0 时果断发射。',
    });
  }

  const overBudgetTriggered =
    metrics.overBudgetCount > 0 || (!hasExplicitOverBudgetCount && metrics.maxDecisionMs > tickBudgetMs);
  if (overBudgetTriggered) {
    insights.push({
      severity: metrics.overBudgetCount >= 3 ? 'critical' : 'warn',
      code: 'OVER_BUDGET',
      message: `单帧决策耗时超出 ${tickBudgetMs}ms 预算 ${metrics.overBudgetCount} 次（峰值 ${metrics.maxDecisionMs.toFixed(2)} ms），连续超时将触发过热停机惩罚。`,
      suggestion:
        '在多目标遍历或复杂折射搜索前检查 utils.budgetLeft() < 1.2 并立即早退返回当前最优动作；用 utils.mazeDistanceField(state.me, state.map) 复用单次 BFS 距离场缓存替代重复寻路调用。',
    });
  }

  if (metrics.errors > 0 || firstError) {
    const errCount = Math.max(1, metrics.errors);
    const errDetail = firstError ? `（首条异常：${firstError}）` : '';
    insights.push({
      severity: 'critical',
      code: 'RUNTIME_ERRORS',
      message: `脚本运行期间抛出 ${errCount} 次异常${errDetail}，异常帧会强制原地怠速，极易被击毁。`,
      suggestion:
        '对 state.enemies[0]、utils.nearest(...)、utils.leadShot(...)、utils.findPath(...) 等可能返回 null 或空数组的调用添加空值保护，并使用 utils.budgetLeft() 防止深层循环超时。',
    });
  }

  if (
    metrics.kills === 0 &&
    shotsFired <= 3 &&
    (metrics.survivalSec >= 15 || (metrics.deaths === 0 && metrics.survivalSec >= 6) || outcome === 'draw')
  ) {
    insights.push({
      severity: 'info',
      code: 'PASSIVE_SURVIVOR',
      message: `本局存活 ${metrics.survivalSec.toFixed(1)}s 但零击杀且仅开火 ${shotsFired} 发，策略过于保守，缺乏主动终结比赛的能力。`,
      suggestion:
        '使用 utils.mazeDistanceField(state.me, state.map) 与 utils.pathDistance 评估最近敌人与高价值道具箱（LASER/SCATTER），主动沿迷宫接近至 2 跳射程内后通过 utils.leadShot 发起压制。',
    });
  }

  if (benchmarkSummary && benchmarkSummary.winRate < 0.25) {
    insights.push({
      severity: benchmarkSummary.winRate === 0 && benchmarkSummary.rounds >= 4 ? 'critical' : 'warn',
      code: 'BENCH_LOW_WIN_RATE',
      message: `${benchmarkSummary.rounds} 局基准测试胜率仅 ${(benchmarkSummary.winRate * 100).toFixed(1)}%（综合评分 ${benchmarkSummary.score.toFixed(1)}/100），面对内置助教阵容稳定性不足。`,
      suggestion:
        '重构决策优先级：最高优先级用 utils.threatAt 躲弹并规避地雷，其次用 utils.mazeDistanceField 争夺护盾/激光箱与缩圈安全点，进攻端统一使用 utils.leadShot + utils.findBounceShot 提升击杀转换率。',
    });
  }

  insights.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
  return insights;
}

/**
 * Builds a structured post-bout battle diagnostic report from simulation results,
 * per-bot runtime telemetry, frozen rules, and optional multi-seed benchmark summary.
 *
 * @param {{
 *   result: object,
 *   botTelemetry?: Record<string, object>,
 *   rules?: object,
 *   focusBotId?: string,
 *   benchmark?: object | null
 * }} params
 * @returns {{
 *   focusBotId: string,
 *   focusBotName: string,
 *   outcome: 'win' | 'loss' | 'draw',
 *   headline: string,
 *   metrics: {
 *     placement: number,
 *     kills: number,
 *     deaths: number,
 *     selfKills: number,
 *     accuracy: number,
 *     survivalSec: number,
 *     wallStuckSec: number,
 *     distanceTraveled: number,
 *     shotsExpired: number,
 *     avgDecisionMs: number,
 *     maxDecisionMs: number,
 *     overBudgetCount: number,
 *     errors: number
 *   },
 *   deathCause: object | null,
 *   perBot: Array<{ id: string, name: string, placement: number, kills: number, deaths: number, accuracy: number }>,
 *   insights: Array<{ severity: 'critical' | 'warn' | 'info', code: string, message: string, suggestion: string }>,
 *   benchmark: object | null
 * }}
 */
export function buildBattleReport({
  result,
  botTelemetry = {},
  rules = {},
  focusBotId,
  benchmark = null,
} = {}) {
  const safeResult = result && typeof result === 'object' ? result : {};
  const statsByBot =
    safeResult.statsByBot && typeof safeResult.statsByBot === 'object' ? safeResult.statsByBot : {};
  const statsEntries = Object.entries(statsByBot).map(([key, val]) => ({
    botId: val?.botId || key,
    ...(val || {}),
  }));

  const resolvedFocusId =
    focusBotId && statsByBot[focusBotId]
      ? focusBotId
      : statsByBot['draft-player']
        ? 'draft-player'
        : statsEntries[0]?.botId || String(focusBotId || 'draft-player');

  const focusStats =
    statsByBot[resolvedFocusId] || statsEntries.find((s) => s.botId === resolvedFocusId) || {};
  const focusName = focusStats.name || resolvedFocusId;

  const tps = Number(rules?.tps) > 0 ? Number(rules.tps) : 60;
  const tickBudgetMs = Number(rules?.tickBudgetMs) > 0 ? Number(rules.tickBudgetMs) : 5;
  const fallbackPlacements = computeFallbackPlacements(statsEntries, safeResult.winnerId);

  const perBot = statsEntries
    .map((entry) => {
      const fired = Number(entry.shotsFired ?? 0);
      const hit = Number(entry.shotsHit ?? entry.hitsLanded ?? 0);
      const placement = Number.isFinite(Number(entry.placement))
        ? Number(entry.placement)
        : fallbackPlacements.get(entry.botId) || 1;
      return {
        id: entry.botId,
        name: entry.name || entry.botId,
        placement,
        kills: Number(entry.kills ?? 0),
        deaths: Number(entry.deaths ?? 0),
        accuracy: fired > 0 ? roundTo(hit / fired, 4) : 0,
      };
    })
    .sort((a, b) => a.placement - b.placement || b.kills - a.kills || a.deaths - b.deaths);

  let outcome = 'draw';
  if (safeResult.winnerId) {
    outcome = safeResult.winnerId === resolvedFocusId ? 'win' : 'loss';
  } else {
    const anyOtherAlive = statsEntries.some(
      (entry) => entry.botId !== resolvedFocusId && entry.alive === true
    );
    if (focusStats.alive === false && anyOtherAlive) {
      outcome = 'loss';
    }
  }

  const telemetryEntry = resolveTelemetryEntry(botTelemetry, resolvedFocusId);
  const decisions = Number(telemetryEntry.decisions ?? 0);
  const totalDecisionMs = Number(telemetryEntry.totalDecisionMs ?? 0);
  const avgDecisionMsRaw =
    decisions > 0
      ? totalDecisionMs / decisions
      : Number(telemetryEntry.avgDecisionMs ?? 0);
  const maxDecisionMsRaw = Number(telemetryEntry.maxDecisionMs ?? 0);
  const hasExplicitOverBudgetCount =
    telemetryEntry.overBudgetCount !== undefined && telemetryEntry.overBudgetCount !== null;
  const overBudgetCount = Number(telemetryEntry.overBudgetCount ?? 0);
  const errors = Number(telemetryEntry.errors ?? 0);
  const firstError =
    typeof telemetryEntry.firstError === 'string' && telemetryEntry.firstError.trim()
      ? telemetryEntry.firstError.trim()
      : null;

  const shotsFired = Number(focusStats.shotsFired ?? 0);
  const shotsHit = Number(focusStats.shotsHit ?? focusStats.hitsLanded ?? 0);
  const accuracyRaw = shotsFired > 0 ? shotsHit / shotsFired : 0;
  const survivalTicks = Number(focusStats.survivalTicks ?? 0);
  const wallStuckTicks = Number(focusStats.wallStuckTicks ?? 0);
  const rawWallStuckSec =
    wallStuckTicks > 0
      ? wallStuckTicks / tps
      : Number(focusStats.wallStuckSec ?? 0);
  const placement = Number.isFinite(Number(focusStats.placement))
    ? Number(focusStats.placement)
    : fallbackPlacements.get(resolvedFocusId) || (outcome === 'win' ? 1 : 1);

  const metrics = {
    placement,
    kills: Number(focusStats.kills ?? 0),
    deaths: Number(focusStats.deaths ?? 0),
    selfKills: Number(focusStats.selfKills ?? 0),
    accuracy: roundTo(accuracyRaw, 4),
    survivalSec: roundTo(survivalTicks / tps, 2),
    wallStuckSec: roundTo(rawWallStuckSec, 2),
    distanceTraveled: roundTo(Number(focusStats.distanceTraveled ?? 0), 1),
    shotsExpired: Number(focusStats.shotsExpired ?? 0),
    avgDecisionMs: roundTo(avgDecisionMsRaw, 3),
    maxDecisionMs: roundTo(maxDecisionMsRaw, 3),
    overBudgetCount,
    errors,
  };

  const deathCause = resolveDeathCause(focusStats, safeResult, resolvedFocusId);
  const benchmarkSummary = normalizeBenchmark(benchmark);
  const headline = buildHeadline({
    focusName,
    outcome,
    placement: metrics.placement,
    kills: metrics.kills,
    accuracy: metrics.accuracy,
    survivalSec: metrics.survivalSec,
    deathCause,
  });

  const insights = collectInsights({
    outcome,
    metrics,
    shotsFired,
    deathCause,
    firstError,
    rawWallStuckSec,
    hasExplicitOverBudgetCount,
    tickBudgetMs,
    benchmarkSummary,
  });

  return {
    focusBotId: resolvedFocusId,
    focusBotName: focusName,
    outcome,
    headline,
    metrics,
    deathCause,
    perBot,
    insights,
    benchmark: benchmarkSummary,
  };
}

function formatDeathCauseLine(deathCause) {
  if (!deathCause) {
    return '- 阵亡原因：本局幸存至结束（未阵亡）';
  }
  const causeLabels = {
    bullet: '炮弹命中',
    mine: '触发地雷',
    sudden_death: '绝杀电网',
  };
  const causeText = causeLabels[deathCause.cause] || String(deathCause.cause || '未知');
  const killerText = deathCause.selfKill
    ? '自己（自杀）'
    : deathCause.killerName || deathCause.killerId || '环境/未知';
  const details = [
    `方式=${causeText}`,
    `来源=${killerText}`,
    `武器=${deathCause.weapon || 'NORMAL'}`,
    `反弹次数=${Number(deathCause.bounces ?? 0)}`,
    `帧号=${Number(deathCause.tick ?? 0)}`,
  ];
  return `- 阵亡原因：${details.join(' · ')}`;
}

/**
 * Formats a battle report (plus optional benchmark and bot source code) into a
 * self-contained Chinese Markdown prompt ready to paste into an AI coding assistant.
 *
 * @param {ReturnType<typeof buildBattleReport>} report
 * @param {{ code?: string, promptVersion?: number }} [options={}]
 * @returns {string}
 */
export function formatReportForAi(report, { code = '', promptVersion = 2 } = {}) {
  const safeReport = report && typeof report === 'object' ? report : buildBattleReport({});
  const metrics = safeReport.metrics || {};
  const insights = Array.isArray(safeReport.insights) ? safeReport.insights : [];
  const perBot = Array.isArray(safeReport.perBot) ? safeReport.perBot : [];
  const bench = normalizeBenchmark(safeReport.benchmark);
  const outcomeLabel =
    safeReport.outcome === 'win' ? '胜出 (win)' : safeReport.outcome === 'loss' ? '落败 (loss)' : '平局 (draw)';

  const lines = [
    `# 坦克对战复盘与迭代任务（Bot API v${promptVersion}）`,
    '',
    '请根据以下真实对战遥测数据、诊断洞察与阵亡原因，帮我重构并优化下方坦克脚本：',
    '- **严格保留函数签名**：`function onTick(state, memory, utils)`，只输出纯 JavaScript 代码（不要使用 `require`/`import`/`fetch`/`window`）。',
    '- **修复优先级**：必须先解决下方标注为 `[CRITICAL]` 的严重问题，再处理 `[WARN]` 与 `[INFO]` 优化项。',
    '- **善用 v2 原语**：合理使用 `state.rules`、`utils.threatAt`、`utils.leadShot`、`utils.simulateBullet`、`utils.findPath`、`utils.mazeDistanceField`、`utils.wallDistance` 与 `utils.budgetLeft`。',
    '',
    '## 本局战况摘要',
    `- 焦点坦克：${safeReport.focusBotName || safeReport.focusBotId} (\`${safeReport.focusBotId}\`)`,
    `- 比赛结果：${outcomeLabel}`,
    `- 战报标题：${safeReport.headline || ''}`,
    formatDeathCauseLine(safeReport.deathCause),
    '',
    '## 核心遥测指标',
    '| 指标 | 数值 |',
    '|---|---|',
    `| 最终名次 | 第 ${metrics.placement ?? '-'} 名 |`,
    `| 击杀 / 阵亡 / 自杀 | ${metrics.kills ?? 0} / ${metrics.deaths ?? 0} / ${metrics.selfKills ?? 0} |`,
    `| 射击命中率 | ${((Number(metrics.accuracy ?? 0)) * 100).toFixed(1)}% |`,
    `| 存活时长 | ${Number(metrics.survivalSec ?? 0).toFixed(2)} s |`,
    `| 撞墙卡顿时长 | ${Number(metrics.wallStuckSec ?? 0).toFixed(2)} s |`,
    `| 移动总距离 | ${Number(metrics.distanceTraveled ?? 0).toFixed(1)} px |`,
    `| 空耗消散子弹 | ${metrics.shotsExpired ?? 0} 发 |`,
    `| 决策耗时 (均值 / 峰值) | ${Number(metrics.avgDecisionMs ?? 0).toFixed(3)} ms / ${Number(metrics.maxDecisionMs ?? 0).toFixed(3)} ms |`,
    `| 超预算次数 / 运行异常 | ${metrics.overBudgetCount ?? 0} / ${metrics.errors ?? 0} |`,
  ];

  if (perBot.length > 0) {
    lines.push('', '## 全场选手表现');
    lines.push('| 名次 | 坦克 | 击杀 | 阵亡 | 命中率 |');
    lines.push('|---|---|---|---|---|');
    for (const bot of perBot) {
      lines.push(
        `| #${bot.placement} | ${bot.name} | ${bot.kills} | ${bot.deaths} | ${(Number(bot.accuracy ?? 0) * 100).toFixed(1)}% |`
      );
    }
  }

  lines.push('', '## 诊断洞察与修复建议');
  if (insights.length === 0) {
    lines.push('- 暂无明显异常指标；可重点优化多跳预判精度、道具箱争夺优先级与残局走位。');
  } else {
    for (const item of insights) {
      const sevTag = String(item.severity || 'info').toUpperCase();
      lines.push(`- **[${sevTag}] \`${item.code}\`**：${item.message}`);
      lines.push(`  - 建议：${item.suggestion}`);
    }
  }

  if (bench) {
    lines.push(
      '',
      '## 多局基准测试摘要',
      `- 局数 / 胜场 / 平局：${bench.rounds} 局 / ${bench.wins} 胜 / ${bench.draws} 平`,
      `- 综合评分 / 胜率 / 均名次：${bench.score.toFixed(1)} / 100 · ${(bench.winRate * 100).toFixed(1)}% · 平均第 ${bench.avgPlacement.toFixed(2)} 名`,
      `- 累计击杀 / 阵亡 / 自杀：${bench.kills} / ${bench.deaths} / ${bench.selfKills}`,
      `- 命中率 / 均存活 / 决策耗时 / 异常：${(bench.accuracy * 100).toFixed(1)}% · ${bench.avgSurvivalSec.toFixed(2)} s · ${bench.avgDecisionMs.toFixed(3)} ms (峰值 ${bench.maxDecisionMs.toFixed(3)} ms) · ${bench.errors} 次报错`
    );
  }

  const trimmedCode = typeof code === 'string' ? code.trimEnd() : '';
  const codeBody = trimmedCode || '// (未提供当前代码)';
  const fence = codeBody.includes('```') ? '````' : '```';
  lines.push('', '## 当前坦克代码', `${fence}js`, codeBody, fence);

  return lines.join('\n');
}
