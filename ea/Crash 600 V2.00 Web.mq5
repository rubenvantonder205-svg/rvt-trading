//+------------------------------------------------------------------+
//| Crash 600 V2.00 Web.mq5                                          |
//| Scalping spike-catcher for Deriv Boom/Crash.                     |
//| BUY only on Boom (uptrend), SELL only on Crash (downtrend).      |
//| Min lot. Per-trade SL is spike-aware ATR(14) on the entry TF:    |
//| Boom uses downside range only (up-spikes ignored); Crash uses    |
//| upside range only (down-spikes ignored). SL is placed beyond the |
//| recent swing (buy: below the lowest low of the last 10 closed    |
//| M5 bars; sell: above the highest high), then capped at           |
//| InpSLAtrMult x ATR from the entry. Sent with the order.          |
//| Spike exit (tick-to-tick, trade direction): close on any spike   |
//| if the trade is in profit and last closed M5 %K is at the exit   |
//| (buy>=90 / sell<=10); after the first spike, close on the next   |
//| spike if %K is at the exit or has turned against the trade (buy  |
//| %K down, sell %K up vs the prior closed bar); always close on    |
//| the 5th spike. Also close when last closed M5 %K hits the exit   |
//| (no spike needed), or at 45 minutes. Trailing optional, OFF.     |
//| Strong-trend filter (ON): both H1 and H4 must show EMA10>EMA14>  |
//| EMA50 (buy) or the reverse (sell), price beyond EMA50, EMA50     |
//| sloping with the trend over the last 3 closed bars, and          |
//| |EMA10-EMA50| >= InpStrongTrendAtrMult x ATR(14) of that TF.     |
//| Max 10 entries per SA day (this magic, all symbols).             |
//| Daily hard caps (midnight Africa/Johannesburg), every tick,      |
//| including floating P/L: +$80 profit closes ALL; $15 loss cap     |
//| (closed losers + floating losses of losing opens) closes ALL.    |
//| Website bridge added: heartbeat, closed trades, on/off switch.   |
//| Trading rules in this file are the same as v2.00.                |
//+------------------------------------------------------------------+
#property copyright "Ruben"
#property version   "2.00"
#property description "Crash 600 V2.00 with website. Trading rules unchanged."
#property strict

#include <Trade\Trade.mqh>

enum ENUM_STOCH_ENTRY
  {
   STOCH_CROSS_BACK = 0,  // Cross-back: %K leaves the zone
   STOCH_IN_ZONE    = 1   // In-zone: %K still inside the zone
  };

input group "Timeframes"
input ENUM_TIMEFRAMES InpEntryTF      = PERIOD_M5;   // Entry timeframe (M1..M5 only)
input ENUM_TIMEFRAMES InpTrendTF1     = PERIOD_H1;   // Trend timeframe 1
input ENUM_TIMEFRAMES InpTrendTF2     = PERIOD_H4;   // Trend timeframe 2
input group "Moving averages (Exponential, Close, shift 0)"
input int    InpEmaFast               = 10;
input int    InpEmaMid                = 14;
input int    InpEmaSlow               = 50;
input group "Stochastic (K=1, D=1, slowing=1, Low/High, Simple)"
input int    InpStochK                = 1;
input int    InpStochD                = 1;
input int    InpStochSlowing          = 1;
input double InpBuyLow                = 0.0;         // In-zone buy lower (%K)
input double InpBuyHigh               = 10.0;        // Cross-back buy level and in-zone buy upper
input double InpSellLow               = 90.0;        // Cross-back sell level and in-zone sell lower
input double InpSellHigh              = 100.0;       // In-zone sell upper
input double InpBuyExitStoch          = 90.0;        // Close a Boom buy when last closed %K >= this
input double InpSellExitStoch         = 10.0;        // Close a Crash sell when last closed %K <= this
input ENUM_STOCH_ENTRY InpStochEntry  = STOCH_CROSS_BACK;
input group "Trend / confirmation options"
input bool   InpRequireCloseVsSlow    = true;
input bool   InpRequireEntryCross     = false;
input int    InpCrossLookbackBars     = 10;
input bool   InpRequireEntryAlignment = true;
input group "Strong-trend filter (required on both H1 and H4)"
input bool   InpStrongTrendFilter     = true;        // Require a clear, strong trend on H1 and H4
input int    InpStrongTrendBars       = 3;           // EMA50 slope lookback (closed bars)
input int    InpStrongTrendAtrPeriod  = 14;          // ATR period on each trend TF
input double InpStrongTrendAtrMult    = 0.50;        // |EMA10-EMA50| >= this times ATR (grid-selected: k=0.50)
input group "Risk (percent of margin used by the position)"
input double InpStopLossMarginPct     = 0.0;         // Legacy margin-based SL; 0 = off (ATR SL below is used instead)
input double InpTakeProfitMarginPct   = 0.0;         // Fixed TP; 0 = off
input group "Per-trade stop (spike-aware ATR on the entry TF)"
input int    InpSLAtrPeriod           = 14;          // Period of the spike-aware ATR
input double InpSLAtrMult             = 1.5;         // Cap: max SL distance = this times ATR (grid-selected: 1.5 + swing on)
input bool   InpSLUseSwing            = true;        // Place SL beyond the recent swing, then cap at ATR*mult
input int    InpSLSwingBars           = 10;          // Swing lookback (closed entry-TF bars)
input double InpSLSwingBufferAtr      = 0.10;        // Extra gap beyond the swing, in ATR units
input group "Spike-count take profit (tick detection)"
input int    InpSpikesToClose         = 5;           // Always close by this many directional spikes (earlier if fade / in-profit at exit)
input double InpSpikeTickMult         = 10.0;        // Spike if directional tick jump > this times the median tick move
input int    InpSpikeTickLookback     = 100;         // Median taken over the last N tick-to-tick absolute moves
input int    InpMaxHoldMinutes        = 45;          // Never keep a trade open longer than this (minutes)
input group "Trailing profit lock (optional, default off)"
input bool   InpUseTrailing           = false;       // If true, also trail after activation (see percents below)
input double InpTrailActivateMarginPct = 20.0;
input double InpTrailBufferMarginPct   = 5.0;
input double InpTrailDistanceMarginPct = 20.0;
input group "Daily stops (account currency; day starts at SA midnight)"
input double InpDailyLossLimit        = 15.0;        // Backup net cap (realized+all floating); close all. 0 disables. Covered by the $15 loss cap in normal cases
input double InpDailyProfitTarget     = 80.0;        // Hard profit cap: realized + all floating; close all and stop the day. 0 disables
input double InpTradeLossStopUSD      = 0.0;         // Single-trade dollar stop; 0 = disabled (daily $15 cap only)
input double InpDailyGrossLossLimit   = 15.0;        // Hard loss cap: losing closed trades + floating losses of losing opens; close all. 0 disables
input int    InpDailyTZOffsetMinutes  = 120;         // 120 = Africa/Johannesburg (UTC+2, no DST)
input group "Daily trade cap"
input int    InpMaxTradesPerDay       = 10;          // Max entries per SA day (this magic, all symbols); 0 = unlimited
input group "General"
input long   InpMagic                 = 26120301;
input int    InpSlippagePoints        = 50;
input bool   InpNewBarOnly            = true;        // Evaluate entries only on a new entry-TF bar
input bool   InpOnePositionPerSymbol  = true;
input group "Website dashboard"
input string InpWebUrl         = "";      // Website URL from the dashboard Settings page
input string InpBotId          = "crash600"; // Bot id from the website Bots page
input string InpBotKey         = "";      // Bot secret key from the website Bots page
input int    InpWebIntervalSec = 12;      // Seconds between website updates (10 to 15)

CTrade trade;
int hEmaF[3] = {-1,-1,-1}, hEmaM[3] = {-1,-1,-1}, hEmaS[3] = {-1,-1,-1};
int hAtrTrend[3] = {-1,-1,-1};
int hStoch = INVALID_HANDLE;
ENUM_TIMEFRAMES tfs[3];
datetime lastBar = 0;
bool isBoom = false, isCrash = false;
int  stoppedDayId = 0;

// tick-spike state
double gMoves[];
int    gMoveCount = 0;
int    gMovePos = 0;
double gLastPrice = 0;
int    gSpikeCount = 0;
ulong  gCountedTicket = 0;
int    gEntriesToday = 0;
int    gEntriesDayId = -1;

//+------------------------------------------------------------------+
//| Website bridge. Trading rules above are unchanged from v2.00.    |
//| OFF blocks new orders inside OpenTrade only. Open trades are     |
//| still managed and closed by the same rules as v2.00.             |
//| If the website does not answer, the last on/off choice is kept.  |
//| If the website has never answered, new trades stay allowed.      |
//+------------------------------------------------------------------+
bool   gWebAllowNew = true;
bool   gWebKnown = false;
int    gWebFails = 0;
datetime gWebNextTry = 0;
datetime gWebLastLog = 0;
bool   gWebNeedBackfill = true;
ulong  gWebQueue[];
int    gWebQueueN = 0;
ulong  gWebPosted[];
int    gWebPostedN = 0;


