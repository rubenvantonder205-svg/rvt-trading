import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { closeDatabase, getBot, insertTrade, openDatabase, saveHeartbeat } from '../src/db.mjs';
import { sharedDerivAccount } from '../src/overview.mjs';
import { botStatsPayload } from '../src/bot-stats.mjs';
import { startServer } from '../src/server.mjs';

test('seeded display names stick, and an old scalper name is renamed without touching magic', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-names-'));
  await openDatabase({ dataDir });
  const scalper = await getBot('crash600-deriv');
  const long = await getBot('crash600-deriv-long');
  assert.equal(scalper.name, 'v2deriv scalper');
  assert.equal(scalper.magic, 26120302);
  assert.equal(long.name, 'v2deriv long trader');
  assert.equal(long.magic, 26120303);
  await closeDatabase();

  const client = createClient({ url: `file:${path.resolve(dataDir, 'app.db')}` });
  await client.execute({
    sql: 'UPDATE bots SET name = ? WHERE id = ?',
    args: ['Crash 600 V2 (Deriv)', 'crash600-deriv'],
  });
  client.close();
  await openDatabase({ dataDir });
  const renamed = await getBot('crash600-deriv');
  assert.equal(renamed.name, 'v2deriv scalper');
  assert.equal(renamed.magic, 26120302);
  await closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('shared Deriv balance is counted once', () => {
  const shared = sharedDerivAccount([
    { id: 'crash600', kind: 'mt5', balance: 10000, floating: 1, ageSeconds: 2, currency: 'USD' },
    { id: 'crash600-deriv', kind: 'deriv', balance: 1000, floating: 2, ageSeconds: 5, currency: 'USD' },
    { id: 'crash600-deriv-long', kind: 'deriv', balance: 1000, floating: 3, ageSeconds: 1, currency: 'USD' },
  ]);
  assert.equal(shared.balance, 1000);
  assert.equal(shared.floating, 5);
  assert.equal(shared.equity, 1005);
  assert.deepEqual(shared.botIds, ['crash600-deriv', 'crash600-deriv-long']);
});

test('bot stats stay on that bot: wins, pips, open trades, last exits', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');
  const bot = { id: 'crash600-deriv-long', name: 'v2deriv long trader', broker: 'Deriv', symbol: 'Crash 600 Index', magic: 26120303, tradingEnabled: true };
  const trades = [
    { deal_ticket: 'L1', bot_id: 'crash600-deriv-long', symbol: 'Crash 600 Index', side: 'sell', open_price: 21000, close_price: 20990, net: 1.2, close_time: '2026-12-14T11:00:00.000Z', open_time: '2026-12-14T08:00:00.000Z', exit_reason: 'stoch exit' },
    { deal_ticket: 'L2', bot_id: 'crash600-deriv-long', symbol: 'Crash 600 Index', side: 'sell', open_price: 21000, close_price: 21010, net: -0.4, close_time: '2026-12-14T10:00:00.000Z', open_time: '2026-12-14T06:00:00.000Z', exit_reason: 'stop loss' },
    { deal_ticket: 'S1', bot_id: 'crash600-deriv', symbol: 'Crash 600 Index', side: 'sell', open_price: 100, close_price: 90, net: 50, close_time: '2026-12-14T09:00:00.000Z', exit_reason: 'max hold' },
  ];
  const heartbeat = {
    received_at: now - 1000,
    body: {
      source: 'deriv',
      balance: 1000,
      equity: 1001.5,
      currency: 'USD',
      margin: 1,
      positions: [{ ticket: 9, symbol: 'Crash 600 Index', side: 'sell', price_open: 21020, price_current: 21000, profit: 1.5, time: '2026-12-14T11:30:00.000Z' }],
    },
  };
  const out = botStatsPayload({ bot, heartbeat, trades, now });
  assert.equal(out.balance, 1000);
  assert.equal(out.margin.applies, false);
  assert.equal(out.stats.trades, 2);
  assert.equal(out.stats.wins, 1);
  assert.equal(out.stats.losses, 1);
  assert.equal(out.stats.winRate, 0.5);
  assert.equal(out.stats.net, 0.8);
  assert.equal(out.stats.pips, 0);
  assert.equal(out.trades.length, 2);
  assert.equal(out.trades[0].dealTicket, 'L1');
  assert.match(out.trades[0].exit.label, /H1/);
  assert.match(out.trades[1].exit.label, /Stop loss/);
  assert.equal(out.openTrades.length, 1);
  assert.equal(out.openTrades[0].pips, 20);
  assert.equal(out.trades.some((row) => row.dealTicket === 'S1'), false);
});

