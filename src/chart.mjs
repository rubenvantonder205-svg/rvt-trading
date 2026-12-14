// Live chart data for the website.
// Candles come from Deriv's PUBLIC websocket (no token). Trade markers come
// from the trades table and open positions from the bot's last heartbeat.
// Nothing here places or changes a trade.

import { ema, stochasticK } from './deriv/indicators.mjs';
import { pipsCaught } from './pips.mjs';
import { DEFAULTS as STRATEGY } from './deriv/strategy.mjs';

export const PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';

export const TIMEFRAMES = Object.freeze({ M1: 60, M5: 300, M15: 900, H1: 3600 });
export const DEFAULT_TF = 'M5';
export const CANDLE_COUNT = 300;
// The bot's own EMA periods, so the chart can never drift from the strategy.
export const EMA_PERIODS = Object.freeze([STRATEGY.emaFast, STRATEGY.emaMid, STRATEGY.emaSlow]);
const CACHE_MS = 3000;
const MAX_TRADES = 150;

// "Crash 600 Index" -> CRASH600. Returns null for anything that is not a
// Deriv Boom/Crash index (for example the Space Markets SMASH indices).
export function chartSymbol(botSymbol) {
  const text = String(botSymbol || '').trim();
  if (!text) return null;
  const direct = text.match(/^(CRASH|BOOM)(\d{2,4})(N?)$/i);
  if (direct) return `${direct[1]}${direct[2]}${direct[3]}`.toUpperCase();
  const named = text.match(/\b(crash|boom)\s*(\d{2,4})\b/i);
  if (!named) return null;
  return `${named[1]}${named[2]}`.toUpperCase();
}

// Deriv lists some indices with an N suffix (CRASH300N, CRASH150N).
export function symbolCandidates(code) {
  return /N$/.test(code) ? [code] : [code, `${code}N`];
}

export function timeframeSeconds(tf) {
  return TIMEFRAMES[String(tf || '').toUpperCase()] || null;
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function normaliseCandles(rows) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const time = finite(row?.epoch);
    const open = finite(row?.open);
    const high = finite(row?.high);
    const low = finite(row?.low);
    const close = finite(row?.close);
    if (time == null || open == null || high == null || low == null || close == null) continue;
    out.push({ time, open, high, low, close });
  }
  out.sort((a, b) => a.time - b.time);
  const unique = [];
  for (const candle of out) {
    if (unique.length && unique[unique.length - 1].time === candle.time) unique[unique.length - 1] = candle;
    else unique.push(candle);
  }
  return unique;
}

// One short-lived connection to the public socket. No token is sent.
export function fetchPublicCandles(symbol, granularity, options = {}) {
  const WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
  const count = options.count || CANDLE_COUNT;
  const timeoutMs = options.timeoutMs || 12_000;
  return new Promise((resolve, reject) => {
    let done = false;
    let ws;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* already closed */ }
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Deriv did not answer in time.')), timeoutMs);
    try {
      ws = new WebSocketImpl(options.url || PUBLIC_WS);
    } catch {
      finish(new Error('Could not reach Deriv.'));
      return;
    }
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        ticks_history: symbol,
        adjust_start_time: 1,
        count,
        end: 'latest',
        granularity,
        style: 'candles',
      }));
    });
    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.error) {
        const error = new Error(msg.error.message || 'Deriv refused the request.');
        error.code = msg.error.code;
        finish(error);
        return;
      }
      if (msg.msg_type === 'candles') finish(null, normaliseCandles(msg.candles));
    });
    ws.addEventListener('error', () => finish(new Error('Could not reach Deriv.')));
    ws.addEventListener('close', () => finish(new Error('Deriv closed the connection.')));
  });
}