//+------------------------------------------------------------------+
bool NameHas(const string s, const string part)
  {
   string a = s, b = part;
   StringToLower(a); StringToLower(b);
   return StringFind(a, b) >= 0;
  }
string GVStopName() { return "BoomCrashTrendEA_" + IntegerToString(InpMagic) + "_StopDay"; }
//+------------------------------------------------------------------+
int DayIdOf(const datetime serverNow)
  {
   long serverMinusGmt = (long)TimeCurrent() - (long)TimeGMT();
   datetime gmt = (datetime)((long)serverNow - serverMinusGmt);
   datetime local = gmt + InpDailyTZOffsetMinutes * 60;
   MqlDateTime dt;
   TimeToStruct(local, dt);
   return dt.year * 10000 + dt.mon * 100 + dt.day;
  }
datetime DayStartServer(const datetime serverNow)
  {
   long serverMinusGmt = (long)TimeCurrent() - (long)TimeGMT();
   datetime gmt = (datetime)((long)serverNow - serverMinusGmt);
   datetime local = gmt + InpDailyTZOffsetMinutes * 60;
   MqlDateTime dt;
   TimeToStruct(local, dt);
   dt.hour = 0; dt.min = 0; dt.sec = 0;
   datetime localMidnight = StructToTime(dt);
   datetime gmtStart = localMidnight - InpDailyTZOffsetMinutes * 60;
   return (datetime)((long)gmtStart + serverMinusGmt);
  }
//+------------------------------------------------------------------+
int OnInit()
  {
   isBoom  = NameHas(_Symbol, "Boom");
   isCrash = NameHas(_Symbol, "Crash");
   if(isBoom == isCrash)
     { Print("REFUSED: symbol '", _Symbol, "' is not a Boom or Crash index."); return INIT_FAILED; }
   if(InpEntryTF < PERIOD_M1 || InpEntryTF > PERIOD_M5)
     { Print("REFUSED: entry timeframe must be M1..M5."); return INIT_PARAMETERS_INCORRECT; }
   tfs[0] = InpEntryTF; tfs[1] = InpTrendTF1; tfs[2] = InpTrendTF2;
   for(int i = 0; i < 3; i++)
     {
      hEmaF[i] = iMA(_Symbol, tfs[i], InpEmaFast, 0, MODE_EMA, PRICE_CLOSE);
      hEmaM[i] = iMA(_Symbol, tfs[i], InpEmaMid,  0, MODE_EMA, PRICE_CLOSE);
      hEmaS[i] = iMA(_Symbol, tfs[i], InpEmaSlow, 0, MODE_EMA, PRICE_CLOSE);
      if(hEmaF[i] == INVALID_HANDLE || hEmaM[i] == INVALID_HANDLE || hEmaS[i] == INVALID_HANDLE)
        { Print("Failed to create MA handle"); return INIT_FAILED; }
      hAtrTrend[i] = iATR(_Symbol, tfs[i], MathMax(InpStrongTrendAtrPeriod, 1));
      if(hAtrTrend[i] == INVALID_HANDLE)
        { Print("Failed to create ATR handle"); return INIT_FAILED; }
     }
   hStoch = iStochastic(_Symbol, InpEntryTF, InpStochK, InpStochD, InpStochSlowing, MODE_SMA, STO_LOWHIGH);
   if(hStoch == INVALID_HANDLE) { Print("Failed to create Stochastic handle"); return INIT_FAILED; }

   int n = MathMax(InpSpikeTickLookback, 5);
   ArrayResize(gMoves, n);
   ArrayInitialize(gMoves, 0);
   gMoveCount = 0; gMovePos = 0; gLastPrice = 0; gSpikeCount = 0; gCountedTicket = 0;

   trade.SetExpertMagicNumber(InpMagic);
   trade.SetDeviationInPoints(InpSlippagePoints);
   trade.SetTypeFillingBySymbol(_Symbol);
   PrintFormat("BoomCrashTrendEA v2.00 on %s. Side: %s. Spike exit 1-%d (fade/in-profit) or %d min or stoch (buy>=%.0f / sell<=%.0f). ATR SL period=%d mult=%.2f swing=%s/%d. Strong trend=%s (EMA50 slope %d bars, |EMA10-EMA50|>=%.2f*ATR(%d) on H1+H4). Max trades/day=%d. Trailing=%s. Hard caps: profit=%.2f loss=%.2f.",
               _Symbol, isBoom ? "BUY" : "SELL", InpSpikesToClose, InpMaxHoldMinutes,
               InpBuyExitStoch, InpSellExitStoch,
               InpSLAtrPeriod, InpSLAtrMult, InpSLUseSwing ? "on" : "off", InpSLSwingBars,
               InpStrongTrendFilter ? "on" : "off", InpStrongTrendBars, InpStrongTrendAtrMult, InpStrongTrendAtrPeriod,
               InpMaxTradesPerDay,
               InpUseTrailing ? "on" : "off",
               InpDailyProfitTarget, InpDailyGrossLossLimit);
   WebBridgeInit();
   return INIT_SUCCEEDED;
  }
void OnDeinit(const int reason)
  {
   EventKillTimer();
   for(int i = 0; i < 3; i++)
     {
      if(hEmaF[i] != INVALID_HANDLE) IndicatorRelease(hEmaF[i]);
      if(hEmaM[i] != INVALID_HANDLE) IndicatorRelease(hEmaM[i]);
      if(hEmaS[i] != INVALID_HANDLE) IndicatorRelease(hEmaS[i]);
      if(hAtrTrend[i] != INVALID_HANDLE) IndicatorRelease(hAtrTrend[i]);
     }
   if(hStoch != INVALID_HANDLE) IndicatorRelease(hStoch);
  }
//+------------------------------------------------------------------+
bool Get(const int handle, const int shift, double &val)
  {
   double b[1];
   if(CopyBuffer(handle, 0, shift, 1, b) != 1) return false;
   val = b[0];
   return b[0] != EMPTY_VALUE;
  }
int TrendOn(const int i)
  {
   double f, m, s;
   if(!Get(hEmaF[i], 1, f) || !Get(hEmaM[i], 1, m) || !Get(hEmaS[i], 1, s)) return 0;
   double c = iClose(_Symbol, tfs[i], 1);
   if(c <= 0) return 0;
   if(f > m && m > s && (!InpRequireCloseVsSlow || c > s)) return 1;
   if(f < m && m < s && (!InpRequireCloseVsSlow || c < s)) return -1;
   return 0;
  }
bool StrongTrend(const int dir)
  {
   if(!InpStrongTrendFilter) return true;
   if(dir == 0) return false;
   int bars = MathMax(InpStrongTrendBars, 1);
   // Both trend timeframes (H1 = tfs[1], H4 = tfs[2]) must pass.
   for(int i = 1; i <= 2; i++)
     {
      double f, m, s, atr, emaOld;
      if(!Get(hEmaF[i], 1, f) || !Get(hEmaM[i], 1, m) || !Get(hEmaS[i], 1, s)) return false;
      if(!Get(hAtrTrend[i], 1, atr) || atr <= 0.0) return false;
      double close = iClose(_Symbol, tfs[i], 1);
      if(close <= 0.0) return false;
      if(!Get(hEmaS[i], 1 + bars, emaOld)) return false;
      if(dir > 0)
        {
         if(!(f > m && m > s)) return false;          // EMA10 > EMA14 > EMA50
         if(close <= s) return false;                 // price beyond (above) EMA50
         if(!(s > emaOld)) return false;              // EMA50 sloping up over last N bars
         if((f - s) < InpStrongTrendAtrMult * atr) return false;  // |EMA10-EMA50| >= k*ATR
        }
      else
        {
         if(!(f < m && m < s)) return false;
         if(close >= s) return false;
         if(!(s < emaOld)) return false;
         if((s - f) < InpStrongTrendAtrMult * atr) return false;
        }
     }
   return true;
  }
bool EntryCross(const int dir)
  {
   for(int sh = 1; sh <= InpCrossLookbackBars; sh++)
     {
      double f1, m1, f2, m2;
      bool haveFast = Get(hEmaF[0], sh, f1) && Get(hEmaM[0], sh, m1);
      bool havePrev = Get(hEmaF[0], sh + 1, f2) && Get(hEmaM[0], sh + 1, m2);
      if(!haveFast || !havePrev) return false;
      if(dir > 0 && f2 <= m2 && f1 > m1) return true;
      if(dir < 0 && f2 >= m2 && f1 < m1) return true;
     }
   return false;
  }
