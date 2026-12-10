import test from 'node:test';
import assert from 'node:assert/strict';
import { jhbDate } from '../src/stats.mjs';
import {
  applySpikeTick,
  assessDay,
  contractTypeFor,
  dayId,
  DEFAULTS,
  emptySpike,
  entryDecision,
  rollDaily,
  stochExit,
  stopLossCurrency,
} from '../src/deriv/strategy.mjs';
import { downtrend, withStoch } from './candles.mjs';

function signalSet() {
  const cfg = { ...DEFAULTS };
  const m5 = downtrend({ n: 90, start: 200, drift: -0.8, step: 300, epoch0: 1_700_000_000 });
  const h1 = downtrend({ n: 90, start: 280, drift: -1.2, step: 3600, epoch0: 1_700_000_000 });
  const h4 = downtrend({ n: 90, start: 360, drift: -2, step: 14400, epoch0: 1_700_000_000 });
  const last = m5.length - 1;
  m5[last - 1] = withStoch(m5[last - 1], 95);
  m5[last] = withStoch(m5[last], 40);
  return { cfg, m5, h1, h4 };
}

function decide(over = {}) {
  const base = signalSet();
  return entryDecision({
    kind: 'crash',
    h1: base.h1,
    h4: base.h4,
    m5: base.m5,
    hasPosition: false,
    tradingEnabled: true,
    dayStopped: false,
    tradesToday: 0,
    cfg: base.cfg,
    ...over,
  });
}

test('Crash sell enters on the default cross-back and strong downtrend', () => {
  const decision = decide();
  assert.equal(decision.enter, true);
  assert.equal(decision.side, 'sell');
  assert.equal(decision.contractType, 'MULTDOWN');
});

test('the website switch blocks a new entry and an open trade does not', () => {
  assert.equal(decide({ tradingEnabled: false }).reason, 'switch off');
  assert.equal(decide({ hasPosition: true }).reason, 'position open');
  assert.equal(decide({ tradesToday: 10 }).reason, 'trade cap');
  assert.equal(decide({ dayStopped: true }).reason, 'day stopped');
});

test('a failing higher-timeframe trend blocks the entry', () => {
  const flat = downtrend({ n: 90, start: 100, drift: 0.01, step: 14400, epoch0: 1_700_000_000 });
  const decision = decide({ h4: flat });
  assert.equal(decision.enter, false);
  assert.equal(decision.reason, 'trend');
});

test('Crash is never bought and Boom is never sold', () => {
  assert.equal(contractTypeFor('crash', 'sell'), 'MULTDOWN');
  assert.equal(contractTypeFor('crash', 'buy'), null);
  assert.equal(contractTypeFor('boom', 'sell'), null);
  assert.equal(contractTypeFor('boom', 'buy'), 'MULTUP');
});

