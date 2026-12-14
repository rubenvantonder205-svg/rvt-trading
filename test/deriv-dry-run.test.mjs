import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';
import { getBotState, setBotEnabled } from '../src/db.mjs';
import { startDerivBot } from '../src/deriv/bot.mjs';
import { entryDecision, DEFAULTS } from '../src/deriv/strategy.mjs';
import { NON_VIRTUAL_ERROR } from '../src/deriv/safety.mjs';
import { downtrend, withStoch } from './candles.mjs';

const TOKEN = 'dry-run-token-value';
const APP_ID = 'dry-run-app';
const OTP = 'dry-run-otp-value';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
  };
}

function bucket(epoch, step) {
  return Math.floor(epoch / step) * step;
}

function framed(nowSec, step, n, start, drift) {
  const forming = bucket(nowSec, step);
  const epoch0 = forming - n * step;
  const closed = downtrend({ n, start, drift, step, epoch0 });
  const last = closed[closed.length - 1].close;
  const live = {
    epoch: forming,
    open: last,
    high: last + 0.3,
    low: last - 0.05,
    close: last - 0.05,
  };
  return { closed, candles: [...closed, live], live };
}

async function waitFor(fn, label) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < 4000) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

test('dry run opens, manages, and closes a Crash 600 multiplier on the dashboard', async () => {
  const startedAt = new Date('2026-06-15T12:00:10.000Z');
  let clock = startedAt;
  const nowSec = () => Math.floor(clock.getTime() / 1000);
  const m5 = framed(nowSec(), 300, 90, 200, -0.8);
  const h1 = framed(nowSec(), 3600, 90, 280, -1.2);
  const h4 = framed(nowSec(), 14400, 90, 360, -2);
  const last = m5.closed.length - 1;
  m5.closed[last - 1] = withStoch(m5.closed[last - 1], 95);
  m5.closed[last] = withStoch(m5.closed[last], 40);
  m5.candles = [...m5.closed, m5.live];
  const quote = m5.live.close;
  const decision = entryDecision({
    kind: 'crash',
    h1: h1.closed,
    h4: h4.closed,
    m5: m5.closed,
    hasPosition: false,
    tradingEnabled: true,
    dayStopped: false,
    tradesToday: 0,
    cfg: DEFAULTS,
  });
  assert.equal(decision.enter, true, decision.reason || 'expected a sell signal');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-deriv-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${running.port}`;
  const logs = [];
  const fetches = [];
  const sent = [];
  let socket = null;
  let sockets = 0;

  function deliver(payload) {
    const event = new Event('message');
    event.data = JSON.stringify(payload);
    socket.dispatchEvent(event);
  }

  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      sockets += 1;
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
      for (const reply of repliesFor(msg)) {
        queueMicrotask(() => deliver(reply));
      }
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }

  function repliesFor(msg) {
    const echo = { echo_req: msg, req_id: msg.req_id };
    if (msg.active_symbols) {
      return [{
        ...echo,
        msg_type: 'active_symbols',
        active_symbols: [{
          underlying_symbol: 'CRASH600',
          underlying_symbol_name: 'Crash 600 Index',
          exchange_is_open: 1,
          is_trading_suspended: 0,
          market: 'synthetic_index',
          submarket: 'crash_index',
          subgroup: 'crash_600',
          pip_size: 2,
          trade_count: 1,
        }],
      }];
    }
    if (msg.contracts_for) {
      return [{
        ...echo,
        msg_type: 'contracts_for',
        contracts_for: {
          available: [{
            contract_type: 'MULTDOWN',
            contract_category: 'multiplier',
            expiry_type: 'intraday',
            barriers: 0,
            sentiment: 'down',
            market: 'synthetic_index',
            submarket: 'crash_index',
            underlying_symbol: 'CRASH600',
            min_contract_duration: '1',
            max_contract_duration: '1',
            multiplier_range: [20, 40, 60],
            min_stake: 1,
          }],
        },
      }];
    }
    if (msg.ticks_history) {
      const granularity = msg.granularity;
      const candles = granularity === 300 ? m5.candles : granularity === 3600 ? h1.candles : h4.candles;
      return [{ ...echo, msg_type: 'candles', candles, pip_size: 2 }];
    }
    if (msg.ticks) {
      return [{
        ...echo,
        msg_type: 'tick',
        tick: { quote, epoch: nowSec(), symbol: 'CRASH600', pip_size: 2 },
      }];
    }
    if (msg.balance) {
      return [{ ...echo, msg_type: 'balance', balance: { balance: 10000, currency: 'USD', loginid: 'VRTC100' } }];
    }
    if (msg.portfolio) {
      return [{ ...echo, msg_type: 'portfolio', portfolio: { contracts: [] } }];
    }
    if (msg.proposal) {
      return [{
        ...echo,
        msg_type: 'proposal',
        proposal: {
          id: 'proposalDryRunCrash600Multiplier0001',
          ask_price: 1,
          spot: quote,
          longcode: 'Down multiplier',
          payout: 0,
          date_start: nowSec(),
          validation_params: {
            stake: { min: '1', max: '50' },
            stop_loss: { min: '0.01', max: '100' },
          },
        },
      }];
    }
    if (msg.buy) {
      return [{
        ...echo,
        msg_type: 'buy',
        buy: {
          contract_id: 777001,
          buy_price: 1,
          purchase_time: nowSec(),
          start_time: nowSec(),
          transaction_id: 888001,
          balance_after: 9999,
          payout: 0,
          longcode: 'Down multiplier',
          shortcode: 'MULTDOWN_CRASH600',
        },
      }];
    }
    if (msg.proposal_open_contract) {
      return [{
        ...echo,
        msg_type: 'proposal_open_contract',
        proposal_open_contract: {
          contract_id: 777001,
          profit: '0.50',
          bid_price: '1.50',
          buy_price: '1',
          entry_spot: String(quote),
          current_spot: String(quote),
          is_sold: 0,
          status: 'open',
          currency: 'USD',
        },
      }];
    }
    if (msg.sell) {
      return [{
        ...echo,
        msg_type: 'sell',
        sell: {
          contract_id: 777001,
          sold_for: 1.4,
          balance_after: 10000.4,
          transaction_id: 999001,
          reference_id: 888001,
        },
      }];
    }
    return [];
  }

  const bot = startDerivBot({
    enabled: true,
    token: TOKEN,
    appId: APP_ID,
    allowLive: false,
    now: () => clock,
    fetchImpl: async (url, init) => {
      fetches.push(url);
      assert.equal(new URL(url).hostname, 'api.derivws.com');
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(init.headers['Deriv-App-ID'], APP_ID);
      if (url.endsWith('/trading/v1/options/accounts')) {
        return jsonResponse({
          data: [{
            account_id: 'VRTC100',
            account_type: 'demo',
            balance: 10000,
            currency: 'USD',
            status: 'active',
            group: 'demo',
          }],
          meta: { endpoint: '/accounts', method: 'GET', timing: 1 },
        });
      }
      if (url.endsWith('/otp')) {
        return jsonResponse({
          data: { url: `wss://api.derivws.com/trading/v1/options/ws/demo?otp=${OTP}` },
          meta: { endpoint: '/otp', method: 'POST', timing: 1 },
        });
      }
      throw new Error('unexpected Deriv URL');
    },
    WebSocketImpl: FakeSocket,
    log: (line) => logs.push(line),
  });

  const jar = { cookie: '' };
  async function request(pathName, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (jar.cookie) headers.cookie = jar.cookie;
    if (options.body != null && !headers['content-type']) headers['content-type'] = 'application/json';
    const response = await fetch(base + pathName, { ...options, headers });
    const setCookie = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    for (const item of setCookie) {
      const pair = item.split(';')[0];
      if (pair.startsWith('rvt_session=')) jar.cookie = pair;
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  }

  try {
    await bot.started;
    const password = 'dry-run-pass';
    const setup = await request('/api/setup', {
      method: 'POST',
      body: JSON.stringify({ email: 'ruben@example.com', password, confirm: password }),
    });
    assert.equal(setup.status, 201);

    const open = await waitFor(async () => {
      const dash = await request('/api/dashboard?bot=crash600-deriv');
      const row = dash.data?.positions?.[0];
      if (row && row.side === 'sell' && row.profit === 0.5) return dash.data;
      return null;
    }, 'open position');
    assert.equal(open.online, true);
    assert.equal(open.tradingEnabled, true);
    assert.equal(open.error, null);
    assert.equal(open.source, 'deriv');
    assert.equal(open.bot.name, 'v2deriv scalper');
    assert.equal(open.bot.id, 'crash600-deriv');
    assert.equal(open.bot.broker, 'Deriv');
    assert.equal(open.symbol, 'Crash 600 Index');
    assert.equal(open.magic, 26120302);
    assert.equal(open.account.balance, 9999);
    assert.equal(open.positions[0].side, 'sell');
    const saved = await getBotState('crash600-deriv');
    assert.equal(saved.position.contractId, 777001);
    assert.equal(saved.daily.entries.length, 1);
    assert.equal(sent.filter((msg) => msg.buy).length, 1);
    assert.equal(sent.some((msg) => msg.contract_type === 'MULTUP' || msg.authorize || msg.loginid), false);

    await setBotEnabled('crash600-deriv', false);
    const exitBar = withStoch(m5.live, 5);
    deliver({
      msg_type: 'ohlc',
      ohlc: { ...exitBar, granularity: 300 },
      echo_req: { passthrough: { granularity: 300 } },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    clock = new Date(clock.getTime() + 300 * 1000);
    deliver({
      msg_type: 'tick',
      tick: { quote, epoch: nowSec(), symbol: 'CRASH600', pip_size: 2 },
    });

    const history = await waitFor(async () => {
      const body = await request('/api/history?bot=crash600-deriv');
      if (body.data?.trades?.length === 1) return body.data;
      return null;
    }, 'closed trade');
    const trade = history.trades[0];
    assert.equal(trade.side, 'sell');
    assert.equal(trade.symbol, 'Crash 600 Index');
    assert.equal(trade.exitReason, 'stoch exit');
    assert.equal(trade.profit, 0.4);
    assert.equal(trade.botName, 'v2deriv scalper');
    const after = await request('/api/dashboard?bot=crash600-deriv');
    assert.equal(after.data.positions.length, 0);
    assert.equal(after.data.tradingEnabled, false);
    assert.equal(after.data.online, true);
    assert.equal(sent.filter((msg) => msg.sell).length, 1);
    assert.equal(sent.filter((msg) => msg.buy).length, 1);

    const blob = JSON.stringify({ logs, open, history });
    assert.equal(blob.includes(TOKEN), false);
    assert.equal(blob.includes(OTP), false);
    assert.equal(sockets, 1);
    assert.equal(fetches.length, 2);

    bot.stop();
    let refusedSocket = 0;
    const refused = startDerivBot({
      enabled: true,
      token: TOKEN,
      appId: APP_ID,
      allowLive: false,
      fetchImpl: async (url) => {
        fetches.push(url);
        if (String(url).endsWith('/accounts')) {
          return jsonResponse({
            data: [{ account_id: 'CR100', account_type: 'real', balance: 50, currency: 'USD', status: 'active', is_virtual: 0 }],
            meta: { endpoint: '/accounts', method: 'GET', timing: 1 },
          });
        }
        throw new Error('otp must not be requested for a refused real account');
      },
      WebSocketImpl: class {
        constructor() {
          refusedSocket += 1;
          throw new Error('no socket');
        }
      },
      log: (line) => logs.push(line),
    });
    await refused.started;
    const errored = await waitFor(async () => {
      const dash = await request('/api/dashboard?bot=crash600-deriv');
      if (dash.data?.error) return dash.data;
      return null;
    }, 'non-virtual error');
    assert.equal(errored.error, NON_VIRTUAL_ERROR);
    assert.equal(refusedSocket, 0);
    assert.equal(JSON.stringify(logs).includes(TOKEN), false);
    refused.stop();
  } finally {
    bot.stop();
    await running.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
