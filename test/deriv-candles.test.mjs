import test from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../src/deriv/candles.mjs';
import { createSession } from '../src/deriv/session.mjs';
import { stochasticK } from '../src/deriv/indicators.mjs';
import { downtrend, withStoch } from './candles.mjs';

// Deriv live OHLC updates: epoch is the latest tick time (mid-bar),
// open_time is the candle start. History candles: epoch is the start.
function liveUpdate(granularity, start, tickEpoch, bar) {
  return {
    msg_type: 'ohlc',
    ohlc: {
      open_time: start,
      epoch: tickEpoch,
      granularity,
      open: String(bar.open),
      high: String(bar.high),
      low: String(bar.low),
      close: String(bar.close),
      symbol: 'CRASH600',
    },
    echo_req: { passthrough: { stream: 'candles', granularity } },
  };
}

test('live OHLC updates replace the current bar in place on M5, H1 and H4', () => {
  for (const g of [300, 3600, 14400]) {
    const book = createBook();
    const start = 1797200000 - (1797200000 % g);
    const history = downtrend({ n: 60, start: 20000, drift: -1, step: g, epoch0: start - 60 * g });
    book.replace(g, history, 'server');
    const forming = { open: 19940, high: 19945, low: 19930, close: 19935 };
    for (const offset of [1, 57, 120, g - 1]) {
      book.upsert(g, { ...forming, open_time: start, epoch: start + offset }, 'server');
    }
    const all = book.closed(g, start + g); // include the bar that just finished
    assert.equal(all.length, 61, 'one stored candle per bar, g=' + g);
    assert.ok(all.every((c) => c.epoch % g === 0), 'every stored bar starts on a boundary, g=' + g);
    assert.equal(all[all.length - 1].epoch, start);
    assert.equal(book.closed(g, start + g - 1).length, 60, 'forming bar is not closed yet');
    // next bar
    book.upsert(g, { ...forming, open_time: start + g, epoch: start + g + 30 }, 'server');
    const next = book.closed(g, start + 2 * g);
    assert.equal(next.length, 62);
    assert.equal(next[next.length - 1].epoch, start + g);
  }
});

test('live OHLC update without open_time falls back to epoch floored to the timeframe', () => {
  const book = createBook();
  const g = 300;
  const start = 1797200100;
  book.replace(g, downtrend({ n: 10, start: 20000, drift: -1, step: g, epoch0: start - 10 * g }));
  book.upsert(g, { epoch: start + 200, open: 1, high: 2, low: 0.5, close: 1.5 });
  book.upsert(g, { epoch: start + 250, open: 1, high: 2, low: 0.5, close: 1.2 });
  const all = book.closed(g, start + g);
  assert.equal(all.length, 11);
  assert.equal(all[all.length - 1].epoch, start);
  assert.equal(all[all.length - 1].close, 1.2);
});

test('history on reconnect merges with live updates of the same bar', () => {
  const book = createBook();
  const g = 3600;
  const start = 1797200000 - (1797200000 % g);
  const history = downtrend({ n: 20, start: 20000, drift: -1, step: g, epoch0: start - 19 * g });
  book.upsert(g, { open_time: start, epoch: start + 1500, open: 5, high: 6, low: 4, close: 5.5 });
  book.replace(g, history, 'server');
  book.upsert(g, { open_time: start, epoch: start + 1600, open: 5, high: 6, low: 4, close: 5.2 });
  const all = book.closed(g, start + g);
  assert.equal(all.length, 20);
  assert.ok(all.every((c) => c.epoch % g === 0));
});

