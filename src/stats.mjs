const TZ = 'Africa/Johannesburg';

export function jhbDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const map = {};
  for (const part of parts) map[part.type] = part.value;
  return `${map.year}-${map.month}-${map.day}`;
}

export function formatJhb(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
  return `${date}, ${time} SAST`;
}

export function labelDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function addDays(ymd, delta) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

export function mondayIndex(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (dt.getUTCDay() + 6) % 7;
}

export function formatDuration(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function emptyStats() {
  return { trades: 0, wins: 0, profit: 0, loss: 0, net: 0 };
}

function addTrade(stats, net) {
  const n = round2(net);
  stats.trades += 1;
  stats.net = round2(stats.net + n);
  if (n > 0) {
    stats.wins += 1;
    stats.profit = round2(stats.profit + n);
  } else if (n < 0) {
    stats.loss = round2(stats.loss + n);
  }
}

function rangeStats(days, from, to) {
  const stats = emptyStats();
  for (const day of days) {
    if (day.date < from || day.date > to) continue;
    stats.trades += day.trades;
    stats.wins += day.wins;
    stats.profit = round2(stats.profit + day.profit);
    stats.loss = round2(stats.loss + day.loss);
    stats.net = round2(stats.net + day.net);
  }
  return stats;
}

export function buildReport(trades, now = new Date()) {
  const today = jhbDate(now);
  const yesterday = addDays(today, -1);
  const dow = mondayIndex(today);
  const thisMonday = addDays(today, -dow);
  const lastSunday = addDays(thisMonday, -1);
  const lastMonday = addDays(thisMonday, -7);

  const byDay = new Map();
  for (const trade of trades) {
    const day = jhbDate(trade.closeTime || trade.close_time);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(trade);
  }

  let running = 0;
  const days = [...byDay.keys()].sort().map((date) => {
    const stats = emptyStats();
    for (const trade of byDay.get(date)) addTrade(stats, trade.net);
    running = round2(running + stats.net);
    return { date, label: labelDate(date), ...stats, running };
  });

  const totals = emptyStats();
  for (const trade of trades) {
    if (!jhbDate(trade.closeTime || trade.close_time)) continue;
    addTrade(totals, trade.net);
  }

  let bestDay = null;
  let worstDay = null;
  for (const day of days) {
    if (!bestDay || day.net > bestDay.net) bestDay = { date: day.date, label: day.label, net: day.net };
    if (!worstDay || day.net < worstDay.net) worstDay = { date: day.date, label: day.label, net: day.net };
  }

  const thisWeekStats = rangeStats(days, thisMonday, today);
  const lastWeekStats = rangeStats(days, lastMonday, lastSunday);

  return {
    timezone: TZ,
    todayDate: today,
    yesterdayDate: yesterday,
    totals,
    days,
    today: rangeStats(days, today, today),
    yesterday: rangeStats(days, yesterday, yesterday),
    thisWeek: { from: thisMonday, to: today, ...thisWeekStats },
    lastWeek: { from: lastMonday, to: lastSunday, ...lastWeekStats },
    bestDay,
    worstDay,
  };
}
