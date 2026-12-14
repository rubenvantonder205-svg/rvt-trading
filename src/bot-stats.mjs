// One bot's numbers for the Bots page. Read-only: that bot's heartbeat and
// its own rows in the trades table. Nothing here places a trade.

import { buildAccount } from './chart.mjs';
import { exitReasonInfo, summarize } from './insights.mjs';
import { marginFor } from './overview.mjs';
import { pipsCaught } from './pips.mjs';
import { formatJhb } from './stats.mjs';

const LAST_TRADES = 10;

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export function botStatsPayload({ bot, heartbeat, trades, now = Date.now(), offlineMs = 120_000 }) {
  const rows = (Array.isArray(trades) ? trades : []).filter((row) => row.bot_id === bot.id);
  const summary = summarize(rows);
  let pips = 0;
  let pipsTrades = 0;
  for (const row of rows) {
    const value = pipsCaught(row.side, row.open_price, row.close_price);
    if (value == null) continue;
    pips += value;
    pipsTrades += 1;
  }
  const account = buildAccount({
    bot,
    heartbeat,
    now,
    offlineMs,
    granularity: 300,
    marketPrice: null,
    manual: null,
  });
  const margin = marginFor(bot, heartbeat || { body: {} });
  const recent = [...rows]
    .sort((a, b) => String(b.close_time).localeCompare(String(a.close_time)))
    .slice(0, LAST_TRADES)
    .map((row) => ({
      dealTicket: row.deal_ticket,
      symbol: row.symbol,
      side: row.side === 'buy' ? 'buy' : 'sell',
      openLabel: row.open_time ? formatJhb(row.open_time) : '',
      closeLabel: row.close_time ? formatJhb(row.close_time) : '',
      openPrice: finite(row.open_price),
      closePrice: finite(row.close_price),
      net: finite(row.net) ?? 0,
      pips: pipsCaught(row.side, row.open_price, row.close_price),
      exit: exitReasonInfo(row.exit_reason, { botId: row.bot_id, net: row.net }),
    }));
  const body = heartbeat?.body || {};
  const rawPositions = account.online && Array.isArray(body.positions) ? body.positions : [];
  const openTrades = account.positions.map((p, index) => {
    const raw = rawPositions.find((r) => String(r.ticket ?? '') === p.ticket) || rawPositions[index] || {};
    const openedMs = raw.time ? Date.parse(raw.time) : null;
    return {
      ticket: p.ticket,
      symbol: raw.symbol || bot.symbol || '',
      side: p.side,
      openLabel: openedMs && Number.isFinite(openedMs) ? formatJhb(openedMs) : '',
      openPrice: p.entry,
      currentPrice: p.current,
      pips: pipsCaught(p.side, p.entry, p.current),
      profit: p.profit,
      manual: p.manual,
    };
  });
  return {
    timezone: 'Africa/Johannesburg',
    updatedAt: new Date(now).toISOString(),
    bot: {
      id: bot.id,
      name: bot.name,
      broker: bot.broker,
      symbol: bot.symbol,
      magic: bot.magic,
      tradingEnabled: bot.tradingEnabled,
    },
    online: account.online,
    hasHeartbeat: account.hasHeartbeat,
    ageSeconds: account.ageSeconds,
    currency: account.currency,
    balance: account.balance,
    equity: account.equity,
    floating: account.floating,
    margin,
    stats: {
      trades: summary.trades,
      wins: summary.wins,
      losses: summary.losses,
      breakeven: summary.breakeven,
      winRate: summary.winRate,
      net: summary.net,
      pips: pipsTrades ? round2(pips) : null,
      pipsTrades,
    },
    openTrades,
    trades: recent,
  };
}
