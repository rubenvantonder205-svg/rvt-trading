// Data for the Bot Insights page. Read-only: trades table, heartbeats and the
// cached after-exit follow-ups.

import { DERIV_BOT, DERIV_IMPROVING_BOT, DERIV_LONG_BOT, isDerivBotId } from './deriv/constants.mjs';
import { breakdownByReason, exitReasonInfo, formatHold, rejectionText, statsFor } from './insights.mjs';
import { pipsCaught } from './pips.mjs';
import { formatJhb } from './stats.mjs';

const LAST_TRADES = 10;
const FOLLOWUP_BUDGET_MS = 8000;
const FOLLOWUP_PARALLEL = 3;
export const DERIV_BOT_ID = DERIV_BOT.id;
export const DERIV_LONG_BOT_ID = DERIV_LONG_BOT.id;
export const DERIV_IMPROVING_BOT_ID = DERIV_IMPROVING_BOT.id;

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function limited(items, worker, parallel, budgetMs) {
  const out = new Array(items.length);
  let next = 0;
  const deadline = Date.now() + budgetMs;
  async function lane() {
    while (next < items.length) {
      const i = next;
      next += 1;
      const left = deadline - Date.now();
      if (left <= 0) { out[i] = { status: 'pending', verdict: 'pending', label: 'Checking price after exit…' }; continue; }
      out[i] = await Promise.race([
        worker(items[i]),
        new Promise((resolve) => setTimeout(() => resolve({ status: 'pending', verdict: 'pending', label: 'Checking price after exit…' }), left)),
      ]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, lane));
  return out;
}

function brief(row, names) {
  if (!row) return null;
  return {
    dealTicket: row.dealTicket,
    botName: names.get(row.botId) || '',
    side: row.side,
    net: row.net,
    pips: row.pips,
    closeLabel: row.closeTime ? formatJhb(row.closeTime) : '',
  };
}

export async function insightsPayload({ bots, botId, trades, heartbeats, followups, now = Date.now() }) {
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const all = botId === 'all';
  const rows = all ? trades : trades.filter((row) => row.bot_id === botId);
  const stats = statsFor(rows, now);
  const recent = [...rows].sort((a, b) => String(b.close_time).localeCompare(String(a.close_time))).slice(0, LAST_TRADES);
  const follow = followups
    ? await limited(recent, (row) => followups.get(row), FOLLOWUP_PARALLEL, FOLLOWUP_BUDGET_MS)
    : recent.map(() => ({ status: 'no_feed', verdict: 'unknown', label: '—' }));

  const derivFocus = isDerivBotId(botId) ? botId : DERIV_BOT_ID;
  const deriv = heartbeats.get(all ? DERIV_BOT_ID : derivFocus) || null;
  const showDeriv = all || isDerivBotId(botId);
  const rejectionRows = showDeriv && Array.isArray(deriv?.body?.rejections) ? deriv.body.rejections : [];

  return {
    timezone: 'Africa/Johannesburg',
    updatedAt: new Date(now).toISOString(),
    bot: all ? { id: 'all', name: 'All bots' } : { id: botId, name: names.get(botId) || botId },
    bots: bots.map((b) => ({ id: b.id, name: b.name })),
    stats,
    avgHoldSec: stats.all.avgHoldSec,
    avgHoldLabel: formatHold(stats.all.avgHoldSec),
    best: brief(stats.all.best, names),
    worst: brief(stats.all.worst, names),
    trades: recent.map((row, i) => {
      const info = exitReasonInfo(row.exit_reason, { botId: row.bot_id, net: row.net });
      return {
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
        net: finite(row.net) ?? 0,
        durationSec: finite(row.duration_sec),
        durationLabel: formatHold(finite(row.duration_sec)),
        exit: info,
        followup: follow[i],
      };
    }),
    breakdown: breakdownByReason(rows),
    deriv: showDeriv ? {
      botName: names.get(all ? DERIV_BOT_ID : derivFocus) || 'Deriv bot',
      online: Boolean(deriv),
      notice: deriv?.body?.notice || null,
      error: deriv?.body?.error || null,
      updatedAt: deriv ? new Date(deriv.received_at).toISOString() : null,
      rejections: [...rejectionRows].reverse().map((r) => ({
        at: r.at,
        atLabel: formatJhb(r.at),
        reason: r.reason,
        text: rejectionText(r.reason, all ? DERIV_BOT_ID : derivFocus),
      })),
    } : null,
  };
}
