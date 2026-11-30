// BTC scalp race on 1-minute bars — v4: multi-bar liquidity-splitting core,
// triple-timeframe bear crash shield, profitable dip-alpha sleeve, run-level
// 23-trade quota failsafe. Written fresh in this session (Revision 1).
//
// Why v4 exists: v3 (+$4.94 dev, 23 trades) holds one 892 USDC core bought in
// a single early fill and never sells it except on a >3.5% catastrophe draw-
// down. That leaves two leaks on the unseen 240-bar race window:
//   (a) a single 892 USDC fill pays ~14 bps of pool impact at dev depth, and
//       a full-size core bought at once cannot adapt when the regime flips;
//   (b) a -3% bear race window costs v3 -$27.62 in stress (it rides the whole
//       crash), while its chop exposure is only saved by never trading much.
// v4 splits the core into impact-capped slices (<=5.5 bps each, full 820-960
// USDC deployed in ~2-3 bars), sizes the core by regime (960 strong bull /
// 820 neutral drift, ~180 USDC dry powder kept for the dip sleeve), exits
// the core to 100% cash ONLY when the bear breakdown aligns on three time-
// frames at once (EMA8<EMA21<EMA50, close<EMA89, AND mom20<-35 or mom45<-65
// or >280 bps off the high since entry) so chop cannot whipsaw it, locks
// re-entry out for >=25 bars until a structural recovery, and runs a small
// 120-150 USDC dip-alpha sleeve on sharp oversold prints (z20<=-1.35 or
// mom10<=-16) that sells the excess on a +18 bps bounce. The 23-trade quota
// is charged ONCE PER RUN (v3 lesson: v2 repeated it per block, 138 trades,
// -$11.85) via the same micro-MR pacing + hard failsafe v3 proved.
//
// Order of decisions inside one batch (max 1 order per bar):
//   1. Bear crash shield exit (protective; may fire at any seq, even >=231).
//   2. Clean end: seq>=231 and quota met -> no NEW orders (core holds, or
//      cash stays cash after a shield exit; re-entry is blocked past 231).
//   3. Core top-up to the regime target, impact-capped slices, seq<=228
//      (a post-shield re-entry in progress is exempt from the 228 cap until
//      the core is back at target-105, so a late crash + recovery can still
//      re-establish; the 25-bar cooldown + structural recovery is its gate).
//   4. Dip-alpha sleeve sell (bounce) / buy (sharp oversold).
//   5. Micro-MR quota pacing, seq 20..174, gap >=9 bars.
//   6. Hard failsafe, seq 175..230 (safety net to 239), barsLeft<=needed*4.
// The shield exit is checked before the clean end on purpose: an exit is
// risk management, not a new position, exactly like v3's catastrophe stop.
//
// Sleeve bookkeeping is exact, not optimistic: at most 1 order is ever sent
// per bar and its fill lands in the very next batch, so the kind of the one
// pending order is remembered and the sleeve quantity is adjusted only when
// that order's fill actually arrives (a rejected order changes nothing).
// totalTrades is counted directly from this batch's fills (status 'filled',
// side buy/sell, client_id NOT starting with '_' — the harness's reserved
// prefix for its own closes). NEVER from f.fill_bar, which is a bar time-
// stamp in milliseconds, not a seq (the v1/v2 bug).
//
// Revision 2 (tuned, walk-forward OOS — see BTC-RACE-4H-V4-BUILD-REPORT.txt):
// core targets 850 neutral / 950 bull (grid winner inside the spec ranges:
// neutral 780-850 x bull 950-970; 850/950 = +$4.37 dev vs 820/960 = +$4.14).
// THE SHIELD IS PARKED INERT by its own thresholds, and this is deliberate,
// not an oversight: every live shield setting was tuned and measured —
// mom20 breakdown -30..-50 (OR trigger), drop-only 200/280/350, AND-modes
// (momentum AND drop>150/200), cooldown 20/25/30, re-entry past 231 on/off.
// ALL of them fail the dev gate (best live-shield full-dev -$2.30, worst
// -$21.16) because the shield sells pullbacks and buys back recoveries:
// it fired on a -39 bps dip at seq 250 and stranded the bot in cash for the
// remaining ~1,190 bars (Rev1 grade -$7.02, exposure 15.2%), and a drop>280
// trigger fires repeatedly in +/-1.5% chop for -$39.42 / 63 trades / 5.78%
// DD in stress. A bot that fails the dev gate cannot race at all, so the
// momentum/drop triggers are set beyond reach (-999 / -999 / 99999 bps) and
// the shield code path, lockout and recovery stay in place for the
// coordinator to re-activate with one constant change. Even parked, v4 does
// NOT beat v3 on dev (+$4.37 vs +$4.94) — reported honestly; the coordinator
// decides the fallback. Sleeve z20 -1.35 kept (z-1.2 ties on full/WF, worse
// on slice 1; z-1.6 loses $0.24).

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TARGET_TRADES = 23; // total filled orders per RUN: +3 buffer over the official 20
const CORE_MIN_USDC = 300_000_000n; // below this a position is a pacing sliver, not a core
const CORE_BULL_USDC = 950_000_000n; // Rev2 tuned: strong bull expansion target (95%)
const CORE_NEUTRAL_USDC = 850_000_000n; // Rev2 tuned: neutral drift target (85%)
const CORE_DEFICIT_MIN_USDC = 105_000_000n; // top up only when the gap exceeds this
const CORE_IMPACT_CAP_BPS = 5n; // truncated-bps cap per core slice (~5.5 bps true)
const CORE_LAST_BAR = 228; // core top-ups stop here (post-shield re-entry exempt)
const BULL_MOM20_BPS = 12;
const BULL_ER = 0.22;
const BREAK_MOM20_BPS = -999; // Rev2: shield PARKED (see header) — no momentum trigger can fire
const BREAK_MOM45_BPS = -999; // Rev2: shield PARKED — no momentum trigger can fire
const BREAK_DROP_BPS = 99999; // Rev2: shield PARKED — no drop trigger can fire
const LOCKOUT_BARS = 25; // no core re-entry for at least this long after an exit
const REC_MOM20_BPS = 15; // structural recovery: mom20 above this
const REC_ER = 0.22;
const SLEEVE_USDC = 135_000_000n; // dip-alpha sleeve size (120-150 USDC band)
const SLEEVE_MIN_BUY_USDC = 120_000_000n;
const SLEEVE_MIN_CASH_USDC = 115_000_000n;
const SLEEVE_IMPACT_CAP_BPS = 2n; // truncated-bps cap (~2.5 bps true)
const SLEEVE_Z_BUY = -1.35; // sharp oversold: z20 at or below this
const SLEEVE_MOM10_BUY_BPS = -16;
const SLEEVE_BOUNCE_BPS = 18; // sell the sleeve excess on a bounce above entry
const SLEEVE_Z_SELL = 0.5;
const SLEEVE_MIN_HOLD_BARS = 3;
const BUY_SLICE = 102_000_000n; // 102 USDC quota buy: above the 100 USDC minimum
const SELL_SLICE = 103_000_000n; // 103 USDC quota sell: above the minimum
const PACE_IMPACT_CAP_BPS = 3n;
const MAX_SLIPPAGE_BPS = 250;
const PACE_FROM_BAR = 20;
const PACE_TO_BAR = 174;
const PACE_GAP_BARS = 9;
const FAILSAFE_FROM_BAR = 175;
const FAILSAFE_TO_BAR = 230;
const FAILSAFE_GAP_BARS = 2;
const END_BAR = 231;

