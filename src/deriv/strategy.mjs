// Entry, exit, and daily-cap decisions from Crash 600 V2.00 Web.mq5.
// Defaults are the EA inputs. The scalp bot uses M5 / H1 / H4.
// Pass `entry` and `trends` to run the same rules on other candles
// (the long trader uses H1 for entry and H4 plus D1 for trend).

import { ema, spikeAwareAtr, stochasticK, wilderAtr } from './indicators.mjs';

export const DEFAULTS = Object.freeze({
  emaFast: 10,
  emaMid: 14,
  emaSlow: 50,
  buyLevel: 10,
  sellLevel: 90,
  buyExit: 90,
  sellExit: 10,
  stochEntry: 'cross-back',
  requireCloseVsSlow: true,
  requireEntryCross: false,
  crossLookback: 10,
  requireEntryAlignment: true,
  strongTrend: true,
  strongTrendBars: 3,
  strongTrendAtrPeriod: 14,
  strongTrendAtrMult: 0.5,
  slAtrPeriod: 14,
  slAtrMult: 1.5,
  slUseSwing: true,
  slSwingBars: 10,
  slSwingBufferAtr: 0.1,
  spikesToClose: 5,
  spikeTickMult: 10,
  spikeTickLookback: 100,
  maxHoldMinutes: 45,
  dailyLossLimit: 15,
  dailyProfitTarget: 80,
  dailyGrossLossLimit: 15,
  maxTradesPerDay: 10,
  tzOffsetMinutes: 120,
});

// Same rules as DEFAULTS, with the 45-minute hold removed.
export const LONG_DEFAULTS = Object.freeze({
  ...DEFAULTS,
  maxHoldMinutes: 0,
});

export function dayId(now, offsetMinutes = DEFAULTS.tzOffsetMinutes) {
  const date = now instanceof Date ? now : new Date(now);
  const local = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return local.getUTCFullYear() * 10000 + (local.getUTCMonth() + 1) * 100 + local.getUTCDate();
}

export function dayKey(id) {
  const text = String(id);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

export function rollDaily(daily, now, cfg = DEFAULTS) {
  const id = dayId(now, cfg.tzOffsetMinutes);
  if (!daily || daily.dayId !== id) {
    return { dayId: id, stopped: false, entries: [], closed: [] };
  }
  return daily;
}

export function symbolKind(code, name = '') {
  const text = `${code || ''} ${name || ''}`.toLowerCase();
  const crash = text.includes('crash');
  const boom = text.includes('boom');
  if (crash === boom) return null;
  return crash ? 'crash' : 'boom';
}

// Buy only on Boom, sell only on Crash. Anything else is refused.
export function contractTypeFor(kind, side) {
  if (kind === 'crash' && side === 'sell') return 'MULTDOWN';
  if (kind === 'boom' && side === 'buy') return 'MULTUP';
  return null;
}

function lastIndex(series) {
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i] != null) return i;
  }
  return -1;
}

export function trendOn(candles, cfg = DEFAULTS) {
  if (!candles || candles.length < cfg.emaSlow) return 0;
  const closes = candles.map((bar) => bar.close);
  const fast = ema(closes, cfg.emaFast);
  const mid = ema(closes, cfg.emaMid);
  const slow = ema(closes, cfg.emaSlow);
  const i = lastIndex(slow);
  if (i < 0 || fast[i] == null || mid[i] == null) return 0;
  const close = closes[i];
  if (!(close > 0)) return 0;
  if (fast[i] > mid[i] && mid[i] > slow[i] && (!cfg.requireCloseVsSlow || close > slow[i])) return 1;
  if (fast[i] < mid[i] && mid[i] < slow[i] && (!cfg.requireCloseVsSlow || close < slow[i])) return -1;
  return 0;
}

export function strongTrend(candles, dir, cfg = DEFAULTS) {
  if (!cfg.strongTrend) return true;
  if (dir === 0 || !candles) return false;
  const bars = Math.max(cfg.strongTrendBars, 1);
  const closes = candles.map((bar) => bar.close);
  const fast = ema(closes, cfg.emaFast);
  const mid = ema(closes, cfg.emaMid);
  const slow = ema(closes, cfg.emaSlow);
  const atr = wilderAtr(candles, cfg.strongTrendAtrPeriod);
  const i = closes.length - 1;
  const old = i - bars;
  if (old < 0 || fast[i] == null || mid[i] == null || slow[i] == null || slow[old] == null) return false;
  if (!(atr[i] > 0)) return false;
  const close = closes[i];
  if (!(close > 0)) return false;
  if (dir > 0) {
    if (!(fast[i] > mid[i] && mid[i] > slow[i])) return false;
    if (!(close > slow[i])) return false;
    if (!(slow[i] > slow[old])) return false;
    if ((fast[i] - slow[i]) < cfg.strongTrendAtrMult * atr[i]) return false;
    return true;
  }
  if (!(fast[i] < mid[i] && mid[i] < slow[i])) return false;
  if (!(close < slow[i])) return false;
  if (!(slow[i] < slow[old])) return false;
  if ((slow[i] - fast[i]) < cfg.strongTrendAtrMult * atr[i]) return false;
  return true;
}