bool StochEntry(const int dir)
  {
   double k1, k2;
   if(!Get(hStoch, 1, k1) || !Get(hStoch, 2, k2)) return false;
   if(InpStochEntry == STOCH_CROSS_BACK)
     {
      if(dir > 0) return (k2 <= InpBuyHigh && k1 > InpBuyHigh);
      if(dir < 0) return (k2 >= InpSellLow && k1 < InpSellLow);
      return false;
     }
   if(dir > 0) return (k1 >= InpBuyLow  && k1 <= InpBuyHigh);
   if(dir < 0) return (k1 >= InpSellLow && k1 <= InpSellHigh);
   return false;
  }
bool HasPosition()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) == _Symbol && PositionGetInteger(POSITION_MAGIC) == InpMagic)
         return true;
     }
   return false;
  }
double MoneyToPriceDistance(const double money, const double volume, const bool isLoss)
  {
   double tv = SymbolInfoDouble(_Symbol, isLoss ? SYMBOL_TRADE_TICK_VALUE_LOSS : SYMBOL_TRADE_TICK_VALUE_PROFIT);
   if(tv <= 0) tv = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   double ts = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   if(tv <= 0 || ts <= 0 || volume <= 0) return 0;
   return money * ts / (tv * volume);
  }
bool DirectionAllowed(const ENUM_ORDER_TYPE type)
  {
   bool boom  = NameHas(_Symbol, "Boom");
   bool crash = NameHas(_Symbol, "Crash");
   if(type == ORDER_TYPE_BUY  && boom  && !crash) return true;
   if(type == ORDER_TYPE_SELL && crash && !boom)  return true;
   PrintFormat("BLOCKED: %s on %s is not allowed (Buy Crash / Sell Boom never).",
               EnumToString(type), _Symbol);
   return false;
  }
//+------------------------------------------------------------------+
double DailyPnL()
  {
   datetime from = DayStartServer(TimeCurrent());
   double pnl = 0;
   if(HistorySelect(from, TimeCurrent() + 60))
     {
      for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
        {
         ulong ticket = HistoryDealGetTicket(i);
         if(ticket == 0) continue;
         if((long)HistoryDealGetInteger(ticket, DEAL_MAGIC) != InpMagic) continue;
         datetime t = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
         if(t < from) continue;
         pnl += HistoryDealGetDouble(ticket, DEAL_PROFIT)
              + HistoryDealGetDouble(ticket, DEAL_SWAP)
              + HistoryDealGetDouble(ticket, DEAL_COMMISSION);
        }
     }
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      pnl += PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
     }
   return pnl;
  }
void CloseAllMagicPositions(const string reason)
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(!trade.PositionClose(t))
         Print("Close failed, ticket ", t, " err ", GetLastError());
      else
         PrintFormat("Closed ticket %I64u (%s) because %s", t, PositionGetString(POSITION_SYMBOL), reason);
     }
   gSpikeCount = 0; gCountedTicket = 0;
  }
void MarkDayStopped(const int today, const string reason)
  {
   stoppedDayId = today;
   GlobalVariableSet(GVStopName(), (double)today);
   Print("DAY STOP: ", reason, ". No new trades until the next SA midnight.");
  }
bool DayAlreadyStopped()
  {
   int today = DayIdOf(TimeCurrent());
   if(today != stoppedDayId)
     {
      stoppedDayId = 0;
      if(GlobalVariableCheck(GVStopName()) && (int)MathRound(GlobalVariableGet(GVStopName())) != today)
         GlobalVariableDel(GVStopName());
     }
   if(GlobalVariableCheck(GVStopName()) && (int)MathRound(GlobalVariableGet(GVStopName())) == today)
      return true;
   return false;
  }
bool HasOpenMagicPosition()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) == InpMagic)
         return true;
     }
   return false;
  }
// Sum of absolute P/L of positions that closed today at a loss.
// Winners are ignored. Open trades are not included here (see DailyFloatingLoss).
double DailyGrossLossClosed()
  {
   datetime from = DayStartServer(TimeCurrent());
   double gross = 0.0;
   if(!HistorySelect(from, TimeCurrent() + 60))
      return 0.0;
   ulong posIds[];
   int nIds = 0;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      if((long)HistoryDealGetInteger(ticket, DEAL_MAGIC) != InpMagic) continue;
      datetime tdeal = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
      if(tdeal < from) continue;
      long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_INOUT && entry != DEAL_ENTRY_OUT_BY)
         continue;
      ulong pid = (ulong)HistoryDealGetInteger(ticket, DEAL_POSITION_ID);
      bool seen = false;
      for(int j = 0; j < nIds; j++)
        {
         if(posIds[j] == pid) { seen = true; break; }
        }
      if(!seen)
        {
         ArrayResize(posIds, nIds + 1);
         posIds[nIds++] = pid;
        }
     }
   for(int j = 0; j < nIds; j++)
     {
      double pnl = 0.0;
      for(int i = 0; i < total; i++)
        {
         ulong ticket = HistoryDealGetTicket(i);
         if(ticket == 0) continue;
         if((ulong)HistoryDealGetInteger(ticket, DEAL_POSITION_ID) != posIds[j]) continue;
         datetime tdeal = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
         if(tdeal < from) continue;
         pnl += HistoryDealGetDouble(ticket, DEAL_PROFIT)
              + HistoryDealGetDouble(ticket, DEAL_SWAP)
              + HistoryDealGetDouble(ticket, DEAL_COMMISSION);
        }
      if(pnl < 0.0)
         gross += -pnl;
     }
   return gross;
  }
// Absolute floating P/L of currently losing open magic positions only.
// Winning opens contribute 0. Used with DailyGrossLossClosed for the hard loss cap.
double DailyFloatingLoss()
  {
   double loss = 0.0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      double pl = PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
      if(pl < 0.0)
         loss += -pl;
     }
   return loss;
  }
bool DayStopHit()
  {
   int today = DayIdOf(TimeCurrent());
   // Hard caps are re-checked every tick while anything is still open,
   // even if entries are already blocked.
   if(!DayAlreadyStopped() || HasOpenMagicPosition())
     {
      double pnl = DailyPnL();              // realized + all floating
      double lossMetric = DailyGrossLossClosed() + DailyFloatingLoss();
      // Loss cap first if both could be true (winners + $15 of losers).
      if(InpDailyGrossLossLimit > 0 && lossMetric >= InpDailyGrossLossLimit)
        {
         CloseAllMagicPositions("daily loss cap");
         MarkDayStopped(today, "daily loss cap (closed losers + floating losses)");
         return true;
        }
      if(InpDailyProfitTarget > 0 && pnl >= InpDailyProfitTarget)
        {
         CloseAllMagicPositions("daily profit cap");
         MarkDayStopped(today, "daily profit cap");
         return true;
        }
      // Backup net cap; the loss cap above already covers net <= -limit
      // whenever losers (closed + floating) reach the same threshold.
      if(InpDailyLossLimit > 0 && pnl <= -InpDailyLossLimit)
        {
         CloseAllMagicPositions("daily loss cap (net)");
         MarkDayStopped(today, "daily loss cap (net)");
         return true;
        }
     }
   return DayAlreadyStopped();
  }
//+------------------------------------------------------------------+
// Spike-aware ATR(14) on the entry TF.
// Boom (buys): range is the downside only — max(open, close, prev close) - low.
//   Up-spikes (the Boom jump) are ignored so they do not inflate the SL.
// Crash (sells): range is the upside only — high - min(open, close, prev close).
//   Down-spikes (the Crash jump) are ignored for the same reason.
bool SpikeAwareATR(const int period, double &atr)
  {
   atr = 0.0;
   if(period < 1) return false;
   int need = period + 1;
   double o[], h[], l[], c[];
   if(CopyOpen(_Symbol, InpEntryTF, 1, need, o) < need) return false;
   if(CopyHigh(_Symbol, InpEntryTF, 1, need, h) < need) return false;
   if(CopyLow(_Symbol, InpEntryTF, 1, need, l) < need) return false;
   if(CopyClose(_Symbol, InpEntryTF, 1, need, c) < need) return false;
   ArraySetAsSeries(o, true); ArraySetAsSeries(h, true);
   ArraySetAsSeries(l, true); ArraySetAsSeries(c, true);
   double sum = 0.0;
   for(int i = 0; i < period; i++)
     {
      double prev = c[i + 1];
      double tr;
      if(isBoom)
         tr = MathMax(o[i], MathMax(c[i], prev)) - l[i];
      else
         tr = h[i] - MathMin(o[i], MathMin(c[i], prev));
      if(tr < 0.0) tr = 0.0;
      sum += tr;
     }
   atr = sum / period;
   return atr > 0.0;
  }
