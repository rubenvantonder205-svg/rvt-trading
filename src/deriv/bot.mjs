// Server-side Crash 600 bot. Tokens go to api.derivws.com only.
// A dropped socket fetches a new one-time URL. The old URL is never reused.

import { getBot, getBotState, insertTrade, saveBotState, saveHeartbeat } from '../db.mjs';
import { DERIV_BOT, DERIV_IMPROVING_BOT, DERIV_LONG_BOT } from './constants.mjs';
import { IMPROVING_DEFAULTS, IMPROVING_PROFILE } from './improving.mjs';
import { LONG_PROFILE, SCALP_PROFILE } from './profiles.mjs';
import { createSession } from './session.mjs';
import { accountOtpPath, assertTradingSocket, derivRestUrl, envFlag, redactSecrets, selectTradingAccount } from './safety.mjs';
import { DEFAULTS, LONG_DEFAULTS } from './strategy.mjs';

const REST_ORIGIN = 'https://api.derivws.com';

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function startDerivBot(options = {}) {
  const identity = options.bot ?? DERIV_BOT;
  const cfg = options.cfg ?? DEFAULTS;
  const profile = options.profile ?? SCALP_PROFILE;
  const claims = options.claims ?? null;
  const label = profile.logLabel || 'deriv bot';
  const enabled = options.enabled ?? envFlag('DERIV_BOT_ENABLED', false);
  const idleNotice = options.idleNotice
    ?? 'Set DERIV_API_TOKEN, DERIV_APP_ID, and DERIV_BOT_ENABLED=true to run this bot. It does nothing until then.';
  const token = options.token ?? process.env.DERIV_API_TOKEN ?? '';
  const appId = options.appId ?? process.env.DERIV_APP_ID ?? '';
  const allowLive = options.allowLive ?? envFlag('DERIV_ALLOW_LIVE', false);
  const accountId = options.accountId ?? process.env.DERIV_ACCOUNT_ID ?? '';
  const manualAllowBuy = options.manualAllowBuy ?? envFlag('DERIV_MANUAL_ALLOW_BUY', false);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
  const now = options.now ?? (() => new Date());
  const heartbeatMs = options.heartbeatMs ?? 12_000;
  const log = (message) => {
    const line = redactSecrets(message, [token, appId]);
    (options.log || ((text) => console.log(text)))(line);
  };
  const secrets = [token, appId];

  let stopped = false;
  let generation = 0;
  let retry = 0;
  let socket = null;
  let session = null;
  let heartbeatTimer = null;
  let pingTimer = null;
  let reconnectTimer = null;
  // True only while the open socket was checked as the demo socket.
  let socketDemo = false;
  let lastPersist = 0;
  let startResolve = () => {};
  let startReject = () => {};
  const started = new Promise((resolve, reject) => {
    startResolve = resolve;
    startReject = reject;
  });
  started.catch(() => {});

  function idleBody(error, notice) {
    return {
      ea: identity.ea,
      bot_id: identity.id,
      source: 'deriv',
      balance: null,
      equity: null,
      margin: null,
      margin_free: null,
      currency: 'USD',
      login: null,
      server: null,
      company: 'Deriv',
      name: identity.name,
      symbol: identity.symbol,
      magic: identity.magic,
      daily_pnl: null,
      daily_loss: null,
      profit_cap: cfg.dailyProfitTarget,
      loss_cap: cfg.dailyGrossLossLimit,
      entries_today: null,
      max_trades: cfg.maxTradesPerDay,
      day_stopped: false,
      positions: [],
      error: error || null,
      notice: notice || null,
      idle: !error,
      virtual: null,
    };
  }

  async function publish(body) {
    const bot = await getBot(identity.id);
    if (!bot) return;
    const heartbeat = {
      ...body,
      bot_id: bot.id,
      magic: bot.magic,
    };
    await saveHeartbeat(bot.id, heartbeat);
  }

  async function persist(force) {
    if (!session) return;
    const stamp = Date.now();
    if (!force && stamp - lastPersist < 2000) return;
    lastPersist = stamp;
    await saveBotState(identity.id, session.exportState());
    const view = session.view();
    await publish(view.heartbeat);
    for (const deal of session.takeDeals()) {
      await insertTrade({
        deal_ticket: deal.dealTicket,
        position_id: deal.positionId,
        symbol: deal.symbol,
        side: deal.side,
        volume: deal.volume,
        open_time: deal.openTime,
        close_time: deal.closeTime,
        open_price: deal.openPrice,
        close_price: deal.closePrice,
        profit: deal.profit,
        swap: deal.swap,
        commission: deal.commission,
        net: deal.net,
        duration_sec: deal.durationSec,
        exit_reason: deal.exitReason,
        magic: String((await getBot(identity.id))?.magic ?? identity.magic),
        comment: deal.comment,
        bot_id: identity.id,
      });
    }
  }

  function flush(gen) {
    if (!socket || socket.readyState !== 1 || gen !== generation || !session) return;
    for (const msg of session.drain()) {
      socket.send(JSON.stringify(msg));
    }
  }

  async function derivFetch(path, method) {
    const url = derivRestUrl(path);
    if (!url.startsWith(`${REST_ORIGIN}/`)) throw new Error('Refusing a non-Deriv request.');
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Deriv-App-ID': String(appId),
          Accept: 'application/json',
        },
      });
    } catch (error) {
      throw new Error(redactSecrets(error?.message || 'Deriv request failed', secrets));
    }
    const body = await readJson(response);
    if (!response.ok) {
      const code = body?.errors?.[0]?.code || response.status;
      throw new Error(`Deriv request failed (${code})`);
    }
    return body;
  }

  function scheduleReconnect() {
    if (stopped) return;
    const delay = Math.min(30_000, 1000 * (2 ** Math.min(retry, 5))) + Math.floor(Math.random() * 250);
    retry += 1;
    reconnectTimer = setTimeout(() => {
      connect().catch((error) => log(`${label} reconnect: ${error.message}`));
    }, delay);
    if (reconnectTimer.unref) reconnectTimer.unref();
  }

  async function connect() {
    if (stopped) return;
    const gen = generation + 1;
    generation = gen;
    socketDemo = false;
    let account;
    let otpUrl;
    try {
      const accountsBody = await derivFetch('/trading/v1/options/accounts', 'GET');
      const picked = selectTradingAccount(accountsBody?.data, { allowLive, accountId });
      if (!picked.ok) {
        session.setFatal(picked.error);
        await persist(true);
        log(`${label}: refusing to trade because the account is not a virtual demo`);
        startResolve();
        return;
      }
      account = picked.account;
      const otpBody = await derivFetch(accountOtpPath(account.account_id), 'POST');
      const checked = assertTradingSocket(otpBody?.data?.url, { allowLive });
      if (!checked.ok) {
        session.setFatal(checked.error);
        await persist(true);
        log(`${label}: refusing the trading socket`);
        startResolve();
        return;
      }
      if (checked.virtual !== picked.virtual) {
        session.setFatal(picked.virtual ? 'Deriv returned a socket that does not match the demo account.' : checked.error);
        await persist(true);
        startResolve();
        return;
      }
      otpUrl = otpBody.data.url;
      socketDemo = checked.virtual === true && picked.virtual === true;
      session.setAccount({
        currency: account.currency || 'USD',
        login: account.account_id,
        virtual: checked.virtual,
        server: checked.virtual ? 'Deriv demo' : 'Deriv real',
      });
    } catch (error) {
      session.setFatal('Could not reach Deriv. The bot will try again. No trade was opened.');
      await persist(true);
      log(`${label}: ${error.message}`);
      startResolve();
      scheduleReconnect();
      return;
    }

    if (stopped || gen !== generation) return;
    let ws;
    try {
      ws = new WebSocketImpl(otpUrl);
    } catch (error) {
      log(`${label}: ${redactSecrets(error?.message || 'socket failed', secrets)}`);
      scheduleReconnect();
      return;
    }
    socket = ws;
    let dropped = false;
    const fail = (error) => {
      if (dropped || gen !== generation || stopped) return;
      dropped = true;
      socketDemo = false;
      log(`${label}: connection dropped (${redactSecrets(error?.message || 'closed', secrets)})`);
      scheduleReconnect();
    };
    ws.addEventListener('open', () => {
      if (stopped || gen !== generation) {
        ws.close();
        return;
      }
      retry = 0;
      session.start();
      flush(gen);
      log(`${label}: connected (${account.account_type === 'demo' ? 'demo' : 'real'})`);
      startResolve();
    });
    ws.addEventListener('message', (event) => {
      if (gen !== generation || !session) return;
      pump(event.data, gen);
    });
    ws.addEventListener('close', () => fail(new Error('closed')));
    ws.addEventListener('error', () => fail(new Error('socket error')));
  }

  let pumping = false;
  const queue = [];
  async function pump(raw, gen) {
    queue.push({ raw, gen });
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length && !stopped) {
        const item = queue.shift();
        if (item.gen !== generation) continue;
        let msg;
        try {
          msg = JSON.parse(item.raw);
        } catch {
          continue;
        }
        const bot = await getBot(identity.id);
        session.setTradingEnabled(Boolean(bot?.tradingEnabled));
        const result = session.handle(msg);
        flush(item.gen);
        await persist(result.urgent);
      }
    } catch (error) {
      log(`${label}: ${redactSecrets(error?.message || 'loop failed', secrets)}`);
    } finally {
      pumping = false;
    }
  }

  async function run() {
    session = createSession({ now, cfg, profile, claims });
    const saved = await getBotState(identity.id);
    if (saved) session.restore(saved);
    if (!enabled) {
      await publish(idleBody(null, idleNotice));
      heartbeatTimer = setInterval(() => {
        publish(idleBody(null, idleNotice)).catch(() => {});
      }, heartbeatMs);
      if (heartbeatTimer.unref) heartbeatTimer.unref();
      startResolve();
      return;
    }
    if (!token || !appId) {
      await publish(idleBody('Add DERIV_API_TOKEN and DERIV_APP_ID on the host. No public app id is used, and nothing is traded until both are set.', null));
      startResolve();
      return;
    }
    heartbeatTimer = setInterval(() => {
      persist(true).catch(() => {});
    }, heartbeatMs);
    if (heartbeatTimer.unref) heartbeatTimer.unref();
    pingTimer = setInterval(() => {
      if (!session || !socket || socket.readyState !== 1) return;
      session.requestPing();
      flush(generation);
    }, 25_000);
    if (pingTimer.unref) pingTimer.unref();
    await connect();
  }

  run().catch((error) => {
    log(`${label}: ${redactSecrets(error?.message || 'failed to start', secrets)}`);
    startReject(error);
  });

  function manualGate() {
    if (stopped || !session) return 'The Deriv bot is not running.';
    if (!enabled || !token || !appId) return 'The Deriv bot is not switched on.';
    if (allowLive) return 'Manual trading is disabled because live trading is allowed on this server.';
    if (!socket || socket.readyState !== 1) return 'Not connected to Deriv right now.';
    if (!socketDemo || !session.isDemo()) return 'Manual trading only works on the Deriv demo account.';
    return null;
  }

  function manualStatus() {
    const blocked = manualGate();
    if (blocked) return { available: false, reason: blocked, allowBuy: manualAllowBuy, open: 0 };
    const ready = session.manualReady(manualAllowBuy);
    return {
      available: ready.ok,
      reason: ready.ok ? null : ready.reason,
      allowBuy: manualAllowBuy,
      open: session.manualOpenCount(),
    };
  }

  async function manualOpen(side) {
    const blocked = manualGate();
    if (blocked) return { ok: false, status: 503, error: blocked };
    const queued = session.requestManualOpen(side, { allowBuy: manualAllowBuy });
    if (!queued.ok) return { ok: false, status: 409, error: queued.error };
    flush(generation);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const outcome = session.manualOutcome(queued.ticket);
      if (outcome && outcome.status !== 'pending') {
        await persist(true).catch(() => {});
        return outcome.status === 'opened'
          ? { ok: true, status: 200, message: outcome.message, contractId: outcome.contractId ?? null }
          : { ok: false, status: 409, error: outcome.message };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { ok: false, status: 504, error: 'Deriv did not answer in time. Check the open trades list before trying again.' };
  }

  async function manualClose(target) {
    const blocked = manualGate();
    if (blocked) return { ok: false, status: 503, error: blocked };
    const result = session.requestManualClose(target);
    if (!result.ok) return { ok: false, status: 404, error: result.error };
    flush(generation);
    await persist(true).catch(() => {});
    return { ok: true, status: 200, closing: result.closing };
  }

  return {
    started,
    manualStatus,
    manualOpen,
    manualClose,
    stop() {
      stopped = true;
      generation += 1;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (socket && socket.readyState === 1) {
        try { socket.close(); } catch { /* already closing */ }
      }
    },
  };
}

