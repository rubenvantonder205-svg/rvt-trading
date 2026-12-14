import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccount,
  buildIndicators,
  buildPositions,
  buildTrades,
  chartPayload,
  chartSymbol,
  createCandleSource,
  normaliseCandles,
  symbolCandidates,
  timeframeSeconds,
} from '../src/chart.mjs';

function candles(n, start = 1_800_000_000, gran = 300) {
  return Array.from({ length: n }, (_, i) => ({
    time: start + i * gran,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
  }));
}

test('bot symbols map to Deriv codes', () => {
  assert.equal(chartSymbol('Crash 600 Index'), 'CRASH600');
  assert.equal(chartSymbol('CRASH600'), 'CRASH600');
  assert.equal(chartSymbol('Boom 500 Index'), 'BOOM500');
  assert.equal(chartSymbol('SMASH 500/800/1000'), null);
  assert.equal(chartSymbol(''), null);
  assert.deepEqual(symbolCandidates('CRASH300'), ['CRASH300', 'CRASH300N']);
  assert.deepEqual(symbolCandidates('CRASH300N'), ['CRASH300N']);
});

test('timeframes are a fixed allow list', () => {
  assert.equal(timeframeSeconds('m5'), 300);
  assert.equal(timeframeSeconds('H1'), 3600);
  assert.equal(timeframeSeconds('D1'), null);
  assert.equal(timeframeSeconds('1; drop'), null);
});

test('candles are cleaned, sorted and de-duplicated', () => {
  const out = normaliseCandles([
    { epoch: 20, open: '1', high: '3', low: '0', close: '2' },
    { epoch: 10, open: 1, high: 2, low: 1, close: 2 },
    { epoch: 20, open: 5, high: 6, low: 4, close: 5 },
    { epoch: 30, open: 'x', high: 1, low: 1, close: 1 },
  ]);
  assert.deepEqual(out.map((c) => c.time), [10, 20]);
  assert.equal(out[1].open, 5);
});

test('indicators: EMA and raw-bar stochastic like the v2.00 EA', () => {
  const list = candles(60);
  const ind = buildIndicators(list);
  assert.equal(ind.ema[10].length, 51);
  assert.equal(ind.ema[50].length, 11);
  assert.equal(ind.stoch.length, 60);
  assert.equal(ind.stoch[0].value, (100 * (101 - 99)) / (102 - 99));
});

test('closed trades are snapped to candles and limited to the screen', () => {
  const list = candles(20);
  const start = list[0].time;
  const rows = [
    { deal_ticket: 'a', side: 'sell', open_time: new Date((start + 310) * 1000).toISOString(), close_time: new Date((start + 905) * 1000).toISOString(), open_price: 110, close_price: 108, net: 1.5, exit_reason: 'stoch' },
    { deal_ticket: 'old', side: 'sell', open_time: new Date((start - 99999) * 1000).toISOString(), close_time: new Date((start - 99000) * 1000).toISOString(), net: -1 },
  ];
  const out = buildTrades(rows, list, 300);
  assert.equal(out.length, 1);
  assert.equal(out[0].openTime, start + 300);
  assert.equal(out[0].closeTime, start + 900);
  assert.equal(out[0].net, 1.5);
});

test('open positions come from a fresh heartbeat only', () => {
  const body = { positions: [{ ticket: 7, side: 'sell', price_open: 21900.5, sl: 21950, tp: 0, time: '2026-12-11T00:01:10.000Z', profit: -0.2 }] };
  const fresh = buildPositions({ received_at: 1000, body }, 2000, 120000, 300);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].entry, 21900.5);
  assert.equal(fresh[0].sl, 21950);
  assert.equal(fresh[0].tp, null);
  assert.equal(fresh[0].openTime % 300, 0);
  assert.equal(buildPositions({ received_at: 1000, body }, 500000, 120000, 300).length, 0);
  assert.equal(buildPositions(null, 2000, 120000, 300).length, 0);
});

