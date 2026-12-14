import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveHeartbeat, insertTrade } from '../src/db.mjs';
import { breakdownByReason, classify, exitReasonInfo, rejectionText, statsByBot, statsFor, summarize, tooSoon } from '../src/insights.mjs';
import { createFollowupService } from '../src/followup.mjs';

const row = (o) => ({ deal_ticket: String(o.t), bot_id: o.bot || 'crash600-deriv', symbol: 'Crash 600 Index', side: 'sell', open_price: 21000, close_price: 20990, net: 0, duration_sec: 600, exit_reason: 'stoch exit', close_time: '2026-12-14T10:00:00.000Z', ...o });

test('win / loss / breakeven by net, with averages and profit factor', () => {
  assert.equal(classify(0.01), 'win');
  assert.equal(classify(-0.01), 'loss');
  assert.equal(classify(0), 'breakeven');
  const s = summarize([row({ t: 1, net: 0.30 }), row({ t: 2, net: 0.10 }), row({ t: 3, net: -0.20 }), row({ t: 4, net: 0 }), row({ t: 5, net: -0.10, duration_sec: 1200 })]);
  assert.equal(s.trades, 5);
  assert.deepEqual([s.wins, s.losses, s.breakeven], [2, 2, 1]);
  assert.equal(s.winRate, 0.4);
  assert.equal(s.avgWin, 0.2);
  assert.equal(s.avgLoss, -0.15);
  assert.equal(s.net, 0.1);
  assert.equal(s.profitFactor, 1.33);
  assert.equal(s.avgHoldSec, Math.round((600 * 4 + 1200) / 5));
  assert.equal(s.best.dealTicket, '1');
  assert.equal(s.worst.dealTicket, '3');
  const none = summarize([]);
  assert.equal(none.trades, 0);
  assert.equal(none.winRate, null);
  assert.equal(none.best, null);
  const allWins = summarize([row({ t: 1, net: 1 })]);
  assert.equal(allWins.profitFactor, null);
  assert.equal(allWins.profitFactorInfinite, true);
});

test('today uses the South African day; stats split per bot and combined', () => {
  const now = Date.parse('2026-12-14T21:30:00Z'); // 23:30 SAST on the 14th
  const rows = [
    row({ t: 1, net: 1, close_time: '2026-12-14T09:00:00Z' }),
    row({ t: 2, net: -1, close_time: '2026-12-14T21:59:00Z', bot: 'crash600' }), // 23:59 SAST, still the 14th
    row({ t: 3, net: 2, close_time: '2026-12-14T22:01:00Z' }), // 00:01 SAST on the 15th: not today
    row({ t: 4, net: 5, close_time: '2026-12-13T10:00:00Z' }),
  ];
  const all = statsFor(rows, now);
  assert.equal(all.today.trades, 2);
  assert.equal(all.all.trades, 4);
  const by = statsByBot([{ id: 'crash600' }, { id: 'crash600-deriv' }, { id: 'smash' }], rows, now);
  assert.equal(by.bots.crash600.all.trades, 1);
  assert.equal(by.bots['crash600-deriv'].all.trades, 3);
  assert.equal(by.bots['crash600-deriv'].today.trades, 1);
  assert.equal(by.bots.smash.all.trades, 0);
  assert.equal(by.all.all.net, 7);
});

