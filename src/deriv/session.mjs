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
  stochExit,
  symbolKind,
} from './strategy.mjs';

const MIN_BARS = 60;

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function createSession({ cfg = DEFAULTS, now = () => new Date(), symbolName = 'Crash 600 Index' } = {}) {
  const book = createBook();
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
      comment: 'Crash 600 V2 (Deriv)',
    };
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

    const m5 = closed(GRANULARITY.M5);
    const stoch = lastStoch(m5);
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
    if (maxHoldExit(position.openedAt, nowMs(), cfg)) {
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
        cfg,
      })) {
        requestClose('stoch exit');
      }
    }
  }

  function bucketOpenMs() {
    const bucket = Math.floor(nowSec() / GRANULARITY.M5) * GRANULARITY.M5;
    return bucket * 1000;
  }

  function onBarAdvance() {
    const forming = Math.floor(nowSec() / GRANULARITY.M5) * GRANULARITY.M5;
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
    const m5 = closed(GRANULARITY.M5);
    if (m5.length < 2) return;
    const closedEpoch = m5[m5.length - 1].epoch;
    if (!entryArmed) {
      entryArmed = true;
      lastEntryEpoch = closedEpoch;
      considerEntry();
      return;
    }
    if (closedEpoch !== lastEntryEpoch) {
      lastEntryEpoch = closedEpoch;
      considerEntry();
    }
  }

  function considerEntry() {
    if (fatal || suspended || pendingBuy || buyAmbiguous || position || pendingSell) return;
    if (!portfolioSeen || !symbol || !terms || !quote) return;
    ensureDay();
    const day = assessDay(daily, 0, cfg);
    if (day.reason) {
      daily.stopped = true;
      notice = 'The daily cap was hit. No new trades until South African midnight.';
      markUrgent();
      return;
    }
    if (daily.stopped) return;
    const decision = entryDecision({
      kind,
      h1: closed(GRANULARITY.H1),
      h4: closed(GRANULARITY.H4),
      m5: closed(GRANULARITY.M5),
      hasPosition: false,
      tradingEnabled,
      dayStopped: daily.stopped,
      tradesToday: daily.entries.length,
      cfg,
    });
    if (!decision.enter) return;
    if (decision.contractType !== 'MULTDOWN' || contractTypeFor(kind, 'sell') !== 'MULTDOWN') return;
    const m5 = closed(GRANULARITY.M5);
    if (m5.length < MIN_BARS || closed(GRANULARITY.H1).length < MIN_BARS || closed(GRANULARITY.H4).length < MIN_BARS) return;
    const stake = chooseStake(terms, null);
    if (!(stake > 0)) {
      notice = 'Crash 600 has no minimum stake yet, so no trade was opened.';
      return;
    }
    const planned = stopForQuote({
      side: 'sell',
      entry: quote,
      candles: m5,
      stake,
      multiplier: terms.multiplier,
      limits,
      cfg,
    });
    if (!planned.ok) {
      notice = 'No trade was opened because the stop could not be placed.';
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
    send(candleHistoryRequest(symbol.code, GRANULARITY.M5));
    send(candleHistoryRequest(symbol.code, GRANULARITY.H1));
    send(candleHistoryRequest(symbol.code, GRANULARITY.H4));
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
    const live = normaliseCandle(msg.ohlc);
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
      candles: closed(GRANULARITY.M5),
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
    const mine = contracts.filter((row) => (
      row.contract_type === 'MULTDOWN'
      && symbol
      && row.underlying_symbol === symbol.code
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
      if (saved.position) position = saved.position;
      if (saved.spike) spike = saved.spike;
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
        recorded: recordedDeals.slice(-50),
      };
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
          onProposal(msg);
          break;
        case 'buy':
          onBuy(msg);
          break;
        case 'sell':
          onSell(msg);
          break;
        case 'proposal_open_contract':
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
      const equity = balance == null ? null : roundMoney(balance + (position ? (position.bid != null ? position.bid : (position.buyPrice || 0) + (position.profit || 0)) : 0));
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
      }] : [];
      return {
        fatal,
        notice,
        virtual,
        position,
        heartbeat: {
          ea: 'Crash 600 V2 (Deriv)',
          bot_id: 'crash600-deriv',
          source: 'deriv',
          balance,
          equity,
          margin: position ? position.buyPrice || position.stake || 0 : 0,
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
          max_trades: cfg.maxTradesPerDay,
          day_stopped: Boolean(daily?.stopped),
          positions,
          error: fatal,
          notice: notice || null,
          idle: false,
          virtual,
        },
      };
    },
  };
}
