import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { saveHeartbeat, insertTrade, listBots, createBot } from '../src/db.mjs';
import { pipsCaught, PIPS_TOOLTIP } from '../src/pips.mjs';
import { marginFor, overviewPayload } from '../src/overview.mjs';

test('pips caught: sell gains when price falls, buy gains when price rises', () => {
  assert.equal(pipsCaught('sell', 21039.703, 20988.853), 50.85);
  assert.equal(pipsCaught('sell', 20860.223, 20883.217), -22.994);
  assert.equal(pipsCaught('buy', 100, 112.5), 12.5);
  assert.equal(pipsCaught('buy', 100, 97.25), -2.75);
  assert.equal(pipsCaught('SELL', '200', '190'), 10);
  assert.equal(pipsCaught('sell', 100, 100), 0);
});

test('pips caught: missing or zero prices give null, not a made-up number', () => {
  assert.equal(pipsCaught('sell', null, 100), null);
  assert.equal(pipsCaught('sell', 100, undefined), null);
  assert.equal(pipsCaught('sell', 100, 0), null);
  assert.equal(pipsCaught('buy', 'abc', 100), null);
  assert.match(PIPS_TOOLTIP, /Sell: open price/);
});

test('margin: MT5 uses what the heartbeat reports, Deriv is n/a', () => {
  const mt5 = marginFor({ id: 'crash600' }, { body: { margin: 12.5, margin_free: 9987.5 } });
  assert.deepEqual([mt5.applies, mt5.margin, mt5.marginFree], [true, 12.5, 9987.5]);
  const none = marginFor({ id: 'smash' }, null);
  assert.equal(none.margin, null);
  const unreported = marginFor({ id: 'smash' }, { body: { balance: 5 } });
  assert.equal(unreported.margin, null);
  assert.match(unreported.note, /does not report margin/);
  const deriv = marginFor({ id: 'crash600-deriv' }, { body: { source: 'deriv', margin: 1, margin_free: 9999 } });
  assert.equal(deriv.applies, false);
  assert.equal(deriv.margin, null);
  assert.equal(deriv.marginFree, null);
});

test('overview: open trades get current price and pips, closed trades get pips', async () => {
  const now = Date.now();
  const bots = [
    { id: 'crash600', name: 'MT5 Crash', broker: 'Deriv', symbol: 'Crash 600 Index', tradingEnabled: true },
    { id: 'smash', name: 'SMASH', broker: 'Space Markets', symbol: 'SMASH 500/800/1000', tradingEnabled: true },
    { id: 'crash600-deriv', name: 'Deriv bot', broker: 'Deriv', symbol: 'Crash 600 Index', tradingEnabled: true },
  ];
  const heartbeats = new Map([
    ['crash600', { received_at: now - 1000, body: { balance: 10000, equity: 10000.4, margin: 3, margin_free: 9997, positions: [
      { ticket: 99, symbol: 'Crash 600 Index', side: 'sell', volume: 0.2, price_open: 21000, time: new Date(now - 60000).toISOString(), profit: 0.4 },
    ] } }],
    ['crash600-deriv', { received_at: now - 1000, body: { source: 'deriv', balance: 9999, equity: 9999.5, margin: 1, margin_free: 9999, positions: [
      { ticket: 7, symbol: 'Crash 600 Index', side: 'sell', price_open: 21010, price_current: 21004, stake: 1, time: new Date(now - 30000).toISOString(), profit: 0.5 },
    ] } }],
  ]);
  let calls = 0;
  const source = { async get(code, g) { calls += 1; assert.equal(code, 'CRASH600'); assert.equal(g, 60); return { candles: [{ close: 20990 }] }; } };
  const trades = [
    { deal_ticket: 'a', bot_id: 'crash600-deriv', symbol: 'Crash 600 Index', side: 'sell', open_price: 21039.703, close_price: 20988.853, net: 0.22, close_time: '2026-12-13T15:50:00.304Z' },
    { deal_ticket: 'b', bot_id: 'crash600-deriv', symbol: 'Crash 600 Index', side: 'sell', open_price: 20860.223, close_price: 20883.217, net: -0.13, close_time: '2026-12-14T10:07:09.162Z' },
  ];
  const out = await overviewPayload({ bots, heartbeats, trades, source, now });
  assert.equal(calls, 1);
  assert.equal(out.accounts.length, 3);
  const byId = Object.fromEntries(out.accounts.map((a) => [a.id, a]));
  assert.equal(byId.crash600.margin.margin, 3);
  assert.equal(byId.crash600.margin.marginFree, 9997);
  assert.equal(byId.smash.margin.margin, null);
  assert.equal(byId['crash600-deriv'].margin.applies, false);
  const mt5 = out.openTrades.find((t) => t.botId === 'crash600');
  assert.equal(mt5.currentPrice, 20990);
  assert.equal(mt5.currentSource, 'feed');
  assert.equal(mt5.pips, 10);
  assert.match(mt5.openLabel, /\d/);
  const deriv = out.openTrades.find((t) => t.botId === 'crash600-deriv');
  assert.equal(deriv.currentPrice, 21004);
  assert.equal(deriv.currentSource, 'bot');
  assert.equal(deriv.pips, 6);
  assert.equal(out.recentClosed[0].dealTicket, 'b');
  assert.equal(out.recentClosed[0].pips, -22.994);
  assert.equal(out.recentClosed[1].pips, 50.85);
});

