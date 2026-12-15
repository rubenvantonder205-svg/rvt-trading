const app = document.getElementById('app');
const loader = document.getElementById('loader');
const shell = document.getElementById('shell');
const authView = document.getElementById('view-auth');
const views = {
  dashboard: document.getElementById('view-dashboard'),
  bots: document.getElementById('view-bots'),
  charts: document.getElementById('view-charts'),
  history: document.getElementById('view-history'),
  insights: document.getElementById('view-insights'),
  compare: document.getElementById('view-compare'),
  settings: document.getElementById('view-settings'),
};

const state = {
  user: null,
  needsSetup: true,
  dash: null,
  botId: localStorage.getItem('rvt-bot') || 'crash600',
  currency: 'USD',
  chatEnabled: false,
  polling: null,
  overview: null,
  overviewBusy: false,
  overviewError: '',
  prevTerm: {},
  statsRange: localStorage.getItem('rvt-stats') === 'all' ? 'all' : 'today',
  insights: null,
  insightsBot: 'all',
  insightsBusy: false,
  insightsError: '',
  rejFilter: '',
};

function botQuery() {
  return `?bot=${encodeURIComponent(state.botId || 'crash600')}`;
}

function selectBot(id) {
  state.botId = id;
  localStorage.setItem('rvt-bot', id);
  state.dash = null;
  state.historyKey = '';
  if (state.historyFilters && state.historyFilters.bot !== 'all') state.historyFilters.bot = id;
}

const ICONS = {
  check: '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" fill="none" stroke="currentColor" stroke-width="3"/><path d="M18 33.5 28 43 47 22" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  cross: '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" fill="none" stroke="currentColor" stroke-width="3"/><path d="M22 22 42 42M42 22 22 42" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/></svg>',
  offline: '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" fill="none" stroke="currentColor" stroke-width="3"/><path d="M32 18v18" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/><circle cx="32" cy="46" r="3" fill="currentColor"/></svg>',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const BOT_LOGOS = {
  'crash600-deriv': { src: '/brand/deriv-bot-badge.webp', alt: 'v2deriv scalper' },
  'crash600-deriv-long': { src: '/brand/long-trader-crest.svg', alt: 'v2deriv long trader' },
  'crash600-deriv-improving': { src: '/brand/improving-crest.svg', alt: 'v2deriv scalper improving' },
};

function botLogo(id) {
  return BOT_LOGOS[id] || null;
}

function logoImg(id, className) {
  const logo = botLogo(id);
  if (!logo) return null;
  const img = el('img', className || 'bot-badge');
  img.src = logo.src;
  img.alt = logo.alt;
  img.loading = 'lazy';
  img.decoding = 'async';
  return img;
}

// The Deriv bots' crests. Other bots have none.
function botBadge(id, size = '') {
  return logoImg(id, 'bot-badge' + (size ? ' ' + size : ''));
}

function statusDot(kind) {
  return el('span', 'status-dot ' + (kind || 'offline'));
}

// Logo in place of the check mark, with a small dot for on / off / offline.
function statusMark(id, kind, slot) {
  const logo = logoImg(id, 'bot-logo');
  if (!logo) {
    const node = el('div', slot || 'bot-mark');
    node.innerHTML = ICONS[kind === 'on' ? 'check' : kind === 'off' ? 'cross' : 'offline'];
    return node;
  }
  const node = el('div', (slot || 'bot-mark') + ' has-logo');
  logo.alt = '';
  node.append(logo, statusDot(kind));
  return node;
}

function withBadge(node, id, size) {
  const badge = botBadge(id, size);
  if (badge) node.prepend(badge);
  return node;
}

function clear(node) {
  node.replaceChildren();
}

function money(value, currency = state.currency, withSign = false) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const body = (currency || 'USD') === 'USD' ? `$${abs}` : `${abs} ${currency}`;
  if (withSign) {
    if (n > 0) return `+${body}`;
    if (n < 0) return `-${body}`;
    return body;
  }
  return n < 0 ? `-${body}` : body;
}

function price(value) {
  if (value == null || !Number.isFinite(Number(value)) || Number(value) === 0) return '—';
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 5 });
}

function lots(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function ago(sec) {
  if (sec == null) return 'no update yet';
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec} seconds ago`;
  const minutes = Math.floor(sec / 60);
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
}

function isDerivId(id) {
  return id === 'crash600-deriv' || id === 'crash600-deriv-long' || id === 'crash600-deriv-improving';
}

function isDeriv(dash) {
  return dash?.source === 'deriv' || isDerivId(dash?.bot?.id);
}

function statusOf(dash) {
  const deriv = isDeriv(dash);
  if (dash?.error) {
    return {
      kind: 'off',
      chip: 'Bot error',
      title: 'Bot error',
      sub: dash.error,
    };
  }
  if (dash?.idle) {
    return {
      kind: 'offline',
      chip: 'Not configured',
      title: 'Deriv bot is not configured',
      sub: dash.notice || 'Set DERIV_API_TOKEN, DERIV_APP_ID, and DERIV_BOT_ENABLED=true. Nothing is traded until then.',
    };
  }
  if (!dash || !dash.online) {
    return {
      kind: 'offline',
      chip: 'Bot offline',
      title: deriv ? 'Bot offline' : 'Bot offline - MT5 not connected',
      sub: deriv
        ? (!dash || dash.lastSeenSeconds == null
          ? 'Waiting for the Deriv bot. It stays quiet until the token is set and DERIV_BOT_ENABLED is true.'
          : `Last update ${ago(dash.lastSeenSeconds)}. The site may have been asleep, or the Deriv connection dropped.`)
        : (!dash || dash.lastSeenSeconds == null
          ? 'Waiting for the first update from MetaTrader.'
          : `Last update ${ago(dash.lastSeenSeconds)}. The laptop may be asleep, MetaTrader may be closed, or the website URL may not be allowed yet.`),
    };
  }
  if (dash.tradingEnabled) {
    return {
      kind: 'on',
      chip: 'Bot ON',
      title: 'Bot ON - trading',
      sub: deriv
        ? 'New trades are allowed. The Deriv bot is connected.'
        : 'New trades are allowed. MetaTrader is connected.',
    };
  }
  return {
    kind: 'off',
    chip: 'Bot OFF',
    title: 'Bot OFF',
    sub: 'No new trades will be opened. Trades already open are still managed and can still close.',
  };
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = {};
  if (text) {
    try { data = JSON.parse(text); } catch { data = { error: text }; }
  }
  if (!res.ok) {
    const error = new Error(data.error || 'Something went wrong.');
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

function showAuth(setup) {
  state.needsSetup = setup;
  shell.hidden = true;
  authView.hidden = false;
  document.getElementById('auth-title').textContent = setup ? 'Create your login' : 'Sign in';
  document.getElementById('auth-lead').textContent = setup
    ? 'This desk is private. You only do this once. After that, sign in with the same email and password.'
    : 'This desk is private. Sign in with the email and password you created.';
  document.getElementById('confirm-label').hidden = !setup;
  document.getElementById('auth-confirm').required = setup;
  document.getElementById('auth-password').autocomplete = setup ? 'new-password' : 'current-password';
  document.getElementById('auth-submit').textContent = setup ? 'Create my login' : 'Sign in';
  document.getElementById('auth-error').hidden = true;
}

function showShell() {
  authView.hidden = true;
  shell.hidden = false;
}

function paintChip(dash) {
  const status = statusOf(dash);
  const chip = document.getElementById('chip');
  chip.className = `chip ${status.kind}`;
  const mark = chip.querySelector('.chip-mark');
  const logoId = dash?.bot?.id;
  mark.replaceChildren();
  if (botLogo(logoId)) {
    mark.classList.add('has-logo');
    const img = logoImg(logoId, 'bot-logo');
    img.alt = '';
    mark.append(img, statusDot(status.kind));
  } else {
    mark.classList.remove('has-logo');
    mark.innerHTML = ICONS[status.kind === 'on' ? 'check' : status.kind === 'off' ? 'cross' : 'offline'];
  }
  chip.querySelector('.chip-text').textContent = status.chip;
  chip.setAttribute('aria-label', status.title);
  const current = document.getElementById('current-bot');
  if (current && dash?.bot?.name) current.textContent = dash.bot.name;
}

function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach((node) => {
    const on = node.getAttribute('data-nav') === name;
    node.classList.toggle('active', on);
    if (on) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current');
  });
}

function showView(name) {
  Object.entries(views).forEach(([key, node]) => {
    node.hidden = key !== name;
  });
  setNav(name);
}

function renderDashboard() {
  const root = views.dashboard;
  const dash = state.dash;
  clear(root);
  if (!dash) {
    root.append(el('p', 'empty', 'Loading your desk…'));
    return;
  }
  state.currency = dash.currency || 'USD';
  paintChip(dash);
  renderBotSwitch(root);
  const status = statusOf(dash);
  const hero = el('section', `hero ${status.kind}`);
  hero.append(statusMark(dash.bot?.id, status.kind, 'glyph'), el('h2', '', status.title), el('p', '', status.sub));
  const bits = [];
  if (dash.symbol) bits.push(dash.symbol);
  if (dash.server) bits.push(dash.server);
  if (dash.magic) bits.push(`magic ${dash.magic}`);
  bits.push(dash.online ? `updated ${ago(dash.lastSeenSeconds)}` : (dash.lastSeenSeconds == null ? 'not connected yet' : `last update ${ago(dash.lastSeenSeconds)}`));
  hero.append(el('div', 'meta', bits.join(' · ')));
  if (dash.notice && dash.notice !== status.sub) hero.append(el('p', 'note', dash.notice));
  root.append(hero);

  const wrap = el('div', 'switch-wrap');
  wrap.append(el('div', 'switch-kicker', 'New trades'));
  const button = el('button', `switch${dash.tradingEnabled ? ' on' : ''}`);
  button.type = 'button';
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-checked', dash.tradingEnabled ? 'true' : 'false');
  button.append(el('span', 'knob'), el('span', 'switch-label', dash.tradingEnabled ? 'ON' : 'OFF'));
  button.addEventListener('click', () => toggleBot(!dash.tradingEnabled, button));
  wrap.append(button);
  let help = 'The bot can open new trades.';
  if (!dash.tradingEnabled) help = 'The bot will not open new trades. It still manages trades that are already open.';
  if (dash.error) help = 'New trades stay off until this error is cleared. A trade that is already open is still managed when the connection is up.';
  if (!dash.online) {
    const who = isDeriv(dash) ? 'The Deriv bot' : 'MetaTrader';
    help = `Saved choice: ${dash.tradingEnabled ? 'ON' : 'OFF'}. ${who} picks this up the next time it connects. The mark above stays offline until then.`;
  }
  wrap.append(el('p', 'switch-help', help));
  root.append(wrap);

  const chartLink = el('a', 'ghost cx-link', 'View live chart');
  chartLink.href = '#/charts';
  root.append(chartLink);

  renderTerminal(root);

  root.append(sectionTitle('Today'));
  const today = dash.today || {};
  const panel = el('section', 'panel bars');
  const result = el('div');
  const head = el('div', 'bar-head');
  head.append(el('span', '', "Today's result"));
  const pnl = el('b', pnlClass(today.pnl), money(today.pnl, state.currency, true));
  head.append(pnl);
  result.append(head);
  const profitCap = today.profitCap;
  if (profitCap > 0) {
    result.append(track(today.pnl > 0 ? today.pnl : 0, profitCap, 'green'));
    result.append(el('p', 'note', `${money(today.pnl, state.currency, true)} of ${money(profitCap, state.currency, true)} profit cap. The bot closes everything and stops for the day at the cap.`));
  } else {
    result.append(el('p', 'note', 'The profit cap is off in the bot.'));
  }
  panel.append(result);

  const loss = el('div');
  const lossHead = el('div', 'bar-head');
  lossHead.append(el('span', '', "Today's losses"));
  lossHead.append(el('b', 'neg', money(today.loss == null ? null : -Math.abs(today.loss))));
  loss.append(lossHead);
  if (today.lossCap > 0) {
    loss.append(track(Math.abs(today.loss || 0), today.lossCap, 'red'));
    loss.append(el('p', 'note', `${money(today.loss == null ? null : Math.abs(today.loss))} of ${money(today.lossCap)} loss cap. Winning trades do not reduce this. At the cap the bot closes everything and stops for the day.`));
  } else {
    loss.append(el('p', 'note', 'The loss cap is off in the bot.'));
  }
  panel.append(loss);
  if (today.entries != null && today.maxTrades != null) {
    panel.append(el('p', 'note', today.maxTrades > 0
      ? `${today.entries} of ${today.maxTrades} new trades used today.`
      : `${today.entries} new trades today. No daily trade limit is set.`));
  }
  if (!today.fromBot) {
    panel.append(el('p', 'note', 'The +$80 and -$15 lines are the bot’s usual daily caps (the bot stops for the day at either). Live numbers appear when MetaTrader connects.'));
  }
  root.append(panel);

  if (today.dayStopped) {
    root.append(el('div', 'banner', 'A daily cap has been hit. The bot will not open new trades until midnight South Africa time. Open trades are still closed by the bot’s normal rules.'));
  }

  renderWinStats(root);
  renderOverview(root);

  root.append(el('p', 'note', 'Times are South Africa (Johannesburg). The picture behind the page is decoration, not your live chart.'));
}

const PIPS_TIP = "Pips = price move in the trade's favour, in index points (1 pip = 1.00 of price). Sell: open price − current/close price. Buy: current/close price − open price.";
const REFRESH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Refresh</span>';

function pipsText(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+${abs}`;
  if (n < 0) return `-${abs}`;
  return abs;
}

function pipsHeader(label = 'Pips') {
  const th = document.createElement('th');
  th.className = 'pips-head';
  th.title = state.overview?.pipsTooltip || PIPS_TIP;
  th.append(document.createTextNode(label + ' '));
  const mark = el('span', 'pips-info', '?');
  mark.setAttribute('aria-label', th.title);
  th.append(mark);
  return th;
}

function refreshButton(label, action) {
  const btn = el('button', 'cx-refresh ov-refresh');
  btn.type = 'button';
  btn.title = 'Refresh now';
  btn.setAttribute('aria-label', label);
  btn.innerHTML = REFRESH_ICON;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.classList.add('spinning');
    const started = Date.now();
    try {
      if (action) await action();
      else await Promise.all([loadDashboard(), loadOverview({ force: true })]);
    } catch { /* the next poll retries */ }
    setTimeout(() => { btn.disabled = false; btn.classList.remove('spinning'); }, Math.max(0, 500 - (Date.now() - started)));
  });
  return btn;
}

function sectionHead(title, extra) {
  const head = el('div', 'ov-head');
  head.append(el('h2', '', title));
  if (extra) head.append(extra);
  return head;
}