// SL price: beyond the recent swing (if enabled), capped at entry +/- ATR*mult.
// Returns false if no valid SL can be computed (trade is skipped).
bool ComputeAtrStop(const ENUM_ORDER_TYPE type, const double price, double &sl)
  {
   sl = 0.0;
   if(InpSLAtrMult <= 0.0 && !InpSLUseSwing) return false;
   double atr = 0.0;
   if(!SpikeAwareATR(MathMax(InpSLAtrPeriod, 1), atr) || atr <= 0.0)
     { Print("Spike-aware ATR failed; skip trade (no SL)."); return false; }
   double capDist = MathMax(InpSLAtrMult, 0.0) * atr;
   if(type == ORDER_TYPE_BUY)
     {
      sl = (capDist > 0.0) ? (price - capDist) : 0.0;
      if(InpSLUseSwing && InpSLSwingBars > 0)
        {
         double lows[];
         int n = InpSLSwingBars;
         if(CopyLow(_Symbol, InpEntryTF, 1, n, lows) < n) return false;
         double swing = lows[0];
         for(int i = 1; i < n; i++) if(lows[i] < swing) swing = lows[i];
         swing -= InpSLSwingBufferAtr * atr;   // beyond (below) the swing low
         // Cap: do not place the SL farther than capDist below entry.
         if(capDist > 0.0) sl = MathMax(swing, price - capDist);
         else sl = swing;
        }
      if(sl >= price)
        {
         if(capDist <= 0.0) return false;
         sl = price - capDist;
        }
     }
   else
     {
      sl = (capDist > 0.0) ? (price + capDist) : 0.0;
      if(InpSLUseSwing && InpSLSwingBars > 0)
        {
         double highs[];
         int n = InpSLSwingBars;
         if(CopyHigh(_Symbol, InpEntryTF, 1, n, highs) < n) return false;
         double swing = highs[0];
         for(int i = 1; i < n; i++) if(highs[i] > swing) swing = highs[i];
         swing += InpSLSwingBufferAtr * atr;   // beyond (above) the swing high
         if(capDist > 0.0) sl = MathMin(swing, price + capDist);
         else sl = swing;
        }
      if(sl <= price)
        {
         if(capDist <= 0.0) return false;
         sl = price + capDist;
        }
     }
   return sl > 0.0;
  }
int CountEntryDealsToday()
  {
   datetime from = DayStartServer(TimeCurrent());
   datetime to   = TimeCurrent();
   if(to < from) to = from;
   // Fail closed: if history cannot be read, treat the cap as already hit.
   if(!HistorySelect(from, to)) return MathMax(InpMaxTradesPerDay, 0);
   int n = 0;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      if((long)HistoryDealGetInteger(ticket, DEAL_MAGIC) != InpMagic) continue;
      long entry = (long)HistoryDealGetInteger(ticket, DEAL_ENTRY);
      if(entry == DEAL_ENTRY_IN || entry == DEAL_ENTRY_INOUT)
         n++;
     }
   return n;
  }
int TradesOpenedToday()
  {
   int today = DayIdOf(TimeCurrent());
   if(gEntriesDayId != today)
     {
      gEntriesToday = 0;
      gEntriesDayId = today;
     }
   int fromHistory = CountEntryDealsToday();
   if(fromHistory > gEntriesToday) gEntriesToday = fromHistory;
   return gEntriesToday;
  }
bool DayTradeCapHit()
  {
   if(InpMaxTradesPerDay <= 0) return false;
   return TradesOpenedToday() >= InpMaxTradesPerDay;
  }
void OpenTrade(const ENUM_ORDER_TYPE type)
  {
   // Website OFF stops new orders only. Management above still runs.
   if(!WebNewTradesAllowed()) return;
   if(DayStopHit()) return;
   if(DayTradeCapHit()) return;
   if(!DirectionAllowed(type)) return;
   double vol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double price = (type == ORDER_TYPE_BUY) ? SymbolInfoDouble(_Symbol, SYMBOL_ASK)
                                           : SymbolInfoDouble(_Symbol, SYMBOL_BID);
   int    digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double tickSize = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   if(vol <= 0 || price <= 0) return;
   double margin = 0;
   if(!OrderCalcMargin(type, _Symbol, vol, price, margin) || margin <= 0)
     { Print("OrderCalcMargin failed, err=", GetLastError()); return; }
   double sl = 0, tp = 0, slDist = 0, tpDist = 0;
   // ATR / swing SL is the per-trade stop (legacy margin % SL stays off by default).
   if(!ComputeAtrStop(type, price, sl))
     { Print("SKIPPED: could not compute ATR/swing SL"); return; }
   slDist = MathAbs(price - sl);
   if(InpStopLossMarginPct > 0)
     {
      double alt = MoneyToPriceDistance(margin * InpStopLossMarginPct / 100.0, vol, true);
      if(alt > 0)
        {
         double slM = (type == ORDER_TYPE_BUY) ? (price - alt) : (price + alt);
         // If both are set, keep the tighter stop.
         if(type == ORDER_TYPE_BUY) sl = MathMax(sl, slM);
         else sl = MathMin(sl, slM);
         slDist = MathAbs(price - sl);
        }
     }
   if(InpTakeProfitMarginPct > 0)
     {
      tpDist = MoneyToPriceDistance(margin * InpTakeProfitMarginPct / 100.0, vol, false);
      if(tpDist <= 0) return;
      tp = (type == ORDER_TYPE_BUY) ? (price + tpDist) : (price - tpDist);
     }
   if(tickSize > 0)
     {
      if(sl > 0) sl = MathRound(sl / tickSize) * tickSize;
      if(tp > 0) tp = MathRound(tp / tickSize) * tickSize;
     }
   if(sl > 0) sl = NormalizeDouble(sl, digits);
   if(tp > 0) tp = NormalizeDouble(tp, digits);
   double minDist = SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * _Point;
   bool slTooClose = (slDist < minDist || sl <= 0);
   bool buySlBad = (type == ORDER_TYPE_BUY && sl >= price);
   bool sellSlBad = (type == ORDER_TYPE_SELL && sl <= price);
   bool tpBad = (tpDist > 0 && (tpDist < minDist || tp <= 0));
   if(slTooClose || buySlBad || sellSlBad || tpBad)
     { Print("SKIPPED: SL/TP vs broker min stop distance"); return; }
   if(DayStopHit()) return;
   if(!DirectionAllowed(type)) return;
   bool ok = (type == ORDER_TYPE_BUY) ? trade.Buy(vol, _Symbol, 0, sl, tp, "BoomCrashTrendEA")
                                      : trade.Sell(vol, _Symbol, 0, sl, tp, "BoomCrashTrendEA");
   if(ok)
     {
      gSpikeCount = 0;
      gCountedTicket = trade.ResultOrder();
      int today = DayIdOf(TimeCurrent());
      if(gEntriesDayId != today) { gEntriesToday = 0; gEntriesDayId = today; }
      gEntriesToday++;
     }
   PrintFormat("%s %s vol=%.2f margin=%.2f SL=%.5f spikes-to-close=%d -> %s (%d)",
               EnumToString(type), _Symbol, vol, margin, sl, InpSpikesToClose,
               ok ? "OK" : "FAILED", trade.ResultRetcode());
  }
//+------------------------------------------------------------------+
double MedianAbsMoves()
  {
   int n = gMoveCount;
   if(n <= 0) return 0;
   double tmp[];
   ArrayResize(tmp, n);
   for(int i = 0; i < n; i++) tmp[i] = gMoves[i];
   ArraySort(tmp);
   if(n % 2) return tmp[n / 2];
   return 0.5 * (tmp[n / 2 - 1] + tmp[n / 2]);
  }
