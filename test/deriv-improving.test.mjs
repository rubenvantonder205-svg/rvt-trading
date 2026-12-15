import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { improvingBotEnabled } from '../src/deriv/bot.mjs';
import { DERIV_BOT, DERIV_IMPROVING_BOT, DERIV_LONG_BOT } from '../src/deriv/constants.mjs';
import { IMPROVING_DEFAULTS, IMPROVING_PROFILE } from '../src/deriv/improving.mjs';
import { SCALP_PROFILE } from '../src/deriv/profiles.mjs';
import { createSession } from '../src/deriv/session.mjs';
import {
  DEFAULTS,
  applySpikeTick,
  dayId,
  emptySpike,
  maxHoldExit,
  stochExit,
} from '../src/deriv/strategy.mjs';
import { closeDatabase, getBot, openDatabase } from '../src/db.mjs';
import { exitReasonInfo } from '../src/insights.mjs';
import { downtrend } from './candles.mjs';

test('v2deriv scalper improving is its own bot and leaves the other two alone', async () => {
  assert.equal(DERIV_IMPROVING_BOT.id, 'crash600-deriv-improving');
  assert.equal(DERIV_IMPROVING_BOT.name, 'v2deriv scalper improving');
  assert.equal(DERIV_IMPROVING_BOT.magic, 26120304);
  assert.notEqual(DERIV_IMPROVING_BOT.magic, DERIV_BOT.magic);
  assert.notEqual(DERIV_IMPROVING_BOT.magic, DERIV_LONG_BOT.magic);
  assert.equal(DERIV_BOT.name, 'v2deriv scalper');
  assert.equal(DERIV_BOT.magic, 26120302);
  assert.equal(DERIV_LONG_BOT.magic, 26120303);
  assert.equal(IMPROVING_PROFILE.entry, 'M5');
  assert.deepEqual(IMPROVING_PROFILE.trends, ['H1', 'H4']);
  assert.equal(IMPROVING_PROFILE.stop, 'M5');
  assert.equal(IMPROVING_PROFILE.exit, 'M5');
  assert.equal(IMPROVING_PROFILE.timeExit, true);
  assert.equal(IMPROVING_PROFILE.botId, DERIV_IMPROVING_BOT.id);
  assert.equal(SCALP_PROFILE.timeExit, true);
  assert.equal(IMPROVING_DEFAULTS.stochExitMode, 'confirmed-turn');
  assert.equal(IMPROVING_DEFAULTS.maxHoldMinutes, 45);
  assert.equal(DEFAULTS.maxHoldMinutes, 45);
  assert.equal(DEFAULTS.stochExitMode, undefined);
  assert.equal(IMPROVING_DEFAULTS.tzOffsetMinutes, 120);
  assert.equal(IMPROVING_DEFAULTS.sellExit, DEFAULTS.sellExit);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-imp-'));
  await openDatabase({ dataDir });
  const bot = await getBot('crash600-deriv-improving');
  const scalper = await getBot('crash600-deriv');
  assert.equal(bot.name, 'v2deriv scalper improving');
  assert.equal(bot.magic, 26120304);
  assert.equal(scalper.magic, 26120302);
  assert.notEqual(bot.botKey, scalper.botKey);
  await closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('the improving enable flag follows the scalper unless it is set', () => {
  assert.equal(improvingBotEnabled({ DERIV_BOT_ENABLED: 'true' }), true);
  assert.equal(improvingBotEnabled({ DERIV_BOT_ENABLED: 'false' }), false);
  assert.equal(improvingBotEnabled({}), false);
  assert.equal(improvingBotEnabled({ DERIV_BOT_ENABLED: 'true', DERIV_IMPROVING_BOT_ENABLED: 'false' }), false);
  assert.equal(improvingBotEnabled({ DERIV_BOT_ENABLED: 'false', DERIV_IMPROVING_BOT_ENABLED: 'true' }), true);
  assert.equal(improvingBotEnabled({ DERIV_IMPROVING_BOT_ENABLED: '   ' , DERIV_BOT_ENABLED: 'yes' }), true);
});

test('confirmed turn is the only stochastic change, and the scalper rule is untouched', () => {
  const base = { side: 'sell', openedAtMs: 0, barOpenMs: 60_000 };
  assert.equal(stochExit({ ...base, k: 5, kPrev: 3, cfg: DEFAULTS }), true);
  assert.equal(stochExit({ ...base, k: 3, kPrev: 8, cfg: IMPROVING_DEFAULTS }), false);
  assert.equal(stochExit({ ...base, k: 5, kPrev: 3, cfg: IMPROVING_DEFAULTS }), true);
  assert.equal(stochExit({ ...base, k: 4, kPrev: 40, cfg: IMPROVING_DEFAULTS }), false);
  assert.equal(stochExit({ ...base, k: 12, kPrev: 6, cfg: IMPROVING_DEFAULTS }), true);
  assert.equal(stochExit({ ...base, k: 9, kPrev: 9, cfg: IMPROVING_DEFAULTS }), false);
  assert.equal(stochExit({ ...base, k: 8, kPrev: null, cfg: IMPROVING_DEFAULTS }), false);
  assert.equal(stochExit({ ...base, k: 8, openedAtMs: 60_000, kPrev: 4, cfg: IMPROVING_DEFAULTS }), false);
  assert.equal(maxHoldExit(0, 44 * 60 * 1000, IMPROVING_DEFAULTS), false);
  assert.equal(maxHoldExit(0, 45 * 60 * 1000, IMPROVING_DEFAULTS), true);
  assert.equal(maxHoldExit(0, 45 * 60 * 1000, DEFAULTS), true);

  const info = exitReasonInfo('stoch exit', { botId: 'crash600-deriv-improving', net: 1 });
  assert.match(info.label, /turned up/);
  const scalper = exitReasonInfo('stoch exit', { botId: 'crash600-deriv', net: 1 });
  assert.match(scalper.label, /momentum turned/);
  assert.doesNotMatch(scalper.detail, /turned up/);
  const held = exitReasonInfo('max hold', { botId: 'crash600-deriv-improving', net: 1 });
  assert.match(held.label, /45 minutes/);
});

test('spike protection still closes an improving-bot sell', () => {
  const lookback = 20;
  const cfg = { ...IMPROVING_DEFAULTS, spikeTickLookback: lookback };
  let spike = emptySpike(lookback);
  for (let i = 0; i < lookback + 1; i += 1) {
    spike = applySpikeTick({
      spike, price: 100 - i * 0.01, side: 'sell', profit: 1, k1: 50, k2: 50, contractId: 7, cfg,
    }).spike;
  }
  const hit = applySpikeTick({
    spike, price: spike.lastPrice - 5, side: 'sell', profit: 1, k1: 5, k2: 20, contractId: 7, cfg,
  });
  assert.equal(hit.close, true);
  assert.equal(hit.reason, 'in-profit spike at stoch exit');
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

test('the improving bot subscribes to the scalper timeframes', () => {
  assert.deepEqual(boot(IMPROVING_PROFILE, IMPROVING_DEFAULTS), boot(SCALP_PROFILE, DEFAULTS));
  assert.deepEqual(boot(IMPROVING_PROFILE, IMPROVING_DEFAULTS), [300, 3600, 14400]);
});

function forceK(candle, k) {
  const low = Math.min(candle.open, candle.close) - 5;
  const high = low + 10;
  const close = low + (k / 100) * (high - low);
  return { ...candle, high, low, close };
}

function manage(profile, cfg, k, kPrev, ageMin) {
  const now = new Date('2026-06-15T12:00:10.000Z');
  const nowSec = Math.floor(now.getTime() / 1000);
  const g = 300;
  const forming = Math.floor(nowSec / g) * g;
  const bars = downtrend({ n: 8, start: 220, drift: -0.5, step: g, epoch0: forming - 8 * g });
  bars[bars.length - 2] = forceK(bars[bars.length - 2], kPrev);
  bars[bars.length - 1] = forceK(bars[bars.length - 1], k);
  const s = createSession({ cfg, profile, now: () => now });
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
      openedAt: now.getTime() - ageMin * 60 * 1000,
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

test('a falling oversold reading does not close the improving bot, and it still closes on a turn or the 45-minute cap', () => {
  assert.equal(manage(IMPROVING_PROFILE, IMPROVING_DEFAULTS, 4, 8, 10).length, 0);
  assert.equal(manage(IMPROVING_PROFILE, IMPROVING_DEFAULTS, 5, 40, 10).length, 0);
  const turned = manage(IMPROVING_PROFILE, IMPROVING_DEFAULTS, 14, 6, 10);
  assert.equal(turned.length, 1);
  assert.equal(turned[0].passthrough.reason, 'stoch exit');
  const timed = manage(IMPROVING_PROFILE, IMPROVING_DEFAULTS, 50, 40, 50);
  assert.equal(timed.length, 1);
  assert.equal(timed[0].passthrough.reason, 'max hold');
});

test('the original scalper still closes when %K merely touches 10', () => {
  const sells = manage(SCALP_PROFILE, DEFAULTS, 5, 3, 10);
  assert.equal(sells.length, 1);
  assert.equal(sells[0].passthrough.reason, 'stoch exit');
});