function marginText(m, key, currency) {
  if (!m || !m.applies) return 'n/a';
  const v = m[key];
  return v == null ? 'n/a' : money(v, currency);
}


// Small screens: one card per trade instead of a wide table.
function tradeCards(rows, kind) {
  const list = el('div', 'ov-cards');
  for (const t of rows) {
    const card = el('article', 'ov-tcard');
    const top = el('div', 'trade-top');
    top.append(el('strong', '', t.botName || t.botId), el('span', `side ${t.side}`, t.side === 'sell' ? 'SELL' : 'BUY'));
    card.append(top);
    card.append(row('Symbol', t.symbol || '—'));
    if (kind === 'open') {
      card.append(row('Opened', t.openLabel || '—'), row('Open price', price(t.openPrice)), row('Current price', price(t.currentPrice)));
    } else {
      card.append(row('Closed', t.closeLabel || '—'), row('Entry', price(t.openPrice)), row('Exit', price(t.closePrice)));
    }
    const pipsLine = row('Pips caught', pipsText(t.pips));
    pipsLine.title = state.overview?.pipsTooltip || PIPS_TIP;
    pipsLine.querySelector('b').className = t.pips == null ? '' : pnlClass(t.pips);
    card.append(pipsLine);
    const pnlLine = row(kind === 'open' ? 'P&L' : 'Profit', money(t.profit, kind === 'open' ? t.currency : state.currency, true));
    pnlLine.querySelector('b').className = pnlClass(t.profit);
    card.append(pnlLine);
    list.append(card);
  }
  return list;
}