export function stochEntry(candles, dir, cfg = DEFAULTS) {
  const k = stochasticK(candles, 1);
  const i = k.length - 1;
  if (i < 1 || k[i] == null || k[i - 1] == null) return false;
  if (cfg.stochEntry === 'cross-back') {
    if (dir > 0) return k[i - 1] <= cfg.buyLevel && k[i] > cfg.buyLevel;
    if (dir < 0) return k[i - 1] >= cfg.sellLevel && k[i] < cfg.sellLevel;
    return false;
  }
  if (dir > 0) return k[i] >= 0 && k[i] <= cfg.buyLevel;
  if (dir < 0) return k[i] >= cfg.sellLevel && k[i] <= 100;
  return false;
}

export function entryAlignment(candles, dir, cfg = DEFAULTS) {
  if (!cfg.requireEntryAlignment) return true;
  const closes = candles.map((bar) => bar.close);
  const fast = ema(closes, cfg.emaFast);
  const mid = ema(closes, cfg.emaMid);
  const i = closes.length - 1;
  if (fast[i] == null || mid[i] == null) return false;
  if (dir > 0) return fast[i] > mid[i];
  if (dir < 0) return fast[i] < mid[i];
  return false;
}

export function entryCross(candles, dir, cfg = DEFAULTS) {
  const closes = candles.map((bar) => bar.close);
  const fast = ema(closes, cfg.emaFast);
  const mid = ema(closes, cfg.emaMid);
  const look = Math.max(cfg.crossLookback, 1);
  const last = closes.length - 1;
  for (let sh = 0; sh < look; sh += 1) {
    const i = last - sh;
    const prev = i - 1;
    if (prev < 0 || fast[i] == null || mid[i] == null || fast[prev] == null || mid[prev] == null) return false;
    if (dir > 0 && fast[prev] <= mid[prev] && fast[i] > mid[i]) return true;
    if (dir < 0 && fast[prev] >= mid[prev] && fast[i] < mid[i]) return true;
  }
  return false;
}

export function entryDecision({
  kind,
  h1,
  h4,
  m5,
  entry,
  trends,
  hasPosition,
  tradingEnabled,
  dayStopped,
  tradesToday,
  cfg = DEFAULTS,
}) {
  if (!tradingEnabled) return { enter: false, reason: 'switch off' };
  if (dayStopped) return { enter: false, reason: 'day stopped' };
  if (cfg.maxTradesPerDay > 0 && tradesToday >= cfg.maxTradesPerDay) return { enter: false, reason: 'trade cap' };
  if (hasPosition) return { enter: false, reason: 'position open' };
  if (kind !== 'crash' && kind !== 'boom') return { enter: false, reason: 'symbol' };
  const entryBars = entry || m5;
  const trendSets = Array.isArray(trends) ? trends : [h1, h4];
  if (!trendSets.length) return { enter: false, reason: 'trend' };
  const dirs = trendSets.map((candles) => trendOn(candles, cfg));
  if (dirs.some((dir) => dir === 0) || dirs.some((dir) => dir !== dirs[0])) return { enter: false, reason: 'trend' };
  const t1 = dirs[0];
  if (trendSets.some((candles) => !strongTrend(candles, t1, cfg))) return { enter: false, reason: 'strong trend' };
  const side = kind === 'crash' ? 'sell' : 'buy';
  const dir = side === 'sell' ? -1 : 1;
  if (kind === 'crash' && t1 >= 0) return { enter: false, reason: 'crash sell only' };
  if (kind === 'boom' && t1 <= 0) return { enter: false, reason: 'boom buy only' };
  if (!stochEntry(entryBars, dir, cfg)) return { enter: false, reason: 'stoch' };
  if (!entryAlignment(entryBars, dir, cfg)) return { enter: false, reason: 'alignment' };
  if (cfg.requireEntryCross && !entryCross(entryBars, dir, cfg)) return { enter: false, reason: 'entry cross' };
  const contractType = contractTypeFor(kind, side);
  if (!contractType) return { enter: false, reason: 'direction blocked' };
  return { enter: true, side, dir, contractType };
}

