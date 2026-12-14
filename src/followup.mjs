// After-exit follow-up for closed trades: did price keep moving the trade's
// way in the 45 minutes after the close? Uses Deriv's PUBLIC websocket (no
// token). Results for finished windows are cached in memory and in the
// trade_followups table so nothing is fetched twice.

import { PUBLIC_WS, chartSymbol, normaliseCandles, symbolCandidates } from './chart.mjs';
import { FOLLOW_WINDOW_SEC, tooSoon } from './insights.mjs';

function epochOf(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

// M1 candles between start and end (epoch seconds).
export function fetchWindowCandles(symbol, startSec, endSec, options = {}) {
  const WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
  const timeoutMs = options.timeoutMs || 10_000;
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
        start: startSec,
        end: endSec,
        granularity: 60,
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

// store: { get(tickets) -> Map(ticket -> body), save(ticket, body) }
export function createFollowupService({ fetchImpl = fetchWindowCandles, store = null, now = () => Date.now(), partialTtlMs = 30_000 } = {}) {
  const memory = new Map();
  const resolvedSymbol = new Map();
  const inflight = new Map();

  async function load(code, startSec, endSec) {
    let lastError = null;
    const known = resolvedSymbol.get(code);
    for (const candidate of known ? [known] : symbolCandidates(code)) {
      try {
        const candles = await fetchImpl(candidate, startSec, endSec);
        resolvedSymbol.set(code, candidate);
        return candles;
      } catch (error) {
        lastError = error;
        if (error?.code !== 'InvalidSymbol' && error?.code !== 'MarketIsClosed') break;
      }
    }
    throw lastError || new Error('No candles.');
  }

  async function compute(row) {
    const code = chartSymbol(row.symbol);
    if (!code) return { status: 'no_feed', verdict: 'unknown', label: '—' };
    const closeSec = epochOf(row.close_time);
    if (closeSec == null || !(Number(row.close_price) > 0)) return { status: 'no_data', verdict: 'unknown', label: '—' };
    const startSec = Math.ceil(closeSec / 60) * 60;
    const endSec = closeSec + FOLLOW_WINDOW_SEC;
    const complete = Math.floor(now() / 1000) >= endSec + 60;
    const upTo = Math.min(endSec, Math.floor(now() / 1000) - 60);
    if (upTo <= startSec) return { status: 'waiting', verdict: 'waiting', label: 'Too recent: checking after the next minute', complete: false };
    const candles = await load(code, startSec, complete ? endSec : upTo);
    const result = tooSoon({ side: row.side, closePrice: row.close_price, candles, windowComplete: complete });
    return { status: complete ? 'done' : 'partial', candlesUsed: candles.length, ...result };
  }

  return {
    // Returns the follow-up for a trade row. Never throws: a failure becomes
    // { status: 'error' } so the page still loads.
    async get(row) {
      const ticket = String(row.deal_ticket);
      const hit = memory.get(ticket);
      if (hit && (hit.value.status === 'done' || hit.value.status === 'no_feed' || now() - hit.at < partialTtlMs)) return hit.value;
      if (store) {
        const saved = (await store.get([ticket])).get(ticket);
        if (saved && saved.status === 'done') {
          memory.set(ticket, { at: now(), value: saved });
          return saved;
        }
      }
      if (inflight.has(ticket)) return inflight.get(ticket);
      const promise = compute(row)
        .then(async (value) => {
          memory.set(ticket, { at: now(), value });
          if (value.status === 'done' && store) await store.save(ticket, value).catch(() => {});
          return value;
        })
        .catch(() => ({ status: 'error', verdict: 'unknown', label: 'Price feed did not answer' }))
        .finally(() => inflight.delete(ticket));
      inflight.set(ticket, promise);
      return promise;
    },
  };
}