function renderOverview(root) {
  const ov = state.overview;
  const head = sectionHead('All bots', refreshButton('Refresh dashboard'));
  root.append(head);
  if (ov?.sharedAccount) {
    const shared = el('p', 'note shared-account');
    const s = ov.sharedAccount;
    shared.textContent = s.note + ' Shared balance ' + money(s.balance, s.currency) + '. Shared equity ' + money(s.equity, s.currency) + '.';
    root.append(shared);
  }
  if (!ov) {
    if (state.overviewError) {
      const box = el('div', 'state-box bad');
      box.append(el('p', '', 'Could not load the bot numbers. ' + state.overviewError));
      const retry = el('button', 'ghost', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', () => loadOverview({ force: true }).catch(() => {}));
      box.append(retry);
      root.append(box);
    } else {
      root.append(el('p', 'empty', 'Loading account numbers…'));
    }
    return;
  }
  const grid = el('div', 'ov-bots');
  for (const a of ov.accounts || []) {
    const card = el('article', `ov-bot${a.online ? '' : ' dim'}`);
    const top = el('div', 'ov-bot-top');
    top.append(withBadge(el('strong', 'bot-name', a.name), a.id, 'sm'));
    top.append(el('span', `ov-status ${a.online ? 'on' : 'off'}`, a.hasHeartbeat ? (a.online ? 'Live' : 'Offline') : 'No data'));
    card.append(top);
    card.append(el('p', 'note', `${a.broker} · ${a.symbol}${a.kind === 'deriv' ? ' · Deriv demo' : ' · MT5'}`));
    const m = el('div', 'ov-metrics');
    const add = (label, value, cls = '', tip = '') => {
      const c = el('div', 'ov-metric');
      c.append(el('span', 'k', label));
      c.append(el('b', cls, value));
      if (tip) c.title = tip;
      m.append(c);
    };
    add('Balance', money(a.balance, a.currency));
    add('Equity', money(a.equity, a.currency));
    add('Margin used', marginText(a.margin, 'margin', a.currency), '', a.margin?.note || GLOSSARY.margin);
    add('Free margin', marginText(a.margin, 'marginFree', a.currency), '', a.margin?.note || GLOSSARY.freeMargin);
    add('Today P&L', a.todayPnl == null ? '—' : money(a.todayPnl, a.currency, true), a.todayPnl == null ? '' : pnlClass(a.todayPnl));
    add('Open trades', String(a.openCount ?? 0));
    card.append(m);
    const foot = [];
    if (a.margin && !a.margin.applies) foot.push('Margin: n/a. ' + (a.margin.note || ''));
    else if (a.margin?.note) foot.push('Margin: n/a. ' + a.margin.note);
    if (a.shared) foot.push('Same Deriv demo account. The balance above is that one account.');
    if (a.hasHeartbeat) foot.push((a.online ? 'Updated ' : 'Last update ') + ago(a.ageSeconds));
    else foot.push('No update received yet');
    if (!a.online && a.hasHeartbeat) foot.push('numbers are the last it sent');
    card.append(el('p', 'note', foot.join(' · ')));
    grid.append(card);
  }
  root.append(grid);

  const open = ov.openTrades || [];
  root.append(sectionHead(`Open trades, all bots (${open.length})`));
  if (!open.length) {
    root.append(el('p', 'empty', 'No open trades right now.'));
  } else {
    const wrap = el('div', 'table-wrap');
    const table = document.createElement('table');
    table.className = 'ov-table';
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    for (const [label, left] of [['Bot', true], ['Symbol', true], ['Direction'], ['Opened', true], ['Open price'], ['Current price'], [null], ['P&L']] ) {
      if (label == null) { tr.append(pipsHeader('Pips caught')); continue; }
      const th = document.createElement('th');
      if (left) th.className = 'left';
      th.textContent = label;
      tr.append(th);
    }
    thead.append(tr);
    table.append(thead);
    const body = document.createElement('tbody');
    for (const t of open) {
      const rowEl = document.createElement('tr');
      rowEl.append(
        cell(t.botName || t.botId, true),
        cell(t.symbol || '—', true),
        cell(t.side === 'sell' ? 'Sell' : 'Buy', false, t.side === 'sell' ? 'neg' : 'pos'),
        cell(t.openLabel || '—', true),
        cell(price(t.openPrice)),
        cell(price(t.currentPrice)),
        cell(pipsText(t.pips), false, pnlClass(t.pips)),
        cell(money(t.profit, t.currency, true), false, pnlClass(t.profit))
      );
      if (t.currentSource === 'feed') rowEl.children[5].title = 'Latest price from the public Deriv price feed.';
      body.append(rowEl);
    }
    table.append(body);
    wrap.append(table);
    wrap.classList.add('ov-wide');
    root.append(wrap, tradeCards(open, 'open'));
  }

  const closed = ov.recentClosed || [];
  root.append(sectionHead('Recent closed trades'));
  if (!closed.length) {
    root.append(el('p', 'empty', 'No closed trades yet.'));
  } else {
    const wrap = el('div', 'table-wrap');
    const table = document.createElement('table');
    table.className = 'ov-table';
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    for (const [label, left] of [['Bot', true], ['Symbol', true], ['Direction'], ['Closed', true], ['Entry'], ['Exit'], [null], ['Profit']]) {
      if (label == null) { tr.append(pipsHeader('Pips caught')); continue; }
      const th = document.createElement('th');
      if (left) th.className = 'left';
      th.textContent = label;
      tr.append(th);
    }
    thead.append(tr);
    table.append(thead);
    const body = document.createElement('tbody');
    for (const t of closed) {
      const rowEl = document.createElement('tr');
      rowEl.append(
        cell(t.botName || t.botId, true),
        cell(t.symbol || '—', true),
        cell(t.side === 'sell' ? 'Sell' : 'Buy', false, t.side === 'sell' ? 'neg' : 'pos'),
        cell(t.closeLabel || '—', true),
        cell(price(t.openPrice)),
        cell(price(t.closePrice)),
        cell(pipsText(t.pips), false, pnlClass(t.pips)),
        cell(money(t.profit, state.currency, true), false, pnlClass(t.profit))
      );
      body.append(rowEl);
    }
    table.append(body);
    wrap.append(table);
    wrap.classList.add('ov-wide');
    root.append(wrap, tradeCards(closed, 'closed'));
  }
  const tip = el('p', 'note', (ov.pipsTooltip || PIPS_TIP) + ' Times are South Africa (Johannesburg).');
  root.append(tip);
}

async function loadOverview(options = {}) {
  if (state.overviewBusy) return;
  state.overviewBusy = true;
  try {
    const next = await api('/api/overview' + (options.force ? '?fresh=1' : ''));
    const changed = JSON.stringify(next) !== JSON.stringify(state.overview) || state.overviewError;
    state.overview = next;
    state.overviewError = '';
    if ((changed || options.force) && !views.dashboard.hidden) renderDashboard();
  } catch (error) {
    state.overviewError = error.message || 'Try again.';
    if (!views.dashboard.hidden && !state.overview) renderDashboard();
    throw error;
  } finally {
    state.overviewBusy = false;
  }
}


// ---------- GB-9: tips, bot switcher, MT5-style bar, win stats ----------
const GLOSSARY = {
  balance: 'Balance: money in the account from closed trades.',
  equity: 'Equity: balance plus the profit or loss on trades that are still open.',
  margin: 'Margin: money the broker sets aside to keep your open trades going.',
  freeMargin: 'Free margin: equity minus margin. What is left to open new trades.',
  marginLevel: 'Margin level: equity divided by margin, times 100. Higher is safer. Blank when no margin is used.',
  profit: 'Profit: floating profit or loss on the trades open right now.',
  caps: 'Daily caps: the bot stops for the day at the profit cap or the loss cap, and starts again at South African midnight.',
  profitFactor: 'Profit factor: total won divided by total lost. Above 1.00 means more came in than went out.',
  winRate: 'Win %: winning trades divided by all closed trades. A win is a profit above zero.',
};

function tip(text) {
  const t = el('span', 'tip', '?');
  t.tabIndex = 0;
  t.setAttribute('role', 'note');
  t.setAttribute('aria-label', text);
  t.dataset.tip = text;
  return t;
}

function labelWithTip(label, text) {
  const wrap = el('span', 'k-tip');
  wrap.append(document.createTextNode(label), tip(text));
  return wrap;
}

function renderBotSwitch(root) {
  const accounts = state.overview?.accounts || [];
  if (!accounts.length) return;
  const bar = el('nav', 'bot-switch');
  bar.setAttribute('aria-label', 'Choose a bot');
  bar.append(el('span', 'bot-switch-label', 'Bot'));
  for (const a of accounts) {
    const b = withBadge(el('button', 'cx-pill' + (a.id === state.botId ? ' active' : ''), a.name), a.id, 'sm');
    b.type = 'button';
    b.setAttribute('aria-pressed', a.id === state.botId ? 'true' : 'false');
    b.addEventListener('click', () => {
      if (a.id === state.botId) return;
      selectBot(a.id);
      renderDashboard();
      loadDashboard().catch(() => {});
    });
    bar.append(b);
  }
  root.append(bar);
}

function sectionTitle(text, help) {
  const h = el('h2', 'section-title');
  h.append(help ? labelWithTip(text, help) : document.createTextNode(text));
  return h;
}

// Remember what each number showed last time so a change can flash.
function flashClass(key, value) {
  const prev = state.prevTerm[key];
  state.prevTerm[key] = value;
  if (prev == null || value == null || prev === value) return '';
  return Number(value) > Number(prev) ? ' flash-up' : ' flash-down';
}

function renderTerminal(root) {
  const ov = state.overview;
  const a = ov?.accounts?.find((x) => x.id === state.botId);
  const box = el('section', 'term' + (a && a.online ? ' live' : ' idle'));
  const head = el('div', 'term-head');
  const left = el('div', 'term-title');
  left.append(el('span', 'term-dot'), withBadge(el('strong', 'bot-name', a ? a.name : (state.dash?.bot?.name || 'Account')), a?.id, 'sm'));
  const status = !a ? 'Loading…' : (!a.hasHeartbeat ? 'No data yet' : (a.online ? 'LIVE · ' + ago(a.ageSeconds) : 'OFFLINE · last seen ' + ago(a.ageSeconds)));
  head.append(left, el('span', 'term-status', status));
  box.append(head);
  const grid = el('div', 'term-grid');
  const cur = a?.currency || state.currency;
  const cell = (key, label, help, text, cls = '', raw = null) => {
    const c = el('div', 'term-cell');
    c.append(el('span', 'term-k', ''));
    c.firstChild.append(labelWithTip(label, help));
    const v = el('b', 'term-v ' + cls + flashClass(key + ':' + (a?.id || ''), raw), text);
    c.append(v);
    grid.append(c);
  };
  const m = a?.margin;
  const marginText = (k) => (!m || !m.applies || m[k] == null ? 'n/a' : money(m[k], cur));
  cell('balance', 'Balance', GLOSSARY.balance, a ? money(a.balance, cur) : '—', '', a?.balance ?? null);
  cell('equity', 'Equity', GLOSSARY.equity, a ? money(a.equity, cur) : '—', '', a?.equity ?? null);
  cell('margin', 'Margin', GLOSSARY.margin, marginText('margin'), m && m.applies && m.margin != null ? '' : 'na', m?.margin ?? null);
  cell('free', 'Free margin', GLOSSARY.freeMargin, marginText('marginFree'), m && m.applies && m.marginFree != null ? '' : 'na', m?.marginFree ?? null);
  const level = a?.marginLevel;
  cell('level', 'Margin level', GLOSSARY.marginLevel, level == null ? (m && m.applies && m.margin === 0 ? '—' : 'n/a') : level.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%', level == null ? 'na' : '', level);
  const profit = a?.profit;
  cell('profit', 'Profit', GLOSSARY.profit, profit == null ? '—' : money(profit, cur, true), profit == null ? '' : pnlClass(profit), profit);
  box.append(grid);
  const notes = [];
  if (a && m && !m.applies) notes.push('Margin is n/a: ' + (m.note || 'this account has no margin.'));
  else if (a && m && m.note) notes.push('Margin is n/a: ' + m.note);
  if (a && !a.online && a.hasHeartbeat) notes.push('This bot is offline, so these are the last numbers it sent.');
  if (!a && !state.overviewError) notes.push('Loading account numbers…');
  if (state.overviewError) notes.push('Could not load account numbers. ' + state.overviewError);
  if (notes.length) box.append(el('p', 'note term-note', notes.join(' ')));
  root.append(box);
}

function statCard(title, s, subtitle, botId) {
  const card = el('article', 'stat-card');
  card.append(withBadge(el('strong', 'stat-title bot-name', title), botId, 'sm'));
  if (subtitle) card.append(el('p', 'note', subtitle));
  if (!s || !s.trades) {
    card.append(el('p', 'empty', 'No closed trades yet.'));
    return card;
  }
  const top = el('div', 'stat-top');
  const big = el('div', 'stat-big');
  big.append(el('b', s.winRate >= 0.5 ? 'pos' : 'neg', percent(s.winRate)), labelWithTip('win rate', GLOSSARY.winRate));
  top.append(big);
  const counts = el('div', 'stat-counts');
  counts.append(el('span', 'pos', s.wins + (s.wins === 1 ? ' win' : ' wins')), el('span', 'neg', s.losses + (s.losses === 1 ? ' loss' : ' losses')));
  if (s.breakeven) counts.append(el('span', '', s.breakeven + ' breakeven'));
  counts.append(el('span', 'k', s.trades + (s.trades === 1 ? ' trade' : ' trades')));
  top.append(counts);
  card.append(top);
  const bar = el('div', 'track split');
  const w = el('div', 'fill green');
  w.style.width = (s.wins / s.trades * 100) + '%';
  const l = el('div', 'fill red');
  l.style.width = (s.losses / s.trades * 100) + '%';
  bar.append(w, l);
  card.append(bar);
  const grid = el('div', 'stat-grid');
  const add = (label, value, cls = '', help = '') => {
    const c = el('div', 'stat-cell');
    const k = el('span', 'k');
    k.append(help ? labelWithTip(label, help) : document.createTextNode(label));
    c.append(k, el('b', cls, value));
    grid.append(c);
  };
  add('Net', money(s.net, state.currency, true), pnlClass(s.net));
  add('Avg win', s.avgWin == null ? '—' : money(s.avgWin, state.currency, true), s.avgWin == null ? '' : 'pos');
  add('Avg loss', s.avgLoss == null ? '—' : money(s.avgLoss, state.currency, true), s.avgLoss == null ? '' : 'neg');
  add('Profit factor', s.profitFactorInfinite ? '∞' : (s.profitFactor == null ? '—' : s.profitFactor.toFixed(2)), '', GLOSSARY.profitFactor);
  card.append(grid);
  return card;
}

function renderWinStats(root, ov = state.overview) {
  const head = el('div', 'ov-head');
  head.append(sectionTitle('Win stats'));
  const seg = el('div', 'seg');
  for (const [key, label] of [['today', 'Today'], ['all', 'All time']]) {
    const b = el('button', 'cx-pill cx-small' + (state.statsRange === key ? ' active' : ''), label);
    b.type = 'button';
    b.setAttribute('aria-pressed', state.statsRange === key ? 'true' : 'false');
    b.addEventListener('click', () => { state.statsRange = key; localStorage.setItem('rvt-stats', key); renderDashboard(); });
    seg.append(b);
  }
  head.append(seg);
  root.append(head);
  if (!ov?.stats) {
    root.append(el('p', 'empty', state.overviewError ? 'Could not load stats. Press Refresh to try again.' : 'Loading stats…'));
    return;
  }
  const range = state.statsRange;
  const sub = range === 'today' ? 'Today (South Africa time)' : 'All time';
  const grid = el('div', 'stat-cards');
  grid.append(statCard('All bots combined', ov.stats.all[range], sub));
  for (const a of ov.accounts || []) grid.append(statCard(a.name, ov.stats.bots[a.id]?.[range], sub, a.id));
  root.append(grid);
  root.append(el('p', 'note', 'A win is a trade that made money, a loss lost money, breakeven is exactly zero. Details per bot are on the Insights page.'));
}

// ---------- GB-9: Bot Insights page ----------
const INSIGHTS_REFRESH_MS = 15000;

function followChip(f) {
  if (!f || f.verdict === 'unknown' || f.status === 'no_feed' || f.status === 'no_data') return el('span', 'chip-flag none', '—');
  const cls = { too_soon: 'warn', good_exit: 'good', mixed: 'mixed', flat: 'none', pending: 'none', waiting: 'none' }[f.verdict] || 'none';
  const chip = el('span', 'chip-flag ' + cls, f.label || '—');
  if (f.status === 'partial') chip.title = 'The 45 minutes after the exit are not over yet, so this can still change.';
  return chip;
}

function insightsTradeCard(t) {
  const card = el('article', 'ins-trade');
  const top = el('div', 'trade-top');
  const who = el('div', 'ins-who');
  who.append(withBadge(el('strong', 'bot-name', t.botName || t.botId), t.botId, 'sm'), el('span', 'side ' + t.side, t.side === 'sell' ? 'SELL' : 'BUY'));
  top.append(who, el('b', pnlClass(t.net), money(t.net, state.currency, true)));
  card.append(top);
  card.append(row('Opened', t.openLabel || '—'), row('Closed', t.closeLabel || '—'));
  card.append(row('Open price', price(t.openPrice)), row('Close price', price(t.closePrice)));
  const pipsLine = row('Pips caught', pipsText(t.pips));
  pipsLine.querySelector('b').className = t.pips == null ? '' : pnlClass(t.pips);
  pipsLine.title = PIPS_TIP;
  card.append(pipsLine, row('Time held', t.durationLabel || '—'));
  const exit = el('div', 'ins-exit');
  exit.append(el('span', 'k', 'Why it closed'), el('b', '', t.exit.label));
  exit.append(el('p', 'note', t.exit.detail + (t.exit.raw ? ' (saved as "' + t.exit.raw + '")' : '')));
  card.append(exit);
  const follow = el('div', 'ins-follow');
  follow.append(labelWithTip('Closed too soon?', 'After the trade closed, the site looks at the next 45 minutes of Crash 600 prices and checks whether price kept moving your way (missed pips) or reversed. It is only a look back, not a rule change.'));
  follow.append(followChip(t.followup));
  card.append(follow);
  return card;
}

function briefLine(label, t) {
  const c = el('div', 'stat-cell');
  c.append(el('span', 'k', label));
  if (!t) { c.append(el('b', '', '—')); return c; }
  c.append(el('b', pnlClass(t.net), money(t.net, state.currency, true)));
  c.append(el('span', 'note', (t.botName ? t.botName + ' · ' : '') + (t.pips == null ? '' : pipsText(t.pips) + ' pips · ') + t.closeLabel));
  return c;
}

function renderInsights() {
  const root = views.insights;
  const data = state.insights;
  clear(root);
  const head = el('div', 'ov-head');
  head.append(el('h1', '', 'Bot Insights'));
  const refresh = refreshButton('Refresh insights', () => loadInsights({ force: true }));
  head.append(refresh);
  root.append(head);
  root.append(el('p', 'note', 'Everything each bot has done, in plain words. Times are South Africa (SAST).'));

  const pills = el('nav', 'bot-switch');
  pills.setAttribute('aria-label', 'Choose a bot or all bots');
  pills.append(el('span', 'bot-switch-label', 'Bot'));
  const options = [{ id: 'all', name: 'All bots' }, ...((data?.bots) || (state.overview?.accounts || []).map((a) => ({ id: a.id, name: a.name })))];
  for (const o of options) {
    const b = withBadge(el('button', 'cx-pill' + (o.id === state.insightsBot ? ' active' : ''), o.name), o.id, 'sm');
    b.type = 'button';
    b.setAttribute('aria-pressed', o.id === state.insightsBot ? 'true' : 'false');
    b.addEventListener('click', () => {
      if (o.id === state.insightsBot) return;
      state.insightsBot = o.id;
      state.insights = null;
      renderInsights();
      loadInsights().catch(() => {});
    });
    pills.append(b);
  }
  root.append(pills);

  if (state.insightsError && !data) {
    const box = el('div', 'state-box bad');
    box.append(el('p', '', 'Could not load insights. ' + state.insightsError));
    const retry = el('button', 'ghost', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => loadInsights().catch(() => {}));
    box.append(retry);
    root.append(box);
    return;
  }
  if (!data) { root.append(el('p', 'empty', 'Loading insights…')); return; }

  root.append(sectionTitle('Win stats'));
  const grid = el('div', 'stat-cards two');
  grid.append(statCard('Today', data.stats.today, 'South Africa time'), statCard('All time', data.stats.all));
  root.append(grid);

  const extra = el('div', 'stat-grid wide panel');
  const avg = el('div', 'stat-cell');
  avg.append(el('span', 'k', 'Average hold time'), el('b', '', data.avgHoldLabel || '—'));
  extra.append(avg, briefLine('Best trade', data.best), briefLine('Worst trade', data.worst));
  root.append(extra);

  root.append(sectionTitle('Last 10 closed trades', 'Newest first. "Pips" is the price move in the trade’s favour. ' + PIPS_TIP));
  if (!data.trades.length) {
    root.append(el('p', 'empty', 'No closed trades yet for this selection.'));
  } else {
    const list = el('div', 'ins-trades');
    for (const t of data.trades) list.append(insightsTradeCard(t));
    root.append(list);
    root.append(el('p', 'note', 'Too-soon check uses public Crash 600 prices for 45 minutes after each close. Bots on other symbols show "—".'));
  }

  root.append(sectionTitle('Why trades closed'));
  if (!data.breakdown.length) {
    root.append(el('p', 'empty', 'No exits to count yet.'));
  } else {
    const wrap = el('div', 'table-wrap');
    const table = document.createElement('table');
    table.className = 'ov-table ins-break';
    table.innerHTML = '<thead><tr><th class="left">Exit reason</th><th>Trades</th><th>Win %</th><th>Net</th></tr></thead>';
    const body = document.createElement('tbody');
    for (const g of data.breakdown) {
      const tr = document.createElement('tr');
      const first = cell(g.label, true);
      first.classList.remove('mono');
      first.style.whiteSpace = 'normal';
      first.title = g.detail;
      tr.append(first, cell(String(g.count)), cell(percent(g.winRate)), cell(money(g.net, state.currency, true), false, pnlClass(g.net)));
      body.append(tr);
    }
    table.append(body);
    wrap.append(table);
    root.append(wrap);
  }

  if (data.deriv) {
    const d = data.deriv;
    root.append(sectionTitle('Deriv bot: notices and skipped signals'));
    const box = el('div', 'panel ins-notice');
    box.append(el('span', 'k', 'Latest notice'));
    box.append(el('b', '', d.error || d.notice || 'No notice right now.'));
    if (d.updatedAt) box.append(el('p', 'note', 'From the last update ' + ago(Math.max(0, Math.round((Date.now() - Date.parse(d.updatedAt)) / 1000)))));
    else box.append(el('p', 'note', 'The Deriv bot has not reported yet.'));
    root.append(box);
    const reasons = Array.from(new Set(d.rejections.map((r) => r.reason)));
    const filterRow = el('div', 'row ins-filter');
    const label = el('label', '', 'Show ');
    const select = document.createElement('select');
    for (const [value, text] of [['', 'All reasons'], ...reasons.map((r) => [r, r])]) {
      const o = document.createElement('option');
      o.value = value; o.textContent = text;
      select.append(o);
    }
    select.value = reasons.includes(state.rejFilter) ? state.rejFilter : '';
    label.append(select);
    filterRow.append(label);
    root.append(filterRow);
    const listBox = el('div', 'ins-rejections');
    const paint = () => {
      clear(listBox);
      state.rejFilter = select.value;
      const rows = d.rejections.filter((r) => !select.value || r.reason === select.value);
      if (!rows.length) { listBox.append(el('p', 'empty', d.rejections.length ? 'None with that reason.' : 'No skipped signals recorded yet. The bot notes one only when the stochastic says "sell" but another rule says no.')); return; }
      for (const r of rows) {
        const item = el('div', 'ins-rej');
        item.append(el('span', 'k', r.atLabel), el('b', '', r.reason), el('p', 'note', r.text));
        listBox.append(item);
      }
    };
    select.addEventListener('change', paint);
    paint();
    root.append(listBox);
    root.append(el('p', 'note', 'The last 20 are kept. A signal is logged at most once per 5-minute bar and reason.'));
  }
}

async function loadInsights(options = {}) {
  if (state.insightsBusy) return;
  state.insightsBusy = true;
  try {
    const next = await api('/api/insights?bot=' + encodeURIComponent(state.insightsBot));
    state.insightsError = '';
    const changed = JSON.stringify(next) !== JSON.stringify(state.insights);
    state.insights = next;
    if ((changed || options.force) && !views.insights.hidden) renderInsights();
  } catch (error) {
    state.insightsError = error.message || 'Try again.';
    if (!views.insights.hidden && !state.insights) renderInsights();
    throw error;
  } finally {
    state.insightsBusy = false;
  }
}

function metric(label, value) {
  const card = el('article', 'card');
  card.append(el('span', '', label), el('strong', '', value));
  return card;
}

function pnlClass(value) {
  if (value == null || !Number.isFinite(Number(value)) || Number(value) === 0) return 'flat';
  return Number(value) > 0 ? 'pos' : 'neg';
}

function track(value, cap, color) {
  const wrap = el('div', 'track');
  const fill = el('div', `fill ${color}`);
  const pct = cap > 0 ? Math.max(0, Math.min(100, (Number(value) / cap) * 100)) : 0;
  fill.style.width = `${pct}%`;
  wrap.append(fill);
  return wrap;
}

function positionCard(pos) {
  const card = el('article', 'trade');
  const top = el('div', 'trade-top');
  top.append(el('strong', '', pos.symbol || 'Position'), el('span', `side ${pos.side}`, pos.side === 'sell' ? 'SELL' : 'BUY'));
  const profit = el('div', 'trade-top');
  profit.append(el('span', '', 'Live profit'), el('b', pnlClass(pos.profit), money(pos.profit, state.currency, true)));
  card.append(
    top,
    row('Lots', lots(pos.volume)),
    row('Entry', price(pos.priceOpen)),
    row('Stop loss', price(pos.sl)),
    row('Opened', pos.timeLabel || '—'),
    profit
  );
  return card;
}

function row(label, value) {
  const line = el('div', 'trade-row');
  line.append(el('span', '', label), el('b', '', value));
  return line;
}

async function toggleBot(enabled, button) {
  if (!enabled) {
    const ok = await confirmModal(
      'Turn the bot off?',
      'It will not open new trades. Trades that are already open will still be managed and can still close.'
    );
    if (!ok) return;
  }
  button.disabled = true;
  try {
    await api('/api/bot', { method: 'POST', body: JSON.stringify({ enabled, botId: state.botId }) });
    await loadDashboard();
  } catch (error) {
    await confirmModal('Not saved', error.message || 'The website could not save that. Try again.', 'OK', true);
  } finally {
    button.disabled = false;
  }
}

function historyFilters() {
  if (!state.historyFilters) {
    state.historyFilters = {
      bot: state.botId || 'crash600',
      from: '',
      to: '',
      symbol: '',
      result: 'all',
    };
  }
  return state.historyFilters;
}

function historyQuery() {
  const filters = historyFilters();
  const params = new URLSearchParams();
  if (filters.bot) params.set('bot', filters.bot);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.symbol) params.set('symbol', filters.symbol);
  if (filters.result && filters.result !== 'all') params.set('result', filters.result);
  const text = params.toString();
  return text ? `?${text}` : '';
}

function percent(rate) {
  if (rate == null || !Number.isFinite(Number(rate))) return '—';
  const value = Math.round(Number(rate) * 1000) / 10;
  return `${value}%`;
}

function renderHistory(data) {
  const root = views.history;
  const filters = historyFilters();
  if (!root.querySelector('#history-filters')) {
    clear(root);
    root.append(el('h1', '', 'History'));
    root.append(el('p', 'note', 'Closed trades only. Open trades stay on the Dashboard. Times are South Africa (Johannesburg). Profit includes commission and swap.'));
    const form = document.createElement('form');
    form.id = 'history-filters';
    form.className = 'filters';
    form.innerHTML = [
      '<label>Bot<select name="bot"></select></label>',
      '<label>From<input name="from" type="date"></label>',
      '<label>To<input name="to" type="date"></label>',
      '<label>Symbol<select name="symbol"></select></label>',
      '<label>Result<select name="result"><option value="all">Wins and losses</option><option value="win">Wins</option><option value="loss">Losses</option></select></label>',
    ].join('');
    const download = el('a', 'ghost', 'Download CSV');
    download.id = 'history-csv';
    form.append(download);
    form.addEventListener('change', () => {
      filters.bot = form.bot.value;
      filters.from = form.from.value;
      filters.to = form.to.value;
      filters.symbol = form.symbol.value;
      filters.result = form.result.value;
      state.historyKey = '';
      loadHistory().catch((error) => {
        const box = document.getElementById('history-results');
        if (box) box.append(el('p', 'form-error', error.message));
      });
    });
    root.append(form);
    const results = el('div');
    results.id = 'history-results';
    root.append(results);
  }
  const form = root.querySelector('#history-filters');
  fillSelect(form.bot, [{ id: 'all', name: 'All bots' }, ...(data.bots || []).map((bot) => ({ id: bot.id, name: bot.name }))], filters.bot);
  fillSelect(form.symbol, [{ id: '', name: 'All symbols' }, ...(data.symbols || []).map((symbol) => ({ id: symbol, name: symbol }))], filters.symbol);
  form.from.value = filters.from;
  form.to.value = filters.to;
  form.result.value = filters.result || 'all';
  const csv = document.getElementById('history-csv');
  if (csv) csv.href = `/api/history.csv${historyQuery()}`;
  const results = document.getElementById('history-results');
  clear(results);
  const totals = data.totals || { trades: 0, wins: 0, profit: 0, loss: 0, net: 0 };
  const grid = el('div', 'totals');
  grid.append(metric('Trades', String(totals.trades)));
  grid.append(metric('Win rate', percent(totals.winRate)));
  grid.append(metric('Net', money(totals.net, state.currency, true)));
  grid.append(metric('Avg time held', totals.avgHoldLabel || '—'));
  results.append(grid);
  results.append(el('p', 'note', `Profit ${money(totals.profit, state.currency, true)}. Loss ${money(totals.loss)}.`));

  results.append(el('h2', '', 'Each day'));
  if (!data.days.length) {
    results.append(el('p', 'empty', 'No closed trades match these filters.'));
  } else {
    const wrap = el('div', 'table-wrap');
    const table = document.createElement('table');
    table.innerHTML = '<thead><tr><th class="left">Day</th><th>Trades</th><th>Win rate</th><th>Profit</th><th>Loss</th><th>Net</th><th>Avg hold</th><th>Running profit</th><th>Running loss</th><th>Running net</th><th>Running win rate</th><th>Running avg hold</th></tr></thead>';
    const body = document.createElement('tbody');
    for (const day of data.days) {
      const tr = document.createElement('tr');
      if (day.isToday) tr.className = 'today';
      tr.append(
        cell(day.label, true),
        cell(String(day.trades)),
        cell(percent(day.winRate)),
        cell(money(day.profit, state.currency, true), false, 'pos'),
        cell(money(day.loss), false, 'neg'),
        cell(money(day.net, state.currency, true), false, pnlClass(day.net)),
        cell(day.avgHoldLabel || '—'),
        cell(money(day.runningProfit, state.currency, true), false, pnlClass(day.runningProfit)),
        cell(money(day.runningLoss), false, 'neg'),
        cell(money(day.running, state.currency, true), false, pnlClass(day.running)),
        cell(percent(day.runningWinRate)),
        cell(day.runningAvgHoldLabel || '—')
      );
      body.append(tr);
    }
    table.append(body);
    wrap.append(table);
    results.append(wrap);
    results.append(el('p', 'note', 'Running totals add up from the first day in this filter to that day. The newest day is at the top.'));
  }

  results.append(el('h2', '', 'Each trade'));
  if (!data.trades.length) {
    results.append(el('p', 'empty', 'No closed trades match these filters.'));
    return;
  }
  const wrap = el('div', 'table-wrap');
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th class="left">Bot</th><th class="left">Symbol</th><th>Direction</th><th>Lots</th><th>Opened</th><th>Closed</th><th>Entry</th><th>Exit</th><th class="pips-head" title="' + PIPS_TIP + '">Pips caught</th><th>Profit</th><th>Time held</th></tr></thead>';
  const body = document.createElement('tbody');
  for (const trade of data.trades) {
    const tr = document.createElement('tr');
    tr.append(
      cell(trade.botName || '—', true),
      cell(trade.symbol, true),
      cell(trade.side === 'sell' ? 'Sell' : 'Buy', false, trade.side === 'sell' ? 'neg' : 'pos'),
      cell(lots(trade.volume)),
      cell(trade.openLabel || '—'),
      cell(trade.closeLabel || '—'),
      cell(price(trade.openPrice)),
      cell(price(trade.closePrice)),
      cell(pipsText(trade.pips), false, pnlClass(trade.pips)),
      cell(money(trade.profit, state.currency, true), false, pnlClass(trade.profit)),
      cell(trade.durationLabel || 'Not reported')
    );
    body.append(tr);
  }
  table.append(body);
  wrap.append(table);
  results.append(wrap);
}

function fillSelect(select, options, value) {
  const current = value ?? select.value;
  select.replaceChildren();
  for (const option of options) {
    const node = document.createElement('option');
    node.value = option.id;
    node.textContent = option.name;
    select.append(node);
  }
  const ids = options.map((option) => option.id);
  select.value = ids.includes(current) ? current : (options[0] ? options[0].id : '');
}

function cell(text, left = false, className = '') {
  const td = document.createElement('td');
  if (left) td.classList.add('left');
  td.classList.add('mono');
  if (className) td.classList.add(className);
  td.textContent = text;
  return td;
}

function renderSettings(data) {
  const root = views.settings;
  clear(root);
  root.append(el('h1', '', 'Settings'));

  const derivBot = data.botId === 'crash600-deriv';
  const connect = el('section', 'panel settings');
  connect.append(el('h2', '', `Connect ${data.botName || 'this bot'}`));
  connect.append(el('p', 'note', derivBot
    ? 'This bot runs on the website itself and trades a Deriv demo account. It does not use a MetaTrader file. The on/off switch still controls new trades. Open trades keep being managed when the switch is off.'
    : 'These belong to the bot you are viewing. Open Bots to pick another one, or to add a new bot. Each bot has its own id and key.'));
  connect.append(el('span', 'k', 'Bot id'));
  const botIdBox = el('div', 'urlbox', data.botId || '');
  connect.append(botIdBox);
  const idRow = el('div', 'row');
  const copyId = el('button', 'ghost', 'Copy bot id');
  copyId.type = 'button';
  copyId.addEventListener('click', () => copyText(data.botId || '', copyId));
  idRow.append(copyId);
  connect.append(idRow);
  connect.append(el('span', 'k', 'Website URL'));
  const url = el('div', 'urlbox', data.publicUrl);
  connect.append(url);
  const urlRow = el('div', 'row');
  const copyUrl = el('button', 'ghost', 'Copy URL');
  copyUrl.type = 'button';
  copyUrl.addEventListener('click', () => copyText(data.publicUrl, copyUrl));
  urlRow.append(copyUrl);
  connect.append(urlRow);

  connect.append(el('span', 'k', 'Bot secret key'));
  const key = el('div', 'keybox', data.botKey);
  connect.append(key);
  const keyRow = el('div', 'row');
  const copyKey = el('button', 'ghost', 'Copy key');
  copyKey.type = 'button';
  copyKey.addEventListener('click', () => copyText(data.botKey, copyKey));
  const regen = el('button', 'danger', 'Make a new key');
  regen.type = 'button';
  regen.addEventListener('click', async () => {
    const ok = await confirmModal(
      'Make a new key?',
      'The bot will stop talking to the website until you paste the new key into MetaTrader. Trades that are already open are not changed.'
    );
    if (!ok) return;
    const next = await api('/api/settings/regenerate-key', { method: 'POST', body: JSON.stringify({ botId: data.botId }) });
    key.textContent = next.botKey;
    data.botKey = next.botKey;
  });
  keyRow.append(copyKey, regen);
  connect.append(keyRow);
  connect.append(el('p', 'note', derivBot
    ? 'This server bot writes its own heartbeat and history. The key is not used by it. Keep it private anyway.'
    : 'Anyone with this key can post trades into your history. Paste it only into your own MetaTrader bot.'));

  if (!derivBot) {
    const download = el('a', 'primary');
    download.href = '/download/crash-600-web.mq5';
    download.textContent = 'Download the bot file';
    download.style.display = 'inline-grid';
    download.style.placeItems = 'center';
    download.style.textAlign = 'center';
    connect.append(download);

    const steps = document.createElement('ol');
    steps.className = 'steps';
    const lines = [
      'Download the bot file, then in MetaTrader open the Tools menu and choose MetaQuotes Language Editor.',
      'In MetaEditor use the File menu, then Open, and open Crash 600 V2.00 Web.mq5. Click the Compile button in the toolbar.',
      'On the Crash 600 Index chart (M5), remove the old bot. In the Navigator window, under Expert Advisors, drag Crash 600 V2.00 Web onto the chart.',
      'In the Inputs tab, paste the Website URL, the Bot id, and the Bot secret key. Leave the other inputs as they are. Click OK.',
      'Open the Tools menu, then Options, then Expert Advisors. Tick Allow algorithmic trading. Tick Allow WebRequest for listed URL. Add the website URL. Click OK.',
    ];
    for (const line of lines) steps.append(el('li', '', line));
    connect.append(steps);
  } else {
    const steps = document.createElement('ol');
    steps.className = 'steps';
    const lines = [
      'On the host, set DERIV_API_TOKEN to a Deriv demo personal access token, and DERIV_APP_ID to your own app id. There is no public app id.',
      'Set DERIV_BOT_ENABLED to true and restart. Leave DERIV_ALLOW_LIVE unset. A real account is refused.',
      'Point a free outside pinger at /api/health every 5 to 10 minutes so the free Render site does not sleep.',
      'Use the on/off switch on this bot. Off stops new entries. An open trade is still closed by the same rules.',
    ];
    for (const line of lines) steps.append(el('li', '', line));
    connect.append(steps);
  }
  root.append(connect);

  const chat = el('section', 'panel');
  chat.append(el('h2', '', 'Chat'));
  chat.append(el('p', 'note', data.chatEnabled
    ? 'Chat is on. It can answer questions about your trades. It cannot turn the bot on or off.'
    : 'Add your AI key to enable chat. The key is added on the website host, not on this page.'));
  root.append(chat);

  const caps = el('section', 'panel');
  caps.append(el('h2', '', 'Daily caps'));
  caps.append(el('p', 'note', data.capsFromBot
    ? `The bot last reported a profit cap of ${money(data.profitCap, state.currency, true)} and a loss cap of ${money(data.lossCap)}. The website switch does not raise them.`
    : 'The usual caps are +$80 profit and $15 loss. They are set inside the bot. This website cannot change them.'));
  root.append(caps);

  const account = el('section', 'panel settings');
  account.append(el('h2', '', 'Your login'));
  account.append(el('p', 'note', `Signed in as ${data.email}`));
  const pw = document.createElement('form');
  pw.className = 'stack';
  pw.innerHTML = '<label>Current password<input type="password" name="current" autocomplete="current-password" required></label><label>New password<input type="password" name="next" autocomplete="new-password" minlength="8" required></label><p class="form-error" hidden></p><button class="ghost" type="submit">Change password</button>';
  pw.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = pw.querySelector('.form-error');
    error.hidden = true;
    const current = pw.current.value;
    const next = pw.next.value;
    try {
      await api('/api/password', { method: 'POST', body: JSON.stringify({ current, next }) });
      pw.reset();
      error.textContent = 'Password changed.';
      error.style.color = 'var(--green)';
      error.hidden = false;
    } catch (err) {
      error.style.color = '';
      error.textContent = err.message;
      error.hidden = false;
    }
  });
  account.append(pw);
  const out = el('button', 'ghost', 'Sign out');
  out.type = 'button';
  out.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: '{}' });
    state.user = null;
    stopPolling();
    showAuth(false);
    location.hash = '#/';
  });
  account.append(out);
  root.append(account);
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  const old = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = old; }, 1400);
}

