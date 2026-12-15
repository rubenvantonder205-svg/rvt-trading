import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareScalpers, exitBucket } from '../src/compare.mjs';
import { insertTrade, saveHeartbeat } from '../src/db.mjs';
import { sharedDerivAccount } from '../src/overview.mjs';
import { startServer } from '../src/server.mjs';

function row(over) {
  return {
    deal_ticket: over.t,
    bot_id: over.bot,
    symbol: 'Crash 600 Index',
    side: 'sell',
    open_price: 21000,
    close_price: 21000 - over.pips,
    net: over.net,
    duration_sec: over.hold,
    exit_reason: over.reason,
    close_time: over.at,
    open_time: over.at,
  };
}

test('exit buckets keep a spike out of the stochastic count', () => {
  assert.equal(exitBucket('stoch exit'), 'stochastic');
  assert.equal(exitBucket('stop loss'), 'stop');
  assert.equal(exitBucket('max hold'), 'time');
  assert.equal(exitBucket('in-profit spike at stoch exit'), 'spike');
  assert.equal(exitBucket('hard spike cap'), 'spike');
  assert.equal(exitBucket('manual close'), 'other');
});

test('compare is side by side, and an empty improving bot stays empty', () => {
  const trades = [
    row({ t: 'a', bot: 'crash600-deriv', net: 2, pips: 10, hold: 600, reason: 'stoch exit', at: '2026-12-14T08:00:00.000Z' }),
    row({ t: 'b', bot: 'crash600-deriv', net: -1, pips: -4, hold: 1200, reason: 'stop loss', at: '2026-12-14T09:00:00.000Z' }),
    row({ t: 'c', bot: 'crash600-deriv', net: 0.5, pips: 3, hold: 300, reason: 'hard spike cap', at: '2026-12-14T10:00:00.000Z' }),
    row({ t: 'd', bot: 'crash600-deriv-long', net: 9, pips: 40, hold: 9999, reason: 'stoch exit', at: '2026-12-14T11:00:00.000Z' }),
  ];
  const out = compareScalpers(trades);
  assert.equal(out.improvingEmpty, true);
  assert.equal(out.scalperEmpty, false);
  assert.equal(out.improving.trades, 0);
  assert.equal(out.improving.curve.length, 0);
  assert.equal(out.improving.best, null);
  assert.equal(out.scalper.trades, 3);
  assert.equal(out.scalper.wins, 2);
  assert.equal(out.scalper.losses, 1);
  assert.equal(out.scalper.net, 1.5);
  assert.equal(out.scalper.avgPnl, 0.5);
  assert.equal(out.scalper.avgPips, 3);
  assert.equal(out.scalper.best.dealTicket, 'a');
  assert.equal(out.scalper.worst.dealTicket, 'b');
  assert.deepEqual(out.scalper.curve.map((point) => point.cum), [2, 1, 1.5]);
  const byId = Object.fromEntries(out.scalper.breakdown.map((bucket) => [bucket.id, bucket.count]));
  assert.equal(byId.stochastic, 1);
  assert.equal(byId.stop, 1);
  assert.equal(byId.spike, 1);
  assert.equal(byId.time, 0);
  assert.equal(out.scalper.trades, 3);
});

test('three Deriv heartbeats share one balance', () => {
  const shared = sharedDerivAccount([
    { id: 'crash600-deriv', kind: 'deriv', balance: 2500, floating: 1, ageSeconds: 4, currency: 'USD' },
    { id: 'crash600-deriv-long', kind: 'deriv', balance: 2500, floating: 2, ageSeconds: 3, currency: 'USD' },
    { id: 'crash600-deriv-improving', kind: 'deriv', balance: 2500, floating: 4, ageSeconds: 9, currency: 'USD' },
  ]);
  assert.equal(shared.balance, 2500);
  assert.equal(shared.floating, 7);
  assert.equal(shared.equity, 2507);
  assert.deepEqual(shared.botIds, ['crash600-deriv', 'crash600-deriv-long', 'crash600-deriv-improving']);
});

test('/api/compare is the two scalpers only', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-compare-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = 'http://127.0.0.1:' + running.port;
  try {
    assert.equal((await fetch(base + '/api/compare')).status, 401);
    const setup = await fetch(base + '/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'c@example.com', password: 'compare-pass-1', confirm: 'compare-pass-1' }),
    });
    const cookie = (setup.headers.get('set-cookie') || '').split(';')[0];
    const deal = (id, botId, net, reason) => insertTrade({
      deal_ticket: id, position_id: id, symbol: 'Crash 600 Index', side: 'sell', volume: 1,
      open_time: '2026-12-14T08:00:00.000Z', close_time: '2026-12-14T09:00:00.000Z',
      open_price: 200, close_price: 190, profit: net, swap: 0, commission: 0, net,
      duration_sec: 3600, exit_reason: reason, magic: '26120304', comment: '', bot_id: botId,
    });
    await deal('s', 'crash600-deriv', 1.25, 'max hold');
    await deal('i', 'crash600-deriv-improving', -0.5, 'stoch exit');
    await saveHeartbeat('crash600-deriv', { source: 'deriv', balance: 2500, equity: 2500, currency: 'USD', positions: [] });
    await saveHeartbeat('crash600-deriv-long', { source: 'deriv', balance: 2500, equity: 2502, currency: 'USD', positions: [] });
    await saveHeartbeat('crash600-deriv-improving', { source: 'deriv', balance: 2500, equity: 2501, currency: 'USD', positions: [] });

    const body = await (await fetch(base + '/api/compare', { headers: { cookie } })).json();
    assert.equal(body.scalper.trades, 1);
    assert.equal(body.scalper.net, 1.25);
    assert.equal(body.improving.trades, 1);
    assert.equal(body.improving.net, -0.5);
    assert.equal(body.improving.name, 'v2deriv scalper improving');
    assert.equal(body.improving.breakdown.find((b) => b.id === 'stochastic').count, 1);
    assert.equal(body.improvingEmpty, false);

    const overview = await (await fetch(base + '/api/overview', { headers: { cookie } })).json();
    assert.equal(overview.sharedAccount.balance, 2500);
    assert.equal(overview.sharedAccount.floating, 0);
    assert.deepEqual(overview.sharedAccount.botIds.sort(), ['crash600-deriv', 'crash600-deriv-improving', 'crash600-deriv-long']);

    const page = await (await fetch(base + '/')).text();
    const app = await (await fetch(base + '/app.js')).text();
    const css = await (await fetch(base + '/styles.css')).text();
    assert.match(page, /data-nav="compare"/);
    assert.match(app, /improving-crest\.svg/);
    assert.match(app, /#\/compare/);
    assert.match(app, /cx-full/);
    assert.match(app, /vertTouchDrag: false/);
    assert.match(css, /touch-action: pan-y/);
    assert.match(css, /\.chart-stage/);
    const crest = await fetch(base + '/brand/improving-crest.svg');
    assert.equal(crest.status, 200);
    assert.match(await crest.text(), /v2deriv scalper improving/);
    assert.ok((await (await fetch(base + '/brand/improving-crest.svg')).arrayBuffer()).byteLength < 8000);
  } finally {
    await running.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