test('exit reasons are mapped to plain words', () => {
  const d = (reason, net = 0.1) => exitReasonInfo(reason, { botId: 'crash600-deriv', net });
  assert.equal(d('stoch exit').label, 'Stochastic exit: momentum turned');
  assert.match(d('hard spike cap').label, /5 spikes/);
  assert.match(d('spike with fading stoch').label, /Spike exit/);
  assert.match(d('in-profit spike at stoch exit').label, /Spike exit/);
  assert.match(d('max hold').label, /45 minutes/);
  assert.equal(d('stop loss').label, 'Stop loss hit');
  assert.match(d('manual close').label, /by hand/);
  assert.match(d('daily loss cap').label, /Daily loss cap/);
  // "expert" on the Deriv bot is the fallback when the bot sent no close request
  assert.match(d('expert', -0.13).label, /Stop loss, closed by Deriv/);
  assert.match(d('expert', 0.2).label, /without a bot rule/);
  assert.equal(exitReasonInfo('expert', { botId: 'crash600' }).label, 'Closed by the EA (rule not recorded)');
  assert.equal(exitReasonInfo('take profit', { botId: 'smash' }).label, 'Take profit hit');
  assert.equal(exitReasonInfo('', {}).label, 'Closed by the bot (rule not recorded)');
  assert.equal(exitReasonInfo('Not reported', {}).label, 'Closed by the bot (rule not recorded)');
  assert.equal(exitReasonInfo('weird thing', { botId: 'crash600-deriv' }).label, 'Closed by the bot (rule not recorded)');
  const groups = breakdownByReason([row({ t: 1, net: 1 }), row({ t: 2, net: -1 }), row({ t: 3, net: 2, exit_reason: 'max hold' })]);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].winRate, 0.5);
  assert.equal(groups[0].net, 0);
  assert.match(rejectionText('alignment'), /lined up/);
  assert.match(rejectionText('stop: stop inside the broker minimum'), /stop-loss could not be placed/);
});

test('closed too soon: sell exit at 20990, price keeps falling', () => {
  const c = (high, low, close) => ({ time: 0, open: close, high, low, close });
  const kept = tooSoon({ side: 'sell', closePrice: 20990, candles: [c(20991, 20980, 20982), c(20985, 20970, 20972)] });
  assert.equal(kept.verdict, 'too_soon');
  assert.equal(kept.missedPips, 20);
  assert.equal(kept.endPips, 18);
  assert.match(kept.label, /Missed \+20\.00 pips/);
  const reversed = tooSoon({ side: 'sell', closePrice: 20990, candles: [c(21030, 20988, 21020)] });
  assert.equal(reversed.verdict, 'good_exit');
  assert.equal(reversed.reversedPips, 40);
  const mixed = tooSoon({ side: 'sell', closePrice: 20990, candles: [c(20990, 20980, 20981), c(20995, 20985, 20993)] });
  assert.equal(mixed.verdict, 'mixed');
  const flat = tooSoon({ side: 'sell', closePrice: 20990, candles: [c(20992, 20988, 20990)] });
  assert.equal(flat.verdict, 'flat');
  const buy = tooSoon({ side: 'buy', closePrice: 100, candles: [c(112, 99, 110)] });
  assert.equal(buy.verdict, 'too_soon');
  assert.equal(buy.missedPips, 12);
  assert.equal(tooSoon({ side: 'sell', closePrice: 100, candles: [] }).verdict, 'unknown');
});

test('follow-up service caches finished windows, skips symbols with no feed', async () => {
  let fetches = 0;
  const saved = new Map();
  const closeIso = '2026-12-14T10:00:00.000Z';
  const closeSec = Date.parse(closeIso) / 1000;
  const clock = { now: closeSec * 1000 + 3 * 3600 * 1000 };
  const fetchImpl = async (symbol, start, end) => {
    fetches += 1;
    assert.equal(symbol, 'CRASH600');
    assert.ok(start >= closeSec && start - closeSec < 60);
    assert.ok(end <= closeSec + 2700);
    if (clock.now >= (closeSec + 2760) * 1000) assert.equal(end, closeSec + 2700);
    return [{ time: start, open: 1, high: 20991, low: 20970, close: 20972 }];
  };
  const store = { async get(t) { return new Map(t.filter((x) => saved.has(x)).map((x) => [x, saved.get(x)])); }, async save(t, b) { saved.set(t, b); } };
  const svc = createFollowupService({ fetchImpl, store, now: () => clock.now });
  const trade = row({ t: 'a1', close_price: 20990, close_time: closeIso });
  const first = await svc.get(trade);
  assert.equal(first.status, 'done');
  assert.equal(first.verdict, 'too_soon');
  await svc.get(trade);
  assert.equal(fetches, 1);
  assert.ok(saved.has('a1'));
  const fresh = createFollowupService({ fetchImpl, store, now: () => clock.now });
  assert.equal((await fresh.get(trade)).verdict, 'too_soon');
  assert.equal(fetches, 1, 'second service instance reads the saved result');
  const smash = await svc.get(row({ t: 's1', symbol: 'SMASH 500/800/1000', bot: 'smash' }));
  assert.equal(smash.status, 'no_feed');
  assert.equal(smash.label, '—');
  assert.equal(fetches, 1);
  // still inside the 45 minutes: partial, not saved
  clock.now = closeSec * 1000 + 10 * 60 * 1000;
  const partial = await svc.get(row({ t: 'p1', close_price: 20990, close_time: closeIso }));
  assert.equal(partial.status, 'partial');
  assert.equal(saved.has('p1'), false);
  const failing = createFollowupService({ fetchImpl: async () => { throw new Error('down'); }, store: null, now: () => clock.now });
  assert.equal((await failing.get(row({ t: 'f1', close_time: closeIso }))).status, 'error');
});