async function loadDashboard() {
  const next = await api('/api/dashboard' + botQuery());
  const changed = JSON.stringify(next) !== JSON.stringify(state.dash);
  state.dash = next;
  if (!changed) return;
  if (!views.dashboard.hidden) renderDashboard();
  else paintChip(state.dash);
}

async function loadHistory() {
  const data = await api('/api/history' + historyQuery());
  const key = JSON.stringify(data);
  if (key === state.historyKey && document.getElementById('history-results')) return;
  state.historyKey = key;
  renderHistory(data);
}

async function loadSettings() {
  const data = await api('/api/settings' + botQuery());
  renderSettings(data);
}

function botStatus(bot) {
  const deriv = bot.source === 'deriv' || isDerivId(bot.id);
  if (bot.statusError) return { kind: 'off', title: 'Bot error' };
  if (bot.idle) return { kind: 'offline', title: 'Deriv bot is not configured' };
  if (!bot.online) return { kind: 'offline', title: deriv ? 'Bot offline' : 'Bot offline - MT5 not connected' };
  if (bot.tradingEnabled) return { kind: 'on', title: 'Bot ON - trading' };
  return { kind: 'off', title: 'Bot OFF' };
}

async function loadBots() {
  const data = await api('/api/bots');
  renderBots(data.bots || []);
}

async function loadBotStats(id) {
  const next = await api('/api/bot-stats?bot=' + encodeURIComponent(id));
  const key = JSON.stringify(next);
  if (key === state.botStatsKey && views.bots.querySelector('.bot-stats')) return;
  state.botStatsKey = key;
  renderBotStats(next);
}