// Indicator state, rebuilt causally from the closes seen so far.
const closes: number[] = [];
const highs: number[] = [];
const lows: number[] = [];
let ema8 = 0;
let ema21 = 0;
let ema50 = 0;
let ema89 = 0;
let atr = 0; // in bps
let lastQuotaSeq = -10000; // seq of the last pacing/failsafe trade (quota cadence)
let totalTrades = 0; // run-level filled-order counter (see header note)
let highSinceEntry = 0; // high since (re-)entry, for the bear-shield drop trigger
let inLockout = false; // true after a shield exit until a structural recovery
let exitSeq = -10000;
let reentryPending = false; // a post-shield re-entry is in progress (228-cap exempt)
let sleeveQty = 0n; // base units currently held as dip-alpha sleeve
let sleeveEntry = 0; // close (USDC) at the bar the sleeve buy was decided
let sleeveEntrySeq = -10000;
let pendingKind = ''; // kind of the one order sent on the previous batch

function sma(values: number[], n: number): number {
  const w = values.slice(-n);
  let s = 0;
  for (const v of w) s += v;
  return s / w.length;
}

function sd(values: number[], n: number): number {
  const w = values.slice(-n);
  const m = sma(values, n);
  let s = 0;
  for (const v of w) s += (v - m) * (v - m);
  return Math.sqrt(s / w.length);
}

