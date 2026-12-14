// Main dashboard overview: one account card per bot and every open trade,
// across all bots. Everything comes from the bots' last heartbeats and the
// trades table. Nothing here places or changes a trade.

import { buildAccount, chartSymbol } from './chart.mjs';
import { PIPS_TOOLTIP, pipsCaught } from './pips.mjs';
import { formatJhb } from './stats.mjs';
import { statsByBot } from './insights.mjs';

const RECENT_CLOSED = 10;

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export function isDerivBot(bot, body = {}) {
  return bot.id === 'crash600-deriv' || body.source === 'deriv';
}

// Margin as the bot's own heartbeat reports it. Deriv multiplier contracts
// have no margin, so the Deriv bot shows n/a instead of the stake figure its
// heartbeat puts in the margin field.
export function marginFor(bot, heartbeat) {
  const body = heartbeat?.body || {};
  if (isDerivBot(bot, body)) {
    return { applies: false, margin: null, marginFree: null, note: 'Deriv options have no margin.' };
  }
  if (!heartbeat) return { applies: true, margin: null, marginFree: null, note: 'No heartbeat received yet.' };
  const margin = finite(body.margin);
  const marginFree = finite(body.margin_free);
  return {
    applies: true,
    margin,
    marginFree,
    note: margin == null && marginFree == null ? 'This bot does not report margin.' : null,
  };
}

function epochMs(value) {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (value > 1e12 ? value : value * 1000) : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// MT5 margin level = equity / margin used x 100. Blank when no margin is used.
export function marginLevelOf(margin, equity) {
  if (!margin || !margin.applies) return null;
  const used = finite(margin.margin);
  const eq = finite(equity);
  if (used == null || used <= 0 || eq == null) return null;
  return Math.round((eq / used) * 10000) / 100;
}

export async function overviewPayload({ bots, heartbeats, trades, source, now = Date.now(), offlineMs = 120_000, fresh = false }) {
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const accounts = [];
  const openTrades = [];

  for (const bot of bots) {
    const heartbeat = heartbeats.get(bot.id) || null;
    const body = heartbeat?.body || {};
    // Same account logic as the Charts page account panel.
    const account = buildAccount({ bot, heartbeat, now, offlineMs, granularity: 300, marketPrice: null, manual: null });

    // Current price for open trades: the position's own price when the bot
    // reports it (Deriv bot), otherwise the latest public candle close.
    let marketPrice = null;
    let marketSource = null;
    const rawPositions = account.online && Array.isArray(body.positions) ? body.positions : [];
    const code = chartSymbol(bot.symbol);
    if (rawPositions.some((p) => finite(p.price_current) == null) && code && source) {
      try {
        const { candles } = await source.get(code, 60, { fresh });
        if (candles.length) {
          marketPrice = candles[candles.length - 1].close;
          marketSource = 'feed';
        }
      } catch {
        marketPrice = null;
      }
    }

    const margin = marginFor(bot, heartbeat);
    accounts.push({
      id: bot.id,
      name: bot.name,
      broker: bot.broker,
      symbol: bot.symbol,
      kind: isDerivBot(bot, body) ? 'deriv' : 'mt5',
      tradingEnabled: bot.tradingEnabled,
      online: account.online,
      hasHeartbeat: account.hasHeartbeat,
      ageSeconds: account.ageSeconds,
      currency: account.currency,
      balance: account.balance,
      equity: account.equity,
      floating: account.floating,
      todayPnl: account.todayPnl,
      margin,
      marginLevel: marginLevelOf(margin, account.equity),
      profit: account.floating,
      openCount: account.positions.length,
    });

    account.positions.forEach((p, index) => {
      const raw = rawPositions.find((r) => String(r.ticket ?? '') === p.ticket) || rawPositions[index] || {};
      const own = finite(raw.price_current);
      const current = own ?? p.current ?? marketPrice ?? null;
      const openedMs = epochMs(raw.time);
      openTrades.push({
        botId: bot.id,
        botName: bot.name,
        ticket: p.ticket,
        symbol: raw.symbol || bot.symbol || '',
        side: p.side,
        openTime: openedMs == null ? null : new Date(openedMs).toISOString(),
        openLabel: openedMs == null ? '' : formatJhb(openedMs),
        openPrice: p.entry,
        currentPrice: current,
        currentSource: own != null ? 'bot' : (current != null && marketSource ? 'feed' : null),
        pips: pipsCaught(p.side, p.entry, current),
        profit: p.profit,
        currency: account.currency,
        manual: p.manual,
        size: p.size,
        sizeKind: p.sizeKind,
      });
    });
  }

  const recentClosed = [...(Array.isArray(trades) ? trades : [])]
    .sort((a, b) => String(b.close_time).localeCompare(String(a.close_time)))
    .slice(0, RECENT_CLOSED)
    .map((row) => ({
      dealTicket: row.deal_ticket,
      botId: row.bot_id || '',
      botName: names.get(row.bot_id) || '',
      symbol: row.symbol,
      side: row.side === 'buy' ? 'buy' : 'sell',
      openLabel: row.open_time ? formatJhb(row.open_time) : '',
      closeLabel: row.close_time ? formatJhb(row.close_time) : '',
      openPrice: finite(row.open_price),
      closePrice: finite(row.close_price),
      pips: pipsCaught(row.side, row.open_price, row.close_price),
      profit: finite(row.net) == null ? null : round2(finite(row.net)),
    }));

  return {
    timezone: 'Africa/Johannesburg',
    updatedAt: new Date(now).toISOString(),
    pipsTooltip: PIPS_TOOLTIP,
    accounts,
    stats: statsByBot(bots, Array.isArray(trades) ? trades : [], now),
    openTrades,
    recentClosed,
  };
}