function renderBotStats(data) {
  const root = views.bots;
  clear(root);
  state.currency = data.currency || state.currency;
  const back = el('a', 'ghost stats-back', 'All bots');
  back.href = '#/bots';
  root.append(back);
  const head = el('header', 'bot-stats-head');
  head.append(statusMark(data.bot.id, data.online ? (data.bot.tradingEnabled ? 'on' : 'off') : 'offline', 'bot-mark'));
  const titles = el('div', '');
  titles.append(el('h1', 'bot-name', data.bot.name));
  const statusText = !data.hasHeartbeat ? 'No data yet' : (data.online ? 'Live · ' + ago(data.ageSeconds) : 'Offline · last seen ' + ago(data.ageSeconds));
  titles.append(el('p', 'note', `${data.bot.broker} · ${data.bot.symbol} · magic ${data.bot.magic}`));
  titles.append(el('p', 'bot-status-line', statusText));
  head.append(titles);
  root.append(head);

  const page = el('div', 'bot-stats');
  const account = el('div', 'cards');
  account.append(metric('Balance', money(data.balance, data.currency)));
  account.append(metric('Equity', money(data.equity, data.currency)));
  const marginValue = !data.margin || !data.margin.applies || data.margin.margin == null
    ? 'n/a'
    : money(data.margin.margin, data.currency);
  const marginCard = metric('Margin', marginValue);
  if (data.margin && !data.margin.applies) marginCard.title = data.margin.note || 'Deriv options have no margin.';
  account.append(marginCard);
  const freeValue = !data.margin || !data.margin.applies || data.margin.marginFree == null
    ? 'n/a'
    : money(data.margin.marginFree, data.currency);
  account.append(metric('Free margin', freeValue));
  page.append(account);
  if (data.margin && !data.margin.applies) page.append(el('p', 'note', data.margin.note || 'Margin is n/a.'));

  const s = data.stats || {};
  const results = el('div', 'cards');
  const win = metric('Win rate', percent(s.winRate));
  results.append(win);
  results.append(metric('Wins', s.wins == null ? '—' : String(s.wins)));
  results.append(metric('Losses', s.losses == null ? '—' : String(s.losses)));
  const netCard = metric('Net P&L', money(s.net, data.currency, true));
  netCard.querySelector('strong').className = pnlClass(s.net);
  results.append(netCard);
  const pipsCard = metric('Pips', s.pips == null ? '—' : (s.pips > 0 ? '+' : '') + Number(s.pips).toLocaleString('en-US', { maximumFractionDigits: 2 }));
  pipsCard.querySelector('strong').className = pnlClass(s.pips);
  pipsCard.title = 'Pips caught on this bot’s closed trades. Sell gains when price falls.';
  results.append(pipsCard);
  page.append(results);
  page.append(el('p', 'note', (s.trades || 0) + ' closed trade' + (s.trades === 1 ? '' : 's') + ' for this bot only.'));
  if (data.bot.id === 'crash600-deriv' || data.bot.id === 'crash600-deriv-improving') {
    const compareLink = el('a', 'ghost compare-link', 'Compare the two scalpers');
    compareLink.href = '#/compare';
    page.append(compareLink);
  }

  page.append(el('h2', 'section-title', 'Open trades (' + (data.openTrades || []).length + ')'));
  if (!data.openTrades?.length) page.append(el('p', 'empty', 'No open trades for this bot.'));
  else page.append(tradeCards(data.openTrades.map((t) => ({ ...t, botName: data.bot.name, currency: data.currency })), 'open'));

  page.append(el('h2', 'section-title', 'Last 10 trades'));
  if (!data.trades?.length) page.append(el('p', 'empty', 'No closed trades for this bot yet.'));
  else {
    const list = el('div', 'trade-list');
    for (const t of data.trades) {
      const card = el('article', 'trade');
      const top = el('div', 'trade-top');
      top.append(el('strong', '', t.symbol || data.bot.symbol), el('span', `side ${t.side}`, t.side === 'sell' ? 'SELL' : 'BUY'));
      card.append(top);
      card.append(row('Closed', t.closeLabel || '—'));
      card.append(row('Entry', price(t.openPrice)));
      card.append(row('Exit', price(t.closePrice)));
      const pipsLine = row('Pips', t.pips == null ? '—' : (t.pips > 0 ? '+' : '') + Number(t.pips).toLocaleString('en-US', { maximumFractionDigits: 3 }));
      pipsLine.querySelector('b').className = pnlClass(t.pips);
      card.append(pipsLine);
      const pnl = row('Profit', money(t.net, data.currency, true));
      pnl.querySelector('b').className = pnlClass(t.net);
      card.append(pnl);
      card.append(el('p', 'note', (t.exit && t.exit.label) || 'Closed'));
      if (t.exit?.detail) card.append(el('p', 'note', t.exit.detail));
      list.append(card);
    }
    page.append(list);
  }

  const actions = el('div', 'row');
  const dashBtn = el('button', 'primary', 'Dashboard');
  dashBtn.type = 'button';
  dashBtn.addEventListener('click', () => { selectBot(data.bot.id); location.hash = '#/'; });
  const chart = el('button', 'ghost', 'Chart');
  chart.type = 'button';
  chart.addEventListener('click', () => { selectBot(data.bot.id); location.hash = '#/charts'; });
  actions.append(dashBtn, chart);
  page.append(actions);
  root.append(page);
}

function renderBots(bots) {
  const root = views.bots;
  clear(root);
  root.append(el('h1', '', 'Bots'));
  root.append(el('p', 'note', 'Tap a bot to open its own stats. The coloured dot shows whether it is on, off, or offline. Each bot has its own on/off switch, live numbers, and trade history.'));
  const list = el('div', 'bot-list');
  for (const bot of bots) {
    const status = botStatus(bot);
    const card = el('article', `bot-card ${status.kind}${bot.id === state.botId ? ' viewing' : ''}`);
    card.tabIndex = 0;
    card.setAttribute('role', 'link');
    card.setAttribute('aria-label', bot.name + ', ' + status.title);
    const openStats = () => { location.hash = '#/bots/' + encodeURIComponent(bot.id); };
    card.addEventListener('click', (event) => {
      if (event.target.closest('button, a')) return;
      openStats();
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') openStats();
    });
    const copy = el('div', 'bot-copy');
    const title = el('h2', 'bot-name', bot.name);
    if (!botLogo(bot.id)) withBadge(title, bot.id, 'lg');
    copy.append(title);
    copy.append(el('p', 'note', `${bot.broker} · ${bot.symbol}`));
    copy.append(el('p', 'meta', `Magic ${bot.magic} · id ${bot.id}`));
    copy.append(el('p', 'bot-status-line', status.title));
    if (bot.id === state.botId) copy.append(el('p', 'note', 'Viewing this bot on the dashboard.'));
    const open = el('button', 'primary', 'Stats');
    open.type = 'button';
    open.addEventListener('click', openStats);
    const chart = el('button', 'ghost', 'Chart');
    chart.type = 'button';
    chart.addEventListener('click', () => {
      selectBot(bot.id);
      location.hash = '#/charts';
    });
    const dashBtn = el('button', 'ghost', 'Dashboard');
    dashBtn.type = 'button';
    dashBtn.addEventListener('click', () => {
      selectBot(bot.id);
      location.hash = '#/';
    });
    const actions = el('div', 'row');
    actions.append(open, chart, dashBtn);
    card.append(statusMark(bot.id, status.kind, 'bot-mark'), copy, actions);
    list.append(card);
  }
  root.append(list);

  const form = document.createElement('form');
  form.className = 'panel settings stack';
  form.innerHTML = '<h2>Add a bot</h2><p class="note">You get a bot id and a secret key to paste into that bot’s EA inputs.</p><label>Name<input name="name" required placeholder="My bot"></label><label>Broker<input name="broker" required placeholder="Deriv"></label><label>Symbol<input name="symbol" required placeholder="Crash 600 Index"></label><label>Magic number<input name="magic" required inputmode="numeric" placeholder="26120301"></label><p class="form-error" hidden></p><button class="primary" type="submit">Add bot</button>';
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = form.querySelector('.form-error');
    error.hidden = true;
    try {
      const created = await api('/api/bots', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name.value.trim(),
          broker: form.broker.value.trim(),
          symbol: form.symbol.value.trim(),
          magic: Number(form.magic.value),
        }),
      });
      const bot = created.bot;
      selectBot(bot.id);
      await loadBots();
      const made = el('section', 'panel');
      made.append(el('h2', '', `${bot.name} is ready`));
      made.append(el('p', 'note', 'Paste these into that bot’s EA inputs. The key is also on this bot’s Settings page.'));
      made.append(el('span', 'k', 'Bot id'));
      made.append(el('div', 'urlbox', bot.id));
      made.append(el('span', 'k', 'Bot secret key'));
      made.append(el('div', 'keybox', bot.botKey));
      const row = el('div', 'row');
      const copyId = el('button', 'ghost', 'Copy bot id');
      copyId.type = 'button';
      copyId.addEventListener('click', () => copyText(bot.id, copyId));
      const copyKey = el('button', 'ghost', 'Copy key');
      copyKey.type = 'button';
      copyKey.addEventListener('click', () => copyText(bot.botKey, copyKey));
      const view = el('button', 'primary', 'View this bot');
      view.type = 'button';
      view.addEventListener('click', () => { location.hash = '#/'; });
      row.append(copyId, copyKey, view);
      made.append(row);
      views.bots.prepend(made);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  });
  root.append(form);
}