// Second Deriv bot. Same demo token and app id as the scalper. Unset
// DERIV_LONG_BOT_ENABLED follows DERIV_BOT_ENABLED. It never turns on live
// trading and it does not place manual buys.
export function startDerivLongBot(options = {}) {
  const raw = process.env.DERIV_LONG_BOT_ENABLED;
  const enabled = options.enabled ?? (
    raw == null || String(raw).trim() === ''
      ? envFlag('DERIV_BOT_ENABLED', false)
      : envFlag('DERIV_LONG_BOT_ENABLED', false)
  );
  return startDerivBot({
    ...options,
    enabled,
    bot: DERIV_LONG_BOT,
    cfg: LONG_DEFAULTS,
    profile: LONG_PROFILE,
  });
}

function flagOn(env, name) {
  const raw = env[name];
  if (raw == null || String(raw).trim() === '') return false;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

// Own flag, same follow rule as the long trader. Unset means "do what the
// scalper does". A set value wins, including false. Live trading is never
// turned on here: allowLive stays the shared DERIV_ALLOW_LIVE check.
export function improvingBotEnabled(env = process.env) {
  const raw = env.DERIV_IMPROVING_BOT_ENABLED;
  if (raw == null || String(raw).trim() === '') return flagOn(env, 'DERIV_BOT_ENABLED');
  return flagOn(env, 'DERIV_IMPROVING_BOT_ENABLED');
}

export function startDerivImprovingBot(options = {}) {
  const enabled = options.enabled ?? improvingBotEnabled();
  return startDerivBot({
    ...options,
    enabled,
    bot: DERIV_IMPROVING_BOT,
    cfg: options.cfg ?? IMPROVING_DEFAULTS,
    profile: options.profile ?? IMPROVING_PROFILE,
    idleNotice: options.idleNotice
      ?? 'v2deriv scalper improving follows DERIV_BOT_ENABLED unless DERIV_IMPROVING_BOT_ENABLED is set. It does nothing until the demo token, the app id, and that switch are on.',
  });
}