//+------------------------------------------------------------------+
//| Count a Boom-up / Crash-down tick jump > X times median move.    |
void ManageSpikeCount()
  {
   double price = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   if(price <= 0) return;
   int cap = ArraySize(gMoves);
   if(cap < 5) return;
   if(gLastPrice > 0)
     {
      double move = price - gLastPrice;
      gMoves[gMovePos] = MathAbs(move);
      gMovePos = (gMovePos + 1) % cap;
      if(gMoveCount < cap) gMoveCount++;
      if(gMoveCount >= cap && InpSpikesToClose > 0 && InpSpikeTickMult > 0)
        {
         ulong ticket = 0;
         ENUM_POSITION_TYPE pt = POSITION_TYPE_BUY;
         for(int i = PositionsTotal() - 1; i >= 0; i--)
           {
            ulong t = PositionGetTicket(i);
            if(t == 0) continue;
            if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
            ticket = t;
            pt = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
            break;
           }
         if(ticket != 0)
           {
            if(ticket != gCountedTicket) { gCountedTicket = ticket; gSpikeCount = 0; }
            double med = MedianAbsMoves();
            bool buySpike = (pt == POSITION_TYPE_BUY && move > InpSpikeTickMult * med);
            bool sellSpike = (pt == POSITION_TYPE_SELL && move < -InpSpikeTickMult * med);
            bool isSpike = (med > 0 && (buySpike || sellSpike));
            if(isSpike)
              {
               gSpikeCount++;
               PrintFormat("Spike %d/%d on %s move=%.5f med=%.5f", gSpikeCount, InpSpikesToClose, _Symbol, move, med);
               // Need position selected to read profit (PositionGetTicket already selected it).
               double pl = PositionGetDouble(POSITION_PROFIT);
               double k1 = 0, k2 = 0;
               bool haveK = Get(hStoch, 1, k1) && Get(hStoch, 2, k2);
               bool atExitBuy = (pt == POSITION_TYPE_BUY && k1 >= InpBuyExitStoch);
               bool atExitSell = (pt == POSITION_TYPE_SELL && k1 <= InpSellExitStoch);
               bool atExit = (haveK && (atExitBuy || atExitSell));
               bool turnedBuy = (pt == POSITION_TYPE_BUY && k1 < k2);
               bool turnedSell = (pt == POSITION_TYPE_SELL && k1 > k2);
               bool turned = (haveK && (turnedBuy || turnedSell));
               bool fading  = atExit || turned;
               bool closeNow = false;
               string why = "";
               // Any spike: in profit and last closed %K already at the exit level.
               if(pl > 0 && atExit)
                 { closeNow = true; why = "in-profit spike at stoch exit"; }
               // After the first spike, next spike if %K is at the exit or turned against the trade.
               else if(gSpikeCount >= 2 && fading)
                 { closeNow = true; why = "spike with fading stoch"; }
               // Always close on the Nth (default 4th) directional spike.
               else if(gSpikeCount >= InpSpikesToClose)
                 { closeNow = true; why = "hard spike cap"; }
               if(closeNow)
                 {
                  if(!trade.PositionClose(ticket))
                     Print("Spike-count close failed, ticket ", ticket, " err ", GetLastError());
                  else
                     PrintFormat("Closed ticket %I64u after %d spikes (%s, k=%.1f pl=%.2f)",
                                 ticket, gSpikeCount, why, k1, pl);
                  gSpikeCount = 0; gCountedTicket = 0;
                 }
              }
           }
         else
           { gSpikeCount = 0; gCountedTicket = 0; }
        }
     }
   gLastPrice = price;
  }
//+------------------------------------------------------------------+
void ManageMaxHold()
  {
   if(InpMaxHoldMinutes <= 0) return;
   datetime now = TimeCurrent();
   long maxSec = (long)InpMaxHoldMinutes * 60;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      datetime opened = (datetime)PositionGetInteger(POSITION_TIME);
      if(now - opened < maxSec) continue;
      if(!trade.PositionClose(t))
         Print("Max-hold close failed, ticket ", t, " err ", GetLastError());
      else
         PrintFormat("Closed ticket %I64u at max hold %d min", t, InpMaxHoldMinutes);
      if(t == gCountedTicket) { gSpikeCount = 0; gCountedTicket = 0; }
     }
  }
//+------------------------------------------------------------------+
void ManageTrailing()
  {
   if(!InpUseTrailing || InpTrailActivateMarginPct <= 0) return;
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double tickSize = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double minDist = SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * _Point;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      ENUM_POSITION_TYPE pt = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      double vol  = PositionGetDouble(POSITION_VOLUME);
      double open = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl   = PositionGetDouble(POSITION_SL);
      double tp   = PositionGetDouble(POSITION_TP);
      double pl   = PositionGetDouble(POSITION_PROFIT);
      ENUM_ORDER_TYPE ot = (pt == POSITION_TYPE_BUY) ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
      double margin = 0;
      if(!OrderCalcMargin(ot, _Symbol, vol, open, margin) || margin <= 0) continue;
      if(pl < margin * InpTrailActivateMarginPct / 100.0) continue;
      double bufDist = MoneyToPriceDistance(margin * InpTrailBufferMarginPct   / 100.0, vol, false);
      double trlDist = MoneyToPriceDistance(margin * InpTrailDistanceMarginPct / 100.0, vol, false);
      if(bufDist < 0 || trlDist <= 0) continue;
      double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
      double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      double desired, price;
      if(pt == POSITION_TYPE_BUY)
        {
         price = bid;
         desired = MathMax(open + bufDist, price - trlDist);
         if(minDist > 0 && price - desired < minDist) desired = price - minDist;
         if(desired >= price || desired <= 0) continue;
         if(sl > 0 && desired <= sl) continue;
        }
      else
        {
         price = ask;
         desired = MathMin(open - bufDist, price + trlDist);
         if(minDist > 0 && desired - price < minDist) desired = price + minDist;
         if(desired <= price) continue;
         if(sl > 0 && desired >= sl) continue;
        }
      if(tickSize > 0) desired = MathRound(desired / tickSize) * tickSize;
      desired = NormalizeDouble(desired, digits);
      if(desired == sl) continue;
      if(!trade.PositionModify(ticket, desired, tp))
         Print("Trail PositionModify failed, ticket ", ticket, " err ", GetLastError());
     }
  }
//+------------------------------------------------------------------+
void ManageTradeLossStop()
  {
   if(InpTradeLossStopUSD <= 0) return;
   if(DayAlreadyStopped()) return;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      double pl = PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
      if(pl > -InpTradeLossStopUSD) continue;
      if(!trade.PositionClose(t))
         Print("Trade-loss stop close failed, ticket ", t, " err ", GetLastError());
      else
         PrintFormat("Closed ticket %I64u at P/L %.2f (single-trade loss stop %.2f)", t, pl, InpTradeLossStopUSD);
      if(t == gCountedTicket) { gSpikeCount = 0; gCountedTicket = 0; }
      CloseAllMagicPositions("single-trade loss stop");
      MarkDayStopped(DayIdOf(TimeCurrent()), "single-trade loss stop");
      return;
     }
  }
datetime lastStochExitBar = 0;
void ManageStochExit()
  {
   datetime bt = iTime(_Symbol, InpEntryTF, 0);
   if(bt == 0 || bt == lastStochExitBar) return;
   lastStochExitBar = bt;
   double k;
   if(!Get(hStoch, 1, k)) return;   // last closed entry-TF bar
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      datetime opened = (datetime)PositionGetInteger(POSITION_TIME);
      if(opened >= bt) continue;    // opened on this new bar; wait for a later close
      ENUM_POSITION_TYPE pt = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      bool hitBuy = (pt == POSITION_TYPE_BUY && k >= InpBuyExitStoch);
      bool hitSell = (pt == POSITION_TYPE_SELL && k <= InpSellExitStoch);
      bool hit = (hitBuy || hitSell);
      if(!hit) continue;
      if(!trade.PositionClose(t))
         Print("Stoch exit failed, ticket ", t, " err ", GetLastError());
      else
         PrintFormat("Stoch exit ticket %I64u %s k=%.1f", t, _Symbol, k);
      if(t == gCountedTicket) { gSpikeCount = 0; gCountedTicket = 0; }
     }
  }
void MonitorPositions()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      ENUM_POSITION_TYPE pt = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      double vol = PositionGetDouble(POSITION_VOLUME);
      double open = PositionGetDouble(POSITION_PRICE_OPEN);
      double margin = 0;
      if(!OrderCalcMargin(pt == POSITION_TYPE_BUY ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, _Symbol, vol, open, margin) || margin <= 0)
         continue;
      double pl = PositionGetDouble(POSITION_PROFIT);
      double posSl = PositionGetDouble(POSITION_SL);
      double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
      double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      bool hitSL = false;
      if(posSl > 0)
        {
         if(pt == POSITION_TYPE_BUY  && bid <= posSl) hitSL = true;
         if(pt == POSITION_TYPE_SELL && ask >= posSl) hitSL = true;
        }
      if(!hitSL && InpStopLossMarginPct > 0)
         hitSL = (pl <= -margin * InpStopLossMarginPct / 100.0);
      bool hitTP = (InpTakeProfitMarginPct > 0 && pl >= margin * InpTakeProfitMarginPct / 100.0);
      if(hitSL || hitTP)
        {
         if(!trade.PositionClose(t)) Print("Backup close failed, ticket ", t, " err ", GetLastError());
         else PrintFormat("Backup close ticket %I64u at P/L %.2f", t, pl);
         if(t == gCountedTicket) { gSpikeCount = 0; gCountedTicket = 0; }
        }
     }
  }