test('stochastic, spike, and max-hold exits follow the EA', () => {
  assert.equal(stochExit({ side: 'sell', openedAtMs: 0, barOpenMs: 60_000, k: 10, cfg: DEFAULTS }), true);
  assert.equal(stochExit({ side: 'sell', openedAtMs: 0, barOpenMs: 60_000, k: 10.1, cfg: DEFAULTS }), false);
  assert.equal(stochExit({ side: 'sell', openedAtMs: 60_000, barOpenMs: 60_000, k: 0, cfg: DEFAULTS }), false);
  assert.equal(stochExit({ side: 'buy', openedAtMs: 0, barOpenMs: 60_000, k: 90, cfg: DEFAULTS }), true);

  const lookback = 20;
  const cfg = { ...DEFAULTS, spikeTickLookback: lookback, spikeTickMult: 10, spikesToClose: 5 };
  let spike = emptySpike(lookback);
  for (let i = 0; i < lookback + 1; i += 1) {
    spike = applySpikeTick({
      spike, price: 100 - i * 0.01, side: 'sell', profit: 1, k1: 50, k2: 50, contractId: 1, cfg,
    }).spike;
  }
  const quiet = applySpikeTick({
    spike, price: spike.lastPrice - 0.01, side: 'sell', profit: 1, k1: 5, k2: 20, contractId: 1, cfg,
  });
  assert.equal(quiet.close, false);

  const inProfit = applySpikeTick({
    spike, price: spike.lastPrice - 5, side: 'sell', profit: 1, k1: 5, k2: 20, contractId: 1, cfg,
  });
  assert.equal(inProfit.close, true);
  assert.equal(inProfit.reason, 'in-profit spike at stoch exit');

  let counted = spike;
  let first = null;
  for (let n = 0; n < 4; n += 1) {
    first = applySpikeTick({
      spike: counted, price: counted.lastPrice - 5, side: 'sell', profit: -1, k1: 40, k2: 50, contractId: 1, cfg,
    });
    counted = first.spike;
    assert.equal(first.close, false);
  }
  const fifth = applySpikeTick({
    spike: counted, price: counted.lastPrice - 5, side: 'sell', profit: -1, k1: 40, k2: 50, contractId: 1, cfg,
  });
  assert.equal(fifth.close, true);
  assert.equal(fifth.reason, 'hard spike cap');

  let fade = emptySpike(lookback);
  for (let i = 0; i < lookback + 1; i += 1) {
    fade = applySpikeTick({
      spike: fade, price: 50 - i * 0.01, side: 'sell', profit: -1, k1: 40, k2: 30, contractId: 7, cfg,
    }).spike;
  }
  const opened = applySpikeTick({
    spike: fade, price: fade.lastPrice - 5, side: 'sell', profit: -1, k1: 55, k2: 40, contractId: 7, cfg,
  });
  assert.equal(opened.close, false);
  const second = applySpikeTick({
    spike: opened.spike, price: opened.spike.lastPrice - 5, side: 'sell', profit: -1, k1: 60, k2: 55, contractId: 7, cfg,
  });
  assert.equal(second.close, true);
  assert.equal(second.reason, 'spike with fading stoch');
});

test('daily caps reset at South African midnight and count losers only', () => {
  const justBefore = new Date('2026-12-10T21:59:59.000Z');
  const midnight = new Date('2026-12-10T22:00:00.000Z');
  const julyBefore = new Date('2026-07-15T21:59:59.000Z');
  const julyMidnight = new Date('2026-07-15T22:00:00.000Z');
  assert.equal(dayId(justBefore), 20261210);
  assert.equal(dayId(midnight), 20261211);
  assert.equal(dayId(julyBefore), 20260715);
  assert.equal(dayId(julyMidnight), 20260716);
  assert.equal(jhbDate(midnight), '2026-12-11');
  assert.equal(jhbDate(julyMidnight), '2026-07-16');

  const yesterday = { dayId: dayId(justBefore), stopped: true, entries: [1, 2], closed: [{ net: -15 }] };
  const rolled = rollDaily(yesterday, midnight, DEFAULTS);
  assert.equal(rolled.dayId, 20261211);
  assert.equal(rolled.stopped, false);
  assert.equal(rolled.entries.length, 0);

  const loss = assessDay({ closed: [{ net: 20 }, { net: -15 }] }, 0, DEFAULTS);
  assert.equal(loss.reason, 'daily loss cap');
  assert.equal(loss.pnl, 5);

  const both = assessDay({ closed: [{ net: 100 }] }, -15, DEFAULTS);
  assert.equal(both.reason, 'daily loss cap');

  const profit = assessDay({ closed: [{ net: 70 }] }, 10, DEFAULTS);
  assert.equal(profit.reason, 'daily profit cap');

  const net = assessDay({ closed: [{ net: -9 }] }, -6, { ...DEFAULTS, dailyGrossLossLimit: 0 });
  assert.equal(net.reason, 'daily loss cap (net)');
});

test('stop distance converts to multiplier currency loss', () => {
  const amount = stopLossCurrency({ side: 'sell', entry: 100, slPrice: 103, stake: 1, multiplier: 10 });
  assert.equal(amount, 0.3);
  assert.equal(stopLossCurrency({ side: 'buy', entry: 100, slPrice: 103, stake: 1, multiplier: 10 }), null);
});
