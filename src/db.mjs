import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createClient } from '@libsql/client';
import { DERIV_BOT, DERIV_IMPROVING_BOT, DERIV_LONG_BOT } from './deriv/constants.mjs';

let client;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS heartbeat (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  received_at INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trades (
  deal_ticket TEXT PRIMARY KEY,
  position_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  volume REAL,
  open_time TEXT,
  close_time TEXT NOT NULL,
  open_price REAL,
  close_price REAL,
  profit REAL,
  swap REAL,
  commission REAL,
  net REAL NOT NULL,
  duration_sec INTEGER,
  exit_reason TEXT,
  magic TEXT,
  comment TEXT,
  bot_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trades_close ON trades(close_time);
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  broker TEXT NOT NULL,
  symbol TEXT NOT NULL,
  magic INTEGER NOT NULL UNIQUE,
  bot_key TEXT NOT NULL UNIQUE,
  trading_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_heartbeats (
  bot_id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  content TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_state (
  bot_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trade_followups (
  deal_ticket TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
`;

const SEEDED_BOTS = [
  { id: 'crash600', name: 'Crash 600 V2.00', broker: 'Deriv', symbol: 'Crash 600 Index', magic: 26120301 },
  { id: 'smash', name: 'SMASH V3.00', broker: 'Space Markets', symbol: 'SMASH 500/800/1000', magic: 26121101 },
  { id: DERIV_BOT.id, name: DERIV_BOT.name, broker: DERIV_BOT.broker, symbol: DERIV_BOT.symbol, magic: DERIV_BOT.magic, lockName: true },
  { id: DERIV_LONG_BOT.id, name: DERIV_LONG_BOT.name, broker: DERIV_LONG_BOT.broker, symbol: DERIV_LONG_BOT.symbol, magic: DERIV_LONG_BOT.magic, lockName: true },
  { id: DERIV_IMPROVING_BOT.id, name: DERIV_IMPROVING_BOT.name, broker: DERIV_IMPROVING_BOT.broker, symbol: DERIV_IMPROVING_BOT.symbol, magic: DERIV_IMPROVING_BOT.magic, lockName: true },
];

function localFileUrl(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  return `file:${path.resolve(dataDir, 'app.db')}`;
}

export async function openDatabase(options = {}) {
  const dataDir = typeof options === 'string'
    ? options
    : (options.dataDir || path.join(process.cwd(), 'data'));
  const useRemote = typeof options !== 'string' && options.useRemote && process.env.TURSO_DATABASE_URL;
  const url = useRemote ? process.env.TURSO_DATABASE_URL : localFileUrl(dataDir);
  const authToken = useRemote ? process.env.TURSO_AUTH_TOKEN : undefined;
  client = createClient({ url, authToken });
  if (url.startsWith('file:')) {
    await client.execute('PRAGMA journal_mode = WAL');
    await client.execute('PRAGMA busy_timeout = 3000');
  }
  await client.executeMultiple(SCHEMA);
  await ensureTradeBotColumn();
  await ensureChatCreatedColumn();
  await seedBots();
  return client;
}

export function closeDatabase() {
  if (client && typeof client.close === 'function') client.close();
  client = null;
}

function database() {
  if (!client) throw new Error('Database is not open');
  return client;
}

function argsOf(values) {
  return values.map((value) => (value === undefined ? null : value));
}

async function run(sql, args = []) {
  return database().execute({ sql, args: argsOf(args) });
}

function plain(row) {
  if (!row) return null;
  const out = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    out[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return out;
}

async function one(sql, args) {
  const result = await run(sql, args);
  return plain(result.rows[0]);
}

async function many(sql, args) {
  const result = await run(sql, args);
  return result.rows.map((row) => plain(row));
}

async function ensureTradeBotColumn() {
  const cols = await many('PRAGMA table_info(trades)');
  if (!cols.some((col) => col.name === 'bot_id')) {
    await run('ALTER TABLE trades ADD COLUMN bot_id TEXT');
  }
}

async function ensureChatCreatedColumn() {
  const cols = await many('PRAGMA table_info(chat_messages)');
  if (!cols.some((col) => col.name === 'created_at')) {
    await run('ALTER TABLE chat_messages ADD COLUMN created_at TEXT');
  }
}

async function seedBots() {
  const oldKey = await getSetting('bot_key');
  const oldFlag = await getSetting('trading_enabled');
  for (const seed of SEEDED_BOTS) {
    if (await getBot(seed.id)) continue;
    const taken = await one('SELECT id FROM bots WHERE magic = ?', [seed.magic]);
    if (taken) continue;
    const key = seed.id === 'crash600' && oldKey ? oldKey : crypto.randomBytes(24).toString('hex');
    const enabled = seed.id === 'crash600' && oldFlag === '0' ? 0 : 1;
    await run(
      `INSERT INTO bots(id, name, broker, symbol, magic, bot_key, trading_enabled, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      [seed.id, seed.name, seed.broker, seed.symbol, seed.magic, key, enabled, new Date().toISOString()]
    );
  }
  for (const seed of SEEDED_BOTS) {
    if (!seed.lockName) continue;
    await run('UPDATE bots SET name = ? WHERE id = ? AND name != ?', [seed.name, seed.id, seed.name]);
  }
  const oldBeat = await one('SELECT received_at, body FROM heartbeat WHERE id = 1');
  if (oldBeat && await getBot('crash600') && !await getHeartbeat('crash600')) {
    await saveHeartbeat('crash600', JSON.parse(oldBeat.body));
    await run('UPDATE bot_heartbeats SET received_at = ? WHERE bot_id = ?', [oldBeat.received_at, 'crash600']);
  }
  await run(`UPDATE trades SET bot_id = 'crash600' WHERE bot_id IS NULL AND (magic IS NULL OR magic = '' OR magic = '26120301')`);
  await run(`UPDATE trades SET bot_id = 'smash' WHERE bot_id IS NULL AND magic = '26121101'`);
}

export async function getSetting(key) {
  const row = await one('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : null;
}

export async function setSetting(key, value) {
  await run(
    `INSERT INTO settings(key, value) VALUES(?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, String(value)]
  );
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export async function userCount() {
  const row = await one('SELECT COUNT(*) AS n FROM users');
  return row ? row.n : 0;
}

export async function findUserByEmail(email) {
  return one('SELECT id, email, password_hash FROM users WHERE email = ?', [email]);
}

export async function findUserById(id) {
  return one('SELECT id, email FROM users WHERE id = ?', [id]);
}

export async function createUser(email, passwordHash) {
  const result = await run(
    'INSERT INTO users(email, password_hash, created_at) VALUES(?, ?, ?)',
    [email, passwordHash, new Date().toISOString()]
  );
  return Number(result.lastInsertRowid);
}

export async function updatePassword(userId, passwordHash) {
  await run('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, userId]);
}

export async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + 14 * 24 * 60 * 60 * 1000;
  await run('INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)', [token, userId, expires]);
  return { token, expires };
}

export async function getSession(token) {
  if (!token) return null;
  const row = await one(
    `SELECT s.token, s.expires_at, u.id AS user_id, u.email
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`,
    [token]
  );
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await run('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }
  return row;
}

export async function touchSession(token) {
  const expires = Date.now() + 14 * 24 * 60 * 60 * 1000;
  await run('UPDATE sessions SET expires_at = ? WHERE token = ?', [expires, token]);
  return expires;
}

export async function deleteSession(token) {
  if (!token) return;
  await run('DELETE FROM sessions WHERE token = ?', [token]);
}

function mapBot(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    broker: row.broker,
    symbol: row.symbol,
    magic: row.magic,
    botKey: row.bot_key,
    tradingEnabled: row.trading_enabled !== 0,
    createdAt: row.created_at,
  };
}

export async function listBots() {
  const rows = await many('SELECT * FROM bots ORDER BY created_at ASC, id ASC');
  return rows.map(mapBot);
}

export async function getBot(id) {
  if (!id) return null;
  return mapBot(await one('SELECT * FROM bots WHERE id = ?', [id]));
}

export async function findBotByKey(presented) {
  if (presented == null || presented === '') return null;
  const incoming = Buffer.from(String(presented));
  const rows = await many('SELECT * FROM bots');
  for (const row of rows) {
    const expected = Buffer.from(row.bot_key);
    if (expected.length !== incoming.length) continue;
    if (crypto.timingSafeEqual(expected, incoming)) return mapBot(row);
  }
  return null;
}

export async function createBot({ name, broker, symbol, magic }) {
  const id = await uniqueBotId(name);
  const key = crypto.randomBytes(24).toString('hex');
  await run(
    `INSERT INTO bots(id, name, broker, symbol, magic, bot_key, trading_enabled, created_at)
     VALUES(?, ?, ?, ?, ?, ?, 1, ?)`,
    [id, name, broker, symbol, magic, key, new Date().toISOString()]
  );
  return getBot(id);
}

async function uniqueBotId(name) {
  let base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
  if (!base) base = 'bot';
  let id = base;
  let n = 2;
  while (await getBot(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  return id;
}

export async function setBotEnabled(id, enabled) {
  await run('UPDATE bots SET trading_enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
  return getBot(id);
}

export async function regenerateBotKey(id) {
  const key = crypto.randomBytes(24).toString('hex');
  await run('UPDATE bots SET bot_key = ? WHERE id = ?', [key, id]);
  return getBot(id);
}

export async function saveHeartbeat(botId, body) {
  const json = JSON.stringify(body);
  const now = Date.now();
  await run(
    `INSERT INTO bot_heartbeats(bot_id, received_at, body) VALUES(?, ?, ?)
     ON CONFLICT(bot_id) DO UPDATE SET received_at = excluded.received_at, body = excluded.body`,
    [botId, now, json]
  );
  return now;
}

export async function saveBotState(botId, body) {
  const json = JSON.stringify(body ?? {});
  await run(
    `INSERT INTO bot_state(bot_id, body, updated_at) VALUES(?, ?, ?)
     ON CONFLICT(bot_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
    [botId, json, new Date().toISOString()]
  );
}

export async function getBotState(botId) {
  if (!botId) return null;
  const row = await one('SELECT body FROM bot_state WHERE bot_id = ?', [botId]);
  if (!row) return null;
  try {
    return JSON.parse(row.body);
  } catch {
    return null;
  }
}

export async function getHeartbeat(botId) {
  if (!botId) return null;
  const row = await one('SELECT received_at, body FROM bot_heartbeats WHERE bot_id = ?', [botId]);
  if (!row) return null;
  let body = {};
  try {
    body = JSON.parse(row.body);
  } catch {
    body = {};
  }
  return { received_at: row.received_at, body };
}

export async function insertTrade(trade) {
  const result = await run(
    `INSERT OR IGNORE INTO trades(
       deal_ticket, position_id, symbol, side, volume, open_time, close_time,
       open_price, close_price, profit, swap, commission, net, duration_sec,
       exit_reason, magic, comment, bot_id, created_at
     ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      trade.deal_ticket,
      trade.position_id,
      trade.symbol,
      trade.side,
      trade.volume,
      trade.open_time,
      trade.close_time,
      trade.open_price,
      trade.close_price,
      trade.profit,
      trade.swap,
      trade.commission,
      trade.net,
      trade.duration_sec,
      trade.exit_reason,
      trade.magic,
      trade.comment,
      trade.bot_id,
      new Date().toISOString(),
    ]
  );
  return result.rowsAffected > 0;
}

export async function getFollowups(tickets) {
  const out = new Map();
  const list = (Array.isArray(tickets) ? tickets : []).map(String).slice(0, 50);
  if (!list.length) return out;
  const rows = await many(`SELECT deal_ticket, body FROM trade_followups WHERE deal_ticket IN (${list.map(() => '?').join(',')})`, list);
  for (const row of rows) {
    try { out.set(row.deal_ticket, JSON.parse(row.body)); } catch { /* ignore a bad row */ }
  }
  return out;
}

export async function saveFollowup(ticket, body) {
  await run(
    `INSERT INTO trade_followups(deal_ticket, body, computed_at) VALUES(?, ?, ?)
     ON CONFLICT(deal_ticket) DO UPDATE SET body = excluded.body, computed_at = excluded.computed_at`,
    [String(ticket), JSON.stringify(body), new Date().toISOString()]
  );
}

export async function listTrades(botId) {
  if (botId && botId !== 'all') {
    return many('SELECT * FROM trades WHERE bot_id = ? ORDER BY close_time ASC, deal_ticket ASC', [botId]);
  }
  return many('SELECT * FROM trades ORDER BY close_time ASC, deal_ticket ASC');
}

export async function listChatMessages(limit = 100) {
  const rows = await many(
    'SELECT id, role, content, created_at FROM chat_messages ORDER BY id DESC LIMIT ?',
    [limit]
  );
  return rows.reverse();
}

export async function addChatMessage(role, content) {
  await run(
    'INSERT INTO chat_messages(role, content, created_at) VALUES(?, ?, ?)',
    [role, content, new Date().toISOString()]
  );
  await run(
    `DELETE FROM chat_messages WHERE id NOT IN (
       SELECT id FROM chat_messages ORDER BY id DESC LIMIT 200
     )`
  );
}

export async function clearChatMessages() {
  await run('DELETE FROM chat_messages');
}
