// Turns Deriv WebSocket messages into the Crash 600 decisions.
// The session never opens a socket and never sees the access token.

import { createBook, normaliseCandle } from './candles.mjs';
import {
  buildBuy,
  buildProposal,
  buildSell,
  candleHistoryRequest,
  chooseStake,
  GRANULARITY,
  multiplierTerms,
  resolveCrash600,
  stopForQuote,
  tickRequest,
} from './market.mjs';
import { SCALP_PROFILE } from './profiles.mjs';
import {
  applySpikeTick,
  assessDay,
  contractTypeFor,
  DEFAULTS,
  emptySpike,
  entryDecision,
  lastStoch,
  maxHoldExit,
  rollDaily,
  roundMoney,
  stochEntry,
  stochExit,
  symbolKind,
} from './strategy.mjs';

const MIN_BARS = 60;

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function createSession({
  cfg = DEFAULTS,
  now = () => new Date(),
  symbolName = 'Crash 600 Index',
  profile = SCALP_PROFILE,
  claims = null,
} = {}) {
  const book = createBook(profile.tickGranularities);
  const entryG = () => GRANULARITY[profile.entry];
  const exitG = () => GRANULARITY[profile.exit];
  const stopG = () => GRANULARITY[profile.stop];
  const outbox = [];
  let req = 1;
  let tradingEnabled = true;
  let suspended = false;
  let symbol = null;
  let kind = null;
  let terms = null;
  let currency = 'USD';
  let balance = null;
  let login = null;
  let serverName = 'Deriv';
  let virtual = true;
  let fatal = null;
  let notice = '';
  let position = null;
  let pendingBuy = null;
  let pendingSell = null;
  let buyAmbiguous = false;
  let spike = emptySpike(cfg.spikeTickLookback);
  let daily = null;
  let quote = null;
  let portfolioSeen = false;
  let lastEntryEpoch = null;
  let entryArmed = false;
  let lastStochBar = null;
  let stochArmed = false;
  let openSub = null;
  let limits = null;
  let correctionUsed = false;
  let urgent = false;
  let livePriced = false;
  let loggedBarsEpoch = null;

  function send(payload) {
    outbox.push({ ...payload, req_id: req });
    req += 1;
  }

  function markUrgent() {
    urgent = true;
  }

  function nowMs() {
    return now().getTime();
  }

  function nowSec() {
    return Math.floor(nowMs() / 1000);
  }

  function closed(granularity) {
    return book.closed(granularity, nowSec());
  }

  function ensureDay() {
    daily = rollDaily(daily, now(), cfg);
  }

  function floating() {
    return position ? Number(position.profit) || 0 : 0;
  }

  function adoptContract(row, extra = {}) {
    const contractId = finite(row.contract_id ?? row.contractId);
    if (contractId == null) return;
    const purchase = finite(row.purchase_time ?? row.date_start) ?? nowSec();
    const buyPrice = finite(row.buy_price ?? row.buyPrice) ?? (pendingBuy?.stake ?? 0);
    const entry = finite(row.entry_spot ?? extra.entry) ?? pendingBuy?.entry ?? quote;
    position = {
      contractId,
      transactionId: finite(row.transaction_id ?? row.transaction_ids?.buy) ?? pendingBuy?.transactionId ?? null,
      symbol: symbol?.name || symbolName,
      code: symbol?.code || row.underlying_symbol || '',
      side: 'sell',
      stake: pendingBuy?.stake ?? buyPrice,
      multiplier: pendingBuy?.multiplier ?? finite(row.multiplier),
      entry,
      sl: pendingBuy?.sl ?? null,
      stopLoss: pendingBuy?.stopLoss ?? null,
      buyPrice,
      profit: finite(row.profit) ?? 0,
      bid: finite(row.bid_price) ?? null,
      openedAt: purchase * 1000,
      exitSpot: finite(row.current_spot ?? row.exit_spot),
    };
    if (spike.contractId !== contractId) {
      spike = { ...emptySpike(cfg.spikeTickLookback), lastPrice: quote || 0, contractId };
    }
    if (claims) claims.claim(profile.botId, contractId);
    pendingBuy = null;
    buyAmbiguous = false;
    correctionUsed = false;
    livePriced = false;
    if (openSub !== contractId) {
      openSub = contractId;
      send({
        proposal_open_contract: 1,
        contract_id: contractId,
        subscribe: 1,
        passthrough: { contract_id: contractId },
      });
    }
    markUrgent();
  }

  function recordClose(reason, exitPrice, soldFor, sellTransaction) {
    if (!position) return;
    ensureDay();
    const profit = soldFor != null && position.buyPrice != null
      ? roundMoney(soldFor - position.buyPrice)
      : roundMoney(position.profit || 0);
    const closeMs = nowMs();
    const deal = {
      contractId: position.contractId,
      dealTicket: sellTransaction != null ? `deriv-${sellTransaction}` : `deriv-close-${position.contractId}`,
      positionId: String(position.contractId),
      symbol: position.symbol,
      side: 'sell',
      volume: position.stake,
      openTime: new Date(position.openedAt).toISOString(),
      closeTime: new Date(closeMs).toISOString(),
      openPrice: position.entry,
      closePrice: exitPrice ?? position.exitSpot ?? quote,
      profit,
      swap: 0,
      commission: 0,
      net: profit,
      durationSec: Math.max(0, Math.round((closeMs - position.openedAt) / 1000)),
      exitReason: String(reason || 'expert').slice(0, 80),
      comment: profile.comment,
    };
    if (claims) claims.release(position.contractId);
    if (!daily.closed.some((row) => row.contractId === position.contractId)) {
      daily.closed.push({ contractId: position.contractId, net: profit, at: closeMs });
    }
    position = null;
    pendingSell = null;
    spike = emptySpike(cfg.spikeTickLookback);
    openSub = null;
    livePriced = false;
    markUrgent();
    return deal;
  }

  const recordedDeals = [];

  function pushDeal(deal) {
    if (!deal) return;
    if (recordedDeals.some((row) => row.positionId === deal.positionId)) return;
    recordedDeals.push(deal);
  }

  function requestClose(reason) {
    if (!position || pendingSell) return;
    pendingSell = { contractId: position.contractId, reason };
    send(buildSell(position.contractId, reason));
    markUrgent();
  }

  function manage(isNewBar) {
    if (fatal || !position) return;
    ensureDay();
    const day = assessDay(daily, floating(), cfg);
    if (day.reason) {
      daily.stopped = true;
      requestClose(day.reason);
      notice = 'The daily cap closed the open trade. No new trades until South African midnight.';
      markUrgent();
      return;
    }
    if (daily.stopped) return;

    const exitBars = closed(exitG());
    const stoch = lastStoch(exitBars);
    if (quote != null) {
      const spiked = applySpikeTick({
        spike,
        price: quote,
        side: 'sell',
        profit: floating(),
        k1: stoch.k1,
        k2: stoch.k2,
        contractId: position.contractId,
        cfg,
      });
      spike = spiked.spike;
      if (spiked.close) {
        requestClose(spiked.reason);
        return;
      }
    }
    if (profile.timeExit && maxHoldExit(position.openedAt, nowMs(), cfg)) {
      requestClose('max hold');
      return;
    }
    if (position.sl > 0 && quote != null && quote >= position.sl) {
      requestClose('stop loss');
      return;
    }
    if (isNewBar && stoch.k1 != null) {
      // The EA compares the open time of the forming bar. A trade opened on
      // that bar waits for a later close. %K is the last closed bar.
      if (stochExit({
        side: 'sell',
        openedAtMs: position.openedAt,
        barOpenMs: bucketOpenMs(),
        k: stoch.k1,
        kPrev: stoch.k2,
        cfg,
      })) {
        requestClose('stoch exit');
      }
    }
  }

  function bucketOpenMs() {
    const bucket = Math.floor(nowSec() / exitG()) * exitG();
    return bucket * 1000;
  }

  function onBarAdvance() {
    const forming = Math.floor(nowSec() / entryG()) * entryG();
    let isNew = false;
    if (!stochArmed) {
      stochArmed = true;
      lastStochBar = forming;
      isNew = true;
    } else if (forming !== lastStochBar) {
      lastStochBar = forming;
      isNew = true;
    }
    if (position) manage(isNew);
    if (!portfolioSeen || !symbol || !terms || quote == null) return;
    const entryBars = closed(entryG());
    if (entryBars.length < 2) return;
    const closedEpoch = entryBars[entryBars.length - 1].epoch;
    if (!entryArmed) {
      entryArmed = true;
      lastEntryEpoch = closedEpoch;
      considerEntry();
      logBars(closedEpoch);
      return;
    }
    if (closedEpoch !== lastEntryEpoch) {
      lastEntryEpoch = closedEpoch;
      considerEntry();
    }
    logBars(closedEpoch);
  }

  // One terse line per new closed M5 bar: the last stored bar starts for each
  // timeframe, so the logs show whether the stored series stays aligned.
  function logBars(closedEpoch) {
    if (loggedBarsEpoch === closedEpoch) return;
    loggedBarsEpoch = closedEpoch;
    const tail = (g) => closed(g).slice(-3).map((bar) => bar.epoch).join(',');
    if (profile.key === 'scalp') {
      const aligned = [GRANULARITY.M5, GRANULARITY.H1, GRANULARITY.H4]
        .every((g) => closed(g).every((bar) => bar.epoch % g === 0));
      console.log('deriv bot: bars m5=[' + tail(GRANULARITY.M5) + '] h1=[' + tail(GRANULARITY.H1)
        + '] h4=[' + tail(GRANULARITY.H4) + '] aligned=' + (aligned ? 'yes' : 'no'));
      return;
    }
    const names = [profile.entry, ...profile.trends];
    const aligned = names.every((name) => closed(GRANULARITY[name]).every((bar) => bar.epoch % GRANULARITY[name] === 0));
    const parts = names.map((name) => name.toLowerCase() + '=[' + tail(GRANULARITY[name]) + ']').join(' ');
    console.log(profile.logLabel + ': bars ' + parts + ' aligned=' + (aligned ? 'yes' : 'no'));
  }

  // Log only when the M5 stochastic sell signal is present but no trade opens,
  // at most once per closed bar and reason.
  const REJECTION_KEEP = 20;
  const rejections = [];
  let lastRejectLog = '';
  function logRejected(reason) {
    if (kind !== 'crash') return;
    const entryBars = closed(entryG());
    if (entryBars.length < 2 || !stochEntry(entryBars, -1, cfg)) return;
    const key = entryBars[entryBars.length - 1].epoch + ':' + reason;
    if (key === lastRejectLog) return;
    lastRejectLog = key;
    console.log(profile.logLabel + ': sell signal rejected (' + reason + ') bar ' + entryBars[entryBars.length - 1].epoch);
    // Keep the last 20 for the website. They ride along with the state and
    // heartbeat the bot already saves, so this adds no database writes.
    rejections.push({ at: new Date(nowMs()).toISOString(), reason: String(reason).slice(0, 80), bar: entryBars[entryBars.length - 1].epoch });
    if (rejections.length > REJECTION_KEEP) rejections.splice(0, rejections.length - REJECTION_KEEP);
  }

  function considerEntry() {
    if (fatal) { logRejected('bot error'); return; }
    if (suspended) { logRejected('symbol suspended'); return; }
    if (pendingBuy || buyAmbiguous || pendingSell) { logRejected('order pending'); return; }
    if (position) { logRejected('position open'); return; }
    if (!portfolioSeen || !symbol || !terms || !quote) return;
    ensureDay();
    const day = assessDay(daily, 0, cfg);
    if (day.reason) {
      daily.stopped = true;
      notice = 'The daily cap was hit. No new trades until South African midnight.';
      markUrgent();
      logRejected(day.reason);
      return;
    }
    if (daily.stopped) { logRejected('day stopped'); return; }
    const entryBars = closed(entryG());
    const trendBars = profile.trends.map((name) => closed(GRANULARITY[name]));
    const decision = entryDecision({
      kind,
      entry: entryBars,
      trends: trendBars,
      hasPosition: false,
      tradingEnabled,
      dayStopped: daily.stopped,
      tradesToday: daily.entries.length,
      cfg,
    });
    if (!decision.enter) { logRejected(decision.reason); return; }
    if (decision.contractType !== 'MULTDOWN' || contractTypeFor(kind, 'sell') !== 'MULTDOWN') { logRejected('direction blocked'); return; }
    const needed = [profile.entry, ...profile.trends];
    if (needed.some((name) => closed(GRANULARITY[name]).length < (profile.minBars || MIN_BARS))) { logRejected('not enough bars'); return; }
    const stake = chooseStake(terms, null);
    if (!(stake > 0)) {
      notice = 'Crash 600 has no minimum stake yet, so no trade was opened.';
      logRejected('no stake');
      return;
    }
    const planned = stopForQuote({
      side: 'sell',
      entry: quote,
      candles: closed(stopG()),
      stake,
      multiplier: terms.multiplier,
      limits,
      cfg,
    });
    if (!planned.ok) {
      notice = 'No trade was opened because the stop could not be placed.';
      logRejected('stop: ' + (planned.reason || 'could not be placed'));
      return;
    }
    correctionUsed = false;
    pendingBuy = {
      gen: req,
      phase: 'proposal',
      stake,
      multiplier: terms.multiplier,
      entry: quote,
      sl: planned.sl,
      stopLoss: planned.stopLoss,
      sentAt: nowSec(),
    };
    send(buildProposal({
      symbol: symbol.code,
      currency,
      stake,
      multiplier: terms.multiplier,
      stopLoss: planned.stopLoss,
      gen: pendingBuy.gen,
    }));
    markUrgent();
  }

  function subscribeMarket() {
    if (!symbol) return;
    for (const name of profile.granularities) send(candleHistoryRequest(symbol.code, GRANULARITY[name]));
    send(tickRequest(symbol.code));
    send({ balance: 1, subscribe: 1 });
    send({ portfolio: 1 });
  }

  function granularityOf(msg) {
    const echo = msg.echo_req || {};
    const fromPass = finite(echo.passthrough?.granularity);
    if (fromPass) return fromPass;
    const fromReq = finite(echo.granularity);
    if (fromReq) return fromReq;
    const fromOhlc = finite(msg.ohlc?.granularity);
    return fromOhlc;
  }

  function ingestCandles(msg) {
    const granularity = granularityOf(msg);
    if (!granularity) return;
    if (Array.isArray(msg.candles) && msg.candles.length) {
      if (msg.candles.length > 1 || !book.has(granularity)) book.replace(granularity, msg.candles, 'server');
      else book.upsert(granularity, msg.candles[0], 'server');
      if (quote == null) {
        const close = finite(msg.candles[msg.candles.length - 1].close);
        if (close != null) quote = close;
      }
    }
    const live = normaliseCandle(msg.ohlc, undefined, granularity);
    if (live) {
      book.upsert(granularity, live, 'server');
      if (quote == null) quote = live.close;
    }
    onBarAdvance();
  }

  function onProposal(msg) {
    const proposal = msg.proposal;
    if (!proposal || !pendingBuy || pendingBuy.phase !== 'proposal') return;
    const gen = msg.echo_req?.passthrough?.gen;
    if (gen != null && gen !== pendingBuy.gen) return;
    const ask = finite(proposal.ask_price);
    const spot = finite(proposal.spot) ?? pendingBuy.entry;
    const stakeMin = proposal.validation_params?.stake?.min;
    const stopLimits = proposal.validation_params?.stop_loss || null;
    if (stopLimits) limits = stopLimits;
    const stake = chooseStake(terms, stakeMin);
    const planned = stopForQuote({
      side: 'sell',
      entry: spot,
      candles: closed(stopG()),
      stake,
      multiplier: terms.multiplier,
      limits: stopLimits,
      cfg,
    });
    const sameStake = stake === pendingBuy.stake;
    const sameStop = planned.ok && Math.abs(planned.stopLoss - pendingBuy.stopLoss) < 0.009;
    if ((!sameStake || !sameStop) && !correctionUsed && planned.ok && stake > 0) {
      correctionUsed = true;
      pendingBuy = {
        ...pendingBuy,
        gen: req,
        stake,
        entry: spot,
        sl: planned.sl,
        stopLoss: planned.stopLoss,
      };
      send(buildProposal({
        symbol: symbol.code,
        currency,
        stake,
        multiplier: terms.multiplier,
        stopLoss: planned.stopLoss,
        gen: pendingBuy.gen,
      }));
      return;
    }
    if (!planned.ok || !(ask >= 0) || !proposal.id) {
      pendingBuy = null;
      notice = 'No trade was opened because the price or the stop was rejected.';
      markUrgent();
      return;
    }
    pendingBuy.phase = 'buy';
    pendingBuy.proposalId = proposal.id;
    pendingBuy.entry = spot;
    pendingBuy.sl = planned.sl;
    pendingBuy.stopLoss = planned.stopLoss;
    pendingBuy.sentAt = nowSec();
    send(buildBuy(proposal.id, ask, pendingBuy.gen));
    markUrgent();
  }

  function onBuy(msg) {
    const bought = msg.buy;
    if (!bought) return;
    const gen = msg.echo_req?.passthrough?.gen;
    if (pendingBuy && gen != null && gen !== pendingBuy.gen) return;
    if (bought.balance_after != null) balance = finite(bought.balance_after);
    ensureDay();
    adoptContract({
      contract_id: bought.contract_id,
      buy_price: bought.buy_price,
      purchase_time: bought.purchase_time || bought.start_time,
      transaction_id: bought.transaction_id,
    }, { entry: pendingBuy?.entry });
    daily.entries.push({ contractId: bought.contract_id, at: nowMs() });
    notice = '';
    markUrgent();
  }

  function onSell(msg) {
    const sold = msg.sell;
    if (!sold || !position) return;
    if (Number(sold.contract_id) !== Number(position.contractId) && pendingSell && Number(sold.contract_id) !== Number(pendingSell.contractId)) {
      return;
    }
    if (sold.balance_after != null) balance = finite(sold.balance_after);
    const reason = pendingSell?.reason || msg.echo_req?.passthrough?.reason || 'expert';
    const deal = recordClose(reason, position?.exitSpot, finite(sold.sold_for), sold.transaction_id);
    pushDeal(deal);
  }

  function onOpen(msg) {
    const row = msg.proposal_open_contract;
    if (!row) return;
    const contractId = finite(row.contract_id);
    if (position && contractId != null && contractId !== position.contractId && !pendingBuy) return;
    if (row.is_sold === 1 || row.status === 'sold' || row.status === 'won' || row.status === 'lost') {
      if (!position && !recordedDeals.some((deal) => Number(deal.positionId) === contractId)) {
        if (pendingBuy) adoptContract(row);
      }
      if (position && Number(position.contractId) === contractId) {
        position.profit = finite(row.profit) ?? position.profit;
        position.exitSpot = finite(row.exit_spot) ?? finite(row.current_spot) ?? position.exitSpot;
        const reason = pendingSell?.reason
          || (row.status === 'lost' ? 'stop loss' : 'expert');
        const soldFor = finite(row.sell_price);
        const deal = recordClose(reason, position.exitSpot, soldFor ?? (position.buyPrice + (finite(row.profit) || 0)), row.transaction_ids?.sell);
        pushDeal(deal);
      }
      return;
    }
    if (!position || Number(position.contractId) === contractId) {
      const profit = finite(row.profit);
      const bid = finite(row.bid_price);
      const entry = finite(row.entry_spot);
      if (!position) adoptContract(row);
      if (position && Number(position.contractId) === contractId) {
        if (profit != null) position.profit = profit;
        if (bid != null) position.bid = bid;
        if (entry != null) position.entry = entry;
        const spot = finite(row.current_spot);
        if (spot != null) position.exitSpot = spot;
        if (!livePriced && profit != null) {
          livePriced = true;
          markUrgent();
        }
      }
    }
  }

  function onPortfolio(msg) {
    portfolioSeen = true;
    const contracts = msg.portfolio?.contracts || [];
    for (const id of manual.keys()) subscribeManual(id);
    if (manualAmbiguous) {
      const since = manualAmbiguous.sentAt - 15;
      const found = contracts.find((row) => (
        symbol
        && row.underlying_symbol === symbol.code
        && !manual.has(Number(row.contract_id))
        && !(position && Number(position.contractId) === Number(row.contract_id))
        && (finite(row.purchase_time) == null || finite(row.purchase_time) >= since)
      ));
      if (found) {
        addManualPosition(found, { side: manualAmbiguous.side, stake: manualAmbiguous.stake, multiplier: manualAmbiguous.multiplier, entry: manualAmbiguous.entry, sl: manualAmbiguous.sl, stopLoss: manualAmbiguous.stopLoss });
      }
      manualAmbiguous = null;
    }
    const mine = contracts.filter((row) => (
      row.contract_type === 'MULTDOWN'
      && symbol
      && row.underlying_symbol === symbol.code
      && !manual.has(Number(row.contract_id))
      && !(claims && claims.foreign(profile.botId, row.contract_id))
    ));
    if (position) {
      if (openSub !== position.contractId) {
        openSub = position.contractId;
        send({
          proposal_open_contract: 1,
          contract_id: position.contractId,
          subscribe: 1,
        });
      }
      onBarAdvance();
      return;
    }
    if (buyAmbiguous || pendingBuy?.phase === 'buy') {
      const since = (pendingBuy?.sentAt || nowSec()) - 15;
      const recent = mine.find((row) => finite(row.purchase_time) == null || finite(row.purchase_time) >= since);
      if (recent) {
        adoptContract(recent);
        ensureDay();
        if (!daily.entries.some((row) => Number(row.contractId) === Number(recent.contract_id))) {
          daily.entries.push({ contractId: recent.contract_id, at: nowMs() });
        }
        return;
      }
      if (portfolioSeen) {
        buyAmbiguous = false;
        if (pendingBuy?.phase === 'buy') pendingBuy = null;
      }
    }
    onBarAdvance();
  }

  function onError(msg) {
    const code = msg.error?.code || 'Error';
    const echo = msg.echo_req || {};
    if (echo.proposal || msg.msg_type === 'proposal') {
      pendingBuy = null;
      correctionUsed = false;
      notice = 'The price was rejected. No trade was opened.';
      markUrgent();
      return;
    }
    if (echo.buy || msg.msg_type === 'buy') {
      // An error object means Deriv did not open a contract. A lost reply
      // (no error) is handled on reconnect by checking the portfolio.
      pendingBuy = null;
      buyAmbiguous = false;
      correctionUsed = false;
      notice = 'The buy was rejected. No trade was opened.';
      markUrgent();
      return;
    }
    if (echo.sell || msg.msg_type === 'sell') {
      pendingSell = null;
      return;
    }
    if (code === 'ContractNotFound' && position) {
      if (claims) claims.release(position.contractId);
      position = null;
      pendingSell = null;
      spike = emptySpike(cfg.spikeTickLookback);
      markUrgent();
      return;
    }
    if (code === 'InvalidToken' || code === 'AuthorizationRequired' || code === 'Unauthorized') {
      fatal = 'Deriv refused the session. Check the token and app id. The token was not written to the log.';
      markUrgent();
    }
  }


  // ---------- Manual trades (demo only, clicked on the website) ----------
  // A manual contract lives in its own map. The bot's own exits (spike,
  // stochastic, 45-minute hold, stop, daily cap) never close it. It relies on
  // the Deriv stop-loss and on the Close buttons. Closed manual trades are
  // saved with the comment "manual" and add to today's realised P&L, but they
  // never block another manual click and are not counted as bot entries.
  const manual = new Map();
  const manualSubs = new Set();
  const manualOutcomes = new Map();
  let manualPending = null;
  let manualTicket = 0;
  let manualLastAt = 0;
  let manualAmbiguous = null;
  let manualLimits = null;
  let termsUp = null;
  const MANUAL_MAX_OPEN = 3;
  const MANUAL_GAP_MS = 2000;

  function manualResult(ticket, status, message, extra) {
    manualOutcomes.set(ticket, { status, message, ...(extra || {}) });
    if (manualOutcomes.size > 30) {
      const first = manualOutcomes.keys().next().value;
      manualOutcomes.delete(first);
    }
    markUrgent();
  }

  function manualBlock(side, allowBuy) {
    if (side !== 'sell' && side !== 'buy') return 'Choose buy or sell.';
    if (side === 'buy' && !allowBuy) return 'Buying Crash is switched off. Your rule is never to buy Crash. It needs DERIV_MANUAL_ALLOW_BUY=true on the server.';
    if (fatal) return 'The Deriv bot has an error, so no manual trade was opened.';
    if (!virtual) return 'Manual trades only work on the demo account.';
    if (!symbol || kind !== 'crash' || !portfolioSeen || quote == null) return 'Waiting for Deriv prices. Try again in a few seconds.';
    if (symbol.suspended) return 'Crash 600 is suspended right now.';
    if (!(side === 'sell' ? terms : termsUp)) return 'Deriv has no ' + (side === 'sell' ? 'Down' : 'Up') + ' multiplier for Crash 600.';
    return null;
  }

  function manualStop(side, entry, stake, multiplier, lim) {
    const planned = stopForQuote({ side, entry, candles: closed(GRANULARITY.M5), stake, multiplier, limits: lim, cfg });
    if (planned.ok) return { ok: true, sl: planned.sl, stopLoss: planned.stopLoss, widened: false };
    const min = lim && lim.min != null && lim.min !== '' ? Number(lim.min) : null;
    if (planned.reason === 'stop inside the broker minimum' && min > 0) {
      const amount = roundMoney(min);
      const fraction = amount / (stake * multiplier);
      const sl = side === 'sell' ? entry * (1 + fraction) : entry * (1 - fraction);
      return { ok: true, sl, stopLoss: amount, widened: true };
    }
    return { ok: false, reason: planned.reason };
  }

  function manualProposalMsg(pending, stopLoss) {
    const msg = buildProposal({
      symbol: symbol.code,
      currency,
      stake: pending.stake,
      multiplier: pending.multiplier,
      stopLoss,
      gen: null,
    });
    msg.contract_type = pending.contractType;
    msg.passthrough = { manual: pending.ticket };
    return msg;
  }

  function requestManualOpen(side, options = {}) {
    const blocked = manualBlock(side, Boolean(options.allowBuy));
    if (blocked) return { ok: false, error: blocked };
    if (manualPending) return { ok: false, error: 'Another manual trade is still being placed.' };
    if (manual.size >= MANUAL_MAX_OPEN) return { ok: false, error: 'At most ' + MANUAL_MAX_OPEN + ' manual trades can be open at once.' };
    if (nowMs() - manualLastAt < MANUAL_GAP_MS) return { ok: false, error: 'Wait a moment between manual trades.' };
    const t = side === 'sell' ? terms : termsUp;
    const stake = chooseStake(t, null);
    if (!(stake > 0)) return { ok: false, error: 'Crash 600 has no minimum stake yet.' };
    const plan = manualStop(side, quote, stake, t.multiplier, manualLimits);
    if (!plan.ok) return { ok: false, error: 'The stop-loss could not be placed, so no trade was opened.' };
    manualTicket += 1;
    const ticket = manualTicket;
    manualLastAt = nowMs();
    manualPending = {
      ticket,
      side,
      contractType: side === 'sell' ? 'MULTDOWN' : 'MULTUP',
      phase: 'proposal',
      stake,
      multiplier: t.multiplier,
      entry: quote,
      sl: plan.sl,
      stopLoss: plan.stopLoss,
      widened: plan.widened,
      corrected: false,
      sentAt: nowSec(),
    };
    manualOutcomes.set(ticket, { status: 'pending', message: 'Placing the trade…' });
    send(manualProposalMsg(manualPending, plan.stopLoss));
    markUrgent();
    return { ok: true, ticket };
  }

  function manualFail(message) {
    if (manualPending) manualResult(manualPending.ticket, 'rejected', message);
    manualPending = null;
  }

  function onManualProposal(msg) {
    const pending = manualPending;
    const proposal = msg.proposal;
    if (!pending || pending.phase !== 'proposal' || !proposal) return;
    if (msg.echo_req?.passthrough?.manual !== pending.ticket) return;
    const t = pending.side === 'sell' ? terms : termsUp;
    const ask = finite(proposal.ask_price);
    const spot = finite(proposal.spot) ?? pending.entry;
    const stopLimits = proposal.validation_params?.stop_loss || null;
    if (stopLimits) manualLimits = stopLimits;
    const stake = chooseStake(t, proposal.validation_params?.stake?.min);
    const plan = stake > 0 ? manualStop(pending.side, spot, stake, t.multiplier, stopLimits) : { ok: false };
    if (!plan.ok) {
      manualFail('The price or the stop was rejected. No trade was opened.');
      return;
    }
    const sameStake = stake === pending.stake;
    const sameStop = Math.abs(plan.stopLoss - pending.stopLoss) < 0.009;
    if ((!sameStake || !sameStop) && !pending.corrected) {
      manualPending = { ...pending, corrected: true, stake, entry: spot, sl: plan.sl, stopLoss: plan.stopLoss, widened: plan.widened };
      send(manualProposalMsg(manualPending, plan.stopLoss));
      return;
    }
    if (!(ask >= 0) || !proposal.id) {
      manualFail('The price was rejected. No trade was opened.');
      return;
    }
    if (ask > stake * 1.05 + 0.05) {
      manualFail('The price moved too far from the minimum stake. No trade was opened.');
      return;
    }
    pending.phase = 'buy';
    pending.entry = spot;
    pending.stake = stake;
    pending.sl = plan.sl;
    pending.stopLoss = plan.stopLoss;
    pending.widened = plan.widened;
    pending.sentAt = nowSec();
    send({ buy: String(proposal.id), price: Number(ask), passthrough: { manual: pending.ticket } });
    markUrgent();
  }

  function subscribeManual(contractId) {
    if (manualSubs.has(contractId)) return;
    manualSubs.add(contractId);
    send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1, passthrough: { manual_contract: contractId } });
  }

  function addManualPosition(row, pending) {
    const id = finite(row.contract_id);
    if (id == null) return null;
    const purchase = finite(row.purchase_time ?? row.start_time ?? row.date_start) ?? nowSec();
    const buyPrice = finite(row.buy_price) ?? pending?.stake ?? 0;
    const position = {
      contractId: id,
      symbol: symbol?.name || symbolName,
      code: symbol?.code || '',
      side: pending?.side || (String(row.contract_type || '').toUpperCase() === 'MULTUP' ? 'buy' : 'sell'),
      stake: pending?.stake ?? buyPrice,
      multiplier: pending?.multiplier ?? finite(row.multiplier),
      entry: finite(row.entry_spot) ?? pending?.entry ?? quote,
      sl: pending?.sl ?? null,
      stopLoss: pending?.stopLoss ?? null,
      buyPrice,
      profit: finite(row.profit) ?? 0,
      bid: finite(row.bid_price) ?? null,
      openedAt: purchase * 1000,
      exitSpot: finite(row.current_spot),
      closing: false,
    };
    manual.set(id, position);
    subscribeManual(id);
    return position;
  }

  function onManualBuy(msg) {
    const pending = manualPending;
    const bought = msg.buy;
    if (!pending || pending.phase !== 'buy' || !bought) return;
    if (msg.echo_req?.passthrough?.manual !== pending.ticket) return;
    if (bought.balance_after != null) balance = finite(bought.balance_after);
    const position = addManualPosition({
      contract_id: bought.contract_id,
      buy_price: bought.buy_price,
      purchase_time: bought.purchase_time || bought.start_time,
    }, pending);
    manualPending = null;
    if (!position) {
      manualResult(pending.ticket, 'rejected', 'Deriv did not return a contract.');
      return;
    }
    const note = pending.widened ? ' The stop was widened to the broker minimum.' : '';
    manualResult(pending.ticket, 'opened', 'Manual ' + pending.side.toUpperCase() + ' opened.' + note, { contractId: position.contractId });
  }

  function finalizeManual(position, reason, exitPrice, soldFor, transaction) {
    if (!manual.has(position.contractId)) return;
    manual.delete(position.contractId);
    manualSubs.delete(position.contractId);
    ensureDay();
    const profit = soldFor != null && position.buyPrice != null
      ? roundMoney(soldFor - position.buyPrice)
      : roundMoney(position.profit || 0);
    const closeMs = nowMs();
    daily.closed.push({ contractId: position.contractId, net: profit, at: closeMs, manual: true });
    pushDeal({
      contractId: position.contractId,
      dealTicket: transaction != null ? 'deriv-' + transaction : 'deriv-manual-close-' + position.contractId,
      positionId: String(position.contractId),
      symbol: position.symbol,
      side: position.side,
      volume: position.stake,
      openTime: new Date(position.openedAt).toISOString(),
      closeTime: new Date(closeMs).toISOString(),
      openPrice: position.entry,
      closePrice: exitPrice ?? position.exitSpot ?? quote,
      profit,
      swap: 0,
      commission: 0,
      net: profit,
      durationSec: Math.max(0, Math.round((closeMs - position.openedAt) / 1000)),
      exitReason: String(reason || 'manual close').slice(0, 80),
      comment: 'manual',
    });
    markUrgent();
  }

  function onManualOpen(msg) {
    const row = msg.proposal_open_contract;
    const position = row ? manual.get(Number(row.contract_id)) : null;
    if (!position) return;
    if (row.is_sold === 1 || row.status === 'sold' || row.status === 'won' || row.status === 'lost') {
      position.profit = finite(row.profit) ?? position.profit;
      const exit = finite(row.exit_spot) ?? finite(row.current_spot) ?? position.exitSpot;
      const reason = position.closing ? 'manual close' : (row.status === 'lost' ? 'stop loss' : 'expert');
      finalizeManual(position, reason, exit, finite(row.sell_price) ?? position.buyPrice + position.profit, row.transaction_ids?.sell);
      return;
    }
    const profit = finite(row.profit);
    const bid = finite(row.bid_price);
    const entry = finite(row.entry_spot);
    const spot = finite(row.current_spot);
    if (profit != null) position.profit = profit;
    if (bid != null) position.bid = bid;
    if (entry != null) position.entry = entry;
    if (spot != null) position.exitSpot = spot;
  }

  function onManualSell(msg) {
    const sold = msg.sell;
    if (!sold) return;
    const position = manual.get(Number(sold.contract_id));
    if (!position) return;
    if (sold.balance_after != null) balance = finite(sold.balance_after);
    finalizeManual(position, 'manual close', position.exitSpot, finite(sold.sold_for), sold.transaction_id);
  }

  function manualErrorHandled(msg) {
    const pass = msg.echo_req?.passthrough || {};
    if (pass.manual != null) {
      if (manualPending && manualPending.ticket === pass.manual) {
        const code = msg.error?.code;
        const text = String(msg.error?.message || 'Deriv refused the trade.').slice(0, 160);
        manualFail('Deriv refused the manual trade' + (code ? ' (' + code + ')' : '') + ': ' + text);
      }
      return true;
    }
    if (pass.manual_close != null) {
      const position = manual.get(Number(pass.manual_close));
      if (position) position.closing = false;
      return true;
    }
    if (pass.manual_contract != null) {
      if (msg.error?.code === 'ContractNotFound') {
        manual.delete(Number(pass.manual_contract));
        manualSubs.delete(Number(pass.manual_contract));
        markUrgent();
      }
      return true;
    }
    return false;
  }

  function requestManualClose(target) {
    let count = 0;
    const all = target === 'all';
    const id = Number(target);
    for (const position of manual.values()) {
      if (!all && position.contractId !== id) continue;
      if (position.closing) { count += 1; continue; }
      position.closing = true;
      send({ sell: position.contractId, price: 0, passthrough: { manual_close: position.contractId } });
      count += 1;
    }
    if (position && (all || Number(position.contractId) === id)) {
      if (!pendingSell) requestClose('manual close');
      count += 1;
    }
    if (!count) return { ok: false, error: 'That trade is not open any more.' };
    markUrgent();
    return { ok: true, closing: count };
  }

  function manualFloating() {
    let sum = 0;
    for (const p of manual.values()) sum += Number(p.profit) || 0;
    return sum;
  }

  function manualEquityPart() {
    let sum = 0;
    for (const p of manual.values()) sum += p.bid != null ? p.bid : (p.buyPrice || 0) + (p.profit || 0);
    return sum;
  }

  function manualPositions() {
    return Array.from(manual.values()).map((p) => ({
      ticket: p.contractId,
      symbol: p.symbol,
      side: p.side,
      volume: p.stake,
      stake: p.stake,
      price_open: p.entry,
      price_current: p.exitSpot ?? quote,
      sl: p.sl,
      tp: 0,
      time: new Date(p.openedAt).toISOString(),
      profit: roundMoney(p.profit || 0),
      swap: 0,
      manual: true,
    }));
  }

  return {
    setTradingEnabled(value) {
      tradingEnabled = Boolean(value);
    },
    setAccount({ currency: nextCurrency, login: nextLogin, virtual: nextVirtual, server }) {
      if (nextCurrency) currency = nextCurrency;
      if (nextLogin) login = String(nextLogin);
      virtual = Boolean(nextVirtual);
      if (server) serverName = server;
    },
    setFatal(message) {
      fatal = message;
      markUrgent();
    },
    restore(saved) {
      if (!saved || typeof saved !== 'object') return;
      if (saved.daily) daily = saved.daily;
      if (saved.position) {
        position = saved.position;
        if (claims) claims.claim(profile.botId, saved.position.contractId);
      }
      if (saved.spike) spike = saved.spike;
      if (Array.isArray(saved.manual)) {
        for (const row of saved.manual) {
          if (row && row.contractId != null) manual.set(Number(row.contractId), { ...row, closing: false });
        }
      }
      if (Array.isArray(saved.rejections)) {
        rejections.push(...saved.rejections.filter((row) => row && row.reason && row.at).slice(-REJECTION_KEEP));
      }
      if (Array.isArray(saved.recorded)) {
        recordedDeals.push(...saved.recorded.filter((row) => row && row.positionId));
      }
      ensureDay();
    },
    exportState() {
      ensureDay();
      return {
        daily,
        position,
        spike,
        manual: Array.from(manual.values()),
        recorded: recordedDeals.slice(-50),
        rejections: rejections.slice(-REJECTION_KEEP),
      };
    },
    requestManualOpen,
    requestManualClose,
    manualOutcome(ticket) {
      const row = manualOutcomes.get(ticket);
      return row ? { ...row } : null;
    },
    manualReady(allowBuy) {
      const reason = manualBlock('sell', allowBuy);
      return reason ? { ok: false, reason } : { ok: true, open: manual.size };
    },
    manualOpenCount() {
      return manual.size;
    },
    isDemo() {
      return virtual === true && !fatal;
    },
    takeDeals() {
      return recordedDeals.splice(0, recordedDeals.length);
    },
    start() {
      book.reset();
      portfolioSeen = false;
      openSub = null;
      entryArmed = false;
      stochArmed = false;
      if (pendingBuy?.phase === 'buy') buyAmbiguous = true;
      else pendingBuy = null;
      pendingSell = null;
      manualSubs.clear();
      if (manualPending) {
        if (manualPending.phase === 'buy') manualAmbiguous = manualPending;
        manualResult(manualPending.ticket, 'rejected', 'The connection dropped while placing the trade. Check the open trades list.');
        manualPending = null;
      }
      for (const p of manual.values()) p.closing = false;
      send({
        active_symbols: 'full',
        contract_type: ['MULTDOWN'],
      });
    },
    requestPing() {
      send({ ping: 1 });
    },
    handle(msg) {
      urgent = false;
      if (!msg || typeof msg !== 'object') return { urgent: false };
      if (msg.error) {
        if (manualErrorHandled(msg)) return { urgent };
        onError(msg);
        return { urgent };
      }
      if (quote != null && !fatal) {
        ensureDay();
      }
      switch (msg.msg_type) {
        case 'active_symbols': {
          const found = resolveCrash600(msg.active_symbols);
          if (!found) {
            fatal = 'Crash 600 was not in the Deriv symbol list, so no trade was opened.';
            markUrgent();
            break;
          }
          symbol = {
            code: found.underlying_symbol,
            name: found.underlying_symbol_name || symbolName,
            suspended: found.is_trading_suspended === 1,
          };
          kind = symbolKind(symbol.code, symbol.name);
          suspended = symbol.suspended;
          if (kind !== 'crash') {
            fatal = 'The resolved symbol is not Crash, so no trade was opened.';
            markUrgent();
            break;
          }
          send({ contracts_for: symbol.code });
          break;
        }
        case 'contracts_for': {
          terms = multiplierTerms(msg.contracts_for?.available);
          termsUp = multiplierTerms(msg.contracts_for?.available, 'MULTUP');
          if (!terms) {
            fatal = 'Crash 600 has no Down multiplier, so no trade was opened.';
            markUrgent();
            break;
          }
          subscribeMarket();
          break;
        }
        case 'candles':
        case 'ohlc':
        case 'history':
          ingestCandles(msg);
          break;
        case 'tick': {
          const tick = msg.tick;
          if (!tick) break;
          const price = finite(tick.quote);
          const epoch = finite(tick.epoch);
          if (price == null) break;
          quote = price;
          if (epoch != null) book.onTick(price, epoch);
          onBarAdvance();
          break;
        }
        case 'balance':
          if (msg.balance) {
            balance = finite(msg.balance.balance);
            if (msg.balance.currency) currency = msg.balance.currency;
            if (msg.balance.loginid) login = msg.balance.loginid;
          }
          break;
        case 'portfolio':
          onPortfolio(msg);
          break;
        case 'proposal':
          if (msg.echo_req?.passthrough?.manual != null) onManualProposal(msg);
          else onProposal(msg);
          break;
        case 'buy':
          if (msg.echo_req?.passthrough?.manual != null) onManualBuy(msg);
          else onBuy(msg);
          break;
        case 'sell':
          if (msg.echo_req?.passthrough?.manual_close != null || manual.has(Number(msg.sell?.contract_id))) onManualSell(msg);
          else onSell(msg);
          break;
        case 'proposal_open_contract':
          if (manual.has(Number(msg.proposal_open_contract?.contract_id))) {
            onManualOpen(msg);
            break;
          }
          onOpen(msg);
          if (position && !pendingSell && !fatal) manage(false);
          break;
        case 'ping':
          break;
        default:
          break;
      }
      return { urgent };
    },
    drain() {
      return outbox.splice(0, outbox.length);
    },
    view() {
      ensureDay();
      const day = assessDay(daily, floating(), cfg);
      const equity = balance == null ? null : roundMoney(balance + (position ? (position.bid != null ? position.bid : (position.buyPrice || 0) + (position.profit || 0)) : 0) + manualEquityPart());
      const positions = position ? [{
        ticket: position.contractId,
        symbol: position.symbol,
        side: 'sell',
        volume: position.stake,
        price_open: position.entry,
        sl: position.sl,
        tp: 0,
        time: new Date(position.openedAt).toISOString(),
        profit: roundMoney(position.profit || 0),
        swap: 0,
        stake: position.stake,
        price_current: position.exitSpot ?? quote,
        manual: false,
      }] : [];
      positions.push(...manualPositions());
      return {
        fatal,
        notice,
        virtual,
        position,
        heartbeat: {
          ea: profile.ea,
          bot_id: profile.botId,
          source: 'deriv',
          balance,
          equity,
          margin: (position ? position.buyPrice || position.stake || 0 : 0) + Array.from(manual.values()).reduce((sum, p) => sum + (p.buyPrice || 0), 0),
          margin_free: balance,
          currency,
          login,
          server: serverName,
          company: 'Deriv',
          name: virtual ? 'Deriv demo' : 'Deriv',
          symbol: symbol?.name || symbolName,
          magic: null,
          daily_pnl: day.pnl,
          daily_loss: day.grossLoss,
          profit_cap: cfg.dailyProfitTarget,
          loss_cap: cfg.dailyGrossLossLimit,
          entries_today: daily?.entries?.length || 0,
          manual_open: manual.size,
          manual_floating: roundMoney(manualFloating()),
          max_trades: cfg.maxTradesPerDay,
          day_stopped: Boolean(daily?.stopped),
          positions,
          error: fatal,
          notice: notice || null,
          rejections: rejections.slice(-REJECTION_KEEP),
          idle: false,
          virtual,
        },
      };
    },
  };
}