test('/api/bot-stats is one bot, and the overview does not add the shared balance twice', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-stats-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = 'http://127.0.0.1:' + running.port;
  try {
    assert.equal((await fetch(base + '/api/bot-stats?bot=crash600-deriv-long')).status, 401);
    const setup = await fetch(base + '/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 's@example.com', password: 'stats-pass-1', confirm: 'stats-pass-1' }),
    });
    const cookie = (setup.headers.get('set-cookie') || '').split(';')[0];
    const bots = await (await fetch(base + '/api/bots', { headers: { cookie } })).json();
    const names = Object.fromEntries(bots.bots.map((bot) => [bot.id, bot]));
    assert.equal(names['crash600-deriv'].name, 'v2deriv scalper');
    assert.equal(names['crash600-deriv'].magic, 26120302);
    assert.equal(names['crash600-deriv-long'].name, 'v2deriv long trader');
    assert.equal(names['crash600-deriv-long'].magic, 26120303);

    await saveHeartbeat('crash600-deriv', { source: 'deriv', balance: 2500, equity: 2501, currency: 'USD', positions: [] });
    await saveHeartbeat('crash600-deriv-long', { source: 'deriv', balance: 2500, equity: 2504, currency: 'USD', positions: [{ ticket: 3, symbol: 'Crash 600 Index', side: 'sell', price_open: 100, price_current: 90, profit: 4, time: '2026-12-14T11:00:00.000Z' }] });
    const deal = (id, botId, net, reason) => insertTrade({
      deal_ticket: id, position_id: id, symbol: 'Crash 600 Index', side: 'sell', volume: 1,
      open_time: '2026-12-14T08:00:00.000Z', close_time: '2026-12-14T10:00:00.000Z',
      open_price: 200, close_price: 190, profit: net, swap: 0, commission: 0, net,
      duration_sec: 7200, exit_reason: reason, magic: botId === 'crash600-deriv' ? '26120302' : '26120303',
      comment: '', bot_id: botId,
    });
    await deal('a', 'crash600-deriv', 1, 'max hold');
    await deal('b', 'crash600-deriv-long', 2, 'stoch exit');

    const stats = await (await fetch(base + '/api/bot-stats?bot=crash600-deriv-long', { headers: { cookie } })).json();
    assert.equal(stats.bot.name, 'v2deriv long trader');
    assert.equal(stats.balance, 2500);
    assert.equal(stats.stats.trades, 1);
    assert.equal(stats.stats.wins, 1);
    assert.equal(stats.stats.net, 2);
    assert.equal(stats.trades[0].dealTicket, 'b');
    assert.match(stats.trades[0].exit.detail, /H1/);
    assert.equal(stats.openTrades.length, 1);
    assert.equal(stats.margin.applies, false);

    const other = await (await fetch(base + '/api/bot-stats?bot=crash600-deriv', { headers: { cookie } })).json();
    assert.equal(other.stats.trades, 1);
    assert.equal(other.trades[0].dealTicket, 'a');
    assert.match(other.trades[0].exit.label, /45 minutes/);

    const overview = await (await fetch(base + '/api/overview', { headers: { cookie } })).json();
    assert.equal(overview.sharedAccount.balance, 2500);
    assert.ok(overview.sharedAccount.botIds.includes('crash600-deriv-long'));
    const longCard = overview.accounts.find((row) => row.id === 'crash600-deriv-long');
    assert.equal(longCard.name, 'v2deriv long trader');
    assert.equal(longCard.shared, true);
    assert.equal(longCard.balance, 2500);

    const page = await (await fetch(base + '/app.js')).text();
    const css = await (await fetch(base + '/styles.css')).text();
    assert.match(page, /long-trader-crest\.svg/);
    assert.match(page, /deriv-bot-badge\.webp/);
    assert.match(page, /#\/bots\//);
    assert.match(css, /gold-filigree\.svg/);
    assert.match(css, /prefers-reduced-motion/);
    assert.match(css, /gold-veil/);
    const crest = await fetch(base + '/brand/long-trader-crest.svg');
    const filigree = await fetch(base + '/brand/gold-filigree.svg');
    assert.equal(crest.status, 200);
    assert.equal(filigree.status, 200);
    assert.ok((await crest.arrayBuffer()).byteLength < 8000);
    assert.ok((await filigree.arrayBuffer()).byteLength < 8000);
  } finally {
    await running.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