test('overview: offline bots show no open trades, and a feed failure leaves pips blank', async () => {
  const now = Date.now();
  const bots = [{ id: 'crash600', name: 'MT5', broker: 'Deriv', symbol: 'Crash 600 Index', tradingEnabled: true }];
  const body = { balance: 1, positions: [{ ticket: 1, side: 'sell', price_open: 100, profit: 0 }] };
  const stale = await overviewPayload({ bots, heartbeats: new Map([['crash600', { received_at: now - 600_000, body }]]), trades: [], source: null, now });
  assert.equal(stale.openTrades.length, 0);
  assert.equal(stale.accounts[0].online, false);
  const failing = { async get() { throw new Error('down'); } };
  const out = await overviewPayload({ bots, heartbeats: new Map([['crash600', { received_at: now, body }]]), trades: [], source: failing, now });
  assert.equal(out.openTrades.length, 1);
  assert.equal(out.openTrades[0].currentPrice, null);
  assert.equal(out.openTrades[0].pips, null);
});

test('/api/overview needs login and returns the per-bot cards', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb8-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = 'http://127.0.0.1:' + running.port;
  try {
    const anon = await fetch(base + '/api/overview');
    assert.equal(anon.status, 401);
    const setup = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@example.com', password: 'overview-pass-1', confirm: 'overview-pass-1' }) });
    assert.equal(setup.status, 201);
    const cookie = (setup.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('rvt_session='));
    await saveHeartbeat('crash600', { balance: 10000, equity: 10000, margin: 0, margin_free: 10000, currency: 'USD', positions: [] });
    await saveHeartbeat('crash600-deriv', { source: 'deriv', balance: 9999.96, equity: 9999.96, margin: 0, margin_free: 9999.96, positions: [] });
    await insertTrade({ deal_ticket: 'x1', position_id: '1', symbol: 'Crash 600 Index', side: 'sell', volume: 1, open_time: '2026-12-13T15:40:00.000Z', close_time: '2026-12-13T15:50:00.304Z', open_price: 21039.703, close_price: 20988.853, profit: 0.22, swap: 0, commission: 0, net: 0.22, duration_sec: 600, exit_reason: 'x', magic: '26120302', comment: '', bot_id: 'crash600-deriv' });
    const res = await fetch(base + '/api/overview', { headers: { cookie } });
    assert.equal(res.status, 200);
    const data = await res.json();
    const ids = data.accounts.map((a) => a.id);
    for (const id of ['crash600', 'smash', 'crash600-deriv']) assert.ok(ids.includes(id), id);
    const mt5 = data.accounts.find((a) => a.id === 'crash600');
    assert.equal(mt5.balance, 10000);
    assert.equal(mt5.margin.margin, 0);
    assert.equal(mt5.margin.marginFree, 10000);
    assert.equal(data.accounts.find((a) => a.id === 'crash600-deriv').margin.applies, false);
    assert.equal(data.recentClosed[0].pips, 50.85);
    const hist = await fetch(base + '/api/history?bot=all', { headers: { cookie } });
    const h = await hist.json();
    assert.equal(h.trades[0].pips, 50.85);
  } finally {
    await running.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