test('/api/insights needs login and returns stats, readable reasons and rejections', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb9-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = 'http://127.0.0.1:' + running.port;
  try {
    assert.equal((await fetch(base + '/api/insights')).status, 401);
    assert.equal((await fetch(base + '/api/overview')).status, 401);
    const setup = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'i@example.com', password: 'insights-pass-1', confirm: 'insights-pass-1' }) });
    const cookie = (setup.headers.get('set-cookie') || '').split(';')[0];
    const deal = (t, net, reason, close) => insertTrade({ deal_ticket: t, position_id: t, symbol: 'SMASH 500/800/1000', side: 'sell', volume: 1, open_time: '2026-01-01T10:00:00Z', close_time: close, open_price: 100, close_price: 90, profit: net, swap: 0, commission: 0, net, duration_sec: 300, exit_reason: reason, magic: '26121101', comment: '', bot_id: 'smash' });
    await deal('t1', 1, 'expert', '2026-01-01T11:00:00Z');
    await deal('t2', -2, 'stop loss', '2026-01-01T12:00:00Z');
    await saveHeartbeat('crash600-deriv', { source: 'deriv', notice: 'The daily cap was hit.', rejections: [{ at: '2026-12-14T10:00:00Z', reason: 'alignment', bar: 1 }, { at: '2026-12-14T10:05:00Z', reason: 'trade cap', bar: 2 }], positions: [] });
    const get = async (q) => (await fetch(base + '/api/insights' + q, { headers: { cookie } }));
    const res = await get('?bot=smash');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.stats.all.trades, 2);
    assert.equal(data.stats.all.wins, 1);
    assert.equal(data.trades[0].dealTicket, 't2');
    assert.equal(data.trades[0].exit.label, 'Stop loss hit');
    assert.equal(data.trades[1].exit.label, 'Closed by the EA (rule not recorded)');
    assert.equal(data.trades[0].pips, 10);
    assert.equal(data.trades[0].followup.label, '—');
    assert.match(data.trades[0].closeLabel, /SAST$/);
    assert.equal(data.deriv, null);
    assert.equal(data.best.dealTicket, 't1');
    assert.equal(data.worst.dealTicket, 't2');
    const all = await (await get('?bot=all')).json();
    assert.equal(all.deriv.notice, 'The daily cap was hit.');
    assert.equal(all.deriv.rejections[0].reason, 'trade cap');
    assert.match(all.deriv.rejections[1].text, /lined up/);
    assert.equal((await get('?bot=nope')).status, 404);
    const ov = await (await fetch(base + '/api/overview', { headers: { cookie } })).json();
    assert.equal(ov.stats.bots.smash.all.trades, 2);
    assert.equal(ov.stats.all.all.net, -1);
  } finally {
    await running.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('overview margin level: equity / margin, blank when no margin is used', async () => {
  const { marginLevelOf } = await import('../src/overview.mjs');
  assert.equal(marginLevelOf({ applies: true, margin: 50 }, 10000), 20000);
  assert.equal(marginLevelOf({ applies: true, margin: 0 }, 10000), null);
  assert.equal(marginLevelOf({ applies: false, margin: null }, 10000), null);
});
