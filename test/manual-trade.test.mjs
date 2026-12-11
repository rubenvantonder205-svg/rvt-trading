import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDerivBot, startServer } from '../src/server.mjs';
import { getBotState, listTrades } from '../src/db.mjs';
import { startDerivBot } from '../src/deriv/bot.mjs';
import { downtrend } from './candles.mjs';

const TOKEN = 'manual-test-token';
const APP_ID = 'manual-test-app';
const OTP = 'manual-test-otp';

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); } };
}

function series(nowSec, step, n, start, drift) {
  const forming = Math.floor(nowSec / step) * step;
  const closed = downtrend({ n, start, drift, step, epoch0: forming - n * step });
  const last = closed[closed.length - 1].close;
  return [...closed, { epoch: forming, open: last, high: last + 0.2, low: last - 0.05, close: last }];
}

async function waitFor(fn, label) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < 4000) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('timed out waiting for ' + label + ': ' + JSON.stringify(last));
}

// A rising market, so the v2.00 bot itself never enters a sell.
async function rig({ account = 'demo', allowLive = false, allowBuy = false } = {}) {
  let clock = new Date('2026-06-15T12:00:10.000Z');
  const nowSec = () => Math.floor(clock.getTime() / 1000);
  const m5 = series(nowSec(), 300, 90, 200, 0.8);
  const h1 = series(nowSec(), 3600, 90, 200, 1.2);
  const h4 = series(nowSec(), 14400, 90, 200, 2);
  const quote = m5[m5.length - 1].close;
  const sent = [];
  let socket = null;
  let nextContract = 555000;
  const live = new Map();

  function deliver(payload) {
    const event = new Event('message');
    event.data = JSON.stringify(payload);
    socket.dispatchEvent(event);
  }

  function repliesFor(msg) {
    const echo = { echo_req: msg, req_id: msg.req_id };
    if (msg.active_symbols) {
      return [{ ...echo, msg_type: 'active_symbols', active_symbols: [{ underlying_symbol: 'CRASH600', underlying_symbol_name: 'Crash 600 Index', is_trading_suspended: 0 }] }];
    }
    if (msg.contracts_for) {
      const row = (type) => ({ contract_type: type, contract_category: 'multiplier', underlying_symbol: 'CRASH600', multiplier_range: [20, 40, 60], min_stake: 1 });
      return [{ ...echo, msg_type: 'contracts_for', contracts_for: { available: [row('MULTDOWN'), row('MULTUP')] } }];
    }
    if (msg.ticks_history) {
      const list = msg.granularity === 300 ? m5 : msg.granularity === 3600 ? h1 : h4;
      return [{ ...echo, msg_type: 'candles', candles: list, pip_size: 2 }];
    }
    if (msg.ticks) return [{ ...echo, msg_type: 'tick', tick: { quote, epoch: nowSec(), symbol: 'CRASH600' } }];
    if (msg.balance) return [{ ...echo, msg_type: 'balance', balance: { balance: 10000, currency: 'USD', loginid: 'DOT100' } }];
    if (msg.portfolio) return [{ ...echo, msg_type: 'portfolio', portfolio: { contracts: [] } }];
    if (msg.proposal) {
      return [{ ...echo, msg_type: 'proposal', proposal: { id: 'prop-' + msg.req_id, ask_price: 1, spot: quote, validation_params: { stake: { min: '1', max: '50' }, stop_loss: { min: '0.01', max: '100' } } } }];
    }
    if (msg.buy) {
      nextContract += 1;
      const id = nextContract;
      live.set(id, { type: msg.passthrough?.manual != null ? 'manual' : 'bot' });
      return [{ ...echo, msg_type: 'buy', buy: { contract_id: id, buy_price: 1, purchase_time: nowSec(), start_time: nowSec(), transaction_id: id + 1000, balance_after: 9999 } }];
    }
    if (msg.proposal_open_contract) {
      return [{ ...echo, msg_type: 'proposal_open_contract', proposal_open_contract: { contract_id: msg.contract_id, profit: '0.30', bid_price: '1.30', buy_price: '1', entry_spot: String(quote), current_spot: String(quote), is_sold: 0, status: 'open', currency: 'USD' } }];
    }
    if (msg.sell) {
      return [{ ...echo, msg_type: 'sell', sell: { contract_id: msg.sell, sold_for: 1.4, balance_after: 10000.4, transaction_id: msg.sell + 2000 } }];
    }
    return [];
  }

  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      socket = this;
      queueMicrotask(() => {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      sent.push(msg);
      for (const reply of repliesFor(msg)) queueMicrotask(() => deliver(reply));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-manual-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const bot = startDerivBot({
    enabled: true,
    token: TOKEN,
    appId: APP_ID,
    allowLive,
    manualAllowBuy: allowBuy,
    now: () => clock,
    fetchImpl: async (url) => {
      assert.equal(new URL(url).hostname, 'api.derivws.com');
      if (url.endsWith('/trading/v1/options/accounts')) {
        return jsonResponse({ data: [{ account_id: account === 'demo' ? 'DOT100' : 'ROT100', account_type: account, balance: 10000, currency: 'USD', status: 'active', group: 'x' }] });
      }
      if (url.endsWith('/otp')) {
        return jsonResponse({ data: { url: 'wss://api.derivws.com/trading/v1/options/ws/' + account + '?otp=' + OTP } });
      }
      throw new Error('unexpected Deriv URL');
    },
    WebSocketImpl: FakeSocket,
    log: () => {},
  });

  setDerivBot(bot);
  const base = 'http://127.0.0.1:' + running.port;
  const jar = { cookie: '' };
  async function request(pathName, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (jar.cookie) headers.cookie = jar.cookie;
    if (options.body != null && !headers['content-type']) headers['content-type'] = 'application/json';
    const response = await fetch(base + pathName, { ...options, headers });
    for (const item of (response.headers.getSetCookie?.() || [])) {
      const pair = item.split(';')[0];
      if (pair.startsWith('rvt_session=')) jar.cookie = pair;
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  }
  function post(pathName, body, extra = {}) {
    return request(pathName, { method: 'POST', body: JSON.stringify(body), headers: { origin: base, ...extra } });
  }
  await bot.started;
  const setup = await request('/api/setup', { method: 'POST', body: JSON.stringify({ email: 'r@example.com', password: 'manual-pass-1', confirm: 'manual-pass-1' }) });
  assert.equal(setup.status, 201);
  return {
    bot, running, request, post, sent, base, jar,
    advance(ms) { clock = new Date(clock.getTime() + ms); },
    async ready() {
      await waitFor(async () => (bot.manualStatus().available ? true : null), 'manual ready');
    },
    async close() { bot.stop(); setDerivBot(null); await running.close(); },
  };
}

test('manual sell opens through the demo socket, is marked manual, and closes with a trade record', async () => {
  const t = await rig();
  try {
    await t.ready();
    const open = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
    assert.equal(open.status, 200, JSON.stringify(open.data));
    assert.equal(open.data.ok, true);
    const proposal = t.sent.find((m) => m.proposal && m.passthrough?.manual != null);
    assert.equal(proposal.contract_type, 'MULTDOWN');
    assert.equal(proposal.amount, 1);
    assert.equal(proposal.multiplier, 20);
    assert.ok(proposal.limit_order.stop_loss > 0);
    const buy = t.sent.find((m) => m.buy);
    assert.equal(buy.passthrough.manual, proposal.passthrough.manual);

    const dash = await waitFor(async () => {
      const d = await t.request('/api/dashboard?bot=crash600-deriv');
      return d.data?.positions?.length === 1 && d.data.positions[0].profit === 0.3 ? d.data : null;
    }, 'manual position on the dashboard');
    assert.equal(dash.positions[0].side, 'sell');
    const saved = await getBotState('crash600-deriv');
    assert.equal(saved.manual.length, 1);
    assert.equal(saved.daily.entries.length, 0, 'manual trades are not bot entries');

    const id = saved.manual[0].contractId;
    const closed = await t.post('/api/manual/close', { botId: 'crash600-deriv', contractId: id, confirm: true });
    assert.equal(closed.status, 200);
    const trades = await waitFor(async () => {
      const rows = await listTrades('crash600-deriv');
      return rows.length ? rows : null;
    }, 'manual trade row');
    assert.equal(trades[0].comment, 'manual');
    assert.equal(trades[0].exit_reason, 'manual close');
    assert.equal(trades[0].side, 'sell');
    assert.equal(trades[0].net, 0.4);
    const after = await getBotState('crash600-deriv');
    assert.equal(after.manual.length, 0);
    assert.equal(after.daily.closed.at(-1).manual, true, 'manual P&L counts in today\'s realised P&L');
    assert.equal(after.daily.stopped, false);
  } finally {
    await t.close();
  }
});

test('manual requests are refused unless they are logged in, same-origin, JSON, confirmed, and for the Deriv bot', async () => {
  const t = await rig();
  try {
    await t.ready();
    const body = JSON.stringify({ botId: 'crash600-deriv', side: 'sell', confirm: true });
    const anon = await fetch(t.base + '/api/manual/open', { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base }, body });
    assert.equal(anon.status, 401);
    const noOrigin = await t.request('/api/manual/open', { method: 'POST', body });
    assert.equal(noOrigin.status, 403);
    const foreign = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true }, { origin: 'https://evil.example' });
    assert.equal(foreign.status, 403);
    const form = await t.request('/api/manual/open', { method: 'POST', body, headers: { origin: t.base, 'content-type': 'text/plain' } });
    assert.equal(form.status, 415);
    const mt5 = await t.post('/api/manual/open', { botId: 'crash600', side: 'sell', confirm: true });
    assert.equal(mt5.status, 400);
    const smash = await t.post('/api/manual/close-all', { botId: 'smash', confirm: true });
    assert.equal(smash.status, 400);
    const unconfirmed = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell' });
    assert.equal(unconfirmed.status, 400);
    assert.equal(t.sent.filter((m) => m.proposal || m.buy).length, 0);
  } finally {
    await t.close();
  }
});