function startPolling() {
  stopPolling();
  state.polling = setInterval(() => {
    if (document.hidden || !state.user) return;
    loadDashboard().catch(() => {});
    if (!views.dashboard.hidden) loadOverview().catch(() => {});
    const statsHash = (location.hash || '').match(/^#\/bots\/([A-Za-z0-9_-]+)$/);
    if (statsHash) loadBotStats(decodeURIComponent(statsHash[1])).catch(() => {});
    if (!views.insights.hidden) {
      const waiting = state.insights?.trades?.some((t) => t.followup?.status === 'pending');
      state.insightsTick = (state.insightsTick || 0) + 1;
      if (waiting || state.insightsTick % 3 === 0) loadInsights().catch(() => {});
    }
    if (!views.history.hidden) loadHistory().catch(() => {});
    if (!views.compare.hidden) loadCompare().catch(() => {});
  }, 5000);
}

function stopPolling() {
  if (state.polling) clearInterval(state.polling);
  state.polling = null;
}


// ---------- Full screen charts ----------
// On a phone the inline chart must not swallow a vertical swipe. Full screen
// turns pan, zoom, and pinch back on. Desktop mouse behaviour stays as it was.
const fsState = { open: null, finish: null };
const coarseQuery = window.matchMedia('(hover: none) and (pointer: coarse)');

function isCoarsePhone() {
  return coarseQuery.matches;
}

function interactionOptions(full) {
  const passScroll = isCoarsePhone() && !full;
  if (passScroll) {
    return {
      handleScroll: { mouseWheel: false, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: false, mouseWheel: false, pinch: false },
      kineticScroll: { mouse: false, touch: false },
    };
  }
  return {
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
    handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
    kineticScroll: { mouse: false, touch: true },
  };
}

function setTouchAction(node, value) {
  if (!node) return;
  node.style.touchAction = value;
  node.querySelectorAll('canvas').forEach((canvas) => { canvas.style.touchAction = value; });
}

function fullScreenButton(label) {
  const button = el('button', 'cx-full', '');
  button.type = 'button';
  button.title = 'Full screen';
  button.setAttribute('aria-label', label);
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return button;
}

function closeFullscreen() {
  if (fsState.finish) fsState.finish(true);
}

function openChartStage({ title, nodes, onOpen, onClose }) {
  closeFullscreen();
  const stage = el('div', 'chart-stage');
  stage.setAttribute('role', 'dialog');
  stage.setAttribute('aria-modal', 'true');
  stage.setAttribute('aria-label', title);
  const bar = el('div', 'chart-stage-bar');
  bar.append(el('strong', '', title));
  const closeBtn = el('button', 'chart-stage-x', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close full screen');
  bar.append(closeBtn);
  const body = el('div', 'chart-stage-body');
  const homes = nodes.filter(Boolean).map((node) => ({ node, parent: node.parentNode, next: node.nextSibling }));
  for (const home of homes) body.append(home.node);
  stage.append(bar, body);
  document.body.append(stage);
  document.body.classList.add('chart-open');
  history.pushState({ rvtFs: 1 }, '');
  const api = { pushed: true };
  const finish = (fromPop) => {
    if (fsState.open !== api) return;
    fsState.open = null;
    fsState.finish = null;
    for (const home of homes) {
      if (home.next && home.next.parentNode === home.parent) home.parent.insertBefore(home.node, home.next);
      else if (home.parent) home.parent.append(home.node);
    }
    stage.remove();
    document.body.classList.remove('chart-open');
    if (onClose) onClose();
    if (!fromPop && api.pushed) {
      api.pushed = false;
      history.back();
    }
  };
  fsState.open = api;
  fsState.finish = finish;
  closeBtn.addEventListener('click', () => finish(false));
  if (onOpen) onOpen();
  closeBtn.focus();
}

window.addEventListener('popstate', () => {
  if (fsState.open) fsState.finish(true);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && fsState.open) {
    event.preventDefault();
    fsState.finish(false);
  }
});

// ---------- Live chart page ----------
const CHART_REFRESH_MS = 4000;
const chartState = { tf: localStorage.getItem('rvt-tf') || 'M5', showEma: true, showStoch: true, timer: null, ctx: null, busy: false };
const EMA_COLORS = { 10: '#ffb020', 14: '#5eb5ff', 50: '#c084fc' };
const TZ_SHIFT = -new Date().getTimezoneOffset() * 60;

function destroyChart() {
  closeFullscreen();
  if (chartState.timer) clearInterval(chartState.timer);
  chartState.timer = null;
  const ctx = chartState.ctx;
  chartState.ctx = null;
  if (!ctx) return;
  if (ctx.unbindCoarse) ctx.unbindCoarse();
  try { ctx.main.remove(); } catch { /* already gone */ }
  try { ctx.stoch.remove(); } catch { /* already gone */ }
}

function chartPrice(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

async function renderCharts() {
  destroyChart();
  const root = views.charts;
  clear(root);
  root.append(el('h1', '', 'Live charts'));
  if (!window.LightweightCharts) {
    root.append(el('p', 'form-error', 'The chart library did not load. Refresh the page.'));
    return;
  }
  const botsData = await api('/api/bots');
  const bots = botsData.bots || [];
  if (!bots.some((b) => b.id === state.botId) && bots.length) selectBot(bots[0].id);

  const panel = el('section', 'panel cx-panel');
  const botRow = el('div', 'cx-pills');
  for (const bot of bots) {
    const b = withBadge(el('button', 'cx-pill' + (bot.id === state.botId ? ' active' : ''), bot.name), bot.id, 'sm');
    b.type = 'button';
    b.addEventListener('click', () => { selectBot(bot.id); renderCharts().catch(() => {}); });
    botRow.append(b);
  }
  const tfRow = el('div', 'cx-pills cx-small');
  for (const tf of ['M1', 'M5', 'M15', 'H1']) {
    const b = el('button', 'cx-pill' + (tf === chartState.tf ? ' active' : ''), tf);
    b.type = 'button';
    b.dataset.tf = tf;
    b.addEventListener('click', () => {
      chartState.tf = tf;
      localStorage.setItem('rvt-tf', tf);
      tfRow.querySelectorAll('.cx-pill').forEach((n) => n.classList.toggle('active', n.dataset.tf === tf));
      refreshChart();
    });
    tfRow.append(b);
  }
  const refreshBtn = el('button', 'cx-refresh', '');
  refreshBtn.type = 'button';
  refreshBtn.setAttribute('aria-label', 'Refresh chart and account');
  refreshBtn.title = 'Refresh now';
  refreshBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Refresh</span>';
  tfRow.append(refreshBtn);
  refreshBtn.addEventListener('click', () => refreshChart({ force: true }));
  const emaBtn = el('button', 'cx-pill cx-small' + (chartState.showEma ? ' active' : ''), 'EMA 10/14/50');
  emaBtn.type = 'button';
  const stoBtn = el('button', 'cx-pill cx-small' + (chartState.showStoch ? ' active' : ''), 'Stochastic');
  stoBtn.type = 'button';
  const tools = el('div', 'cx-tools');
  tools.append(tfRow, emaBtn, stoBtn);
  const legend = el('div', 'cx-legend');
  legend.setAttribute('aria-label', 'EMA legend');
  const legendVals = {};
  for (const period of [10, 14, 50]) {
    const item = el('span', 'cx-legend-item');
    const sw = el('i', 'cx-swatch');
    sw.style.background = EMA_COLORS[period];
    const val = el('b', '', '');
    item.append(sw, document.createTextNode('EMA ' + period + ' '), val);
    legend.append(item);
    legendVals[period] = val;
  }

  const head = el('div', 'cx-head');
  const title = el('div', 'cx-title');
  const symbolEl = el('strong', '', 'Loading…');
  const priceEl = el('span', 'cx-price', '');
  title.append(symbolEl, priceEl);
  const ohlcEl = el('div', 'cx-ohlc', '');
  head.append(title, ohlcEl);

  const mainBox = el('div', 'cx-box cx-main');
  const mainFrame = el('div', 'cx-frame');
  const fullBtn = fullScreenButton('Full screen price chart');
  mainFrame.append(fullBtn, mainBox);
  const stochBox = el('div', 'cx-box cx-stoch');
  const stochLabel = el('div', 'cx-label', 'Stochastic %K (1,1,1) · lines at 10 and 90');
  const gesture = el('p', 'note cx-gesture', 'Swipe to scroll this page. Open the chart full screen to pan and zoom.');
  const note = el('p', 'note cx-note', '');
  note.hidden = true;
  const foot = el('p', 'note cx-foot', '');
  panel.append(botRow, tools, legend, head, mainFrame, gesture, stochLabel, stochBox, note, foot);
  root.append(panel);
  const acct = buildAccountPanel(root);

  const LW = window.LightweightCharts;
  const base = {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#d3cebd', fontFamily: 'JetBrains Mono, ui-monospace, monospace', fontSize: 11 },
    grid: { vertLines: { color: '#141414' }, horzLines: { color: '#141414' } },
    rightPriceScale: { borderColor: '#242424', minimumWidth: 74 },
    timeScale: { borderColor: '#242424', timeVisible: true, secondsVisible: false, rightOffset: 6 },
    crosshair: { mode: 0, vertLine: { color: '#3a3a3a', labelBackgroundColor: '#1c1c1c' }, horzLine: { color: '#3a3a3a', labelBackgroundColor: '#1c1c1c' } },
  };
  const main = LW.createChart(mainBox, base);
  const stoch = LW.createChart(stochBox, base);
  const candle = main.addCandlestickSeries({
    upColor: '#3dff8a', downColor: '#ff4d6a', borderUpColor: '#3dff8a', borderDownColor: '#ff4d6a', wickUpColor: '#3dff8a', wickDownColor: '#ff4d6a',
    priceLineColor: '#a1a1aa',
  });
  const emaSeries = {};
  for (const period of [10, 14, 50]) {
    emaSeries[period] = main.addLineSeries({ color: EMA_COLORS[period], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  }
  const kSeries = stoch.addLineSeries({
    color: '#ffb020', lineWidth: 1, priceLineVisible: false, lastValueVisible: true,
    autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
  });
  kSeries.createPriceLine({ price: 90, color: '#ff4d6a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '' });
  kSeries.createPriceLine({ price: 10, color: '#3dff8a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '' });

  let syncing = false;
  const link = (from, to) => from.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (syncing || !range) return;
    syncing = true;
    try { to.timeScale().setVisibleLogicalRange(range); } finally { syncing = false; }
  });
  link(main, stoch);
  link(stoch, main);

  const ctx = { main, stoch, candle, emaSeries, kSeries, key: '', lastTime: 0, lines: [], tradeLines: [], tradeSig: '', lastBar: null, els: { legend, legendVals, symbolEl, priceEl, ohlcEl, note, foot, mainBox, stochBox, stochLabel, refreshBtn }, acct };
  chartState.ctx = ctx;
  const applyInteraction = (full) => {
    const opts = interactionOptions(full);
    main.applyOptions(opts);
    stoch.applyOptions(opts);
    const scroll = isCoarsePhone() && !full;
    mainBox.classList.toggle('cx-touch-scroll', scroll);
    stochBox.classList.toggle('cx-touch-scroll', scroll);
    const action = scroll ? 'pan-y' : (full ? 'none' : 'auto');
    setTouchAction(mainBox, action);
    setTouchAction(stochBox, action);
  };
  applyInteraction(false);
  const onCoarse = () => {
    if (chartState.ctx === ctx && !fsState.open) applyInteraction(false);
  };
  coarseQuery.addEventListener('change', onCoarse);
  const fitStage = () => {
    if (mainBox.clientWidth > 0 && mainBox.clientHeight > 0) main.resize(mainBox.clientWidth, mainBox.clientHeight);
    if (stochBox.clientWidth > 0 && stochBox.clientHeight > 0) stoch.resize(stochBox.clientWidth, stochBox.clientHeight);
  };
  fullBtn.addEventListener('click', () => {
    openChartStage({
      title: 'Price chart',
      nodes: [mainBox, stochLabel, stochBox],
      onOpen: () => {
        applyInteraction(true);
        requestAnimationFrame(() => requestAnimationFrame(fitStage));
      },
      onClose: () => {
        if (chartState.ctx !== ctx) return;
        applyInteraction(false);
        requestAnimationFrame(fitStage);
      },
    });
  });
  const onResize = () => {
    if (chartState.ctx === ctx && fsState.open) fitStage();
  };
  window.addEventListener('resize', onResize);
  ctx.unbindCoarse = () => {
    coarseQuery.removeEventListener('change', onCoarse);
    window.removeEventListener('resize', onResize);
  };
  const ohlcText = (bar) => 'O ' + chartPrice(bar.open) + '  H ' + chartPrice(bar.high) + '  L ' + chartPrice(bar.low) + '  C ' + chartPrice(bar.close);
  main.subscribeCrosshairMove((param) => {
    const bar = param.seriesData && param.seriesData.get(candle);
    if (bar) ohlcEl.textContent = ohlcText(bar);
    else if (ctx.lastBar) ohlcEl.textContent = ohlcText(ctx.lastBar);
  });

  const applyToggles = () => {
    for (const s of Object.values(emaSeries)) s.applyOptions({ visible: chartState.showEma });
    legend.hidden = !chartState.showEma;
    stochBox.hidden = !chartState.showStoch;
    stochLabel.hidden = !chartState.showStoch;
  };
  emaBtn.addEventListener('click', () => { chartState.showEma = !chartState.showEma; emaBtn.classList.toggle('active', chartState.showEma); applyToggles(); });
  stoBtn.addEventListener('click', () => { chartState.showStoch = !chartState.showStoch; stoBtn.classList.toggle('active', chartState.showStoch); applyToggles(); });
  applyToggles();

  await refreshChart();
  chartState.timer = setInterval(() => {
    if (document.hidden || views.charts.hidden) return;
    refreshChart();
  }, CHART_REFRESH_MS);
}

async function refreshChart(options = {}) {
  const ctx = chartState.ctx;
  if (!ctx) return;
  const force = Boolean(options.force);
  if (chartState.busy) {
    if (force) chartState.again = true;
    return;
  }
  chartState.busy = true;
  const botId = state.botId;
  const tf = chartState.tf;
  const btn = ctx.els.refreshBtn;
  const started = Date.now();
  if (force && btn) { btn.disabled = true; btn.classList.add('spinning'); }
  try {
    const data = await api('/api/chart?bot=' + encodeURIComponent(botId) + '&tf=' + encodeURIComponent(tf) + (force ? '&fresh=1' : ''));
    if (chartState.ctx !== ctx || botId !== state.botId || tf !== chartState.tf) return;
    applyChart(ctx, data);
  } catch (error) {
    if (chartState.ctx !== ctx) return;
    ctx.els.note.hidden = false;
    ctx.els.note.textContent = error.message || 'The chart could not load.';
  } finally {
    if (force && btn) {
      const wait = Math.max(0, 500 - (Date.now() - started));
      setTimeout(() => { btn.disabled = false; btn.classList.remove('spinning'); }, wait);
    }
    chartState.busy = false;
    const again = chartState.ctx === ctx && (chartState.again || botId !== state.botId || tf !== chartState.tf);
    chartState.again = false;
    if (again) refreshChart({ force: Boolean(options.force) });
  }
}


// ---------- Account panel, open trades and manual trade buttons ----------
function buildAccountPanel(root) {
  const box = el('section', 'panel cx-acct');
  const head = el('div', 'cx-acct-head');
  const title = el('h2', '', 'Account');
  const live = el('span', 'cx-live offline', 'No data yet');
  head.append(title, live);
  const grid = el('div', 'cx-metrics');
  const cells = {};
  for (const [key, label] of [['balance', 'Balance'], ['equity', 'Equity'], ['floating', 'Open P&L'], ['today', "Today's P&L"], ['entries', 'Entries today'], ['caps', 'Daily caps']]) {
    const cell = el('div', 'cx-metric');
    cell.append(el('span', 'k', label));
    const value = el('b', '', '—');
    cell.append(value);
    grid.append(cell);
    cells[key] = value;
  }
  const notice = el('p', 'note cx-acct-note', '');
  notice.hidden = true;

  const trade = el('div', 'cx-trade');
  const tradeHead = el('div', 'cx-trade-head');
  tradeHead.append(el('strong', '', 'Manual trade'), el('span', 'k', 'Deriv demo only · minimum stake · stop-loss set like the bot'));
  const btns = el('div', 'cx-trade-btns');
  const sellBtn = el('button', 'cx-sell', 'Sell');
  sellBtn.type = 'button';
  const buyBtn = el('button', 'cx-buy', 'Buy');
  buyBtn.type = 'button';
  const allBtn = el('button', 'ghost cx-closeall', 'Close all');
  allBtn.type = 'button';
  btns.append(sellBtn, buyBtn, allBtn);
  const tradeNote = el('p', 'note cx-trade-note', '');
  const tradeMsg = el('p', 'cx-trade-msg', '');
  tradeMsg.hidden = true;
  trade.append(tradeHead, btns, tradeNote, tradeMsg);

  const listHead = el('h3', 'cx-list-head', 'Open trades');
  const list = el('div', 'cx-positions');
  const readOnly = el('p', 'note cx-readonly', '');
  readOnly.hidden = true;
  box.append(head, grid, notice, trade, listHead, list, readOnly);
  root.append(box);

  const parts = { box, title, live, cells, notice, trade, sellBtn, buyBtn, allBtn, tradeNote, tradeMsg, list, listHead, readOnly, rows: new Map(), data: null, busy: false };

  async function send(path, body, label) {
    if (parts.busy) return;
    parts.busy = true;
    setTradeButtons(parts);
    parts.tradeMsg.hidden = false;
    parts.tradeMsg.className = 'cx-trade-msg';
    parts.tradeMsg.textContent = label;
    try {
      const result = await api(path, { method: 'POST', body: JSON.stringify({ ...body, botId: 'crash600-deriv', confirm: true }) });
      parts.tradeMsg.className = 'cx-trade-msg ok';
      const stamp = new Date().toLocaleTimeString('en-GB', { timeZone: 'Africa/Johannesburg', hour12: false }) + ' SAST';
      parts.tradeMsg.textContent = '✓ ' + (result.message || (result.closing != null ? 'Closing ' + result.closing + ' trade' + (result.closing === 1 ? '' : 's') + '…' : 'Done.')) + ' (' + stamp + ')';
    } catch (error) {
      parts.tradeMsg.className = 'cx-trade-msg bad';
      parts.tradeMsg.textContent = error.message || 'That did not work.';
    } finally {
      parts.busy = false;
      setTradeButtons(parts);
      refreshChart({ force: true });
      setTimeout(() => refreshChart({ force: true }), 1800);
    }
  }
  parts.send = send;

  sellBtn.addEventListener('click', async () => {
    const ok = await confirmModal(
      'Open a SELL on Deriv demo?',
      'This opens a Crash 600 SELL (Down multiplier) on your Deriv DEMO account at the minimum stake, with a stop-loss placed the same way the bot places it. It is a manual trade: the bot will not close it for you. Close it here when you want out.',
      'Open SELL'
    );
    if (ok) send('/api/manual/open', { side: 'sell' }, 'Placing the sell…');
  });
  buyBtn.addEventListener('click', async () => {
    const ok = await confirmModal(
      'Open a BUY on Deriv demo?',
      'Your rule is never to buy Crash. This opens a Crash 600 BUY (Up multiplier) on your Deriv DEMO account at the minimum stake. Continue?',
      'Open BUY'
    );
    if (ok) send('/api/manual/open', { side: 'buy' }, 'Placing the buy…');
  });
  allBtn.addEventListener('click', async () => {
    const ok = await confirmModal('Close all trades?', 'This closes every open trade on the Deriv demo account for this bot, including the bot’s own trade.', 'Close all');
    if (ok) send('/api/manual/close-all', {}, 'Closing everything…');
  });
  return parts;
}

function setTradeButtons(parts) {
  const account = parts.data;
  const manual = account?.manual || { supported: false };
  const can = Boolean(manual.available) && !parts.busy;
  parts.sellBtn.disabled = !can;
  parts.buyBtn.disabled = !can || !manual.allowBuy;
  parts.allBtn.disabled = !can || !(account?.positions?.length);
  parts.box.classList.toggle('busy', parts.busy);
}

function ageText(seconds) {
  if (seconds == null) return 'never';
  if (seconds < 90) return seconds + 's ago';
  if (seconds < 5400) return Math.round(seconds / 60) + ' min ago';
  return Math.round(seconds / 3600) + ' h ago';
}

function openFor(ms) {
  if (!ms) return '—';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 90) return sec + 's';
  if (sec < 5400) return Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
  return Math.floor(sec / 3600) + 'h ' + Math.floor((sec % 3600) / 60) + 'm';
}

function applyAccount(ctx, data) {
  const parts = ctx.acct;
  const account = data.account;
  if (!parts || !account) return;
  parts.data = account;
  const cur = account.currency || 'USD';
  parts.title.textContent = 'Account · ' + (data.bot?.name || '');
  parts.live.className = 'cx-live ' + (account.online ? 'online' : 'offline');
  parts.live.textContent = account.hasHeartbeat
    ? (account.online ? 'Live · ' : 'Offline · last seen ') + ageText(account.ageSeconds)
    : 'No heartbeat yet';
  const c = parts.cells;
  c.balance.textContent = money(account.balance, cur);
  c.equity.textContent = money(account.equity, cur);
  c.floating.textContent = account.floating == null ? '—' : money(account.floating, cur, true);
  c.floating.className = account.floating == null ? '' : pnlClass(account.floating);
  c.today.textContent = account.todayPnl == null ? '—' : money(account.todayPnl, cur, true);
  c.today.className = account.todayPnl == null ? '' : pnlClass(account.todayPnl);
  c.entries.textContent = account.entriesToday == null ? '—' : account.entriesToday + (account.maxTrades ? ' / ' + account.maxTrades : '');
  const capUp = account.profitCap != null ? '+' + money(account.profitCap, cur) : '—';
  const capDown = account.lossCap != null ? '−' + money(account.lossCap, cur) : '—';
  c.caps.textContent = capUp + '\n' + capDown;
  const noteText = account.error || (account.dayStopped ? 'A daily cap was reached. The bot will not open new trades until South African midnight.' : '') || account.notice || '';
  parts.notice.hidden = !noteText;
  parts.notice.textContent = noteText;
  if (!account.online && account.hasHeartbeat) {
    parts.notice.hidden = false;
    parts.notice.textContent = 'This bot is offline, so the numbers below are the last it sent.';
  }

  const manual = account.manual || { supported: false };
  parts.trade.hidden = !manual.supported;
  parts.readOnly.hidden = manual.supported;
  parts.readOnly.textContent = manual.supported ? '' : manual.reason || 'Read-only.';
  if (manual.supported) {
    let line = '';
    if (!manual.available) line = manual.reason || 'Manual trading is not available right now.';
    else if (!manual.allowBuy) line = 'Buy is switched off on the server because your rule is never to buy Crash.';
    parts.tradeNote.textContent = line;
    parts.tradeNote.hidden = !line;
  }
  setTradeButtons(parts);

  // Open trades, updated in place so a click is never lost to a redraw.
  const seen = new Set();
  const canClose = manual.supported && manual.available;
  parts.listHead.textContent = 'Open trades (' + account.positions.length + ')';
  if (!account.positions.length && !parts.list.querySelector('.cx-empty-row')) {
    parts.list.replaceChildren(el('p', 'note cx-empty-row', account.online ? 'No open trades.' : 'No open trades reported.'));
    parts.rows.clear();
  }
  if (account.positions.length) parts.list.querySelector('.cx-empty-row')?.remove();
  for (const p of account.positions) {
    const key = p.ticket || (p.side + ':' + p.entry);
    seen.add(key);
    let row = parts.rows.get(key);
    if (!row) {
      row = buildPositionRow(parts, p);
      parts.rows.set(key, row);
      parts.list.append(row.node);
    }
    row.update(p, cur, canClose);
  }
  for (const [key, row] of Array.from(parts.rows.entries())) {
    if (!seen.has(key)) {
      row.node.remove();
      parts.rows.delete(key);
    }
  }
}

function buildPositionRow(parts, p) {
  const node = el('article', 'cx-pos');
  const top = el('div', 'cx-pos-top');
  const left = el('div', 'cx-pos-id');
  const side = el('span', 'side ' + p.side, p.side === 'buy' ? 'BUY' : 'SELL');
  const ticket = el('strong', '', '#' + (p.ticket || '—'));
  const badge = el('span', 'cx-badge', 'MANUAL');
  badge.hidden = !p.manual;
  left.append(side, ticket, badge);
  const pnl = el('b', 'cx-pos-pnl', '—');
  top.append(left, pnl);
  const grid = el('div', 'cx-pos-grid');
  const fields = {};
  for (const [key, label] of [['entry', 'Entry'], ['now', 'Now'], ['pips', 'Pips caught'], ['stop', 'Stop-loss'], ['size', 'Size'], ['open', 'Open for']]) {
    const cell = el('div', 'cx-pos-cell');
    cell.append(el('span', 'k', label));
    const value = el('b', '', '—');
    cell.append(value);
    grid.append(cell);
    fields[key] = value;
    if (key === 'pips') cell.title = PIPS_TIP;
  }
  const close = el('button', 'ghost cx-close', 'Close');
  close.type = 'button';
  close.addEventListener('click', async () => {
    const ok = await confirmModal('Close trade #' + (p.ticket || '') + '?', 'This closes the trade now on your Deriv demo account at the current price.', 'Close trade');
    if (ok) parts.send('/api/manual/close', { contractId: Number(p.ticket) }, 'Closing the trade…');
  });
  node.append(top, grid, close);
  return {
    node,
    update(next, cur, canCloseNow) {
      p = next;
      pnl.textContent = money(next.profit, cur, true);
      pnl.className = 'cx-pos-pnl ' + pnlClass(next.profit);
      fields.entry.textContent = chartPrice(next.entry);
      fields.now.textContent = chartPrice(next.current);
      fields.pips.textContent = pipsText(next.pips);
      fields.pips.className = next.pips == null ? '' : pnlClass(next.pips);
      fields.stop.textContent = next.sl == null ? 'none' : chartPrice(next.sl);
      fields.size.textContent = next.size == null ? '—' : (next.sizeKind === 'stake' ? money(next.size, cur) + ' stake' : next.size + ' lots');
      fields.open.textContent = openFor(next.openedAt ? next.openedAt * 1000 : 0);
      badge.hidden = !next.manual;
      close.hidden = !canCloseNow;
      close.disabled = parts.busy;
    },
  };
}

function shiftTime(t) { return t + TZ_SHIFT; }

function applyChart(ctx, data) {
  applyAccount(ctx, data);
  const { symbolEl, priceEl, note, foot, mainBox, stochBox, stochLabel } = ctx.els;
  if (!data.supported) {
    symbolEl.textContent = data.bot?.name || 'Chart';
    priceEl.textContent = '';
    ctx.candle.setData([]);
    ctx.key = '';
    ctx.els.ohlcEl.textContent = '';
    note.hidden = false;
    note.textContent = data.reason || 'No chart for this bot.';
    foot.textContent = '';
    mainBox.classList.add('cx-empty');
    stochBox.hidden = true;
    stochLabel.hidden = true;
    return;
  }
  mainBox.classList.remove('cx-empty');
  stochBox.hidden = !chartState.showStoch;
  stochLabel.hidden = !chartState.showStoch;
  note.hidden = !data.stale;
  if (data.stale) note.textContent = 'Price feed is slow. Showing the last candles.';
  const candles = data.candles.map((c) => ({ time: shiftTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close }));
  if (!candles.length) { note.hidden = false; note.textContent = 'No candles yet.'; return; }
  const key = data.bot.id + ':' + data.tf;
  const full = ctx.key !== key;
  const cut = ctx.lastTime;
  const pick = (arr) => (full ? arr : arr.filter((p) => p.time >= cut));
  const setOrUpdate = (series, arr) => {
    if (full) series.setData(arr);
    else for (const p of arr) series.update(p);
  };
  setOrUpdate(ctx.candle, pick(candles));
  for (const period of [10, 14, 50]) {
    const pts = (data.indicators.ema[period] || []).map((p) => ({ time: shiftTime(p.time), value: p.value }));
    // EMAs are recomputed from the candles on screen each time, so redraw the
    // whole (small) line: live candles and Refresh always show the current values.
    ctx.emaSeries[period].setData(pts);
    const lastPt = pts[pts.length - 1];
    ctx.els.legendVals[period].textContent = lastPt ? chartPrice(lastPt.value) : '—';
  }
  const kpts = (data.indicators.stoch || []).map((p) => ({ time: shiftTime(p.time), value: p.value }));
  setOrUpdate(ctx.kSeries, pick(kpts));
  ctx.key = key;
  ctx.lastTime = candles[candles.length - 1].time;
  if (full) {
    const n = candles.length;
    const bars = window.innerWidth < 700 ? 55 : 110;
    ctx.main.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - bars), to: n + 6 });
  }

  const last = candles[candles.length - 1];
  const prev = candles.length > 1 ? candles[candles.length - 2] : last;
  ctx.lastBar = last;
  symbolEl.textContent = data.bot.name + ' · ' + data.symbol + ' · ' + data.tf;
  priceEl.textContent = chartPrice(last.close);
  priceEl.className = 'cx-price ' + (last.close >= prev.close ? 'pos' : 'neg');
  ctx.els.ohlcEl.textContent = 'O ' + chartPrice(last.open) + '  H ' + chartPrice(last.high) + '  L ' + chartPrice(last.low) + '  C ' + chartPrice(last.close);

  // Markers: entries as arrows, exits as circles with the result.
  const markers = [];
  const firstTime = candles[0].time;
  const addMarker = (m) => { if (m.time >= firstTime) markers.push(m); };
  for (const t of data.trades) {
    const color = t.net >= 0 ? '#3dff8a' : '#ff4d6a';
    if (t.openTime != null) {
      addMarker({
        time: shiftTime(t.openTime),
        position: t.side === 'sell' ? 'aboveBar' : 'belowBar',
        shape: t.side === 'sell' ? 'arrowDown' : 'arrowUp',
        color: t.side === 'sell' ? '#ff4d6a' : '#3dff8a',
        text: (t.manual ? 'M ' : '') + (t.side === 'sell' ? 'SELL' : 'BUY'),
      });
    }
    addMarker({
      time: shiftTime(t.closeTime),
      position: t.side === 'sell' ? 'belowBar' : 'aboveBar',
      shape: 'circle',
      color,
      text: money(t.net, state.currency, true),
    });
  }
  for (const p of data.positions) {
    if (p.openTime == null) continue;
    addMarker({
      time: shiftTime(p.openTime),
      position: p.side === 'sell' ? 'aboveBar' : 'belowBar',
      shape: p.side === 'sell' ? 'arrowDown' : 'arrowUp',
      color: '#ffb020',
      text: (p.manual ? 'M ' : '') + (p.side === 'sell' ? 'SELL' : 'BUY') + ' open',
    });
  }
  markers.sort((a, b) => a.time - b.time);
  ctx.candle.setMarkers(markers);

  // Open positions: entry and stop-loss lines.
  for (const line of ctx.lines) ctx.candle.removePriceLine(line);
  ctx.lines = [];
  for (const p of data.positions) {
    const tag = (p.manual ? 'M ' : '') + (p.side === 'sell' ? 'SELL' : 'BUY');
    ctx.lines.push(ctx.candle.createPriceLine({ price: p.entry, color: '#ffb020', lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: tag + ' entry' }));
    if (p.sl != null) ctx.lines.push(ctx.candle.createPriceLine({ price: p.sl, color: '#ff4d6a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'Stop' }));
    if (p.tp != null) ctx.lines.push(ctx.candle.createPriceLine({ price: p.tp, color: '#3dff8a', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'Target' }));
  }

  // A thin line from entry price to exit price for each closed trade.
  const sig = data.trades.map((t) => t.id + ':' + t.net).join('|') + '#' + key;
  if (sig !== ctx.tradeSig) {
    for (const s of ctx.tradeLines) ctx.main.removeSeries(s);
    ctx.tradeLines = [];
    ctx.tradeSig = sig;
    for (const t of data.trades.slice(-40)) {
      if (t.openTime == null || t.openPrice == null || t.closePrice == null || t.openTime === t.closeTime) continue;
      const s = ctx.main.addLineSeries({ color: t.net >= 0 ? '#3dff8a' : '#ff4d6a', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData([{ time: shiftTime(t.openTime), value: t.openPrice }, { time: shiftTime(t.closeTime), value: t.closePrice }]);
      ctx.tradeLines.push(s);
    }
  }

  const bits = [];
  bits.push(data.trades.length + ' closed trade' + (data.trades.length === 1 ? '' : 's') + ' on screen');
  bits.push(data.positions.length ? data.positions.length + ' open' : 'no open trade');
  bits.push('prices from Deriv, refreshed every few seconds');
  bits.push('chart times are in your device time zone (' + (Intl.DateTimeFormat().resolvedOptions().timeZone || 'local') + '); trade lists use SAST');
  foot.textContent = bits.join(' · ');
}

function signed(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const body = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (n > 0) return '+' + body;
  if (n < 0) return '-' + body;
  return body;
}

function compareRow(label, value, cls) {
  const line = el('div', '');
  line.append(el('dt', '', label), el('dd', cls || '', value));
  return line;
}

function compareCard(side) {
  const card = el('article', 'compare-card');
  card.append(el('h2', '', side.name));
  if (!side.trades) {
    card.append(el('p', 'compare-empty', side.id === 'crash600-deriv-improving'
      ? 'No closed trades yet. Numbers appear here after this bot closes a trade.'
      : 'No closed trades yet.'));
  }
  const list = el('dl', 'compare-metrics');
  list.append(compareRow('Trades', side.trades ? String(side.trades) : '0'));
  list.append(compareRow('Wins / losses', side.trades ? side.wins + ' / ' + side.losses : '—'));
  list.append(compareRow('Win rate', percent(side.winRate)));
  list.append(compareRow('Total P&L', money(side.net, 'USD', true), pnlClass(side.net)));
  list.append(compareRow('Avg P&L', side.avgPnl == null ? '—' : money(side.avgPnl, 'USD', true), pnlClass(side.avgPnl)));
  list.append(compareRow('Avg pips', side.avgPips == null ? '—' : signed(side.avgPips), pnlClass(side.avgPips)));
  list.append(compareRow('Avg hold', side.avgHoldLabel || '—'));
  const best = side.best ? signed(side.best.net) + ' · ' + (side.best.exit || '') : '—';
  const worst = side.worst ? signed(side.worst.net) + ' · ' + (side.worst.exit || '') : '—';
  list.append(compareRow('Best trade', best, side.best ? pnlClass(side.best.net) : ''));
  list.append(compareRow('Worst trade', worst, side.worst ? pnlClass(side.worst.net) : ''));
  card.append(list);
  card.append(el('h3', 'section-title', 'Exits'));
  const exits = el('dl', 'compare-metrics');
  for (const bucket of side.breakdown || []) {
    const text = bucket.count + (bucket.count ? ' · ' + money(bucket.net, 'USD', true) : '');
    exits.append(compareRow(bucket.label, text, bucket.count ? pnlClass(bucket.net) : ''));
  }
  card.append(exits);
  return card;
}

function compareSvg(data) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'compare-svg');
  svg.setAttribute('viewBox', '0 0 640 260');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Cumulative profit and loss for both scalpers');
  const plot = document.createElementNS(NS, 'g');
  svg.append(plot);
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('x', '0'); bg.setAttribute('y', '0'); bg.setAttribute('width', '640'); bg.setAttribute('height', '260');
  bg.setAttribute('fill', '#000');
  plot.append(bg);
  const series = [
    { curve: data.scalper.curve || [], dash: '' },
    { curve: data.improving.curve || [], dash: '7 5' },
  ];
  const values = [0];
  const times = [];
  for (const row of series) {
    for (const point of row.curve) {
      const t = Date.parse(point.t);
      if (Number.isFinite(t)) times.push(t);
      if (Number.isFinite(Number(point.cum))) values.push(Number(point.cum));
    }
  }
  if (!times.length) {
    const msg = document.createElementNS(NS, 'text');
    msg.setAttribute('x', '320'); msg.setAttribute('y', '130'); msg.setAttribute('text-anchor', 'middle');
    msg.setAttribute('fill', '#d3cebd'); msg.setAttribute('font-size', '16');
    msg.textContent = 'No closed trades to plot yet.';
    plot.append(msg);
    return svg;
  }
  const minT = Math.min(...times);
  const maxT = Math.max(...times);
  const minY = Math.min(...values);
  const maxY = Math.max(...values);
  const yPad = (maxY - minY) || 1;
  const x0 = 48; const x1 = 624; const y0 = 16; const y1 = 228;
  const xOf = (t) => x0 + ((maxT === minT ? 0.5 : (t - minT) / (maxT - minT)) * (x1 - x0));
  const yOf = (v) => y0 + ((maxY - v) / (maxY - minY || yPad)) * (y1 - y0);
  const axis = document.createElementNS(NS, 'line');
  const zeroY = yOf(0);
  axis.setAttribute('x1', String(x0)); axis.setAttribute('x2', String(x1));
  axis.setAttribute('y1', String(zeroY)); axis.setAttribute('y2', String(zeroY));
  axis.setAttribute('stroke', '#d4af37'); axis.setAttribute('stroke-opacity', '0.55');
  plot.append(axis);
  const zero = document.createElementNS(NS, 'text');
  zero.setAttribute('x', '8'); zero.setAttribute('y', String(zeroY + 4));
  zero.setAttribute('fill', '#d4af37'); zero.setAttribute('font-size', '12');
  zero.textContent = '0';
  plot.append(zero);
  for (const row of series) {
    const pts = row.curve.map((point) => ({ t: Date.parse(point.t), cum: Number(point.cum) })).filter((point) => Number.isFinite(point.t) && Number.isFinite(point.cum));
    for (let i = 1; i < pts.length; i += 1) {
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', String(xOf(pts[i - 1].t)));
      line.setAttribute('y1', String(yOf(pts[i - 1].cum)));
      line.setAttribute('x2', String(xOf(pts[i].t)));
      line.setAttribute('y2', String(yOf(pts[i].cum)));
      const up = pts[i].cum >= pts[i - 1].cum;
      line.setAttribute('stroke', up ? '#3dff8a' : '#ff4d6a');
      line.setAttribute('stroke-width', '2.5');
      if (row.dash) line.setAttribute('stroke-dasharray', row.dash);
      line.setAttribute('stroke-linecap', 'round');
      plot.append(line);
    }
    if (pts.length === 1) {
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', String(xOf(pts[0].t)));
      dot.setAttribute('cy', String(yOf(pts[0].cum)));
      dot.setAttribute('r', '4');
      dot.setAttribute('fill', pts[0].cum >= 0 ? '#3dff8a' : '#ff4d6a');
      plot.append(dot);
    }
  }
  return svg;
}

function bindPlotGestures(svg) {
  const base = { x: 0, y: 0, w: 640, h: 260 };
  let view = { ...base };
  const pointers = new Map();
  let pan = null;
  let pinch = null;
  const apply = () => svg.setAttribute('viewBox', view.x + ' ' + view.y + ' ' + view.w + ' ' + view.h);
  const zoomAt = (clientX, clientY, factor) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = view.x + ((clientX - rect.left) / rect.width) * view.w;
    const py = view.y + ((clientY - rect.top) / rect.height) * view.h;
    const w = Math.min(base.w * 8, Math.max(base.w / 8, view.w * factor));
    const h = w * (base.h / base.w);
    view = { x: px - ((clientX - rect.left) / rect.width) * w, y: py - ((clientY - rect.top) / rect.height) * h, w, h };
    apply();
  };
  const down = (event) => {
    svg.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) pan = { x: event.clientX, y: event.clientY, view: { ...view } };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, w: view.w, view: { ...view } };
      pan = null;
    }
  };
  const move = (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const rect = svg.getBoundingClientRect();
      const w = Math.min(base.w * 8, Math.max(base.w / 8, pinch.w * (pinch.dist / dist)));
      const h = w * (base.h / base.w);
      const px = pinch.view.x + ((midX - rect.left) / rect.width) * pinch.view.w;
      const py = pinch.view.y + ((midY - rect.top) / rect.height) * pinch.view.h;
      view = { w, h, x: px - ((midX - rect.left) / rect.width) * w, y: py - ((midY - rect.top) / rect.height) * h };
      apply();
      event.preventDefault();
      return;
    }
    if (pan) {
      const rect = svg.getBoundingClientRect();
      view = {
        ...pan.view,
        x: pan.view.x - ((event.clientX - pan.x) / rect.width) * pan.view.w,
        y: pan.view.y - ((event.clientY - pan.y) / rect.height) * pan.view.h,
      };
      apply();
      event.preventDefault();
    }
  };
  const up = (event) => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) pan = null;
  };
  const wheel = (event) => {
    event.preventDefault();
    zoomAt(event.clientX, event.clientY, event.deltaY > 0 ? 1.12 : 0.88);
  };
  const dbl = () => { view = { ...base }; apply(); };
  svg.addEventListener('pointerdown', down);
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', up);
  svg.addEventListener('wheel', wheel, { passive: false });
  svg.addEventListener('dblclick', dbl);
  svg.style.touchAction = 'none';
  return () => {
    svg.removeEventListener('pointerdown', down);
    svg.removeEventListener('pointermove', move);
    svg.removeEventListener('pointerup', up);
    svg.removeEventListener('pointercancel', up);
    svg.removeEventListener('wheel', wheel);
    svg.removeEventListener('dblclick', dbl);
    svg.style.touchAction = 'pan-y';
    view = { ...base };
    apply();
  };
}