test('candle source caches briefly and shares one request', async () => {
  let calls = 0;
  let clock = 0;
  const source = createCandleSource({
    ttlMs: 3000,
    now: () => clock,
    fetchImpl: async (symbol) => { calls += 1; return candles(5); },
  });
  const [a, b] = await Promise.all([source.get('CRASH600', 300), source.get('CRASH600', 300)]);
  assert.equal(calls, 1);
  assert.equal(a.candles.length, 5);
  assert.equal(b.symbol, 'CRASH600');
  clock = 1000;
  await source.get('CRASH600', 300);
  assert.equal(calls, 1);
  clock = 4000;
  await source.get('CRASH600', 300);
  assert.equal(calls, 2);
});

test('candle source serves the last candles if the feed fails', async () => {
  let fail = false;
  let clock = 0;
  const source = createCandleSource({
    ttlMs: 1000,
    now: () => clock,
    fetchImpl: async () => { if (fail) throw new Error('down'); return candles(3); },
  });
  await source.get('CRASH600', 300);
  fail = true;
  clock = 5000;
  const stale = await source.get('CRASH600', 300);
  assert.equal(stale.stale, true);
  clock = 200000;
  await assert.rejects(() => source.get('CRASH600', 300));
});

test('payload for a supported and an unsupported bot', async () => {
  const source = createCandleSource({ fetchImpl: async () => candles(80) });
  const ok = await chartPayload({ bot: { id: 'crash600', name: 'Crash', symbol: 'Crash 600 Index' }, tf: 'M5', source, trades: [], heartbeat: null });
  assert.equal(ok.supported, true);
  assert.equal(ok.candles.length, 80);
  assert.deepEqual(Object.keys(ok.indicators.ema), ['10', '14', '50']);
  const no = await chartPayload({ bot: { id: 'smash', name: 'SMASH', symbol: 'SMASH 500/800/1000' }, tf: 'M5', source, trades: [], heartbeat: null });
  assert.equal(no.supported, false);
  assert.match(no.reason, /no free Deriv price feed/);
  const badTf = await chartPayload({ bot: { id: 'crash600', name: 'Crash', symbol: 'Crash 600 Index' }, tf: 'D1', source, trades: [], heartbeat: null });
  assert.equal(badTf.supported, false);
});

test('account panel: numbers come from the heartbeat, manual P&L counts toward today', () => {
  const body = {
    balance: 10000, equity: 10001.5, currency: 'USD', daily_pnl: 2, manual_floating: 0.5,
    entries_today: 3, max_trades: 10, profit_cap: 80, loss_cap: 15,
    positions: [
      { ticket: 11, side: 'sell', price_open: 100, sl: 120, time: '2026-12-11T00:01:10.000Z', profit: 0.7, swap: 0.1, manual: true, stake: 1 },
      { ticket: 12, side: 'sell', price_open: 101, sl: 121, time: '2026-12-11T00:02:10.000Z', profit: -0.2 },
    ],
  };
  const hb = { received_at: 1000, body };
  const deriv = buildAccount({ bot: { id: 'crash600-deriv' }, heartbeat: hb, now: 2000, offlineMs: 120000, granularity: 300, marketPrice: 99, manual: { available: true } });
  assert.equal(deriv.online, true);
  assert.equal(deriv.balance, 10000);
  assert.equal(deriv.floating, 0.6);
  assert.equal(deriv.todayPnl, 2.5);
  assert.equal(deriv.positions.length, 2);
  assert.equal(deriv.positions[0].manual, true);
  assert.equal(deriv.positions[1].manual, false);
  assert.equal(deriv.manual.supported, true);
  assert.equal(deriv.manual.available, true);
  const mt5 = buildAccount({ bot: { id: 'crash600' }, heartbeat: hb, now: 2000, offlineMs: 120000, granularity: 300, marketPrice: 99, manual: { available: true } });
  assert.equal(mt5.manual.supported, false);
  assert.equal(mt5.manual.available, false);
  assert.match(mt5.manual.reason, /Deriv demo bot/);
  const stale = buildAccount({ bot: { id: 'crash600-deriv' }, heartbeat: hb, now: 900000, offlineMs: 120000, granularity: 300, marketPrice: 99 });
  assert.equal(stale.online, false);
  assert.equal(stale.floating, null);
  assert.equal(stale.positions.length, 0);
  const none = buildAccount({ bot: { id: 'smash' }, heartbeat: null, now: 2000, offlineMs: 120000, granularity: 300, marketPrice: null });
  assert.equal(none.hasHeartbeat, false);
  assert.equal(none.balance, null);
});

