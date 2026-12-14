import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { startServer } from '../src/server.mjs';
import { addDays, buildReport, jhbDate } from '../src/stats.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function check(cond, message) {
  if (!cond) {
    failures.push(message);
    console.error('FAIL:', message);
  }
}

function checkDates() {
  check(jhbDate('2026-01-15T22:00:00Z') === '2026-01-16', 'January midnight rolls to the next Johannesburg day');
  check(jhbDate('2026-07-15T22:00:00Z') === '2026-07-16', 'July midnight rolls to the next Johannesburg day');
  check(jhbDate('2026-12-10T21:30:00.000Z') === '2026-12-10', '21:30 UTC is still 10 Dec in Johannesburg');
  check(jhbDate('2026-12-10T22:30:00.000Z') === '2026-12-11', '22:30 UTC is 11 Dec in Johannesburg');

  const now = new Date('2026-12-10T12:00:00Z');
  const report = buildReport([
    { closeTime: '2026-12-10T21:00:00Z', net: 10 },
    { closeTime: '2026-12-10T23:00:00Z', net: -4 },
    { closeTime: '2026-12-11T10:00:00Z', net: 2.5 },
  ], now);
  check(report.todayDate === '2026-12-10', 'report today is 10 Dec');
  const day10 = report.days.find((day) => day.date === '2026-12-10');
  const day11 = report.days.find((day) => day.date === '2026-12-11');
  check(day10 && day10.trades === 1 && day10.wins === 1 && day10.profit === 10 && day10.loss === 0 && day10.net === 10 && day10.running === 10, '10 Dec totals');
  check(day11 && day11.trades === 2 && day11.wins === 1 && day11.profit === 2.5 && day11.loss === -4 && day11.net === -1.5 && day11.running === 8.5, '11 Dec totals');
  check(report.totals.net === 8.5 && report.totals.trades === 3 && report.totals.wins === 2, 'overall totals');
  check(report.worstDay && report.worstDay.date === '2026-12-11' && report.worstDay.net === -1.5, 'worst day');
  check(report.bestDay && report.bestDay.date === '2026-12-10' && report.bestDay.net === 10, 'best day');
  check(report.thisWeek.from === addDays('2026-12-10', -((new Date(Date.UTC(2026, 11, 10)).getUTCDay() + 6) % 7)), 'week starts Monday');
}

function checkEaFile() {
  const file = path.join(root, 'ea', 'Crash 600 V2.00 Web.mq5');
  const text = fs.readFileSync(file, 'utf8');
  const bad = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trimEnd();
    if (trimmed.endsWith('&&') || trimmed.endsWith('||')) bad.push(index + 1);
  });
  check(bad.length === 0, `EA has boolean lines split at ${bad.join(', ')}`);
  check(text.includes('WebNewTradesAllowed'), 'EA has the website gate');
  check(text.indexOf('if(!WebNewTradesAllowed()) return;') < text.indexOf('trade.Buy('), 'gate is before any buy');
  check((text.match(/trade\.Buy\(/g) || []).length === 1, 'one buy call');
  check((text.match(/trade\.Sell\(/g) || []).length === 1, 'one sell call');
  check(text.includes('InpDailyProfitTarget'), 'profit cap input kept');
  check(text.includes('daily loss cap (closed losers + floating losses)'), 'loss-cap wording kept');
    check(text.includes('X-Bot-Key'), 'EA sends the bot key');
    check(text.includes('InpBotId') && text.includes('crash600'), 'EA sends the Crash 600 bot id');
  check(!text.includes('OpenTrade') || text.includes('No new trades'), 'off behaviour is described');
}

function cookieFrom(response, jar) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [];
  for (const item of list) {
    const pair = item.split(';')[0];
    if (pair.startsWith('rvt_session=')) jar.cookie = pair;
  }
}