function renderCompare(data) {
  const root = views.compare;
  clear(root);
  root.append(el('h1', '', 'Compare'));
  root.append(el('p', 'note', 'v2deriv scalper against v2deriv scalper improving. Same Crash 600 sells. The improving bot waits for stochastic %K to turn up out of oversold before that exit. The stop, the spike rules, and the 45-minute limit stay the same.'));
  if (data.improvingEmpty) {
    const box = el('div', 'state-box');
    box.append(el('p', '', 'v2deriv scalper improving has no closed trades yet.'));
    box.append(el('p', 'note', 'The comparison fills in as it closes trades. The original scalper is unchanged.'));
    root.append(box);
  }
  const grid = el('div', 'compare-grid');
  grid.append(compareCard(data.scalper), compareCard(data.improving));
  root.append(grid);
  root.append(el('h2', 'section-title', 'Cumulative P&L'));
  const frame = el('div', 'cx-frame');
  const button = fullScreenButton('Full screen profit chart');
  const svg = compareSvg(data);
  frame.append(button, svg);
  button.addEventListener('click', () => {
    const detach = bindPlotGestures(svg);
    openChartStage({
      title: 'Cumulative P&L',
      nodes: [svg],
      onClose: detach,
    });
  });
  root.append(frame);
  const legend = el('div', 'compare-legend');
  const solid = el('span', '', 'v2deriv scalper');
  solid.prepend(el('i', 'compare-swatch'));
  const dashed = el('span', '', 'v2deriv scalper improving');
  dashed.prepend(el('i', 'compare-swatch dash'));
  legend.append(solid, dashed, el('span', '', 'Green is a gain. Red is a loss.'));
  root.append(legend);
  if (data.improvingEmpty) root.append(el('p', 'note', 'The dashed line appears after the improving bot closes a trade.'));
}