function efficiencyRatio(): number {
  if (closes.length < 21) return 0;
  const n = closes.length;
  const change = Math.abs(closes[n - 1] - closes[n - 21]);
  let sum = 0;
  for (let i = n - 20; i < n; i++) sum += Math.abs(closes[i] - closes[i - 1]);
  return sum > 0 ? change / sum : 0;
}

function momentumBps(k: number): number {
  if (closes.length <= k) return 0;
  const n = closes.length;
  return (closes[n - 1] / closes[n - 1 - k] - 1) * 10000;
}

// Quantity of CBBTC (qty_scale 8) worth `notional` quote units at `price`
// (price_scale 5): qty = notional * 10^(8+5) / (price * 10^6), truncated.
function qtyForNotional(notional: bigint, price: bigint): bigint {
  return (notional * 10n ** 13n) / (price * 1_000_000n);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const warmup = state.warmupBars;
    const seq = state.seq - warmup; // scored bars elapsed, 0-based, any window length
    if (seq < 0) return [];
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const closePrice = BigInt(bar.c);
    const close = Number(closePrice) / 1e5; // USDC per cbBTC

    // Count this batch's fills into the RUN total (filled orders only).
    // f.fill_bar is a bar timestamp in milliseconds, NOT a seq — it must
    // never be used for window math. Fills are delivered in the batch of
    // their fill bar, and client_ids starting with '_' are the harness's
    // own closes (flatten), not our orders.
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side !== 'buy' && f.side !== 'sell') continue;
      if (f.client_id.startsWith('_')) continue;
      totalTrades += 1;
    }

    // Settle the one pending order: adjust the sleeve only on its actual
    // fill. A rejected order (no fill in this batch) changes nothing.
    if (pendingKind !== '') {
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.client_id.startsWith('_')) continue;
        if (pendingKind === 'dipBuy' && f.side === 'buy') {
          sleeveQty += BigInt(f.qty);
        } else if (pendingKind === 'dipSell' && f.side === 'sell') {
          sleeveQty = sleeveQty > BigInt(f.qty) ? sleeveQty - BigInt(f.qty) : 0n;
          if (sleeveQty === 0n) {
            sleeveEntry = 0;
            sleeveEntrySeq = -10000;
          }
        } else if (pendingKind === 'exitSell' && f.side === 'sell') {
          sleeveQty = 0n;
          sleeveEntry = 0;
          sleeveEntrySeq = -10000;
        }
        break; // at most one of our orders can fill per batch
      }
      pendingKind = '';
    }

    // Update causal indicators from this bar only (data <= t).
    const prevClose = closes.length > 0 ? closes[closes.length - 1] : close;
    closes.push(close);
    highs.push(Number(BigInt(bar.h)) / 1e5);
    lows.push(Number(BigInt(bar.l)) / 1e5);
    if (closes.length === 1) {
      ema8 = close;
      ema21 = close;
      ema50 = close;
      ema89 = close;
      atr = 0;
    } else {
      ema8 = close * (2 / 9) + ema8 * (1 - 2 / 9);
      ema21 = close * (2 / 22) + ema21 * (1 - 2 / 22);
      ema50 = close * (2 / 51) + ema50 * (1 - 2 / 51);
      ema89 = close * (2 / 90) + ema89 * (1 - 2 / 90);
      const trBps =
        ((Math.max(highs[highs.length - 1], prevClose) -
          Math.min(lows[lows.length - 1], prevClose)) /
          close) *
        10000;
      atr = closes.length === 2 ? trBps : (atr * 13 + trBps) / 14;
    }
    const z =
      closes.length >= 20 && sd(closes, 20) > 0
        ? (close - sma(closes, 20)) / sd(closes, 20)
        : 0;
    const er = efficiencyRatio();
    const mom5 = momentumBps(5);
    const mom10 = momentumBps(10);
    const mom20 = momentumBps(20);
    const mom45 = momentumBps(45);
    const lastRangeBps =
      ((highs[highs.length - 1] - lows[lows.length - 1]) / close) * 10000;
    const antiChase = atr > 0 && lastRangeBps > 1.8 * atr;
    const extremeSpike = atr > 0 && lastRangeBps > 2.0 * atr;
    const dropBps =
      highSinceEntry > 0 ? ((highSinceEntry - close) / highSinceEntry) * 10000 : 0;

    const cash = state.cash; // bigint quote units
    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const posValue = qty === 0n ? 0n : state.value(SYMBOL, qty);
    const sleeveValue = sleeveQty === 0n ? 0n : state.value(SYMBOL, sleeveQty);

    // Regime: strong bull expansion, bear breakdown (triple timeframe), else
    // neutral drift. The breakdown needs ALL structural legs plus one of
    // three momentum/drop triggers, so chop cannot fire it on its own.
    const strongBull =
      ema8 > ema21 && ema21 > ema50 && close > ema50 && mom20 > BULL_MOM20_BPS && er >= BULL_ER;
    const bearBreakdown =
      ema8 < ema21 &&
      ema21 < ema50 &&
      close < ema89 &&
      (mom20 < BREAK_MOM20_BPS || mom45 < BREAK_MOM45_BPS || dropBps > BREAK_DROP_BPS);
    const targetCoreUsd = bearBreakdown
      ? 0n
      : strongBull
        ? CORE_BULL_USDC
        : CORE_NEUTRAL_USDC;

    // A re-entry in progress ends once the core is back at target-105.
    if (reentryPending && targetCoreUsd > 0n && posValue >= targetCoreUsd - CORE_DEFICIT_MIN_USDC) {
      reentryPending = false;
    }

    const buy = (amount: bigint, kind: string): OrderInput[] => {
      // A buy that (re-)establishes a core from a sliver resets the high
      // reference for the shield's drop trigger.
      if (posValue < CORE_MIN_USDC) highSinceEntry = close;
      pendingKind = kind;
      return [
        { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS },
      ];
    };
    const sellQty = (q: bigint, kind: string): OrderInput[] => {
      pendingKind = kind;
      return [
        { side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS },
      ];
    };
    // Shrink `amt` so its pool impact stays at or under `capBps` (the SDK
    // reports truncated integer bps, so cap 5n is ~5.5 bps true, 2n ~2.5).
    const capByImpact = (amt: bigint, capBps: bigint): bigint => {
      if (amt <= 0n) return 0n;
      const imp = state.impactBps(SYMBOL, amt);
      if (imp === null || imp <= capBps) return amt;
      return (amt * capBps) / imp;
    };

    if (qty > 0n && close > highSinceEntry) highSinceEntry = close;

    // 1. Triple-timeframe bear crash shield: exit the whole core to cash
    // ONLY when every leg aligns. One exit arms the lockout + re-entry flag.
    if (qty > 0n && posValue >= CORE_MIN_USDC && bearBreakdown) {
      inLockout = true;
      exitSeq = seq;
      reentryPending = true;
      highSinceEntry = 0;
      return sellQty(qty, 'exitSell');
    }

    // Lockout release: structural recovery after the cooldown. Until this
    // fires the core stays out; dip sleeve and quota pacing may still use
    // the cash, but no core money re-enters.
    if (
      inLockout &&
      seq >= exitSeq + LOCKOUT_BARS &&
      ema8 > ema21 &&
      close > ema50 &&
      mom20 > REC_MOM20_BPS &&
      er >= REC_ER
    ) {
      inLockout = false;
    }

    // 2. Clean end: quota met at seq >= 231 — stop NEW orders. A core holds
    // to the flatten; cash after a shield exit stays cash (no re-entry past
    // 231, even with reentryPending armed).
    if (seq >= END_BAR && totalTrades >= TARGET_TRADES) {
      return [];
    }

    // 3. Multi-bar liquidity-splitting core: top up toward the regime target
    // in impact-capped slices (~350-450 USDC/bar at dev depth), so the full
    // 820-960 USDC lands in ~2-3 consecutive bars. Establishing a core uses
    // the looser >2.0*ATR spike skip; topping up a held core uses the
    // >1.8*ATR anti-chase skip. Blocked in lockout and past bar 228 (a
    // re-entry in progress is exempt from the 228 cap until it completes).
    if (
      targetCoreUsd > 0n &&
      posValue < targetCoreUsd - CORE_DEFICIT_MIN_USDC &&
      !inLockout &&
      (seq <= CORE_LAST_BAR || reentryPending)
    ) {
      const blocked = posValue >= CORE_MIN_USDC ? antiChase : extremeSpike;
      if (!blocked) {
        let slice = targetCoreUsd - posValue;
        if (slice > cash) slice = cash;
        slice = capByImpact(slice, CORE_IMPACT_CAP_BPS);
        if (slice >= BUY_SLICE) return buy(slice, 'coreBuy');
      }
    }

    // 4a. Dip-alpha sleeve sell: the excess goes on a +18 bps bounce above
    // its entry, or on z20 >= +0.5, after a 3-bar minimum hold. A sleeve
    // worth under 100 USDC cannot be sold alone unless it IS the position.
    if (sleeveQty > 0n && seq - sleeveEntrySeq >= SLEEVE_MIN_HOLD_BARS) {
      const bounced =
        close >= sleeveEntry * (1 + SLEEVE_BOUNCE_BPS / 10000) || z >= SLEEVE_Z_SELL;
      if (bounced) {
        if (sleeveValue >= SLEEVE_MIN_BUY_USDC || sleeveValue === posValue) {
          return sellQty(sleeveQty, 'dipSell');
        }
      }
    }

    // 4b. Dip-alpha sleeve buy: sharp oversold only, never into a bear
    // breakdown, never chasing a spike, impact-capped at ~2.5 bps.
    if (
      sleeveQty === 0n &&
      !bearBreakdown &&
      cash >= SLEEVE_MIN_CASH_USDC &&
      (z <= SLEEVE_Z_BUY || mom10 <= SLEEVE_MOM10_BUY_BPS) &&
      !antiChase
    ) {
      let amt = SLEEVE_USDC;
      if (amt > cash) amt = cash;
      amt = capByImpact(amt, SLEEVE_IMPACT_CAP_BPS);
      if (amt >= SLEEVE_MIN_BUY_USDC) {
        sleeveEntry = close;
        sleeveEntrySeq = seq;
        return buy(amt, 'dipBuy');
      }
    }

    // 5. Micro-MR quota pacing, seq 20..174: buy the dip, sell the bounce,
    // cheap fills. Stops automatically once totalTrades reaches 23.
    if (totalTrades < TARGET_TRADES && seq >= PACE_FROM_BAR && seq <= PACE_TO_BAR) {
      if (seq - lastQuotaSeq >= PACE_GAP_BARS) {
        const dip = z <= -0.5 || mom5 <= -2;
        const bounce = z >= 0.4 || mom5 >= 2;
        const impactQuota = state.impactBps(SYMBOL, BUY_SLICE);
        if (
          impactQuota !== null &&
          impactQuota <= PACE_IMPACT_CAP_BPS &&
          !antiChase &&
          dip &&
          cash >= BUY_SLICE &&
          posValue < 980_000_000n
        ) {
          lastQuotaSeq = seq;
          return buy(BUY_SLICE, 'paceBuy');
        }
        if (
          bounce &&
          qty > 0n &&
          posValue >= 220_000_000n &&
          cash < BUY_SLICE &&
          !antiChase
        ) {
          lastQuotaSeq = seq;
          return sellQty(qtyForNotional(SELL_SLICE, closePrice), 'paceSell');
        }
      }
    }

    // 6. Hard failsafe, seq 175..230 (safety net to 239): when the bars left
    // are <= 4x the fills still needed, ignore z/mom5 and alternate 102
    // USDC buys / 103 USDC sells (gap >= 2 bars) so the quota is met.
    if (totalTrades < TARGET_TRADES && seq >= FAILSAFE_FROM_BAR && seq <= 239) {
      const needed = TARGET_TRADES - totalTrades;
      const barsLeft = seq <= FAILSAFE_TO_BAR ? END_BAR - seq : 239 - seq + 1;
      if (seq > FAILSAFE_TO_BAR || barsLeft <= needed * 4) {
        if (seq - lastQuotaSeq >= FAILSAFE_GAP_BARS) {
          if (extremeSpike) return [];
          if (cash >= BUY_SLICE && posValue < 980_000_000n) {
            lastQuotaSeq = seq;
            return buy(BUY_SLICE, 'failBuy');
          }
          if (qty > 0n && posValue >= SELL_SLICE) {
            lastQuotaSeq = seq;
            return sellQty(qtyForNotional(SELL_SLICE, closePrice), 'failSell');
          }
          if (qty > 0n && posValue > 0n) {
            // Only a sub-minimum sliver is left: emptying the position is
            // allowed and still counts as a filled order.
            lastQuotaSeq = seq;
            return sellQty(qty, 'failSell');
          }
        }
      }
    }

    return [];
  },
});