test('buying Crash is blocked by default and only possible with the explicit server flag', async () => {
  const blocked = await rig();
  try {
    await blocked.ready();
    const res = await blocked.post('/api/manual/open', { botId: 'crash600-deriv', side: 'buy', confirm: true });
    assert.equal(res.status, 409);
    assert.match(res.data.error, /never to buy Crash/);
    assert.equal(blocked.sent.filter((m) => m.proposal || m.buy).length, 0);
  } finally {
    await blocked.close();
  }
  const allowed = await rig({ allowBuy: true });
  try {
    await allowed.ready();
    const res = await allowed.post('/api/manual/open', { botId: 'crash600-deriv', side: 'buy', confirm: true });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(allowed.sent.find((m) => m.proposal && m.passthrough?.manual != null).contract_type, 'MULTUP');
  } finally {
    await allowed.close();
  }
});

test('manual trades have a gap, an open limit, and are not closed by the bot exit rules', async () => {
  const t = await rig();
  try {
    await t.ready();
    const first = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
    assert.equal(first.status, 200);
    const tooSoon = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
    assert.equal(tooSoon.status, 409);
    assert.match(tooSoon.data.error, /Wait a moment/);
    for (let i = 0; i < 2; i += 1) {
      t.advance(3000);
      const more = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
      assert.equal(more.status, 200);
    }
    t.advance(3000);
    const fourth = await t.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
    assert.equal(fourth.status, 409);
    assert.match(fourth.data.error, /At most 3/);
    // An hour later the bot's 45-minute hold rule would have closed its own trade. It must not touch these.
    t.advance(60 * 60 * 1000);
    await t.request('/api/dashboard?bot=crash600-deriv');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(t.sent.filter((m) => m.sell).length, 0);
    const all = await t.post('/api/manual/close-all', { botId: 'crash600-deriv', confirm: true });
    assert.equal(all.status, 200);
    assert.equal(all.data.closing, 3);
    await waitFor(async () => ((await listTrades('crash600-deriv')).length === 3 ? true : null), 'three manual rows');
    assert.equal(t.sent.filter((m) => m.sell).length, 3);
  } finally {
    await t.close();
  }
});

test('manual trading refuses on a real account and when live trading is allowed', async () => {
  const real = await rig({ account: 'real' });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(real.bot.manualStatus().available, false);
    const res = await real.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
    assert.equal(res.status, 503);
    assert.equal(real.sent.filter((m) => m.proposal || m.buy).length, 0);
  } finally {
    await real.close();
  }
  const live = await rig({ account: 'real', allowLive: true });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const status = live.bot.manualStatus();
    assert.equal(status.available, false);
    const res = await live.post('/api/manual/open', { botId: 'crash600-deriv', side: 'sell', confirm: true });
    assert.equal(res.status, 503);
    assert.equal(live.sent.filter((m) => m.proposal || m.buy).length, 0);
  } finally {
    await live.close();
  }
});