export function computeStop(candles, side, price, cfg = DEFAULTS) {
  if (!(price > 0)) return null;
  if (!(cfg.slAtrMult > 0) && !cfg.slUseSwing) return null;
  const atr = spikeAwareAtr(candles, Math.max(cfg.slAtrPeriod, 1), side);
  if (!(atr > 0)) return null;
  const capDist = Math.max(cfg.slAtrMult, 0) * atr;
  let sl = 0;
  if (side === 'buy') {
    sl = capDist > 0 ? price - capDist : 0;
    if (cfg.slUseSwing && cfg.slSwingBars > 0) {
      if (candles.length < cfg.slSwingBars) return null;
      let swing = Infinity;
      for (let i = candles.length - cfg.slSwingBars; i < candles.length; i += 1) {
        swing = Math.min(swing, candles[i].low);
      }
      swing -= cfg.slSwingBufferAtr * atr;
      sl = capDist > 0 ? Math.max(swing, price - capDist) : swing;
    }
    if (!(sl < price)) {
      if (!(capDist > 0)) return null;
      sl = price - capDist;
    }
  } else {
    sl = capDist > 0 ? price + capDist : 0;
    if (cfg.slUseSwing && cfg.slSwingBars > 0) {
      if (candles.length < cfg.slSwingBars) return null;
      let swing = -Infinity;
      for (let i = candles.length - cfg.slSwingBars; i < candles.length; i += 1) {
        swing = Math.max(swing, candles[i].high);
      }
      swing += cfg.slSwingBufferAtr * atr;
      sl = capDist > 0 ? Math.min(swing, price + capDist) : swing;
    }
    if (!(sl > price)) {
      if (!(capDist > 0)) return null;
      sl = price + capDist;
    }
  }
  if (!(sl > 0)) return null;
  return { sl, atr, distance: Math.abs(price - sl) };
}

export function assessDay(daily, floatingProfit, cfg = DEFAULTS) {
  const closed = daily?.closed || [];
  const realized = closed.reduce((sum, row) => sum + Number(row.net || 0), 0);
  const floating = Number(floatingProfit) || 0;
  const pnl = realized + floating;
  const grossClosed = closed.reduce((sum, row) => sum + (Number(row.net) < 0 ? -Number(row.net) : 0), 0);
  const floatLoss = floating < 0 ? -floating : 0;
  const grossLoss = grossClosed + floatLoss;
  let reason = null;
  if (cfg.dailyGrossLossLimit > 0 && grossLoss >= cfg.dailyGrossLossLimit) reason = 'daily loss cap';
  else if (cfg.dailyProfitTarget > 0 && pnl >= cfg.dailyProfitTarget) reason = 'daily profit cap';
  else if (cfg.dailyLossLimit > 0 && pnl <= -cfg.dailyLossLimit) reason = 'daily loss cap (net)';
  return {
    pnl: roundMoney(pnl),
    realized: roundMoney(realized),
    grossLoss: roundMoney(grossLoss),
    reason,
    stopped: Boolean(daily?.stopped) || Boolean(reason),
  };
}

// Default: close when %K reaches the exit level. That is the scalper and the
// long trader. `confirmed-turn` waits until %K has been through that level
// and then turns back. A sell that is still falling (%K flat or lower) stays
// open. The spike rules do not use this mode.
export function stochExit({ side, openedAtMs, barOpenMs, k, kPrev, cfg = DEFAULTS }) {
  if (k == null || !Number.isFinite(k)) return false;
  if (openedAtMs >= barOpenMs) return false;
  if (cfg.stochExitMode === 'confirmed-turn') {
    if (kPrev == null || !Number.isFinite(kPrev)) return false;
    if (side === 'sell') return kPrev <= cfg.sellExit && k > kPrev;
    if (side === 'buy') return kPrev >= cfg.buyExit && k < kPrev;
    return false;
  }
  if (side === 'buy' && k >= cfg.buyExit) return true;
  if (side === 'sell' && k <= cfg.sellExit) return true;
  return false;
}

export function maxHoldExit(openedAtMs, nowMs, cfg = DEFAULTS) {
  if (!(cfg.maxHoldMinutes > 0)) return false;
  return nowMs - openedAtMs >= cfg.maxHoldMinutes * 60 * 1000;
}

export function emptySpike(lookback = DEFAULTS.spikeTickLookback) {
  const n = Math.max(lookback, 5);
  return {
    moves: new Array(n).fill(0),
    pos: 0,
    count: 0,
    lastPrice: 0,
    lastMove: null,
    spikeCount: 0,
    contractId: null,
  };
}