// Short cache plus one shared request when several viewers ask at once.
export function createCandleSource(options = {}) {
  const fetchImpl = options.fetchImpl || fetchPublicCandles;
  const now = options.now || (() => Date.now());
  const ttl = options.ttlMs ?? CACHE_MS;
  const cache = new Map();
  const inflight = new Map();
  const resolved = new Map();

  async function load(code, granularity) {
    let lastError = null;
    const known = resolved.get(code);
    for (const candidate of known ? [known] : symbolCandidates(code)) {
      try {
        const candles = await fetchImpl(candidate, granularity);
        resolved.set(code, candidate);
        return { symbol: candidate, candles };
      } catch (error) {
        lastError = error;
        if (error?.code !== 'InvalidSymbol' && error?.code !== 'MarketIsClosed') break;
      }
    }
    throw lastError || new Error('No candles.');
  }

  return {
    async get(code, granularity, opts = {}) {
      const key = `${code}:${granularity}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < (opts.fresh ? 1000 : ttl)) return hit.value;
      if (inflight.has(key)) return inflight.get(key);
      const promise = load(code, granularity)
        .then((value) => {
          cache.set(key, { at: now(), value });
          return value;
        })
        .catch((error) => {
          // Keep showing the last good candles for up to a minute.
          if (hit && now() - hit.at < 60_000) return { ...hit.value, stale: true };
          throw error;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, promise);
      return promise;
    },
  };
}

function toSeries(times, values) {
  const out = [];
  for (let i = 0; i < times.length; i += 1) {
    if (values[i] != null && Number.isFinite(values[i])) out.push({ time: times[i], value: values[i] });
  }
  return out;
}

export function buildIndicators(candles) {
  const times = candles.map((c) => c.time);
  const closes = candles.map((c) => c.close);
  const emas = {};
  for (const period of EMA_PERIODS) emas[period] = toSeries(times, ema(closes, period));
  return { ema: emas, stoch: toSeries(times, stochasticK(candles, 1)) };
}

function epoch(value) {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (value > 1e12 ? value : value * 1000) : Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function bucket(sec, granularity) {
  return Math.floor(sec / granularity) * granularity;
}

// Closed trades for the chart, limited to the candles on screen.
export function buildTrades(rows, candles, granularity) {
  if (!candles.length) return [];
  const first = candles[0].time;
  const last = candles[candles.length - 1].time + granularity;
  const out = [];
  for (const row of (Array.isArray(rows) ? rows : []).slice(-MAX_TRADES)) {
    const openAt = epoch(row.open_time);
    const closeAt = epoch(row.close_time);
    if (closeAt == null) continue;
    if (closeAt < first || (openAt ?? closeAt) > last) continue;
    out.push({
      id: String(row.deal_ticket),
      side: row.side === 'buy' ? 'buy' : 'sell',
      openTime: openAt == null ? null : bucket(openAt, granularity),
      closeTime: bucket(closeAt, granularity),
      openPrice: finite(row.open_price),
      closePrice: finite(row.close_price),
      net: finite(row.net) ?? 0,
      reason: row.exit_reason || '',
      manual: String(row.comment || '').toLowerCase().startsWith('manual'),
    });
  }
  return out;
}

export function buildPositions(heartbeat, nowMs, offlineMs, granularity) {
  if (!heartbeat || nowMs - heartbeat.received_at > offlineMs) return [];
  const list = Array.isArray(heartbeat.body?.positions) ? heartbeat.body.positions : [];
  return list.map((p) => {
    const openedAt = epoch(p.time);
    return {
      ticket: p.ticket == null ? '' : String(p.ticket),
      side: p.side === 'buy' ? 'buy' : 'sell',
      entry: finite(p.price_open),
      current: finite(p.price_current),
      sl: finite(p.sl) > 0 ? finite(p.sl) : null,
      tp: finite(p.tp) > 0 ? finite(p.tp) : null,
      size: finite(p.stake) ?? finite(p.volume),
      sizeKind: p.stake != null ? 'stake' : 'lots',
      openTime: openedAt == null ? null : bucket(openedAt, granularity),
      openedAt,
      profit: (finite(p.profit) ?? 0) + (finite(p.swap) ?? 0),
      manual: Boolean(p.manual),
    };
  }).filter((p) => p.entry != null);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

// Account numbers for the panel under the chart. All of it comes from the
// bot's latest heartbeat. Nothing here talks to a broker.
export function buildAccount({ bot, heartbeat, now, offlineMs, granularity, marketPrice, manual }) {
  const body = heartbeat?.body || {};
  const online = Boolean(heartbeat && now - heartbeat.received_at <= offlineMs);
  const positions = buildPositions(heartbeat, now, offlineMs, granularity).map((p) => ({
    ...p,
    current: p.current ?? marketPrice ?? null,
    profit: round2(p.profit),
  })).map((p) => ({ ...p, pips: pipsCaught(p.side, p.entry, p.current) }));
  const floating = round2(positions.reduce((sum, p) => sum + p.profit, 0));
  const dailyPnl = finite(body.daily_pnl);
  const manualFloating = finite(body.manual_floating) ?? 0;
  const supported = bot.id === 'crash600-deriv';
  return {
    hasHeartbeat: Boolean(heartbeat),
    online,
    ageSeconds: heartbeat ? Math.max(0, Math.floor((now - heartbeat.received_at) / 1000)) : null,
    currency: body.currency || 'USD',
    balance: finite(body.balance),
    equity: finite(body.equity),
    floating: online ? floating : null,
    todayPnl: dailyPnl == null ? null : round2(dailyPnl + manualFloating),
    entriesToday: finite(body.entries_today),
    maxTrades: finite(body.max_trades),
    profitCap: finite(body.profit_cap),
    lossCap: finite(body.loss_cap),
    dayStopped: Boolean(body.day_stopped),
    error: body.error || null,
    notice: body.notice || null,
    positions,
    manual: supported
      ? { supported: true, available: Boolean(manual?.available), reason: manual?.reason || null, allowBuy: Boolean(manual?.allowBuy) }
      : { supported: false, available: false, reason: 'Manual trading is only available for the Deriv demo bot. This view is read-only.', allowBuy: false },
  };
}

export async function chartPayload({ bot, tf, source, trades, heartbeat, manual = null, fresh = false, now = Date.now(), offlineMs = 120_000 }) {
  const tfKey = String(tf || DEFAULT_TF).toUpperCase();
  const granularity = timeframeSeconds(tfKey);
  const base = { bot: { id: bot.id, name: bot.name, symbol: bot.symbol }, timeframes: Object.keys(TIMEFRAMES) };
  const accountFor = (marketPrice) => buildAccount({
    bot, heartbeat, now, offlineMs, granularity: granularity || TIMEFRAMES.M5, marketPrice, manual,
  });
  if (!granularity) return { ...base, supported: false, reason: 'That timeframe is not available.', account: accountFor(null) };
  const code = chartSymbol(bot.symbol);
  if (!code) {
    return {
      ...base,
      tf: tfKey,
      supported: false,
      reason: 'There is no free Deriv price feed for ' + (bot.symbol || 'this symbol') + ', so this bot has no chart here.',
      account: accountFor(null),
    };
  }
  const { symbol, candles, stale } = await source.get(code, granularity, { fresh });
  return {
    ...base,
    supported: true,
    tf: tfKey,
    granularity,
    symbol,
    stale: Boolean(stale),
    updatedAt: new Date(now).toISOString(),
    candles,
    indicators: buildIndicators(candles),
    trades: buildTrades(trades, candles, granularity),
    positions: buildPositions(heartbeat, now, offlineMs, granularity),
    account: accountFor(candles.length ? candles[candles.length - 1].close : null),
  };
}
