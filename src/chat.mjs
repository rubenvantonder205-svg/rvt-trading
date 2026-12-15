import { getBot, getHeartbeat, listBots, listTrades } from './db.mjs';
import { isDerivBotId } from './deriv/constants.mjs';
import { buildReport, formatDuration, formatJhb, jhbDate } from './stats.mjs';

export const DISABLED_NOTICE =
  'Add your AI key to enable chat. The key goes on the website host, in the AI_API_KEY setting. It stays on the server and is never sent to your phone or laptop. After that, you can ask about your real trades, for example how much you made this week.';

const OFFLINE_MS = 120_000;

export function chatConfigured() {
  return Boolean((process.env.AI_API_KEY || '').trim());
}

export function aiSettings() {
  return {
    baseUrl: (process.env.AI_BASE_URL || 'https://api.x.ai/v1').trim().replace(/\/$/, ''),
    model: (process.env.AI_MODEL || 'grok-4').trim() || 'grok-4',
    apiKey: (process.env.AI_API_KEY || '').trim(),
  };
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function compactTrade(row) {
  const net = num(row.net) ?? 0;
  return {
    symbol: row.symbol,
    side: row.side,
    lots: num(row.volume),
    open: row.open_time ? formatJhb(row.open_time) : null,
    close: row.close_time ? formatJhb(row.close_time) : null,
    date: row.close_time ? jhbDate(row.close_time) : null,
    open_price: num(row.open_price),
    close_price: num(row.close_price),
    profit: net,
    duration: formatDuration(row.duration_sec),
    exit_reason: row.exit_reason || 'Not reported',
  };
}

async function resolveBot(botId) {
  if (botId && botId !== 'all') return getBot(botId);
  const bots = await listBots();
  return bots[0] || null;
}

function phraseFor(online, tradingEnabled, error, source) {
  if (error) return 'Bot error';
  if (!online) return source === 'deriv' ? 'Bot offline' : 'Bot offline - MT5 not connected';
  if (tradingEnabled) return 'Bot ON - trading';
  return 'Bot OFF';
}

export async function buildSnapshot(selectedId) {
  const selected = await resolveBot(selectedId);
  const rows = selected ? await listTrades(selected.id) : [];
  const report = buildReport(
    rows.map((row) => ({ closeTime: row.close_time, net: row.net }))
  );
  const hb = selected ? await getHeartbeat(selected.id) : null;
  const now = Date.now();
  const online = Boolean(hb && now - hb.received_at <= OFFLINE_MS);
  const body = hb?.body || {};
  const tradingEnabled = Boolean(selected?.tradingEnabled);
  const positions = Array.isArray(body.positions)
    ? body.positions.map((p) => ({
        symbol: p.symbol,
        side: p.side,
        lots: num(p.volume),
        entry: num(p.price_open),
        stop_loss: num(p.sl),
        opened: p.time ? formatJhb(p.time) : null,
        profit: num(p.profit) != null && num(p.swap) != null ? Math.round((num(p.profit) + num(p.swap)) * 100) / 100 : num(p.profit),
      }))
    : [];

  const trades = rows.map(compactTrade);
  const yesterdayTrades = trades.filter((t) => t.date === report.yesterdayDate);
  const todayTrades = trades.filter((t) => t.date === report.todayDate);

  const phrase = phraseFor(online, tradingEnabled, body.error, body.source);
  const allBots = [];
  for (const bot of await listBots()) {
    const beat = await getHeartbeat(bot.id);
    const botOnline = Boolean(beat && Date.now() - beat.received_at <= OFFLINE_MS);
    const botRows = await listTrades(bot.id);
    const botReport = buildReport(botRows.map((row) => ({ closeTime: row.close_time, net: row.net })));
    const beatBody = beat?.body || {};
    const summary = {
      id: bot.id,
      name: bot.name,
      broker: bot.broker,
      symbol: bot.symbol,
      magic: bot.magic,
      online: botOnline,
      phrase: phraseFor(botOnline, bot.tradingEnabled, beatBody.error, beatBody.source || (isDerivBotId(bot.id) ? 'deriv' : null)),
      trading_enabled: bot.tradingEnabled,
      all_time: botReport.totals,
      today: botReport.today,
    };
    allBots.push(summary);
  }

  return {
    selected_bot_id: selected?.id || null,
    all_bots: allBots,
    timezone: 'Africa/Johannesburg',
    now: formatJhb(new Date()),
    today_date: report.todayDate,
    yesterday_date: report.yesterdayDate,
    currency: body.currency || 'USD',
    bot: {
      id: selected?.id || null,
      name: selected?.name || null,
      broker: selected?.broker || null,
      magic: selected?.magic || null,
      online,
      phrase,
      trading_enabled: tradingEnabled,
      last_update: hb ? formatJhb(hb.received_at) : null,
      balance: num(body.balance),
      equity: num(body.equity),
      symbol: body.symbol || selected?.symbol || null,
      server: body.server || null,
      today_result_including_open_trades: num(body.daily_pnl),
      today_losses_toward_cap: num(body.daily_loss),
      profit_cap: num(body.profit_cap),
      loss_cap: num(body.loss_cap),
      day_stopped_by_cap: Boolean(body.day_stopped),
      open_trades: positions,
      note: online
        ? 'These account figures were just reported by MetaTrader.'
        : 'MetaTrader is not connected. Account figures are the last update, not live. Do not describe them as live.',
    },
    closed_trades: {
      all_time: report.totals,
      today: report.today,
      yesterday: report.yesterday,
      this_week_monday_to_today: report.thisWeek,
      last_week_monday_to_sunday: report.lastWeek,
      best_day: report.bestDay,
      worst_day: report.worstDay,
    },
    recent_days: [...report.days].reverse().slice(0, 30),
    yesterday_trades: yesterdayTrades,
    today_trades: todayTrades,
    recent_trades: [...trades].reverse().slice(0, 30),
  };
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_bot_status',
      description: 'Latest connection, on/off choice, balance, equity, today result, caps, and open trades for one bot, or every bot when bot_id is "all". Read only.',
      parameters: {
        type: 'object',
        properties: {
          bot_id: { type: 'string', description: 'Bot id, or "all" for every bot. Omit to use the bot he is looking at.' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_daily_summaries',
      description: 'Per-day closed-trade totals in Africa/Johannesburg. Dates are YYYY-MM-DD. Read only.',
      parameters: {
        type: 'object',
        properties: {
          bot_id: { type: 'string', description: 'Bot id. Omit for the bot he is looking at. Use "all" only on get_bot_status.' },
          from: { type: 'string', description: 'Start date YYYY-MM-DD inclusive' },
          to: { type: 'string', description: 'End date YYYY-MM-DD inclusive' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_trades',
      description: 'Closed trades with prices, profit, duration, and exit reason. Read only. Cannot change the bot.',
      parameters: {
        type: 'object',
        properties: {
          bot_id: { type: 'string', description: 'Bot id. Omit for the bot he is looking at.' },
          date: { type: 'string', description: 'One Johannesburg date YYYY-MM-DD' },
          from: { type: 'string' },
          to: { type: 'string' },
          limit: { type: 'integer' },
        },
        additionalProperties: false,
      },
    },
  },
];

async function runTool(name, args, selectedId) {
  const snap = await buildSnapshot(selectedId);
  const asked = typeof args.bot_id === 'string' ? args.bot_id.trim() : '';
  if (name === 'get_bot_status' && asked === 'all') return { bots: snap.all_bots };
  const bot = asked && asked !== 'all' ? await getBot(asked) : await resolveBot(selectedId);
  if ((name === 'get_bot_status' || name === 'get_daily_summaries' || name === 'get_trades') && !bot) {
    return { error: 'No bot with that id. Use one of the ids in all_bots.' };
  }
  const focused = await buildSnapshot(bot.id);
  if (name === 'get_bot_status') return focused.bot;
  if (name === 'get_daily_summaries') {
    const from = typeof args.from === 'string' ? args.from : null;
    const to = typeof args.to === 'string' ? args.to : null;
    let days = focused.recent_days;
    if (from || to) {
      const report = buildReport((await listTrades(bot.id)).map((row) => ({ closeTime: row.close_time, net: row.net })));
      days = [...report.days].reverse().filter((day) => {
        if (from && day.date < from) return false;
        if (to && day.date > to) return false;
        return true;
      });
    }
    if (!days.length) return { bot_id: bot.id, name: bot.name, days: [], note: 'No closed trades in that range.' };
    return { bot_id: bot.id, name: bot.name, days };
  }
  if (name === 'get_trades') {
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
    const rows = (await listTrades(bot.id)).map(compactTrade).filter((trade) => {
      if (args.date && trade.date !== args.date) return false;
      if (args.from && trade.date && trade.date < args.from) return false;
      if (args.to && trade.date && trade.date > args.to) return false;
      return true;
    });
    const picked = rows.reverse().slice(0, limit);
    if (!picked.length) return { bot_id: bot.id, name: bot.name, trades: [], note: 'No closed trades match that request.' };
    return { bot_id: bot.id, name: bot.name, trades: picked };
  }
  return {
    error: 'Read only. This chat cannot turn any bot on or off or change any setting. Use the dashboard switch for the bot you are viewing.',
  };
}

function messageText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('')
      .trim();
  }
  return '';
}

function systemPrompt(snapshot) {
  return [
    'You are the read-only assistant on Ruben\'s private trading website.',
    'He can have more than one MetaTrader 5 bot. The one he is looking at is selected_bot_id.',
    'all_bots lists every bot. Use it when he asks about all bots, another bot by name, or a comparison.',
    'Never mix one bot\'s numbers into another bot. If he does not name a bot, use the selected bot.',
    'Answer in plain English, short and clear. He is not a developer.',
    'Use only numbers that appear in the snapshot or in tool results. You may add or subtract numbers that are listed.',
    'Never invent, estimate, or guess a number. If the data does not contain the answer, say you do not have that figure.',
    'Times are Africa/Johannesburg.',
    'Profit figures on closed trades already include commission and swap when the bot sent them.',
    'The loss cap is not the same as the day\'s net: it counts losing trades and losing open trades, and winners do not reduce it.',
    'If bot.online is false, say the bot is offline and that account figures are the last update, not live.',
    'You cannot turn any bot on or off, place trades, or change settings. If he asks, tell him to use that bot\'s switch on the Dashboard. Do not pretend you did it.',
    'For "this week", use closed_trades.this_week_monday_to_today (Monday through today).',
    'For "last week", use closed_trades.last_week_monday_to_sunday.',
    'For "why" questions, use the exit_reason, side, prices, and profit of the trades. Do not invent a story beyond those facts.',
    '',
    'SNAPSHOT:',
    JSON.stringify(snapshot),
  ].join('\n');
}

export async function answerQuestion(userText, history, botId) {
  if (!chatConfigured()) {
    return { enabled: false, reply: DISABLED_NOTICE };
  }
  const settings = aiSettings();
  const snapshot = await buildSnapshot(botId);
  const prior = (history || [])
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content }));
  const messages = [
    { role: 'system', content: systemPrompt(snapshot) },
    ...prior,
    { role: 'user', content: userText },
  ];

  for (let round = 0; round < 4; round += 1) {
    const payload = await callModel(settings, messages);
    const choice = payload?.choices?.[0]?.message;
    if (!choice) throw new Error('The AI service sent an empty answer.');
    const calls = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
    if (calls.length) {
      messages.push({
        role: 'assistant',
        content: messageText(choice.content) || null,
        tool_calls: calls,
      });
      for (const call of calls) {
        let args = {};
        try {
          const raw = call.function?.arguments;
          args = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
        } catch {
          args = {};
        }
        const result = await runTool(call.function?.name, args, botId);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.function?.name || 'tool',
          content: JSON.stringify(result),
        });
      }
      continue;
    }
    const text = messageText(choice.content);
    if (!text) throw new Error('The AI service sent an empty answer.');
    return { enabled: true, reply: text };
  }
  return {
    enabled: true,
    reply: 'I could not finish that from the trade data. Please ask again in a simpler way.',
  };
}

async function callModel(settings, messages) {
  let response;
  try {
    response = await fetch(`${settings.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0,
        messages,
        tools: TOOLS,
      }),
      signal: AbortSignal.timeout(25000),
    });
  } catch {
    const error = new Error('The AI service did not answer. Your trades are fine. Try again in a moment.');
    error.publicMessage = error.message;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(
      response.status === 401
        ? 'The AI key was rejected. Check the key on the website host.'
        : 'The AI service did not answer. Your trades are fine. Try again in a moment.'
    );
    error.publicMessage = error.message;
    throw error;
  }
  return response.json();
}
