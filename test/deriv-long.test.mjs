import test from 'node:test';
import assert from 'node:assert/strict';
import { DERIV_BOT, DERIV_LONG_BOT } from '../src/deriv/constants.mjs';
import { LONG_PROFILE, SCALP_PROFILE } from '../src/deriv/profiles.mjs';
import { createSession } from '../src/deriv/session.mjs';
import {
  LONG_DEFAULTS,
  DEFAULTS,
  assessDay,
  dayId,
  entryDecision,
  maxHoldExit,
} from '../src/deriv/strategy.mjs';
import { downtrend, withStoch } from './candles.mjs';

function longSignal() {
  const h1 = downtrend({ n: 90, start: 200, drift: -0.8, step: 3600, epoch0: 1_700_000_000 });
  const h4 = downtrend({ n: 90, start: 280, drift: -1.2, step: 14400, epoch0: 1_700_000_000 });
  const d1 = downtrend({ n: 90, start: 360, drift: -2, step: 86400, epoch0: 1_700_000_000 });
  const last = h1.length - 1;
  h1[last - 1] = withStoch(h1[last - 1], 95);
  h1[last] = withStoch(h1[last], 40);
  return { h1, h4, d1 };
}

function decideLong(over = {}) {
  const base = longSignal();
  return entryDecision({
    kind: 'crash',
    entry: base.h1,
    trends: [base.h4, base.d1],
    hasPosition: false,
    tradingEnabled: true,
    dayStopped: false,
    tradesToday: 0,
    cfg: LONG_DEFAULTS,
    ...over,
  });
}

test('v2deriv long trader is its own bot and does not reuse the scalper magic', () => {
  assert.equal(DERIV_BOT.id, 'crash600-deriv');
  assert.equal(DERIV_BOT.name, 'v2deriv scalper');
  assert.equal(DERIV_BOT.magic, 26120302);
  assert.equal(DERIV_LONG_BOT.id, 'crash600-deriv-long');
  assert.equal(DERIV_LONG_BOT.name, 'v2deriv long trader');
  assert.equal(DERIV_LONG_BOT.magic, 26120303);
  assert.notEqual(DERIV_LONG_BOT.magic, DERIV_BOT.magic);
  assert.equal(LONG_PROFILE.entry, 'H1');
  assert.deepEqual(LONG_PROFILE.trends, ['H4', 'D1']);
  assert.equal(LONG_PROFILE.stop, 'H1');
  assert.equal(LONG_PROFILE.exit, 'H1');
  assert.equal(LONG_PROFILE.timeExit, false);
  assert.equal(LONG_PROFILE.minBars, 60);
  assert.equal(SCALP_PROFILE.entry, 'M5');
  assert.deepEqual(SCALP_PROFILE.trends, ['H1', 'H4']);
  assert.equal(SCALP_PROFILE.timeExit, true);
  assert.equal(LONG_DEFAULTS.maxHoldMinutes, 0);
  assert.equal(DEFAULTS.maxHoldMinutes, 45);
});

test('long trader enters on an H1 cross back below 90 when H4 and D1 agree', () => {
  const decision = decideLong();
  assert.equal(decision.enter, true, decision.reason || 'expected a sell');
  assert.equal(decision.side, 'sell');
  assert.equal(decision.contractType, 'MULTDOWN');
});

test('long trader trend is H4 and D1, and the entry bar is H1 not M5', () => {
  const base = longSignal();
  const flat = downtrend({ n: 90, start: 100, drift: 0.01, step: 86400, epoch0: 1_700_000_000 });
  const blocked = decideLong({ trends: [base.h4, flat] });
  assert.equal(blocked.enter, false);
  assert.equal(blocked.reason, 'trend');

  const m5 = downtrend({ n: 90, start: 200, drift: -0.8, step: 300, epoch0: 1_700_000_000 });
  const last = m5.length - 1;
  m5[last - 1] = withStoch(m5[last - 1], 95);
  m5[last] = withStoch(m5[last], 40);
  const h1 = downtrend({ n: 90, start: 200, drift: -0.8, step: 3600, epoch0: 1_700_000_000 });
  const quiet = entryDecision({
    kind: 'crash',
    m5,
    entry: h1,
    trends: [base.h4, base.d1],
    hasPosition: false,
    tradingEnabled: true,
    dayStopped: false,
    tradesToday: 0,
    cfg: LONG_DEFAULTS,
  });
  assert.equal(quiet.enter, false);
  assert.equal(quiet.reason, 'stoch');
});

