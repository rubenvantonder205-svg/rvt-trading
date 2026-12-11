import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