test('manual closed trades are flagged for chart markers', () => {
  const list = candles(20);
  const start = list[0].time;
  const iso = (t) => new Date(t * 1000).toISOString();
  const mk = (id, comment) => ({ deal_ticket: id, side: 'sell', open_time: iso(start + 310), close_time: iso(start + 905), open_price: 110, close_price: 108, net: 1, comment });
  const out = buildTrades([mk('a', 'manual'), mk('b', 'Crash 600 V2 (Deriv)')], list, 300);
  assert.equal(out.find((t) => t.id === 'a').manual, true);
  assert.equal(out.find((t) => t.id === 'b').manual, false);
});

test('fresh refresh bypasses the short candle cache but still shares requests', async () => {
  let calls = 0;
  let clock = 0;
  const source = createCandleSource({ ttlMs: 3000, now: () => clock, fetchImpl: async () => { calls += 1; return candles(5); } });
  await source.get('CRASH600', 300);
  clock = 1500;
  await source.get('CRASH600', 300);
  assert.equal(calls, 1);
  await source.get('CRASH600', 300, { fresh: true });
  assert.equal(calls, 2);
  clock = 1900;
  await source.get('CRASH600', 300, { fresh: true });
  assert.equal(calls, 2, 'rapid repeat refreshes within 1s reuse the last fetch');
});

test('chart EMAs are the strategy EMAs: same function, same periods, same values', async () => {
  const { ema } = await import('../src/deriv/indicators.mjs');
  const { DEFAULTS } = await import('../src/deriv/strategy.mjs');
  const { EMA_PERIODS } = await import('../src/chart.mjs');
  assert.deepEqual([...EMA_PERIODS], [DEFAULTS.emaFast, DEFAULTS.emaMid, DEFAULTS.emaSlow]);
  assert.deepEqual([...EMA_PERIODS], [10, 14, 50]);
  const list = candles(120).map((c, i) => ({ ...c, close: c.close + Math.sin(i / 3) * 4 }));
  const ind = buildIndicators(list);
  const closes = list.map((c) => c.close);
  for (const period of EMA_PERIODS) {
    const expected = ema(closes, period);
    const shown = ind.ema[period];
    const filled = expected.map((value, i) => ({ time: list[i].time, value })).filter((p) => p.value != null);
    assert.equal(shown.length, filled.length);
    shown.forEach((p, i) => {
      assert.equal(p.time, filled[i].time);
      assert.equal(p.value, filled[i].value, 'EMA ' + period + ' at ' + p.time);
    });
  }
  // the strategy imports that same ema()
  const source = (await import('node:fs')).readFileSync(new URL('../src/deriv/strategy.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{[^}]*\bema\b[^}]*\} from '\.\/indicators\.mjs'/);
  // a new live candle moves the last EMA the way the strategy formula says
  const next = [...list, { ...list[list.length - 1], time: list[list.length - 1].time + 300, close: list[list.length - 1].close + 25 }];
  const grown = buildIndicators(next).ema[10];
  const last = grown[grown.length - 1].value;
  const k = 2 / 11;
  const prev = ind.ema[10][ind.ema[10].length - 1].value;
  assert.ok(Math.abs(last - (next[next.length - 1].close * k + prev * (1 - k))) < 1e-9);
});