test('long trader entry also needs EMA 10 below EMA 14 on H1', () => {
  const base = longSignal();
  const h1 = downtrend({ n: 90, start: 200, drift: 0.8, step: 3600, epoch0: 1_700_000_000 });
  const last = h1.length - 1;
  h1[last - 1] = withStoch(h1[last - 1], 95);
  h1[last] = withStoch(h1[last], 40);
  const decision = entryDecision({
    kind: 'crash',
    entry: h1,
    trends: [base.h4, base.d1],
    hasPosition: false,
    tradingEnabled: true,
    dayStopped: false,
    tradesToday: 0,
    cfg: LONG_DEFAULTS,
  });
  assert.equal(decision.enter, false);
  assert.equal(decision.reason, 'alignment');
});

test('long trader has no time exit, and its daily cap is separate from the scalper', () => {
  const opened = Date.parse('2026-06-15T08:00:00.000Z');
  const later = opened + 6 * 60 * 60 * 1000;
  assert.equal(maxHoldExit(opened, later, LONG_DEFAULTS), false);
  assert.equal(maxHoldExit(opened, opened + 50 * 60 * 1000, DEFAULTS), true);
  assert.equal(maxHoldExit(opened, later, { ...DEFAULTS, maxHoldMinutes: 0 }), false);

  const now = new Date('2026-06-15T12:00:00.000Z');
  const capped = { dayId: dayId(now), stopped: true, entries: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], closed: [{ net: -15 }] };
  const fresh = { dayId: dayId(now), stopped: false, entries: [], closed: [] };
  assert.equal(assessDay(capped, 0, DEFAULTS).stopped, true);
  assert.equal(assessDay(fresh, 0, LONG_DEFAULTS).reason, null);
  assert.equal(decideLong({ tradesToday: 10 }).reason, 'trade cap');
  assert.equal(decideLong({ hasPosition: true }).reason, 'position open');
});

function boot(profile, cfg) {
  const s = createSession({ profile, cfg, now: () => new Date('2026-06-15T12:00:10.000Z') });
  s.start();
  s.drain();
  s.handle({
    msg_type: 'active_symbols',
    active_symbols: [{ underlying_symbol: 'CRASH600', underlying_symbol_name: 'Crash 600 Index', is_trading_suspended: 0 }],
  });
  s.drain();
  s.handle({
    msg_type: 'contracts_for',
    contracts_for: { available: [{ contract_type: 'MULTDOWN', multiplier_range: [20], min_stake: 1 }] },
  });
  return s.drain().filter((msg) => msg.ticks_history).map((msg) => msg.granularity);
}

test('long trader subscribes to H1, H4 and D1; the scalper still uses M5, H1 and H4', () => {
  assert.deepEqual(boot(SCALP_PROFILE, DEFAULTS), [300, 3600, 14400]);
  assert.deepEqual(boot(LONG_PROFILE, LONG_DEFAULTS), [3600, 14400, 86400]);
});

function held(k) {
  const now = new Date('2026-06-15T12:00:10.000Z');
  const nowSec = Math.floor(now.getTime() / 1000);
  const g = 3600;
  const forming = Math.floor(nowSec / g) * g;
  const bars = downtrend({ n: 8, start: 220, drift: -0.5, step: g, epoch0: forming - 8 * g });
  bars[bars.length - 1] = withStoch(bars[bars.length - 1], k);
  const s = createSession({ cfg: LONG_DEFAULTS, profile: LONG_PROFILE, now: () => now });
  s.restore({
    position: {
      contractId: 42,
      symbol: 'Crash 600 Index',
      side: 'sell',
      stake: 1,
      multiplier: 20,
      entry: 200,
      sl: 400,
      buyPrice: 1,
      profit: 0.2,
      openedAt: now.getTime() - 3 * 60 * 60 * 1000,
    },
    daily: { dayId: dayId(now), stopped: false, entries: [], closed: [] },
  });
  s.handle({
    msg_type: 'candles',
    candles: bars,
    echo_req: { ticks_history: 'CRASH600', granularity: g, passthrough: { stream: 'candles', granularity: g } },
  });
  s.handle({ msg_type: 'tick', tick: { quote: 190, epoch: nowSec } });
  return s.drain().filter((msg) => msg.sell);
}

test('a long trade open for hours is not closed on a timer', () => {
  const sells = held(50);
  assert.equal(sells.length, 0);
});

test('a long trade still closes on the H1 stochastic exit', () => {
  const sells = held(5);
  assert.equal(sells.length, 1);
  assert.equal(sells[0].passthrough.reason, 'stoch exit');
  assert.notEqual(sells[0].passthrough.reason, 'max hold');
});