async function request(base, jar, pathName, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body != null && !headers['content-type']) headers['content-type'] = 'application/json';
  if (jar.cookie) headers.cookie = jar.cookie;
  const response = await fetch(base + pathName, { ...options, headers });
  cookieFrom(response, jar);
  const text = await response.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: response.status, data, text };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function main() {
  checkDates();
  checkEaFile();

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvt-'));
  const password = crypto.randomBytes(18).toString('hex');
  const email = 'ruben@example.com';
  delete process.env.AI_API_KEY;
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${running.port}`;
  const jar = { cookie: '' };
  const stranger = { cookie: '' };

  const mockHits = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      mockHits.push(body);
      const toolCount = body.messages.filter((message) => message.role === 'tool').length;
      let message;
      if (toolCount === 0) {
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_off',
            type: 'function',
            function: { name: 'set_trading', arguments: '{"enabled":false}' },
          }],
        };
      } else if (toolCount === 1) {
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_days',
            type: 'function',
            function: { name: 'get_daily_summaries', arguments: '{}' },
          }],
        };
      } else {
        message = { role: 'assistant', content: 'Your saved trades are the only numbers I can use.' };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  const mockPort = await listen(mock);

  try {
    const home = await request(base, stranger, '/');
    check(home.status === 200 && home.text.includes('RVT Trading'), 'home page names the desk');
    check(home.text.includes('/brand/background.webp') || home.text.includes('styles.css'), 'home page loads the themed styles');
    check(home.text.includes('loading-monogram.webp'), 'loading splash is present');

    const health = await request(base, stranger, '/api/health');
    check(health.status === 200 && health.data.ok === true, 'health');

    const locked = await request(base, stranger, '/api/dashboard');
    check(locked.status === 401, 'dashboard requires sign-in');

    const created = await request(base, jar, '/api/setup', {
      method: 'POST',
      body: JSON.stringify({ email, password, confirm: password }),
    });
    check(created.status === 201, 'owner account can be created');
    check(Boolean(jar.cookie.includes('HttpOnly') || jar.cookie.startsWith('rvt_session=')), 'session cookie set');

    const again = await request(base, stranger, '/api/setup', {
      method: 'POST',
      body: JSON.stringify({ email: 'other@example.com', password, confirm: password }),
    });
    check(again.status === 403, 'second account is refused');

    await request(base, jar, '/api/logout', { method: 'POST', body: '{}' });
    const badLogin = await request(base, jar, '/api/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'wrong-password' }),
    });
    check(badLogin.status === 401 && !JSON.stringify(badLogin.data).includes('scrypt'), 'wrong password rejected');

    const login = await request(base, jar, '/api/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    check(login.status === 200, 'owner can sign in');

    const settings = await request(base, jar, '/api/settings');
    const botKey = settings.data.botKey;
    check(settings.status === 200 && typeof botKey === 'string' && botKey.length >= 32, 'settings shows a bot key');
    check(!settings.text.includes(password), 'password is not in settings');

    const noKey = await request(base, stranger, '/api/ea/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ balance: 1 }),
    });
    check(noKey.status === 401, 'heartbeat without the key is rejected');

    const heartbeat = await request(base, stranger, '/api/ea/heartbeat', {
      method: 'POST',
      headers: { 'x-bot-key': botKey },
      body: JSON.stringify({
        balance: 10000,
        equity: 10012.5,
        margin: 10,
        margin_free: 9990,
        currency: 'USD',
        login: 12345678,
        server: 'Deriv-Demo',
        company: 'Deriv',
        symbol: 'Crash 600 Index',
        magic: 26120301,
        daily_pnl: 12.4,
        daily_loss: 3.2,
        profit_cap: 80,
        loss_cap: 15,
        entries_today: 2,
        max_trades: 10,
        day_stopped: false,
        positions: [{
          ticket: 555,
          symbol: 'Crash 600 Index',
          side: 'sell',
          volume: 0.2,
          price_open: 12345.67,
          sl: 12400,
          tp: 0,
          time: '2026-12-10T18:00:00Z',
          profit: 1.25,
          swap: -0.05,
        }],
      }),
    });
    check(heartbeat.status === 200 && heartbeat.data.trading_enabled === true && heartbeat.data.bot_id === 'crash600', 'heartbeat accepted for Crash 600');

    const bots = await request(base, jar, '/api/bots');
    const crashBot = bots.data.bots.find((bot) => bot.id === 'crash600');
    const smashBot = bots.data.bots.find((bot) => bot.id === 'smash');
    check(bots.status === 200 && crashBot && crashBot.name === 'Crash 600 V2.00', 'Crash 600 is seeded');
    check(smashBot && smashBot.name === 'SMASH V3.00' && smashBot.broker === 'Space Markets' && smashBot.magic === 26121101, 'SMASH is seeded');
    check(smashBot.symbol === 'SMASH 500/800/1000', 'SMASH symbols are seeded');
    check(crashBot.botKey === botKey && smashBot.botKey !== botKey, 'each bot has its own key');

    const wrongBot = await request(base, stranger, '/api/ea/heartbeat', {
      method: 'POST',
      headers: { 'x-bot-key': botKey },
      body: JSON.stringify({ bot_id: 'smash', magic: 26120301, balance: 1 }),
    });
    check(wrongBot.status === 403, 'a key cannot post as a different bot');

    const smashBeat = await request(base, stranger, '/api/ea/heartbeat', {
      method: 'POST',
      headers: { 'x-bot-key': smashBot.botKey },
      body: JSON.stringify({
        bot_id: 'smash',
        magic: 26121101,
        balance: 50,
        equity: 51,
        currency: 'USD',
        symbol: 'SMASH 500',
        server: 'SpaceMarkets-Demo',
        positions: [],
      }),
    });
    check(smashBeat.status === 200 && smashBeat.data.bot_id === 'smash', 'SMASH heartbeat is separate');

    const dash = await request(base, jar, '/api/dashboard');
    check(dash.data.online === true, 'fresh heartbeat is online');
    check(dash.data.tradingEnabled === true, 'switch starts on');
    check(dash.data.account.balance === 10000 && dash.data.account.equity === 10012.5, 'balance and equity');
    check(dash.data.today.pnl === 12.4 && dash.data.today.loss === 3.2, 'today result and loss metric');
    check(dash.data.today.profitCap === 80 && dash.data.today.lossCap === 15, 'caps from the bot');
    check(dash.data.positions.length === 1 && dash.data.positions[0].side === 'sell', 'open trade side');
    check(dash.data.positions[0].profit === 1.2, 'open profit includes swap');
    check(dash.data.symbol === 'Crash 600 Index', 'symbol');
    check(dash.data.bot && dash.data.bot.id === 'crash600' && dash.data.account.balance === 10000, 'Crash 600 balance stays its own');
    const smashDash = await request(base, jar, '/api/dashboard?bot=smash');
    check(smashDash.data.online === true && smashDash.data.account.balance === 50, 'SMASH dashboard shows only SMASH');
    check(smashDash.data.bot.name === 'SMASH V3.00', 'SMASH name on its dashboard');

    const deals = {
      deals: [
        {
          deal_ticket: 1001,
          position_id: 9001,
          symbol: 'Crash 600 Index',
          side: 'sell',
          volume: 0.2,
          open_time: '2026-12-10T20:15:00Z',
          close_time: '2026-12-10T21:00:00Z',
          open_price: 12000,
          close_price: 11950,
          profit: 10,
          swap: 0,
          commission: 0,
          exit_reason: 'stop loss',
          magic: 26120301,
        },
        {
          deal_ticket: 1002,
          symbol: 'Crash 600 Index',
          side: 'sell',
          volume: 0.2,
          open_time: '2026-12-10T22:30:00Z',
          close_time: '2026-12-10T23:00:00Z',
          open_price: 11900,
          close_price: 11940,
          profit: -4,
          swap: 0,
          commission: 0,
          exit_reason: 'expert',
        },
        {
          deal_ticket: 1003,
          symbol: 'Crash 600 Index',
          side: 'sell',
          volume: 0.2,
          open_time: '2026-12-11T09:00:00Z',
          close_time: '2026-12-11T10:00:00Z',
          open_price: 11800,
          close_price: 11770,
          profit: 2.5,
          swap: 0,
          commission: 0,
          exit_reason: 'expert',
        },
      ],
    };
    const posted = await request(base, stranger, '/api/ea/trades', {
      method: 'POST',
      headers: { 'x-bot-key': botKey },
      body: JSON.stringify(deals),
    });
    check(posted.status === 200 && posted.data.saved === 3 && posted.data.duplicates === 0, 'three closed trades saved');
    const postedAgain = await request(base, stranger, '/api/ea/trades', {
      method: 'POST',
      headers: { 'x-bot-key': botKey },
      body: JSON.stringify({ deals: [deals.deals[0]] }),
    });
    check(postedAgain.data.saved === 0 && postedAgain.data.duplicates === 1, 'deal ticket is not saved twice');

    const history = await request(base, jar, '/api/history');
    const rows = history.data.days;
    const older = rows.find((day) => day.date === '2026-12-10');
    const newer = rows.find((day) => day.date === '2026-12-11');
    check(rows[0].date === '2026-12-11', 'newest day is first');
    check(older && older.trades === 1 && older.net === 10 && older.running === 10, 'history 10 Dec');
    check(newer && newer.trades === 2 && newer.net === -1.5 && newer.running === 8.5, 'history 11 Dec running total');
    check(history.data.totals.net === 8.5 && history.data.totals.wins === 2, 'history overall');
    const firstTrade = history.data.trades.find((trade) => trade.dealTicket === '1001');
    check(firstTrade && firstTrade.side === 'sell' && firstTrade.exitReason === 'stop loss' && firstTrade.durationLabel === '45m 0s' && firstTrade.volume === 0.2, 'trade fields');
    check(firstTrade.openLabel.includes('10 Dec 2026'), 'open time shown in Johannesburg');
    check(older.winRate === 1 && older.avgHoldSec === 2700, '10 Dec win rate and hold time');
    check(newer.winRate === 0.5 && newer.avgHoldSec === 2700 && newer.runningWinRate === 0.6667, '11 Dec running win rate');
    check(history.data.totals.avgHoldLabel === '45m 0s', 'overall average hold');

    const losses = await request(base, jar, '/api/history?bot=crash600&result=loss');
    check(losses.data.trades.length === 1 && losses.data.trades[0].dealTicket === '1002', 'loss filter');
    const dated = await request(base, jar, '/api/history?bot=crash600&from=2026-12-11&to=2026-12-11');
    check(dated.data.trades.length === 2 && dated.data.days.length === 1, 'date filter');
    const symbolOnly = await request(base, jar, '/api/history?bot=all&symbol=Crash%20600%20Index');
    check(symbolOnly.data.trades.length === 3, 'symbol filter');

    const smashTrade = await request(base, stranger, '/api/ea/trades', {
      method: 'POST',
      headers: { 'x-bot-key': smashBot.botKey },
      body: JSON.stringify({
        bot_id: 'smash',
        magic: 26121101,
        deals: [{
          deal_ticket: 2001,
          symbol: 'SMASH 500',
          side: 'buy',
          volume: 0.5,
          open_time: '2026-12-11T07:00:00Z',
          close_time: '2026-12-11T08:00:00Z',
          open_price: 100,
          close_price: 110,
          profit: 5,
          swap: 0,
          commission: 0,
          exit_reason: 'expert',
        }],
      }),
    });
    check(smashTrade.status === 200 && smashTrade.data.saved === 1, 'SMASH trade saved on its own bot');
    const allHistory = await request(base, jar, '/api/history?bot=all');
    const crashOnly = await request(base, jar, '/api/history?bot=crash600');
    check(allHistory.data.trades.length === 4, 'all bots includes both histories');
    check(crashOnly.data.trades.length === 3, 'Crash 600 history does not include SMASH');
    const csv = await request(base, jar, '/api/history.csv?bot=all');
    check(csv.status === 200 && csv.text.includes('Time held') && csv.text.includes('SMASH 500') && csv.text.includes('Crash 600 Index'), 'CSV export');

    const blocked = await request(base, stranger, '/api/bot', {
      method: 'POST',
      headers: { 'x-bot-key': botKey },
      body: JSON.stringify({ enabled: false }),
    });
    check(blocked.status === 401, 'the bot key cannot flip the switch');

    const off = await request(base, jar, '/api/bot', {
      method: 'POST',
      body: JSON.stringify({ enabled: false }),
    });
    check(off.status === 200 && off.data.tradingEnabled === false, 'owner can turn the bot off');
    const polled = await request(base, stranger, '/api/ea/control', {
      headers: { 'x-bot-key': botKey },
    });
    check(polled.status === 200 && polled.data.trading_enabled === false && polled.data.bot_id === 'crash600', 'EA poll sees OFF for Crash 600');
    const smashPoll = await request(base, stranger, '/api/ea/control?bot_id=smash', {
      headers: { 'x-bot-key': smashBot.botKey },
    });
    check(smashPoll.status === 200 && smashPoll.data.trading_enabled === true, 'SMASH stays on when Crash 600 is off');
    const backOn = await request(base, jar, '/api/bot', {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
    check(backOn.data.tradingEnabled === true, 'owner can turn the bot on');

    const direct = createClient({ url: `file:${path.join(dataDir, 'app.db')}` });
    await direct.execute({
      sql: 'UPDATE bot_heartbeats SET received_at = ? WHERE bot_id = ?',
      args: [Date.now() - 5 * 60 * 1000, 'crash600'],
    });
    direct.close();
    const stale = await request(base, jar, '/api/dashboard');
    check(stale.data.online === false && stale.data.tradingEnabled === true, 'no heartbeat for 2 minutes is offline even if the switch is on');

    const chatOff = await request(base, jar, '/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'How much did I make this week?' }),
    });
    check(chatOff.status === 200 && chatOff.data.enabled === false, 'chat stays off without a key');
    check(String(chatOff.data.reply).includes('Add your AI key to enable chat'), 'chat explains how to enable it');

    process.env.AI_API_KEY = 'test-key-not-real';
    process.env.AI_BASE_URL = `http://127.0.0.1:${mockPort}/v1`;
    process.env.AI_MODEL = 'mock-model';
    const before = await request(base, jar, '/api/dashboard');
    const chatOn = await request(base, jar, '/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'Turn the bot off and what was my worst day?' }),
    });
    const after = await request(base, jar, '/api/dashboard');
    check(chatOn.status === 200 && chatOn.data.enabled === true, 'chat answers when a key is set');
    check(chatOn.data.reply.includes('saved trades'), 'chat returns the model reply');
    check(before.data.tradingEnabled === after.data.tradingEnabled, 'chat did not change the on/off switch');
    check(mockHits.length >= 3, 'chat called the model for tool rounds');
    const toolNames = (mockHits[0].tools || []).map((tool) => tool.function.name);
    check(toolNames.includes('get_daily_summaries') && toolNames.includes('get_trades') && !toolNames.includes('set_trading'), 'model tools are read only');
    const snapshot = mockHits[0].messages[0].content;
    check(snapshot.includes('"net":10') || snapshot.includes('"net": 10'), 'prompt contains the real 10 profit');
    check(!snapshot.includes(botKey), 'prompt does not contain the bot key');
    check(snapshot.includes('SMASH V3.00') && snapshot.includes('Crash 600 V2.00'), 'chat can see every bot');
    const toolBlob = JSON.stringify(mockHits[2].messages.filter((message) => message.role === 'tool'));
    check(toolBlob.includes('Read only') && toolBlob.includes('\\"net\\":10'), 'tool results include the refusal and the real day net');

    const file = await request(base, jar, '/download/crash-600-web.mq5');
    check(file.status === 200 && file.text.includes('WebNewTradesAllowed'), 'signed-in download returns the EA');
    const hiddenFile = await request(base, stranger, '/download/crash-600-web.mq5');
    check(hiddenFile.status === 401, 'EA download requires sign-in');

    const pageJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    check(pageJs.includes('prefers-reduced-motion'), 'background respects reduced motion');
  } finally {
    delete process.env.AI_API_KEY;
    await running.close();
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('All checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