//+------------------------------------------------------------------+
void OnTick()
  {
   if(DayStopHit()) return;     // hard daily caps every tick (close all + block)
   ManageSpikeCount();          // 1-5 directional tick-spikes (fade / in-profit / hard 5th)
   ManageMaxHold();             // close at 45 minutes
   ManageTrailing();            // optional, default off
   MonitorPositions();          // backup: close if bid/ask crosses the placed ATR SL
   ManageTradeLossStop();       // disabled by default (InpTradeLossStopUSD=0)
   ManageStochExit();           // M5 closed %K >=90 (buy) or <=10 (sell)
   if(DayStopHit()) return;
   if(DayTradeCapHit()) return; // already opened InpMaxTradesPerDay entries today

   if(InpNewBarOnly)
     {
      datetime bt = iTime(_Symbol, InpEntryTF, 0);
      if(bt == 0 || bt == lastBar) return;
      lastBar = bt;
     }
   if(InpOnePositionPerSymbol && HasPosition()) return;
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) return;

   int t1 = TrendOn(1), t2 = TrendOn(2);
   if(t1 == 0 || t1 != t2) return;
   if(!StrongTrend(t1)) return;

   if(isBoom && t1 > 0)
     {
      if(!StochEntry(+1)) return;
      if(InpRequireEntryAlignment)
        { double f, m; if(!Get(hEmaF[0], 1, f) || !Get(hEmaM[0], 1, m) || f <= m) return; }
      if(InpRequireEntryCross && !EntryCross(+1)) return;
      OpenTrade(ORDER_TYPE_BUY);
     }
   else if(isCrash && t1 < 0)
     {
      if(!StochEntry(-1)) return;
      if(InpRequireEntryAlignment)
        { double f, m; if(!Get(hEmaF[0], 1, f) || !Get(hEmaM[0], 1, m) || f >= m) return; }
      if(InpRequireEntryCross && !EntryCross(-1)) return;
      OpenTrade(ORDER_TYPE_SELL);
     }
  }
//+------------------------------------------------------------------+

string WebAllowName()
  {
   return "BCWeb_" + IntegerToString(InpMagic) + "_Allow";
  }
string WebPostedFile()
  {
   return "Crash600Web_" + IntegerToString(InpMagic) + "_sent.txt";
  }
string WebBotId()
  {
   string id = InpBotId;
   StringTrimLeft(id);
   StringTrimRight(id);
   return id;
  }
string WebBase()
  {
   string u = InpWebUrl;
   StringTrimLeft(u);
   StringTrimRight(u);
   while(StringLen(u) > 0)
     {
      string last = StringSubstr(u, StringLen(u) - 1, 1);
      if(last != "/") break;
      u = StringSubstr(u, 0, StringLen(u) - 1);
     }
   return u;
  }
bool WebConfigured()
  {
   if(StringLen(WebBase()) < 8) return false;
   if(StringLen(InpBotKey) < 8) return false;
   return true;
  }
bool WebNewTradesAllowed()
  {
   return gWebAllowNew;
  }
//+------------------------------------------------------------------+
string JsonEscape(string s)
  {
   string out = "";
   int n = StringLen(s);
   for(int i = 0; i < n; i++)
     {
      ushort ch = StringGetCharacter(s, i);
      if(ch == 92) { out += "\\\\"; continue; }
      if(ch == 34) { out += "\\\""; continue; }
      if(ch < 32) { out += " "; continue; }
      out += ShortToString(ch);
     }
   return out;
  }
string JsonStr(const string s)
  {
   return "\"" + JsonEscape(s) + "\"";
  }
string JsonNum(const double value, const int digits)
  {
   int d = digits;
   if(d < 0) d = 0;
   if(d > 8) d = 8;
   double x = NormalizeDouble(value, d);
   bool neg = (x < 0.0);
   if(neg) x = -x;
   double scale = 1.0;
   for(int i = 0; i < d; i++) scale *= 10.0;
   long iv = (long)MathFloor(x * scale + 0.5);
   if(iv < 0) iv = -iv;
   string s = IntegerToString(iv);
   if(d == 0)
     {
      if(neg && iv != 0) return "-" + s;
      return s;
     }
   while(StringLen(s) <= d) s = "0" + s;
   int len = StringLen(s);
   string whole = StringSubstr(s, 0, len - d);
   string frac = StringSubstr(s, len - d);
   s = whole + "." + frac;
   if(neg && iv != 0) s = "-" + s;
   return s;
  }
string ServerTimeToIso(const datetime serverTime)
  {
   long serverMinusGmt = (long)TimeCurrent() - (long)TimeGMT();
   datetime gmt = (datetime)((long)serverTime - serverMinusGmt);
   MqlDateTime dt;
   TimeToStruct(gmt, dt);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ",
                       dt.year, dt.mon, dt.day, dt.hour, dt.min, dt.sec);
  }
string DealReasonText(const long reason)
  {
   if(reason == DEAL_REASON_SL) return "stop loss";
   if(reason == DEAL_REASON_TP) return "take profit";
   if(reason == DEAL_REASON_SO) return "stop out";
   if(reason == DEAL_REASON_EXPERT) return "expert";
   if(reason == DEAL_REASON_CLIENT) return "client";
   if(reason == DEAL_REASON_MOBILE) return "mobile";
   if(reason == DEAL_REASON_WEB) return "web";
   if(reason == DEAL_REASON_ROLLOVER) return "rollover";
   if(reason == DEAL_REASON_VMARGIN) return "margin";
   if(reason == DEAL_REASON_SPLIT) return "split";
   return "other";
  }
//+------------------------------------------------------------------+
bool WebWasPosted(const ulong ticket)
  {
   for(int i = 0; i < gWebPostedN; i++)
     {
      if(gWebPosted[i] == ticket) return true;
     }
   return false;
  }
bool WebInQueue(const ulong ticket)
  {
   for(int i = 0; i < gWebQueueN; i++)
     {
      if(gWebQueue[i] == ticket) return true;
     }
   return false;
  }
void WebAppendPostedFile(const ulong ticket)
  {
   string name = WebPostedFile();
   int handle = FileOpen(name, FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_COMMON);
   if(handle == INVALID_HANDLE)
     {
      handle = FileOpen(name, FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_COMMON);
      if(handle == INVALID_HANDLE) return;
     }
   FileSeek(handle, 0, SEEK_END);
   FileWriteString(handle, IntegerToString((long)ticket) + "\r\n");
   FileClose(handle);
  }
void WebRememberPosted(const ulong ticket)
  {
   if(ticket == 0) return;
   if(WebWasPosted(ticket)) return;
   if(gWebPostedN >= 2000)
     {
      for(int i = 0; i < gWebPostedN - 1; i++) gWebPosted[i] = gWebPosted[i + 1];
      gWebPosted[gWebPostedN - 1] = ticket;
     }
   else
     {
      ArrayResize(gWebPosted, gWebPostedN + 1);
      gWebPosted[gWebPostedN] = ticket;
      gWebPostedN++;
     }
   WebAppendPostedFile(ticket);
  }
void WebLoadPostedFile()
  {
   string name = WebPostedFile();
   int handle = FileOpen(name, FILE_READ|FILE_TXT|FILE_ANSI|FILE_COMMON);
   if(handle == INVALID_HANDLE) return;
   ulong tmp[];
   int n = 0;
   while(!FileIsEnding(handle))
     {
      string line = FileReadString(handle);
      StringTrimLeft(line);
      StringTrimRight(line);
      if(StringLen(line) < 1) continue;
      ulong ticket = (ulong)StringToInteger(line);
      if(ticket == 0) continue;
      ArrayResize(tmp, n + 1);
      tmp[n] = ticket;
      n++;
     }
   FileClose(handle);
   int start = 0;
   if(n > 2000) start = n - 2000;
   gWebPostedN = n - start;
   ArrayResize(gWebPosted, gWebPostedN);
   for(int i = start; i < n; i++) gWebPosted[i - start] = tmp[i];
  }
void WebQueueDeal(const ulong ticket)
  {
   if(ticket == 0) return;
   if(WebWasPosted(ticket)) return;
   if(WebInQueue(ticket)) return;
   if(HistoryDealSelect(ticket))
     {
      if((long)HistoryDealGetInteger(ticket, DEAL_MAGIC) != InpMagic) return;
      long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
      bool isOut = (entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_INOUT || entry == DEAL_ENTRY_OUT_BY);
      if(!isOut) return;
     }
   if(gWebQueueN >= 100) return;
   ArrayResize(gWebQueue, gWebQueueN + 1);
   gWebQueue[gWebQueueN] = ticket;
   gWebQueueN++;
  }
//+------------------------------------------------------------------+
void WebLogFail(const string url)
  {
   datetime now = TimeCurrent();
   if(now - gWebLastLog < 60) return;
   gWebLastLog = now;
   int err = GetLastError();
   if(err == 4014 || err == 4060)
     {
      Print("WebRequest blocked. Open the Tools menu, then Options, then Expert Advisors. Tick Allow WebRequest for listed URL and add: ", WebBase());
      return;
     }
   Print("Website unreachable (error ", err, "). The bot keeps its last on/off choice and keeps its own trading rules. ", url);
  }
