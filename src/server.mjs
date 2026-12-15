import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  addChatMessage,
  clearChatMessages,
  closeDatabase,
  createBot,
  createSession,
  createUser,
  deleteSession,
  findBotByKey,
  findUserByEmail,
  getBot,
  getFollowups,
  getHeartbeat,
  getSession,
  hashPassword,
  insertTrade,
  listBots,
  listChatMessages,
  listTrades,
  openDatabase,
  regenerateBotKey,
  saveFollowup,
  saveHeartbeat,
  setBotEnabled,
  touchSession,
  updatePassword,
  userCount,
  verifyPassword,
} from './db.mjs';
import { answerQuestion, chatConfigured, DISABLED_NOTICE } from './chat.mjs';
import { startDerivBot, startDerivImprovingBot, startDerivLongBot } from './deriv/bot.mjs';
import { isDerivBotId } from './deriv/constants.mjs';
import { createClaims } from './deriv/claims.mjs';
import { botStatsPayload } from './bot-stats.mjs';
import { startKeepAlive } from './keep-alive.mjs';
import { chartPayload, createCandleSource } from './chart.mjs';
import { overviewPayload } from './overview.mjs';
import { pipsCaught } from './pips.mjs';
import { createFollowupService } from './followup.mjs';
import { insightsPayload } from './insights-page.mjs';
import { compareScalpers } from './compare.mjs';
import { buildReport, formatDuration, formatJhb, jhbDate } from './stats.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(rootDir, 'public');
const eaPath = path.join(rootDir, 'ea', 'Crash 600 V2.00 Web.mq5');
const OFFLINE_MS = 120_000;
const candleSource = createCandleSource();
const followups = createFollowupService({ store: { get: getFollowups, save: saveFollowup } });
const MANUAL_BOT_ID = 'crash600-deriv';
let derivBot = null;

export function setDerivBot(handle) {
  derivBot = handle || null;
}

function manualStatusFor(bot) {
  if (bot.id !== MANUAL_BOT_ID) return null;
  if (!derivBot || typeof derivBot.manualStatus !== 'function') {
    return { available: false, reason: 'The Deriv bot is not running on this server.', allowBuy: false };
  }
  return derivBot.manualStatus();
}
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;

const DUMMY_HASH = hashPassword('not-the-owner-password');
const attempts = new Map();

function loadBrand() {
  const fallback = {
    name: 'RVT Trading',
    shortName: 'RVT',
    tagline: 'Private trading desk',
    logo: '/mark.svg',
  };
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(publicDir, 'brand.json'), 'utf8'));
    let logo = String(parsed.logo || fallback.logo);
    if (!logo.startsWith('/') || logo.includes('..')) logo = fallback.logo;
    return {
      name: String(parsed.name || fallback.name).slice(0, 60),
      shortName: String(parsed.shortName || fallback.shortName).slice(0, 20),
      tagline: String(parsed.tagline || fallback.tagline).slice(0, 80),
      logo,
    };
  } catch {
    return fallback;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function num(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'local';
}

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const row = attempts.get(key);
  if (!row || row.reset < now) {
    attempts.set(key, { count: 1, reset: now + windowMs });
    return false;
  }
  row.count += 1;
  return row.count > limit;
}

function isHttps(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https' || Boolean(req.socket.encrypted);
}

function publicUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  const proto = isHttps(req) ? 'https' : 'http';
  return `${proto}://${host}`;
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return url.host === host;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

function signSession(token) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return token;
  const sig = crypto.createHmac('sha256', secret).update(token).digest('hex');
  return `${token}.${sig}`;
}

function openSession(raw) {
  if (!raw) return '';
  const secret = process.env.SESSION_SECRET;
  if (!secret) return raw;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return '';
  const token = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(token).digest('hex');
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return '';
  return token;
}