// Session-level: realistic stream across several M5 boundaries.
function buildSeries() {
  const T0 = 1797200100; // divisible by 14400
  const m5 = downtrend({ n: 250, start: 21000, drift: -0.8, step: 300, epoch0: T0 - 250 * 300 });
  const h1 = downtrend({ n: 250, start: 22000, drift: -1.2, step: 3600, epoch0: T0 - 250 * 3600 });
  const h4 = downtrend({ n: 250, start: 23000, drift: -2, step: 14400, epoch0: T0 - 250 * 14400 });
  // Sell signal on the bar that closes at T0 + 15 min: previous K >= 90, last K < 90.
  m5[m5.length - 1] = withStoch(m5[m5.length - 1], 30);
  const future = [];
  for (let i = 0; i < 6; i += 1) {
    const prev = i === 0 ? m5[m5.length - 1].close : future[i - 1].close;
    future.push({ epoch: T0 + i * 300, open: prev, high: prev + 0.3, low: prev - 0.9, close: prev - 0.8 });
  }
  future[0] = withStoch(future[0], 95);
  future[1] = withStoch(future[1], 95);
  future[2] = withStoch(future[2], 40); // closes at T0+15m: cross back below 90
  future[3] = withStoch(future[3], 60);
  future[4] = withStoch(future[4], 95);
  future[5] = withStoch(future[5], 50);
  return { T0, m5, h1, h4, future };
}

function historyMsg(g, candles) {
  return { msg_type: 'candles', candles, echo_req: { ticks_history: 'CRASH600', granularity: g, passthrough: { stream: 'candles', granularity: g } } };
}

test('session keeps aligned bars across M5 boundaries and acts on a later sell signal', () => {
  const { T0, m5, h1, h4, future } = buildSeries();
  let clock = T0 + 5;
  const s = createSession({ now: () => new Date(clock * 1000) });
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  const proposals = [];
  const step = () => { for (const o of s.drain()) if (o.proposal) proposals.push({ at: clock, o }); };
  try {
    s.start();
    s.drain();
    s.handle({ msg_type: 'active_symbols', active_symbols: [{ underlying_symbol: 'CRASH600', underlying_symbol_name: 'Crash 600 Index', is_trading_suspended: 0 }] });
    s.handle({ msg_type: 'contracts_for', contracts_for: { available: [{ contract_type: 'MULTDOWN', multiplier_range: [100], min_stake: 1 }] } });
    s.handle({ msg_type: 'portfolio', portfolio: { contracts: [] } });
    s.handle(historyMsg(300, m5));
    s.handle(historyMsg(3600, h1));
    s.handle(historyMsg(14400, h4));
    step();
    const proposalsAtStart = proposals.length;
    const m5all = [...m5, ...future];
    for (let t = T0 + 5; t < T0 + 30 * 60; t += 5) {
      clock = t;
      const i = Math.floor((t - T0) / 300);
      const bar = future[i];
      s.handle(liveUpdate(300, bar.epoch, t, bar));
      const h1start = Math.floor(t / 3600) * 3600;
      s.handle(liveUpdate(3600, h1start, t, { open: 21000, high: 21010, low: 20900, close: bar.close }));
      const h4start = Math.floor(t / 14400) * 14400;
      s.handle(liveUpdate(14400, h4start, t, { open: 21000, high: 21010, low: 20900, close: bar.close }));
      s.handle({ msg_type: 'tick', tick: { quote: bar.close, epoch: t } });
      step();
    }
    const barLines = logs.filter((l) => l.startsWith('deriv bot: bars '));
    assert.ok(barLines.length >= 5, 'bar lines logged: ' + barLines.length);
    for (const line of barLines) assert.match(line, /aligned=yes/, line);
    // The stored M5 series the strategy saw must match the real closed bars.
    const lastLine = barLines[barLines.length - 1];
    const m = lastLine.match(/m5=\[([\d,]+)\]/);
    const tail = m[1].split(',').map(Number);
    assert.deepEqual(tail, [T0 + 600, T0 + 900, T0 + 1200]);
    // Signal on the bar closing at T0+15m (future[2]) comes well after connect.
    const k = stochasticK([...m5, ...future.slice(0, 3)], 1);
    assert.ok(k[k.length - 2] >= 90 && k[k.length - 1] < 90, 'test data has a sell signal');
    const later = proposals.filter((p) => p.at >= T0 + 15 * 60);
    const rejected = logs.filter((l) => l.includes('sell signal rejected'));
    assert.ok(later.length + rejected.length >= 1, 'later signal was either traded or logged as rejected; logs: ' + logs.join(' | '));
    assert.equal(proposalsAtStart, 0, 'no signal at connect in this fixture');
  } finally {
    console.log = orig;
  }
});