void WebLogHttp(const string url, const int code)
  {
   datetime now = TimeCurrent();
   if(now - gWebLastLog < 60) return;
   gWebLastLog = now;
   if(code == 401)
     {
      Print("Website rejected the bot secret key. Copy the key from the website Settings page into the Bot secret key input.");
      return;
     }
   Print("Website answered ", code, " for ", url, ". The bot keeps its last on/off choice.");
  }
bool WebCall(const string method, const string path, const string body, string &response, int &status)
  {
   response = "";
   status = -1;
   string url = WebBase() + path;
   string headers = "Content-Type: application/json\r\n";
   headers += "X-Bot-Key: " + InpBotKey + "\r\n";
   uchar raw[];
   char data[];
   char result[];
   string respHeaders = "";
   if(StringLen(body) > 0)
     {
      StringToCharArray(body, raw, 0, WHOLE_ARRAY, CP_UTF8);
      int n = ArraySize(raw);
      if(n > 0 && raw[n - 1] == 0) n--;
      ArrayResize(data, n);
      for(int i = 0; i < n; i++) data[i] = (char)raw[i];
     }
   else
     {
      ArrayResize(data, 0);
     }
   ResetLastError();
   // 60 seconds is the longest this will wait. A free website host can be asleep
   // and need half a minute to wake. If the site is already awake, this returns
   // as soon as it answers. A failure does not change the saved on/off choice.
   int code = WebRequest(method, url, headers, 60000, data, result, respHeaders);
   status = code;
   if(code == -1)
     {
      WebLogFail(url);
      return false;
     }
   int rn = ArraySize(result);
   if(rn > 0)
     {
      uchar out[];
      ArrayResize(out, rn);
      for(int i = 0; i < rn; i++) out[i] = (uchar)result[i];
      response = CharArrayToString(out, 0, rn, CP_UTF8);
     }
   if(code < 200 || code >= 300)
     {
      WebLogHttp(url, code);
      return false;
     }
   if(StringLen(respHeaders) < 0) return false;
   return true;
  }
//+------------------------------------------------------------------+
void WebApplyControl(const string body)
  {
   string s = body;
   StringToLower(s);
   StringReplace(s, " ", "");
   StringReplace(s, "\r", "");
   StringReplace(s, "\n", "");
   StringReplace(s, "\t", "");
   int atFalse = StringFind(s, "\"trading_enabled\":false");
   int atTrue = StringFind(s, "\"trading_enabled\":true");
   if(atTrue < 0 && atFalse < 0) return;
   bool allow = true;
   if(atFalse >= 0 && (atTrue < 0 || atFalse < atTrue)) allow = false;
   bool changed = (!gWebKnown || allow != gWebAllowNew);
   gWebAllowNew = allow;
   gWebKnown = true;
   GlobalVariableSet(WebAllowName(), allow ? 1.0 : 0.0);
   if(!changed) return;
   if(allow) Print("Website switch: ON. New trades allowed.");
   else Print("Website switch: OFF. No new trades. Open trades are still managed.");
  }
bool WebPollControl()
  {
   string resp = "";
   int status = 0;
   bool ok = WebCall("GET", "/api/ea/control?bot_id=" + WebBotId(), "", resp, status);
   if(!ok) return false;
   WebApplyControl(resp);
   return true;
  }
string WebPositionsJson()
  {
   string s = "[";
   bool first = true;
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      if(!first) s += ",";
      first = false;
      string sym = PositionGetString(POSITION_SYMBOL);
      int symDigits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(symDigits <= 0) symDigits = digits;
      if(symDigits <= 0) symDigits = 2;
      long ptype = PositionGetInteger(POSITION_TYPE);
      string side = "buy";
      if(ptype != POSITION_TYPE_BUY) side = "sell";
      datetime opened = (datetime)PositionGetInteger(POSITION_TIME);
      s += "{\"ticket\":" + IntegerToString((long)ticket);
      s += ",\"symbol\":" + JsonStr(sym);
      s += ",\"side\":" + JsonStr(side);
      s += ",\"volume\":" + JsonNum(PositionGetDouble(POSITION_VOLUME), 2);
      s += ",\"price_open\":" + JsonNum(PositionGetDouble(POSITION_PRICE_OPEN), symDigits);
      s += ",\"sl\":" + JsonNum(PositionGetDouble(POSITION_SL), symDigits);
      s += ",\"tp\":" + JsonNum(PositionGetDouble(POSITION_TP), symDigits);
      s += ",\"time\":" + JsonStr(ServerTimeToIso(opened));
      s += ",\"profit\":" + JsonNum(PositionGetDouble(POSITION_PROFIT), 2);
      s += ",\"swap\":" + JsonNum(PositionGetDouble(POSITION_SWAP), 2);
      s += "}";
     }
   s += "]";
   return s;
  }
string WebHeartbeatJson()
  {
   double pnl = DailyPnL();
   double loss = DailyGrossLossClosed() + DailyFloatingLoss();
   bool stopped = DayAlreadyStopped();
   int entries = TradesOpenedToday();
   string s = "{\"ea\":" + JsonStr("Crash 600 V2.00 Web");
   s += ",\"bot_id\":" + JsonStr(WebBotId());
   s += ",\"balance\":" + JsonNum(AccountInfoDouble(ACCOUNT_BALANCE), 2);
   s += ",\"equity\":" + JsonNum(AccountInfoDouble(ACCOUNT_EQUITY), 2);
   s += ",\"margin\":" + JsonNum(AccountInfoDouble(ACCOUNT_MARGIN), 2);
   s += ",\"margin_free\":" + JsonNum(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2);
   s += ",\"currency\":" + JsonStr(AccountInfoString(ACCOUNT_CURRENCY));
   s += ",\"login\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   s += ",\"server\":" + JsonStr(AccountInfoString(ACCOUNT_SERVER));
   s += ",\"company\":" + JsonStr(AccountInfoString(ACCOUNT_COMPANY));
   s += ",\"name\":" + JsonStr(AccountInfoString(ACCOUNT_NAME));
   s += ",\"symbol\":" + JsonStr(_Symbol);
   s += ",\"magic\":" + IntegerToString(InpMagic);
   s += ",\"daily_pnl\":" + JsonNum(pnl, 2);
   s += ",\"daily_loss\":" + JsonNum(loss, 2);
   s += ",\"profit_cap\":" + JsonNum(InpDailyProfitTarget, 2);
   s += ",\"loss_cap\":" + JsonNum(InpDailyGrossLossLimit, 2);
   s += ",\"entries_today\":" + IntegerToString(entries);
   s += ",\"max_trades\":" + IntegerToString(InpMaxTradesPerDay);
   s += ",\"day_stopped\":";
   if(stopped) s += "true";
   else s += "false";
   s += ",\"positions\":" + WebPositionsJson();
   s += "}";
   return s;
  }
bool WebSendHeartbeat()
  {
   string resp = "";
   int status = 0;
   string body = WebHeartbeatJson();
   bool ok = WebCall("POST", "/api/ea/heartbeat", body, resp, status);
   if(!ok) return false;
   return true;
  }