async function loadCompare() {
  const next = await api('/api/compare');
  const key = JSON.stringify(next);
  if (key === state.compareKey && views.compare.querySelector('.compare-grid') && !fsState.open) return;
  if (fsState.open && views.compare.querySelector('.compare-grid')) return;
  state.compareKey = key;
  renderCompare(next);
}

function route() {
  if (!state.user) return;
  closeFullscreen();
  const hash = location.hash || '#/';
  if (!hash.startsWith('#/charts')) destroyChart();
  if (hash.startsWith('#/charts')) {
    showView('charts');
    renderCharts().catch((error) => views.charts.append(el('p', 'form-error', error.message)));
    return;
  }
  const statsId = hash.match(/^#\/bots\/([A-Za-z0-9_-]+)$/);
  if (statsId) {
    showView('bots');
    loadBotStats(decodeURIComponent(statsId[1])).catch((error) => views.bots.append(el('p', 'form-error', error.message)));
    return;
  }
  if (hash.startsWith('#/bots')) {
    showView('bots');
    loadBots().catch((error) => views.bots.append(el('p', 'form-error', error.message)));
    return;
  }
  if (hash.startsWith('#/history')) {
    showView('history');
    loadHistory().catch((error) => views.history.append(el('p', 'form-error', error.message)));
    return;
  }
  if (hash.startsWith('#/insights')) {
    showView('insights');
    if (state.insights) renderInsights();
    loadInsights({ force: true }).catch(() => {});
    if (!state.overview) loadOverview().catch(() => {});
    return;
  }
  if (hash.startsWith('#/compare')) {
    showView('compare');
    loadCompare().catch((error) => views.compare.append(el('p', 'form-error', error.message)));
    return;
  }
  if (hash.startsWith('#/settings')) {
    showView('settings');
    loadSettings().catch((error) => views.settings.append(el('p', 'form-error', error.message)));
    return;
  }
  showView('dashboard');
  loadOverview().catch(() => {});
  if (state.dash) renderDashboard();
  else loadDashboard().catch((error) => views.dashboard.append(el('p', 'form-error', error.message)));
}

function confirmModal(title, text, okLabel = 'Turn off', alertOnly = false) {
  const modal = document.getElementById('modal');
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-text').textContent = text;
  const ok = document.getElementById('modal-ok');
  const cancel = document.getElementById('modal-cancel');
  ok.textContent = okLabel;
  cancel.hidden = alertOnly;
  modal.hidden = false;
  return new Promise((resolve) => {
    const finish = (value) => {
      modal.hidden = true;
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      resolve(value);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
  });
}

function openChat() {
  const panel = document.getElementById('chat');
  panel.hidden = false;
  loadChat().catch(() => {});
}

function closeChat() {
  document.getElementById('chat').hidden = true;
}

async function loadChat() {
  const data = await api('/api/chat');
  const title = document.getElementById('chat-title');
  const botName = state.dash?.bot?.name || document.getElementById('current-bot')?.textContent;
  if (title) title.textContent = botName ? `Ask about ${botName}` : 'Ask about your trades';
  state.chatEnabled = data.enabled;
  const notice = document.getElementById('chat-notice');
  const input = document.getElementById('chat-input');
  const button = document.querySelector('#chat-form button');
  notice.hidden = data.enabled;
  notice.textContent = data.notice || 'Add your AI key to enable chat.';
  input.disabled = !data.enabled;
  button.disabled = !data.enabled;
  paintMessages(data.messages || []);
}

function paintMessages(messages) {
  const log = document.getElementById('chat-log');
  clear(log);
  if (!messages.length) {
    log.append(el('p', 'empty', 'Ask about your own trades. For example: how much did I make this week, what was my worst day, or why did yesterday lose?'));
    return;
  }
  for (const message of messages) {
    log.append(el('div', `bubble ${message.role === 'user' ? 'user' : 'assistant'}`, message.content));
  }
  log.scrollTop = log.scrollHeight;
}

document.getElementById('auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = document.getElementById('auth-error');
  error.hidden = true;
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const confirm = document.getElementById('auth-confirm').value;
  try {
    if (state.needsSetup) {
      await api('/api/setup', { method: 'POST', body: JSON.stringify({ email, password, confirm }) });
    } else {
      await api('/api/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    }
    state.user = { email };
    showShell();
    await loadDashboard();
    startPolling();
    route();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
});

document.getElementById('chat-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.getElementById('chat-input');
  const message = input.value.trim();
  if (!message) return;
  const button = event.target.querySelector('button');
  button.disabled = true;
  try {
    const data = await api('/api/chat', { method: 'POST', body: JSON.stringify({ message, botId: state.botId }) });
    input.value = '';
    if (!data.enabled) {
      document.getElementById('chat-notice').hidden = false;
      document.getElementById('chat-notice').textContent = data.reply;
      return;
    }
    paintMessages(data.messages || []);
  } catch (error) {
    const log = document.getElementById('chat-log');
    log.append(el('div', 'bubble assistant', error.message));
  } finally {
    button.disabled = !state.chatEnabled;
  }
});

document.getElementById('chat-close').addEventListener('click', closeChat);
document.getElementById('chip').addEventListener('click', () => { location.hash = '#/'; });
document.querySelectorAll('[data-open-chat]').forEach((node) => node.addEventListener('click', openChat));
window.addEventListener('hashchange', route);

function hideLoader() {
  if (hideLoader.done) return;
  hideLoader.done = true;
  loader.classList.add('done');
  setTimeout(() => { loader.style.display = 'none'; }, 380);
}

async function boot() {
  const started = performance.now();
  const params = new URLSearchParams(location.search);
  const holdLoader = params.has('holdloader');
  // Never stuck on the splash: whatever happens, it leaves after 6 seconds.
  if (!holdLoader) setTimeout(hideLoader, 6000);
  try {
    const session = await api('/api/session');
    state.chatEnabled = session.chatEnabled;
    if (session.user) {
      state.user = session.user;
      state.needsSetup = false;
      showShell();
      try {
        await loadDashboard();
      } catch { /* the dashboard shows its own error and retries */ }
      startPolling();
      route();
    } else {
      showAuth(session.needsSetup);
    }
  } catch (error) {
    showAuth(false);
    const box = document.getElementById('auth-error');
    box.textContent = 'Could not reach the server. Check your connection and refresh the page.';
    box.hidden = false;
  }
  app.hidden = false;
  if (holdLoader) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const minShow = reduce ? 300 : 1100;
  const wait = Math.max(0, minShow - (performance.now() - started));
  setTimeout(hideLoader, wait);
}

boot().catch(() => {
  const status = document.querySelector('.loader-status');
  if (status) status.textContent = 'The page could not start. Refresh and try again.';
  app.hidden = false;
  setTimeout(hideLoader, 1500);
});
