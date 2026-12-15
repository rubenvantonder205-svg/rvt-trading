// Side-by-side numbers for the original scalper and the improving scalper.
// Read-only. Nothing here places a trade.

import { DERIV_BOT, DERIV_IMPROVING_BOT } from './deriv/constants.mjs';
import { exitReasonInfo, formatHold, summarize } from './insights.mjs';
import { pipsCaught } from './pips.mjs';

const BUCKETS = Object.freeze([
  { id: 'stochastic', label: 'Stochastic' },
  { id: 'stop', label: 'Stop loss' },
  { id: 'spike', label: 'Spike' },
  { id: 'time', label: 'Time' },
  { id: 'other', label: 'Other' },
]);

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  const r = Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

export function exitBucket(reason) {
  const key = String(reason || '').trim().toLowerCase();
  if (key.includes('spike')) return 'spike';
  if (key === 'stoch exit') return 'stochastic';
  if (key === 'stop loss') return 'stop';
  if (key === 'max hold') return 'time';
  return 'other';
}

function extreme(row) {
  if (!row) return null;
  const info = exitReasonInfo(row.exit_reason, { botId: row.bot_id, net: row.net });
  return {
    dealTicket: row.deal_ticket,
    net: round2(finite(row.net) ?? 0),
    pips: pipsCaught(row.side, row.open_price, row.close_price),
    closeTime: row.close_time || null,
    exit: info.label,
  };
}

function sideReport(rows, bot) {
  const list = [...rows].sort((a, b) => String(a.close_time).localeCompare(String(b.close_time))
    || String(a.deal_ticket).localeCompare(String(b.deal_ticket)));
  const summary = summarize(list);
  let pipSum = 0;
  let pipN = 0;
  const counts = Object.fromEntries(BUCKETS.map((bucket) => [bucket.id, { count: 0, net: 0, wins: 0, losses: 0 }]));
  const curve = [];
  let cum = 0;
  let best = null;
  let worst = null;
  for (const row of list) {
    const net = finite(row.net) ?? 0;
    cum = round2(cum + net);
    curve.push({ t: row.close_time || null, cum });
    const pips = pipsCaught(row.side, row.open_price, row.close_price);
    if (pips != null) {
      pipSum += pips;
      pipN += 1;
    }
    const bucket = counts[exitBucket(row.exit_reason)];
    bucket.count += 1;
    bucket.net = round2(bucket.net + net);
    if (net > 0) bucket.wins += 1;
    else if (net < 0) bucket.losses += 1;
    if (!best || net > (finite(best.net) ?? 0)) best = row;
    if (!worst || net < (finite(worst.net) ?? 0)) worst = row;
  }
  const named = BUCKETS.filter((bucket) => bucket.id !== 'other' || counts.other.count > 0);
  return {
    id: bot.id,
    name: bot.name,
    magic: bot.magic,
    trades: summary.trades,
    wins: summary.wins,
    losses: summary.losses,
    breakeven: summary.breakeven,
    winRate: summary.winRate,
    net: summary.net,
    avgPnl: summary.trades ? round2(summary.net / summary.trades) : null,
    avgPips: pipN ? round2(pipSum / pipN) : null,
    avgHoldSec: summary.avgHoldSec,
    avgHoldLabel: formatHold(summary.avgHoldSec),
    breakdown: named.map((bucket) => ({
      id: bucket.id,
      label: bucket.label,
      count: counts[bucket.id].count,
      net: counts[bucket.id].net,
      wins: counts[bucket.id].wins,
      losses: counts[bucket.id].losses,
    })),
    best: extreme(best),
    worst: extreme(worst),
    curve,
  };
}

export function compareScalpers(trades) {
  const list = Array.isArray(trades) ? trades : [];
  const scalper = sideReport(list.filter((row) => row.bot_id === DERIV_BOT.id), DERIV_BOT);
  const improving = sideReport(list.filter((row) => row.bot_id === DERIV_IMPROVING_BOT.id), DERIV_IMPROVING_BOT);
  return {
    scalper,
    improving,
    improvingEmpty: improving.trades === 0,
    scalperEmpty: scalper.trades === 0,
  };
}