function sessionCookie(token, req, maxAgeSec) {
  const parts = [
    `rvt_session=${encodeURIComponent(signSession(token))}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie(req) {
  const parts = ['rvt_session=', 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

async function currentUser(req) {
  const token = openSession(readCookie(req, 'rvt_session'));
  const row = await getSession(token);
  if (!row) return null;
  const remaining = row.expires_at - Date.now();
  if (remaining < SESSION_MS / 2) await touchSession(token);
  return { id: row.user_id, email: row.email, token };
}

function sendJson(res, status, body, extraHeaders = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function sendText(res, status, body, contentType, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('too big'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('bad json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function validEmail(email) {
  return typeof email === 'string' && email.length <= 200 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
}

function parseTime(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString();
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function clip(value, max) {
  if (value == null) return '';
  return String(value).slice(0, max);
}

function normalizeDeal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ticket = raw.deal_ticket ?? raw.dealTicket;
  if (ticket == null || ticket === '') return null;
  const side = String(raw.side || '').toLowerCase();
  if (side !== 'buy' && side !== 'sell') return null;
  const closeTime = parseTime(raw.close_time ?? raw.closeTime);
  if (!closeTime) return null;
  const openTime = parseTime(raw.open_time ?? raw.openTime);
  const profit = num(raw.profit) ?? 0;
  const swap = num(raw.swap) ?? 0;
  const commission = num(raw.commission) ?? 0;
  let duration = num(raw.duration_sec ?? raw.durationSec);
  if (duration == null && openTime) {
    duration = Math.max(0, Math.round((Date.parse(closeTime) - Date.parse(openTime)) / 1000));
  }
  return {
    deal_ticket: String(ticket),
    position_id: raw.position_id == null && raw.positionId == null ? null : String(raw.position_id ?? raw.positionId),
    symbol: clip(raw.symbol || 'Unknown', 64),
    side,
    volume: num(raw.volume),
    open_time: openTime,
    close_time: closeTime,
    open_price: num(raw.open_price ?? raw.openPrice),
    close_price: num(raw.close_price ?? raw.closePrice),
    profit: round2(profit),
    swap: round2(swap),
    commission: round2(commission),
    net: round2(profit + swap + commission),
    duration_sec: duration == null ? null : Math.max(0, Math.round(duration)),
    exit_reason: clip(raw.exit_reason ?? raw.exitReason ?? '', 80),
    magic: raw.magic == null ? null : String(raw.magic),
    comment: clip(raw.comment || '', 200),
  };
}

function presentTrade(row, names) {
  return {
    dealTicket: row.deal_ticket,
    botId: row.bot_id || '',
    botName: names.get(row.bot_id) || '',
    symbol: row.symbol,
    side: row.side,
    volume: row.volume,
    openTime: row.open_time,
    closeTime: row.close_time,
    openLabel: row.open_time ? formatJhb(row.open_time) : '',
    closeLabel: row.close_time ? formatJhb(row.close_time) : '',
    day: row.close_time ? jhbDate(row.close_time) : '',
    openPrice: row.open_price,
    closePrice: row.close_price,
    pips: pipsCaught(row.side, row.open_price, row.close_price),
    profit: row.net,
    durationSec: row.duration_sec,
    durationLabel: formatDuration(row.duration_sec) || 'Not reported',
    exitReason: row.exit_reason || 'Not reported',
  };
}

function rate(part, whole) {
  if (!whole) return null;
  return Math.round((part / whole) * 10000) / 10000;
}

async function historyPayload(url) {
  const bots = await listBots();
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const botParam = (url.searchParams.get('bot') || '').trim();
  let scope = null;
  let rows;
  if (botParam === 'all') {
    rows = await listTrades('all');
  } else {
    scope = botParam ? await getBot(botParam) : (bots[0] || null);
    if (!scope) return null;
    rows = await listTrades(scope.id);
  }
  const symbols = [...new Set(rows.map((row) => row.symbol).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const from = (url.searchParams.get('from') || '').trim();
  const to = (url.searchParams.get('to') || '').trim();
  const symbol = (url.searchParams.get('symbol') || '').trim().toLowerCase();
  const result = (url.searchParams.get('result') || 'all').trim().toLowerCase();
  const filtered = rows.filter((row) => {
    const day = row.close_time ? jhbDate(row.close_time) : '';
    if (from && (!day || day < from)) return false;
    if (to && (!day || day > to)) return false;
    if (symbol && String(row.symbol || '').toLowerCase() !== symbol) return false;
    const net = Number(row.net) || 0;
    if (result === 'win' && !(net > 0)) return false;
    if (result === 'loss' && !(net < 0)) return false;
    return true;
  });
  const report = buildReport(filtered.map((row) => ({ closeTime: row.close_time, net: row.net })));
  const byDay = new Map();
  for (const row of filtered) {
    const day = row.close_time ? jhbDate(row.close_time) : '';
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(row);
  }
  let runProfit = 0;
  let runLoss = 0;
  let runTrades = 0;
  let runWins = 0;
  let runDur = 0;
  let runDurCount = 0;
  const days = report.days.map((day) => {
    const list = byDay.get(day.date) || [];
    const durations = list.map((row) => row.duration_sec).filter((value) => value != null && value >= 0);
    const avgHoldSec = durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null;
    runProfit = Math.round((runProfit + day.profit) * 100) / 100;
    runLoss = Math.round((runLoss + day.loss) * 100) / 100;
    runTrades += day.trades;
    runWins += day.wins;
    for (const value of durations) {
      runDur += value;
      runDurCount += 1;
    }
    const runningAvg = runDurCount ? Math.round(runDur / runDurCount) : null;
    return {
      ...day,
      winRate: rate(day.wins, day.trades),
      avgHoldSec,
      avgHoldLabel: formatDuration(avgHoldSec) || '—',
      runningProfit: runProfit,
      runningLoss: runLoss,
      runningWinRate: rate(runWins, runTrades),
      runningAvgHoldSec: runningAvg,
      runningAvgHoldLabel: formatDuration(runningAvg) || '—',
    };
  });
  const durations = filtered.map((row) => row.duration_sec).filter((value) => value != null && value >= 0);
  const avgHoldSec = durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null;
  return {
    timezone: 'Africa/Johannesburg',
    bot: scope ? await botView(scope) : null,
    bots: bots.map((bot) => ({ id: bot.id, name: bot.name })),
    filters: {
      bot: botParam === 'all' ? 'all' : (scope ? scope.id : 'all'),
      from,
      to,
      symbol: url.searchParams.get('symbol') || '',
      result: result === 'win' || result === 'loss' ? result : 'all',
    },
    symbols,
    totals: {
      ...report.totals,
      winRate: rate(report.totals.wins, report.totals.trades),
      avgHoldSec,
      avgHoldLabel: formatDuration(avgHoldSec) || '—',
    },
    days: [...days].reverse().map((day) => ({
      ...day,
      isToday: day.date === report.todayDate,
    })),
    trades: [...filtered].reverse().map((row) => presentTrade(row, names)),
  };
}

function historyCsv(payload) {
  const headers = ['Bot', 'Symbol', 'Direction', 'Lots', 'Opened', 'Closed', 'Entry', 'Exit', 'Profit', 'Time held', 'Exit reason'];
  const lines = [headers.join(',')];
  for (const trade of payload.trades) {
    const cells = [
      trade.botName,
      trade.symbol,
      trade.side === 'sell' ? 'Sell' : 'Buy',
      trade.volume ?? '',
      trade.openLabel,
      trade.closeLabel,
      trade.openPrice ?? '',
      trade.closePrice ?? '',
      trade.profit ?? '',
      trade.durationLabel,
      trade.exitReason,
    ].map((value) => {
      const text = value == null ? '' : String(value);
      return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    });
    lines.push(cells.join(','));
  }
  return `\uFEFF${lines.join('\n')}\n`;
}

async function botView(bot, withKey = false) {
  const hb = await getHeartbeat(bot.id);
  const now = Date.now();
  const lastSeenSeconds = hb ? Math.max(0, Math.floor((now - hb.received_at) / 1000)) : null;
  return {
    id: bot.id,
    name: bot.name,
    broker: bot.broker,
    symbol: bot.symbol,
    magic: bot.magic,
    tradingEnabled: bot.tradingEnabled,
    online: Boolean(hb && now - hb.received_at <= OFFLINE_MS),
    lastSeenSeconds,
    statusError: hb?.body?.error || null,
    idle: Boolean(hb?.body?.idle),
    source: hb?.body?.source || null,
    ...(withKey ? { botKey: bot.botKey } : {}),
  };
}

async function requestedBot(url) {
  const id = (url.searchParams.get('bot') || '').trim();
  if (!id) return (await listBots())[0] || null;
  return await getBot(id);
}

async function dashboardPayload(bot) {
  const hb = await getHeartbeat(bot.id);
  const tradingEnabled = bot.tradingEnabled;
  const now = Date.now();
  const baseToday = {
    pnl: null,
    loss: null,
    profitCap: 80,
    lossCap: 15,
    entries: null,
    maxTrades: 10,
    dayStopped: false,
    fromBot: false,
  };
  if (!hb) {
    return {
      online: false,
      tradingEnabled,
      lastSeenSeconds: null,
      updatedAt: null,
      account: null,
      today: baseToday,
      positions: [],
      symbol: null,
      magic: null,
      server: null,
      currency: 'USD',
      ea: null,
      source: isDerivBotId(bot.id) ? 'deriv' : null,
      error: null,
      notice: null,
      idle: false,
      bot: await botView(bot),
    };
  }
  const body = hb.body || {};
  const lastSeenSeconds = Math.max(0, Math.floor((now - hb.received_at) / 1000));
  const positions = Array.isArray(body.positions)
    ? body.positions.map((p) => {
        const profit = num(p.profit) ?? 0;
        const swap = num(p.swap) ?? 0;
        return {
          ticket: p.ticket == null ? '' : String(p.ticket),
          symbol: p.symbol || '',
          side: p.side === 'sell' ? 'sell' : 'buy',
          volume: num(p.volume),
          priceOpen: num(p.price_open),
          sl: num(p.sl),
          tp: num(p.tp),
          time: p.time || null,
          timeLabel: p.time ? formatJhb(p.time) : '',
          profit: round2(profit + swap),
        };
      })
    : [];
  return {
    online: now - hb.received_at <= OFFLINE_MS,
    tradingEnabled,
    lastSeenSeconds,
    updatedAt: new Date(hb.received_at).toISOString(),
    account: {
      balance: num(body.balance),
      equity: num(body.equity),
      margin: num(body.margin),
      marginFree: num(body.margin_free),
      login: body.login ?? null,
      company: body.company || null,
      name: body.name || null,
    },
    today: {
      pnl: num(body.daily_pnl),
      loss: num(body.daily_loss),
      profitCap: body.profit_cap == null ? 80 : num(body.profit_cap),
      lossCap: body.loss_cap == null ? 15 : num(body.loss_cap),
      entries: num(body.entries_today),
      maxTrades: body.max_trades == null ? 10 : num(body.max_trades),
      dayStopped: Boolean(body.day_stopped),
      fromBot: true,
    },
    positions,
    symbol: body.symbol || null,
    magic: body.magic ?? null,
    server: body.server || null,
    currency: body.currency || 'USD',
    ea: body.ea || null,
    source: body.source || null,
    error: body.error || null,
    notice: body.notice || null,
    idle: Boolean(body.idle),
    bot: await botView(bot),
  };
}

async function requireUser(req, res) {
  const user = await currentUser(req);
  if (!user) {
    sendJson(res, 401, { error: 'Please sign in.' });
    return null;
  }
  return user;
}

function presentedBotKey(req) {
  const header = req.headers['x-bot-key'];
  return Array.isArray(header) ? header[0] : header;
}

async function eaBot(req, claimed) {
  const bot = await findBotByKey(presentedBotKey(req));
  if (!bot) return { status: 401, error: 'Bot key was rejected.' };
  const botId = claimed?.bot_id || claimed?.botId || '';
  if (botId && String(botId) !== bot.id) {
    return { status: 403, error: 'That bot id does not match this key.' };
  }
  if (claimed?.magic != null && claimed.magic !== '' && Number(claimed.magic) !== bot.magic) {
    return { status: 403, error: 'That magic number does not match this bot.' };
  }
  return { bot };
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function servePublic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(publicDir, rel));
  if (!file.startsWith(publicDir)) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  let body = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  if (ext === '.html') {
    const brand = loadBrand();
    const html = body
      .toString('utf8')
      .replaceAll('{{BRAND_NAME}}', escapeHtml(brand.name))
      .replaceAll('{{BRAND_SHORT}}', escapeHtml(brand.shortName))
      .replaceAll('{{BRAND_TAGLINE}}', escapeHtml(brand.tagline))
      .replaceAll('{{BRAND_LOGO}}', escapeHtml(brand.logo));
    sendText(res, 200, html, TYPES['.html']);
    return;
  }
  const cacheable = pathname.startsWith('/vendor/') || pathname.startsWith('/brand/') || /^\/(favicon|apple-touch-icon|icon-)/.test(pathname);
  const extra = cacheable ? { 'cache-control': 'public, max-age=86400' } : {};
  sendText(res, 200, body, TYPES[ext] || 'application/octet-stream', extra);
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const { pathname } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'GET' && pathname === '/api/session') {
    const user = await currentUser(req);
    sendJson(res, 200, {
      needsSetup: await userCount() === 0,
      user: user ? { email: user.email } : null,
      brand: loadBrand(),
      chatEnabled: chatConfigured(),
    });
    return;
  }

  if (method === 'POST' && (pathname === '/api/setup' || pathname === '/api/login' || pathname === '/api/logout' || pathname === '/api/password' || pathname === '/api/bot' || pathname === '/api/bots' || pathname === '/api/settings/regenerate-key' || pathname === '/api/chat' || /^\/api\/bots\/[a-z0-9-]+\/key$/.test(pathname))) {
    if (!originAllowed(req)) {
      sendJson(res, 403, { error: 'Blocked.' });
      return;
    }
  }

  if (method === 'POST' && pathname === '/api/setup') {
    if (rateLimit(`setup:${clientIp(req)}`, 8, 15 * 60 * 1000)) {
      sendJson(res, 429, { error: 'Too many tries. Wait a few minutes.' });
      return;
    }
    if (await userCount() > 0) {
      sendJson(res, 403, { error: 'This website already has an owner. Sign in.' });
      return;
    }
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const confirm = String(body.confirm || '');
    if (!validEmail(email)) {
      sendJson(res, 400, { error: 'Enter a valid email address.' });
      return;
    }
    if (password.length < 8 || password.length > 200) {
      sendJson(res, 400, { error: 'Use at least 8 characters for the password.' });
      return;
    }
    if (password !== confirm) {
      sendJson(res, 400, { error: 'Those passwords do not match.' });
      return;
    }
    let id;
    try {
      id = await createUser(email, hashPassword(password));
    } catch {
      sendJson(res, 403, { error: 'This website already has an owner. Sign in.' });
      return;
    }
    const session = await createSession(id);
    sendJson(res, 201, { ok: true, email }, { 'set-cookie': sessionCookie(session.token, req, 14 * 24 * 60 * 60) });
    return;
  }

  if (method === 'POST' && pathname === '/api/login') {
    if (rateLimit(`login:${clientIp(req)}`, 8, 15 * 60 * 1000)) {
      sendJson(res, 429, { error: 'Too many tries. Wait a few minutes.' });
      return;
    }
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const user = await findUserByEmail(email);
    const hash = user ? user.password_hash : DUMMY_HASH;
    const ok = verifyPassword(password, hash) && user;
    if (!ok) {
      sendJson(res, 401, { error: 'That email or password is not right.' });
      return;
    }
    const session = await createSession(user.id);
    sendJson(res, 200, { ok: true, email: user.email }, { 'set-cookie': sessionCookie(session.token, req, 14 * 24 * 60 * 60) });
    return;
  }

  if (method === 'POST' && pathname === '/api/logout') {
    const user = await currentUser(req);
    if (user) await deleteSession(user.token);
    sendJson(res, 200, { ok: true }, { 'set-cookie': clearCookie(req) });
    return;
  }

  if (method === 'POST' && pathname === '/api/password') {
    const user = await requireUser(req, res);
    if (!user) return;
    const body = await readBody(req);
    const current = String(body.current || '');
    const next = String(body.next || '');
    const row = await findUserByEmail(user.email);
    if (!row || !verifyPassword(current, row.password_hash)) {
      sendJson(res, 401, { error: 'The current password is not right.' });
      return;
    }
    if (next.length < 8 || next.length > 200) {
      sendJson(res, 400, { error: 'Use at least 8 characters for the new password.' });
      return;
    }
    await updatePassword(user.id, hashPassword(next));
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'GET' && pathname === '/api/bots') {
    if (!await requireUser(req, res)) return;
    sendJson(res, 200, { bots: await Promise.all((await listBots()).map((bot) => botView(bot, true))) });
    return;
  }

  if (method === 'POST' && pathname === '/api/bots') {
    if (!await requireUser(req, res)) return;
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const broker = String(body.broker || '').trim();
    const symbol = String(body.symbol || '').trim();
    const magic = Number(body.magic);
    if (!name || !broker || !symbol) {
      sendJson(res, 400, { error: 'Enter a name, a broker, and a symbol.' });
      return;
    }
    if (!Number.isInteger(magic) || magic <= 0) {
      sendJson(res, 400, { error: 'Enter the magic number as a whole number.' });
      return;
    }
    if ((await listBots()).some((bot) => bot.magic === magic)) {
      sendJson(res, 400, { error: 'That magic number is already used by another bot.' });
      return;
    }
    const bot = await createBot({ name, broker, symbol, magic });
    sendJson(res, 201, { bot: await botView(bot, true) });
    return;
  }

  const keyRoute = pathname.match(/^\/api\/bots\/([a-z0-9-]+)\/key$/);
  if (method === 'POST' && keyRoute) {
    if (!await requireUser(req, res)) return;
    const bot = await getBot(keyRoute[1]);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    sendJson(res, 200, { bot: await botView(await regenerateBotKey(bot.id), true) });
    return;
  }

  if (method === 'GET' && pathname === '/api/dashboard') {
    if (!await requireUser(req, res)) return;
    const bot = await requestedBot(url);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    sendJson(res, 200, await dashboardPayload(bot));
    return;
  }

  if (method === 'POST' && pathname.startsWith('/api/manual/')) {
    // Demo-only manual trading on the Deriv bot. Same-origin, logged-in,
    // JSON, and an explicit confirm flag are all required.
    if (!req.headers.origin || !originAllowed(req)) {
      sendJson(res, 403, { error: 'Blocked.' });
      return;
    }
    if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
      sendJson(res, 415, { error: 'Send JSON.' });
      return;
    }
    const user = await requireUser(req, res);
    if (!user) return;
    if (rateLimit('manual:' + user.id, 20, 60 * 1000)) {
      sendJson(res, 429, { error: 'Too many manual clicks. Wait a minute.' });
      return;
    }
    const body = await readBody(req);
    if (String(body.botId || '') !== MANUAL_BOT_ID) {
      sendJson(res, 400, { error: 'Manual trading is only available on the Deriv demo bot.' });
      return;
    }
    if (body.confirm !== true) {
      sendJson(res, 400, { error: 'Confirm the trade first.' });
      return;
    }
    if (!derivBot || typeof derivBot.manualOpen !== 'function') {
      sendJson(res, 503, { error: 'The Deriv bot is not running on this server.' });
      return;
    }
    let result;
    if (pathname === '/api/manual/open') {
      const side = String(body.side || '').toLowerCase();
      if (side !== 'buy' && side !== 'sell') {
        sendJson(res, 400, { error: 'Choose buy or sell.' });
        return;
      }
      result = await derivBot.manualOpen(side);
    } else if (pathname === '/api/manual/close') {
      const id = Number(body.contractId);
      if (!Number.isSafeInteger(id) || id <= 0) {
        sendJson(res, 400, { error: 'Choose a trade to close.' });
        return;
      }
      result = await derivBot.manualClose(id);
    } else if (pathname === '/api/manual/close-all') {
      result = await derivBot.manualClose('all');
    } else {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    if (result.ok) sendJson(res, 200, { ok: true, message: result.message || null, closing: result.closing ?? null, contractId: result.contractId ?? null });
    else sendJson(res, result.status || 409, { ok: false, error: result.error });
    return;
  }

  if (method === 'GET' && pathname === '/api/compare') {
    if (!await requireUser(req, res)) return;
    sendJson(res, 200, compareScalpers(await listTrades('all')));
    return;
  }

  if (method === 'GET' && pathname === '/api/bot-stats') {
    if (!await requireUser(req, res)) return;
    const bot = await requestedBot(url);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    sendJson(res, 200, botStatsPayload({
      bot,
      heartbeat: await getHeartbeat(bot.id),
      trades: await listTrades('all'),
      now: Date.now(),
      offlineMs: OFFLINE_MS,
    }));
    return;
  }

  if (method === 'GET' && pathname === '/api/overview') {
    if (!await requireUser(req, res)) return;
    const bots = await listBots();
    const heartbeats = new Map();
    for (const bot of bots) heartbeats.set(bot.id, await getHeartbeat(bot.id));
    sendJson(res, 200, await overviewPayload({
      bots,
      heartbeats,
      trades: await listTrades('all'),
      source: candleSource,
      fresh: url.searchParams.get('fresh') === '1',
      offlineMs: OFFLINE_MS,
    }));
    return;
  }

  if (method === 'GET' && pathname === '/api/insights') {
    if (!await requireUser(req, res)) return;
    const bots = await listBots();
    const wanted = (url.searchParams.get('bot') || 'all').trim();
    if (wanted !== 'all' && !bots.some((b) => b.id === wanted)) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    const heartbeats = new Map();
    for (const bot of bots) heartbeats.set(bot.id, await getHeartbeat(bot.id));
    sendJson(res, 200, await insightsPayload({ bots, botId: wanted, trades: await listTrades('all'), heartbeats, followups }));
    return;
  }

  if (method === 'GET' && pathname === '/api/chart') {
    if (!await requireUser(req, res)) return;
    const bot = await requestedBot(url);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    try {
      const payload = await chartPayload({
        bot,
        tf: url.searchParams.get('tf'),
        source: candleSource,
        trades: await listTrades(bot.id),
        heartbeat: await getHeartbeat(bot.id),
        manual: manualStatusFor(bot),
        fresh: url.searchParams.get('fresh') === '1',
        offlineMs: OFFLINE_MS,
      });
      sendJson(res, 200, payload);
    } catch (error) {
      sendJson(res, 502, { error: 'The price feed is not answering right now. It will retry.' });
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/bot') {
    const user = await requireUser(req, res);
    if (!user) return;
    const body = await readBody(req);
    const bot = await getBot(String(body.botId || body.bot || '').trim()) || await requestedBot(url);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    if (typeof body.enabled !== 'boolean') {
      sendJson(res, 400, { error: 'Choose on or off.' });
      return;
    }
    const updated = await setBotEnabled(bot.id, body.enabled);
    sendJson(res, 200, { tradingEnabled: updated.tradingEnabled, botId: updated.id });
    return;
  }

  if (method === 'GET' && (pathname === '/api/history' || pathname === '/api/history.csv')) {
    if (!await requireUser(req, res)) return;
    const payload = await historyPayload(url);
    if (!payload) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    if (pathname === '/api/history.csv') {
      sendText(res, 200, historyCsv(payload), 'text/csv; charset=utf-8', {
        'content-disposition': 'attachment; filename="trade-history.csv"',
      });
      return;
    }
    sendJson(res, 200, payload);
    return;
  }

  if (method === 'GET' && pathname === '/api/settings') {
    const user = await requireUser(req, res);
    if (!user) return;
    const bot = await requestedBot(url);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    const dash = await dashboardPayload(bot);
    sendJson(res, 200, {
      email: user.email,
      botId: bot.id,
      botName: bot.name,
      broker: bot.broker,
      symbol: bot.symbol,
      magic: bot.magic,
      botKey: bot.botKey,
      publicUrl: publicUrl(req),
      tradingEnabled: dash.tradingEnabled,
      chatEnabled: chatConfigured(),
      profitCap: dash.today.profitCap,
      lossCap: dash.today.lossCap,
      capsFromBot: dash.today.fromBot,
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/settings/regenerate-key') {
    if (!await requireUser(req, res)) return;
    const body = await readBody(req);
    const bot = await getBot(String(body.botId || '').trim()) || await requestedBot(url);
    if (!bot) {
      sendJson(res, 404, { error: 'That bot was not found.' });
      return;
    }
    const updated = await regenerateBotKey(bot.id);
    sendJson(res, 200, { botKey: updated.botKey, botId: updated.id });
    return;
  }

  if (method === 'GET' && pathname === '/download/crash-600-web.mq5') {
    if (!await requireUser(req, res)) return;
    if (!fs.existsSync(eaPath)) {
      sendJson(res, 404, { error: 'The bot file is missing on the server.' });
      return;
    }
    const file = fs.readFileSync(eaPath);
    sendText(res, 200, file, 'application/octet-stream', {
      'content-disposition': 'attachment; filename="Crash 600 V2.00 Web.mq5"',
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/chat') {
    if (!await requireUser(req, res)) return;
    sendJson(res, 200, {
      enabled: chatConfigured(),
      notice: chatConfigured() ? '' : DISABLED_NOTICE,
      messages: (await listChatMessages(100)).map((m) => ({
        role: m.role,
        content: m.content,
        createdAt: m.created_at,
      })),
    });
    return;
  }

  if (method === 'DELETE' && pathname === '/api/chat') {
    if (!originAllowed(req)) {
      sendJson(res, 403, { error: 'Blocked.' });
      return;
    }
    if (!await requireUser(req, res)) return;
    await clearChatMessages();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'POST' && pathname === '/api/chat') {
    const user = await requireUser(req, res);
    if (!user) return;
    if (rateLimit(`chat:${user.id}`, 20, 10 * 60 * 1000)) {
      sendJson(res, 429, { error: 'Give it a moment and try again.' });
      return;
    }
    const body = await readBody(req);
    const message = String(body.message || '').trim();
    if (!message) {
      sendJson(res, 400, { error: 'Type a question first.' });
      return;
    }
    if (message.length > 2000) {
      sendJson(res, 400, { error: 'That question is too long.' });
      return;
    }
    if (!chatConfigured()) {
      sendJson(res, 200, { enabled: false, reply: DISABLED_NOTICE, messages: [] });
      return;
    }
    try {
      const history = await listChatMessages(20);
      const result = await answerQuestion(message, history, String(body.botId || '').trim());
      if (!result.enabled) {
        sendJson(res, 200, { enabled: false, reply: result.reply, messages: [] });
        return;
      }
      await addChatMessage('user', message);
      await addChatMessage('assistant', result.reply);
      sendJson(res, 200, {
        enabled: true,
        reply: result.reply,
        messages: (await listChatMessages(100)).map((m) => ({
          role: m.role,
          content: m.content,
          createdAt: m.created_at,
        })),
      });
    } catch (error) {
      sendJson(res, 502, { error: error.publicMessage || 'The AI service did not answer. Your trades are fine. Try again in a moment.' });
    }
    return;
  }

  if (pathname.startsWith('/api/ea/')) {
    if (method === 'GET' && pathname === '/api/ea/control') {
      const found = await eaBot(req, { bot_id: url.searchParams.get('bot_id') || '' });
      if (found.error) {
        sendJson(res, found.status, { error: found.error });
        return;
      }
      sendJson(res, 200, {
        trading_enabled: found.bot.tradingEnabled,
        bot_id: found.bot.id,
        magic: found.bot.magic,
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/ea/heartbeat') {
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { error: 'Expected an object.' });
        return;
      }
      const found = await eaBot(req, body);
      if (found.error) {
        sendJson(res, found.status, { error: found.error });
        return;
      }
      const positions = Array.isArray(body.positions) ? body.positions.slice(0, 100) : [];
      await saveHeartbeat(found.bot.id, { ...body, bot_id: found.bot.id, positions });
      sendJson(res, 200, { ok: true, bot_id: found.bot.id, trading_enabled: found.bot.tradingEnabled });
      return;
    }
    if (method === 'POST' && pathname === '/api/ea/trades') {
      const body = await readBody(req);
      const found = await eaBot(req, body);
      if (found.error) {
        sendJson(res, found.status, { error: found.error });
        return;
      }
      const deals = Array.isArray(body?.deals) ? body.deals.slice(0, 50) : [];
      if (!deals.length) {
        sendJson(res, 400, { error: 'No deals.' });
        return;
      }
      let saved = 0;
      let duplicates = 0;
      let rejected = 0;
      for (const raw of deals) {
        const deal = normalizeDeal(raw);
        if (!deal) {
          rejected += 1;
          continue;
        }
        if (deal.magic && Number(deal.magic) !== found.bot.magic) {
          rejected += 1;
          continue;
        }
        deal.bot_id = found.bot.id;
        deal.magic = String(found.bot.magic);
        if (await insertTrade(deal)) saved += 1;
        else duplicates += 1;
      }
      sendJson(res, 200, { ok: true, bot_id: found.bot.id, saved, duplicates, rejected });
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if (method === 'GET' && !pathname.startsWith('/api/')) {
    servePublic(res, pathname);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

export async function startServer(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  await openDatabase({ dataDir, useRemote: !options.dataDir });
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const port = options.port ?? Number(process.env.PORT || 8787);
  if (options.derivBot) setDerivBot(options.derivBot);
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const status = error.status || 500;
      if (status >= 500) console.error(error);
      if (!res.headersSent) {
        const message = status === 400
          ? 'That was not valid data.'
          : status === 413
            ? 'That update was too large.'
            : 'Something went wrong on the website. Try again.';
        sendJson(res, status, { error: message });
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const address = server.address();
      resolve({
        server,
        port: address.port,
        host,
        dataDir,
        close: () => new Promise((done) => {
          if (options.derivBot) setDerivBot(null);
          server.close(() => {
            closeDatabase();
            done();
          });
        }),
      });
    });
  });
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;
if (isMain) {
  startServer().then(({ port, host }) => {
    console.log(`RVT Trading desk listening on ${host}:${port}`);
    const claims = createClaims();
    const deriv = startDerivBot({ claims });
    const longTrader = startDerivLongBot({ claims });
    const improving = startDerivImprovingBot({ claims });
    setDerivBot(deriv);
    const keepAlive = startKeepAlive();
    const shutdown = () => {
      deriv.stop();
      longTrader.stop();
      improving.stop();
      keepAlive.stop();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  });
}
