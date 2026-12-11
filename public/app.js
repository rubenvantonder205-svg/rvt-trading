const app = document.getElementById('app');
const loader = document.getElementById('loader');
const shell = document.getElementById('shell');
const authView = document.getElementById('view-auth');
const views = {
  dashboard: document.getElementById('view-dashboard'),
  bots: document.getElementById('view-bots'),
  charts: document.getElementById('view-charts'),
  history: document.getElementById('view-history'),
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

function isDeriv(dash) {
  return dash?.source === 'deriv' || dash?.bot?.id === 'crash600-deriv';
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
  chip.querySelector('.chip-mark').innerHTML = ICONS[status.kind === 'on' ? 'check' : status.kind === 'off' ? 'cross' : 'offline'];
  chip.querySelector('.chip-text').textContent = status.chip;
  chip.setAttribute('aria-label', status.title);
  const current = document.getElementById('current-bot');
  if (current && dash?.bot?.name) current.textContent = dash.bot.name;
}

function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach((node) => {
    node.classList.toggle('active', node.getAttribute('data-nav') === name);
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
  const status = statusOf(dash);
  const hero = el('section', `hero ${status.kind}`);
  const glyph = el('div', 'glyph');
  glyph.innerHTML = ICONS[status.kind === 'on' ? 'check' : status.kind === 'off' ? 'cross' : 'offline'];
  hero.append(glyph, el('h2', '', status.title), el('p', '', status.sub));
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

  const cards = el('div', `cards${dash.online ? '' : ' dim'}`);
  cards.append(metric('Balance', money(dash.account?.balance), false));
  cards.append(metric('Equity', money(dash.account?.equity), false));
  root.append(cards);
  if (!dash.online && dash.account) {
    root.append(el('p', 'note', 'Balance and equity are the last numbers MetaTrader sent. They are not live while the bot is offline.'));
  }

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
    panel.append(el('p', 'note', 'The +$80 and -$15 lines are the bot’s usual caps. Live numbers appear when MetaTrader connects.'));
  }
  root.append(panel);

  if (today.dayStopped) {
    root.append(el('div', 'banner', 'A daily cap has been hit. The bot will not open new trades until midnight South Africa time. Open trades are still closed by the bot’s normal rules.'));
  }

  root.append(el('h2', '', 'Open trades'));
  const list = el('div', 'trade-list');
  if (!dash.positions.length) {
    list.append(el('p', 'empty', dash.online ? 'No open trades right now.' : 'No open trades in the last update.'));
  } else {
    for (const pos of dash.positions) list.append(positionCard(pos));
  }
  root.append(list);
  root.append(el('p', 'note', 'Times are South Africa (Johannesburg). The moving candles behind the page are decoration, not your live chart.'));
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
  table.innerHTML = '<thead><tr><th class="left">Bot</th><th class="left">Symbol</th><th>Direction</th><th>Lots</th><th>Opened</th><th>Closed</th><th>Entry</th><th>Exit</th><th>Profit</th><th>Time held</th></tr></thead>';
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
  const deriv = bot.source === 'deriv' || bot.id === 'crash600-deriv';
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

function renderBots(bots) {
  const root = views.bots;
  clear(root);
  root.append(el('h1', '', 'Bots'));
  root.append(el('p', 'note', 'Choose which bot to view. Each bot has its own on/off switch, live numbers, and trade history. The green tick only shows when that bot is on and connected.'));
  const list = el('div', 'bot-list');
  for (const bot of bots) {
    const status = botStatus(bot);
    const card = el('article', `bot-card ${status.kind}${bot.id === state.botId ? ' viewing' : ''}`);
    const mark = el('div', 'bot-mark');
    mark.innerHTML = ICONS[status.kind === 'on' ? 'check' : status.kind === 'off' ? 'cross' : 'offline'];
    const copy = el('div', 'bot-copy');
    copy.append(el('h2', '', bot.name));
    copy.append(el('p', 'note', `${bot.broker} · ${bot.symbol}`));
    copy.append(el('p', 'meta', `Magic ${bot.magic} · id ${bot.id}`));
    copy.append(el('p', '', status.title));
    if (bot.id === state.botId) copy.append(el('p', 'note', 'Viewing this bot now.'));
    const open = el('button', 'primary', bot.id === state.botId ? 'View dashboard' : 'View this bot');
    open.type = 'button';
    open.addEventListener('click', () => {
      selectBot(bot.id);
      location.hash = '#/';
    });
    const chart = el('button', 'ghost', 'Chart');
    chart.type = 'button';
    chart.addEventListener('click', () => {
      selectBot(bot.id);
      location.hash = '#/charts';
    });
    card.append(mark, copy, open, chart);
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
    if (!views.history.hidden) loadHistory().catch(() => {});
  }, 5000);
}

function stopPolling() {
  if (state.polling) clearInterval(state.polling);
  state.polling = null;
}


// ---------- Live chart page ----------
const CHART_REFRESH_MS = 4000;
const chartState = { tf: localStorage.getItem('rvt-tf') || 'M5', showEma: true, showStoch: true, timer: null, ctx: null, busy: false };
const EMA_COLORS = { 10: '#ffb020', 14: '#5eb5ff', 50: '#c084fc' };
const TZ_SHIFT = -new Date().getTimezoneOffset() * 60;

function destroyChart() {
  if (chartState.timer) clearInterval(chartState.timer);
  chartState.timer = null;
  const ctx = chartState.ctx;
  chartState.ctx = null;
  if (!ctx) return;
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
    const b = el('button', 'cx-pill' + (bot.id === state.botId ? ' active' : ''), bot.name);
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
  const emaBtn = el('button', 'cx-pill cx-small' + (chartState.showEma ? ' active' : ''), 'EMA 10/14/50');
  emaBtn.type = 'button';
  const stoBtn = el('button', 'cx-pill cx-small' + (chartState.showStoch ? ' active' : ''), 'Stochastic');
  stoBtn.type = 'button';
  const tools = el('div', 'cx-tools');
  tools.append(tfRow, emaBtn, stoBtn);

  const head = el('div', 'cx-head');
  const title = el('div', 'cx-title');
  const symbolEl = el('strong', '', 'Loading…');
  const priceEl = el('span', 'cx-price', '');
  title.append(symbolEl, priceEl);
  const ohlcEl = el('div', 'cx-ohlc', '');
  head.append(title, ohlcEl);

  const mainBox = el('div', 'cx-box cx-main');
  const stochBox = el('div', 'cx-box cx-stoch');
  const stochLabel = el('div', 'cx-label', 'Stochastic %K (1,1,1) · lines at 10 and 90');
  const note = el('p', 'note cx-note', '');
  note.hidden = true;
  const foot = el('p', 'note cx-foot', '');
  panel.append(botRow, tools, head, mainBox, stochLabel, stochBox, note, foot);
  root.append(panel);

  const LW = window.LightweightCharts;
  const base = {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#a1a1aa', fontFamily: 'JetBrains Mono, ui-monospace, monospace', fontSize: 11 },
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

  const ctx = { main, stoch, candle, emaSeries, kSeries, key: '', lastTime: 0, lines: [], tradeLines: [], tradeSig: '', lastBar: null, els: { symbolEl, priceEl, ohlcEl, note, foot, mainBox, stochBox, stochLabel } };
  chartState.ctx = ctx;
  const ohlcText = (bar) => 'O ' + chartPrice(bar.open) + '  H ' + chartPrice(bar.high) + '  L ' + chartPrice(bar.low) + '  C ' + chartPrice(bar.close);
  main.subscribeCrosshairMove((param) => {
    const bar = param.seriesData && param.seriesData.get(candle);
    if (bar) ohlcEl.textContent = ohlcText(bar);
    else if (ctx.lastBar) ohlcEl.textContent = ohlcText(ctx.lastBar);
  });

  const applyToggles = () => {
    for (const s of Object.values(emaSeries)) s.applyOptions({ visible: chartState.showEma });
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

async function refreshChart() {
  const ctx = chartState.ctx;
  if (!ctx || chartState.busy) return;
  chartState.busy = true;
  const botId = state.botId;
  const tf = chartState.tf;
  try {
    const data = await api('/api/chart?bot=' + encodeURIComponent(botId) + '&tf=' + encodeURIComponent(tf));
    if (chartState.ctx !== ctx || botId !== state.botId || tf !== chartState.tf) return;
    applyChart(ctx, data);
  } catch (error) {
    if (chartState.ctx !== ctx) return;
    ctx.els.note.hidden = false;
    ctx.els.note.textContent = error.message || 'The chart could not load.';
  } finally {
    chartState.busy = false;
    const again = chartState.ctx === ctx && (botId !== state.botId || tf !== chartState.tf);
    if (again) refreshChart();
  }
}

function shiftTime(t) { return t + TZ_SHIFT; }

function applyChart(ctx, data) {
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
    setOrUpdate(ctx.emaSeries[period], pick(pts));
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
        text: t.side === 'sell' ? 'SELL' : 'BUY',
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
      text: (p.side === 'sell' ? 'SELL' : 'BUY') + ' open',
    });
  }
  markers.sort((a, b) => a.time - b.time);
  ctx.candle.setMarkers(markers);

  // Open positions: entry and stop-loss lines.
  for (const line of ctx.lines) ctx.candle.removePriceLine(line);
  ctx.lines = [];
  for (const p of data.positions) {
    const tag = p.side === 'sell' ? 'SELL' : 'BUY';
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
  foot.textContent = bits.join(' · ');
}

function route() {
  if (!state.user) return;
  const hash = location.hash || '#/';
  if (!hash.startsWith('#/charts')) destroyChart();
  if (hash.startsWith('#/charts')) {
    showView('charts');
    renderCharts().catch((error) => views.charts.append(el('p', 'form-error', error.message)));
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
  if (hash.startsWith('#/settings')) {
    showView('settings');
    loadSettings().catch((error) => views.settings.append(el('p', 'form-error', error.message)));
    return;
  }
  showView('dashboard');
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

async function boot() {
  const started = performance.now();
  const session = await api('/api/session');
  state.chatEnabled = session.chatEnabled;
  if (session.user) {
    state.user = session.user;
    state.needsSetup = false;
    showShell();
    await loadDashboard();
    startPolling();
    route();
  } else {
    showAuth(session.needsSetup);
  }
  app.hidden = false;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const minShow = reduce ? 300 : 1300;
  const params = new URLSearchParams(location.search);
  if (params.has('holdloader')) return;
  const wait = Math.max(0, minShow - (performance.now() - started));
  setTimeout(() => {
    loader.classList.add('done');
    setTimeout(() => { loader.style.display = 'none'; }, 380);
  }, wait);
}

function startBackground() {
  const canvas = document.getElementById('bg-chart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0;
  let height = 0;
  let candles = [];
  let offset = 0;
  let raf = 0;
  let last = 0;
  const spacing = 26;

  function makeCandle(x) {
    const bull = Math.random() < 0.5;
    const spike = Math.random() < 0.07;
    return {
      x,
      bull,
      body: 16 + Math.random() * (spike ? 86 : 58),
      upper: 8 + Math.random() * (spike ? 70 : 26),
      lower: 6 + Math.random() * 22,
      y: 0.16 + Math.random() * 0.68,
    };
  }

  function layout() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.ceil(width / spacing) + 8;
    candles = [];
    for (let i = 0; i < count; i += 1) candles.push(makeCandle(i * spacing));
    offset = 0;
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const grid = 64;
    const drift = motion.matches ? 0 : offset * 0.25;
    for (let y = grid; y < height; y += grid) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    const start = -((drift % grid) + grid);
    for (let x = start; x < width; x += grid) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = 'rgba(61,255,138,0.22)';
    candles.forEach((candle, index) => {
      const x = candle.x - offset;
      const y = candle.y * height;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    for (const candle of candles) {
      const x = candle.x - offset;
      if (x < -30 || x > width + 30) continue;
      const mid = candle.y * height;
      const color = candle.bull ? '61,255,138' : '255,77,106';
      const alpha = candle.body > 70 ? 0.34 : 0.2;
      ctx.strokeStyle = `rgba(${color},${alpha})`;
      ctx.fillStyle = `rgba(${color},${alpha})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, mid - candle.body / 2 - candle.upper);
      ctx.lineTo(x, mid + candle.body / 2 + candle.lower);
      ctx.stroke();
      ctx.fillRect(x - 4.5, mid - candle.body / 2, 9, candle.body);
    }
  }

  function recycle() {
    let maxX = 0;
    for (const candle of candles) if (candle.x > maxX) maxX = candle.x;
    for (const candle of candles) {
      if (candle.x - offset >= -spacing) continue;
      const fresh = makeCandle(maxX + spacing);
      candle.x = fresh.x;
      candle.bull = fresh.bull;
      candle.body = fresh.body;
      candle.upper = fresh.upper;
      candle.lower = fresh.lower;
      candle.y = fresh.y;
      maxX = candle.x;
    }
  }

  function frame(now) {
    if (!last) last = now;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    offset += 22 * dt;
    recycle();
    draw();
    if (!motion.matches && !document.hidden) raf = requestAnimationFrame(frame);
  }

  function run() {
    cancelAnimationFrame(raf);
    last = 0;
    layout();
    draw();
    if (!motion.matches) raf = requestAnimationFrame(frame);
  }

  run();
  window.addEventListener('resize', run);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      return;
    }
    if (!motion.matches) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  });
  motion.addEventListener?.('change', run);
}

startBackground();

boot().catch(() => {
  const status = document.querySelector('.loader-status');
  if (status) status.textContent = 'The page could not start. Refresh and try again.';
});