export function median(values) {
  const n = values.length;
  if (n <= 0) return 0;
  const tmp = values.slice().sort((a, b) => a - b);
  if (n % 2) return tmp[Math.floor(n / 2)];
  return 0.5 * (tmp[n / 2 - 1] + tmp[n / 2]);
}

function filledMoves(spike) {
  if (spike.count < spike.moves.length) return spike.moves.slice(0, spike.count);
  return spike.moves.slice();
}

// One tick of the EA spike counter. The move is stored before the median,
// and spikes are ignored until the lookback window is full.
export function applySpikeTick({ spike, price, side, profit, k1, k2, contractId, cfg = DEFAULTS }) {
  const lookback = Math.max(cfg.spikeTickLookback, 5);
  const base = spike && spike.moves && spike.moves.length === lookback ? spike : emptySpike(lookback);
  const next = {
    moves: base.moves.slice(),
    pos: base.pos,
    count: base.count,
    lastPrice: price,
    lastMove: null,
    spikeCount: base.contractId != null && contractId != null && base.contractId !== contractId ? 0 : base.spikeCount,
    contractId: contractId ?? base.contractId,
  };
  if (!(price > 0)) return { spike: next, close: false, reason: '' };
  if (!(base.lastPrice > 0)) return { spike: next, close: false, reason: '' };
  const move = price - base.lastPrice;
  next.moves[next.pos] = Math.abs(move);
  next.pos = (next.pos + 1) % lookback;
  if (next.count < lookback) next.count += 1;
  next.lastMove = move;
  if (next.count < lookback || !(cfg.spikesToClose > 0) || !(cfg.spikeTickMult > 0)) {
    return { spike: next, close: false, reason: '' };
  }
  const med = median(filledMoves(next));
  const isSpike = med > 0 && (
    (side === 'buy' && move > cfg.spikeTickMult * med)
    || (side === 'sell' && move < -cfg.spikeTickMult * med)
  );
  if (!isSpike) return { spike: next, close: false, reason: '' };
  next.spikeCount += 1;
  const haveK = k1 != null && k2 != null && Number.isFinite(k1) && Number.isFinite(k2);
  const atExit = haveK && (
    (side === 'buy' && k1 >= cfg.buyExit) || (side === 'sell' && k1 <= cfg.sellExit)
  );
  const turned = haveK && (
    (side === 'buy' && k1 < k2) || (side === 'sell' && k1 > k2)
  );
  const fading = atExit || turned;
  if (profit > 0 && atExit) {
    return { spike: { ...next, spikeCount: 0, contractId: null }, close: true, reason: 'in-profit spike at stoch exit' };
  }
  if (next.spikeCount >= 2 && fading) {
    return { spike: { ...next, spikeCount: 0, contractId: null }, close: true, reason: 'spike with fading stoch' };
  }
  if (next.spikeCount >= cfg.spikesToClose) {
    return { spike: { ...next, spikeCount: 0, contractId: null }, close: true, reason: 'hard spike cap' };
  }
  return { spike: next, close: false, reason: '' };
}

export function lastStoch(candles) {
  const k = stochasticK(candles, 1);
  const i = k.length - 1;
  return {
    k1: i >= 0 ? k[i] : null,
    k2: i >= 1 ? k[i - 1] : null,
  };
}

export function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

// Multiplier P/L is stake * multiplier * (spot change / entry spot),
// in the trade's direction. Deriv's stop_loss is that loss in currency.
export function stopLossCurrency({ side, entry, slPrice, stake, multiplier }) {
  if (!(entry > 0) || !(stake > 0) || !(multiplier > 0)) return null;
  const fraction = side === 'sell' ? (slPrice - entry) / entry : (entry - slPrice) / entry;
  if (!(fraction > 0)) return null;
  const amount = roundMoney(stake * multiplier * fraction);
  return amount > 0 ? amount : null;
}

export function clampStopLoss(amount, limits) {
  if (!(amount > 0)) return { ok: false, reason: 'no stop' };
  const min = limits && limits.min != null && limits.min !== '' ? Number(limits.min) : null;
  const max = limits && limits.max != null && limits.max !== '' ? Number(limits.max) : null;
  if (min != null && Number.isFinite(min) && amount < min) {
    return { ok: false, reason: 'stop inside the broker minimum' };
  }
  if (max != null && Number.isFinite(max) && max > 0 && amount > max) {
    return { ok: true, amount: roundMoney(max), clamped: true };
  }
  return { ok: true, amount, clamped: false };
}