//+------------------------------------------------------------------+
int WebDealJson(const ulong deal, string &json)
  {
   json = "";
   if(!HistoryDealSelect(deal)) return -1;
   if((long)HistoryDealGetInteger(deal, DEAL_MAGIC) != InpMagic) return 0;
   long entry = HistoryDealGetInteger(deal, DEAL_ENTRY);
   bool isOut = false;
   if(entry == DEAL_ENTRY_OUT) isOut = true;
   if(entry == DEAL_ENTRY_INOUT) isOut = true;
   if(entry == DEAL_ENTRY_OUT_BY) isOut = true;
   if(!isOut) return 0;

   ulong posId = (ulong)HistoryDealGetInteger(deal, DEAL_POSITION_ID);
   string symbol = HistoryDealGetString(deal, DEAL_SYMBOL);
   double closePrice = HistoryDealGetDouble(deal, DEAL_PRICE);
   double volume = HistoryDealGetDouble(deal, DEAL_VOLUME);
   double profit = HistoryDealGetDouble(deal, DEAL_PROFIT);
   double swap = HistoryDealGetDouble(deal, DEAL_SWAP);
   double commission = HistoryDealGetDouble(deal, DEAL_COMMISSION);
   datetime closeTime = (datetime)HistoryDealGetInteger(deal, DEAL_TIME);
   long reason = HistoryDealGetInteger(deal, DEAL_REASON);
   string comment = HistoryDealGetString(deal, DEAL_COMMENT);
   long dealType = HistoryDealGetInteger(deal, DEAL_TYPE);
   long magic = HistoryDealGetInteger(deal, DEAL_MAGIC);

   string side = "buy";
   if(dealType == DEAL_TYPE_BUY) side = "sell";
   datetime openTime = closeTime;
   double openPrice = closePrice;

   datetime from = closeTime - 5 * 24 * 60 * 60;
   if(HistorySelect(from, closeTime + 60))
     {
      int total = HistoryDealsTotal();
      for(int i = 0; i < total; i++)
        {
         ulong t = HistoryDealGetTicket(i);
         if(t == 0) continue;
         if(t == deal) continue;
         if((ulong)HistoryDealGetInteger(t, DEAL_POSITION_ID) != posId) continue;
         long en = HistoryDealGetInteger(t, DEAL_ENTRY);
         bool isIn = false;
         if(en == DEAL_ENTRY_IN) isIn = true;
         if(en == DEAL_ENTRY_INOUT) isIn = true;
         if(!isIn) continue;
         openTime = (datetime)HistoryDealGetInteger(t, DEAL_TIME);
         openPrice = HistoryDealGetDouble(t, DEAL_PRICE);
         long ot = HistoryDealGetInteger(t, DEAL_TYPE);
         if(ot == DEAL_TYPE_BUY) side = "buy";
         if(ot == DEAL_TYPE_SELL) side = "sell";
         commission += HistoryDealGetDouble(t, DEAL_COMMISSION);
         swap += HistoryDealGetDouble(t, DEAL_SWAP);
         profit += HistoryDealGetDouble(t, DEAL_PROFIT);
         break;
        }
     }

   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
   if(digits <= 0) digits = 5;
   int dur = (int)(closeTime - openTime);
   if(dur < 0) dur = 0;
   if(StringLen(comment) > 80) comment = StringSubstr(comment, 0, 80);

   json = "{\"deal_ticket\":" + IntegerToString((long)deal);
   json += ",\"bot_id\":" + JsonStr(WebBotId());
   json += ",\"position_id\":" + IntegerToString((long)posId);
   json += ",\"symbol\":" + JsonStr(symbol);
   json += ",\"side\":" + JsonStr(side);
   json += ",\"volume\":" + JsonNum(volume, 2);
   json += ",\"open_time\":" + JsonStr(ServerTimeToIso(openTime));
   json += ",\"close_time\":" + JsonStr(ServerTimeToIso(closeTime));
   json += ",\"open_price\":" + JsonNum(openPrice, digits);
   json += ",\"close_price\":" + JsonNum(closePrice, digits);
   json += ",\"profit\":" + JsonNum(profit, 2);
   json += ",\"swap\":" + JsonNum(swap, 2);
   json += ",\"commission\":" + JsonNum(commission, 2);
   json += ",\"duration_sec\":" + IntegerToString(dur);
   json += ",\"exit_reason\":" + JsonStr(DealReasonText(reason));
   json += ",\"magic\":" + IntegerToString(magic);
   json += ",\"comment\":" + JsonStr(comment);
   json += "}";
   return 1;
  }
void WebScanClosedDeals()
  {
   if(gWebQueueN >= 80) return;
   int days = 10;
   if(gWebNeedBackfill) days = 180;
   datetime to = TimeCurrent() + 60;
   datetime from = to - (datetime)(days * 24 * 60 * 60);
   if(!HistorySelect(from, to)) return;
   bool added = false;
   int total = HistoryDealsTotal();
   for(int i = total - 1; i >= 0; i--)
     {
      if(gWebQueueN >= 80) return;
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      if((long)HistoryDealGetInteger(ticket, DEAL_MAGIC) != InpMagic) continue;
      long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
      bool isOut = false;
      if(entry == DEAL_ENTRY_OUT) isOut = true;
      if(entry == DEAL_ENTRY_INOUT) isOut = true;
      if(entry == DEAL_ENTRY_OUT_BY) isOut = true;
      if(!isOut) continue;
      int before = gWebQueueN;
      WebQueueDeal(ticket);
      if(gWebQueueN > before) added = true;
     }
   if(!added) gWebNeedBackfill = false;
  }
bool WebFlushDeals()
  {
   WebScanClosedDeals();
   if(gWebQueueN <= 0) return true;

   string parts[];
   ulong tickets[];
   int nParts = 0;
   ulong keep[];
   int nKeep = 0;

   for(int i = 0; i < gWebQueueN; i++)
     {
      ulong ticket = gWebQueue[i];
      if(nParts >= 5)
        {
         ArrayResize(keep, nKeep + 1);
         keep[nKeep] = ticket;
         nKeep++;
         continue;
        }
      string one = "";
      int built = WebDealJson(ticket, one);
      if(built < 0)
        {
         ArrayResize(keep, nKeep + 1);
         keep[nKeep] = ticket;
         nKeep++;
         continue;
        }
      if(built == 0)
        {
         WebRememberPosted(ticket);
         continue;
        }
      if(StringLen(one) < 2)
        {
         ArrayResize(keep, nKeep + 1);
         keep[nKeep] = ticket;
         nKeep++;
         continue;
        }
      ArrayResize(parts, nParts + 1);
      ArrayResize(tickets, nParts + 1);
      parts[nParts] = one;
      tickets[nParts] = ticket;
      nParts++;
     }

   if(nParts == 0)
     {
      ArrayResize(gWebQueue, nKeep);
      for(int i = 0; i < nKeep; i++) gWebQueue[i] = keep[i];
      gWebQueueN = nKeep;
      return true;
     }

   string body = "{\"bot_id\":" + JsonStr(WebBotId());
   body += ",\"magic\":" + IntegerToString(InpMagic);
   body += ",\"deals\":[";
   for(int i = 0; i < nParts; i++)
     {
      if(i > 0) body += ",";
      body += parts[i];
     }
   body += "]}";

   string resp = "";
   int status = 0;
   bool httpOk = WebCall("POST", "/api/ea/trades", body, resp, status);
   if(!httpOk)
     {
      int totalBack = nKeep + nParts;
      ArrayResize(gWebQueue, totalBack);
      for(int i = 0; i < nParts; i++) gWebQueue[i] = tickets[i];
      for(int i = 0; i < nKeep; i++) gWebQueue[nParts + i] = keep[i];
      gWebQueueN = totalBack;
      return false;
     }

   for(int i = 0; i < nParts; i++) WebRememberPosted(tickets[i]);
   ArrayResize(gWebQueue, nKeep);
   for(int i = 0; i < nKeep; i++) gWebQueue[i] = keep[i];
   gWebQueueN = nKeep;
   if(StringLen(resp) < 0) return false;
   return true;
  }
//+------------------------------------------------------------------+
void WebBridgeInit()
  {
   gWebAllowNew = true;
   gWebKnown = false;
   gWebFails = 0;
   gWebNextTry = 0;
   gWebQueueN = 0;
   gWebPostedN = 0;
   gWebNeedBackfill = true;
   string gv = WebAllowName();
   if(GlobalVariableCheck(gv))
     {
      double saved = GlobalVariableGet(gv);
      gWebAllowNew = (saved >= 0.5);
      gWebKnown = true;
     }
   WebLoadPostedFile();
   if(!WebConfigured())
     {
      Print("Web bridge idle: set Website URL and Bot secret key to link the dashboard. Trading continues with the bot's own rules.");
      return;
     }
   int sec = InpWebIntervalSec;
   if(sec < 10) sec = 10;
   if(sec > 15) sec = 15;
   EventSetTimer(sec);
   string allow = "ON (website not contacted yet, trading continues)";
   if(gWebKnown && gWebAllowNew) allow = "ON (saved)";
   if(gWebKnown && !gWebAllowNew) allow = "OFF (saved). No new trades. Open trades are still managed.";
   Print("Web bridge on. Bot id: ", WebBotId(), ". New trades: ", allow);
   Print("Allow WebRequest for this URL: ", WebBase());
  }
void OnTimer()
  {
   if(!WebConfigured()) return;
   datetime now = TimeCurrent();
   if(now < gWebNextTry) return;
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
     {
      gWebNextTry = now + 15;
      return;
     }
   bool ok = WebPollControl();
   if(ok) ok = WebSendHeartbeat();
   if(ok) ok = WebFlushDeals();
   if(ok)
     {
      gWebFails = 0;
      gWebNextTry = now;
      return;
     }
   gWebFails++;
   int wait = 15;
   if(gWebFails >= 3) wait = 30;
   if(gWebFails >= 8) wait = 60;
   gWebNextTry = now + wait;
  }
void OnTradeTransaction(const MqlTradeTransaction &trans,
                        const MqlTradeRequest &request,
                        const MqlTradeResult &result)
  {
   if(!WebConfigured()) return;
   if(trans.type != TRADE_TRANSACTION_DEAL_ADD) return;
   if(trans.deal == 0) return;
   if(request.magic == 0 && result.retcode == 999999) return;
   WebQueueDeal(trans.deal);
  }
//+------------------------------------------------------------------+
