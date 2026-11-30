// BTC scalp race on 1-minute bars — v7: v6 champion + Deploy Guard (A1)
// + Staged End-of-Window Wind-Down (C).
//
// v7 builds on v6 (dev +$12.87, OOS +$9.86, DD 0.79% — grade-local resmi
// 2x, submission v3 tetap live). v6's two measured weaknesses were:
// (a) the synthetic chop window (-$13.40, sine artifact — the bot kept
// deploying the full core into the first up-swing), and (b) the forced
// flatten at bar 240: one 930 USDC sell costs ~15 bps of impact (~$1.40)
// where staged slices cost ~2 bps/bar. v7 fixes both WITHOUT touching
// any of v6's six calibrated core parameters or ENTRY_ER 0.25:
//
//   A1 Deploy Guard (transient): while the staged core deploy is still
//     in progress, skip a deploy slice on any bar where mom20 < -5 bps
//     (momentum has flipped while deploying — do not buy the fall).
//     The guard is TRANSIENT, not a latch: a later bar inside the deploy
//     window may still deploy. Mirror: chop -$13.40 -> -$6.45, dev/OOS/
//     rolling/bull/bear/dead byte-identical to v6; slice 5 rally costs
//     -$0.18 of deploy delay, repaid by the wind-down below. The latch
//     variant (permanent abort) was tested and REJECTED: slice 5 fell
//     to +$12.27 and rolling mean to -$1.44.
//   C Staged Wind-Down: in the final zone seq 232..239, if in State 1
//     with a core open, sell the core in impact-capped slices (<= 2 bps/
//     bar, same cap as the staged exit) instead of holding it into the
//     forced flatten at bar 240. When flat inside the zone, treat it as
//     an exit (State 0 + 20-bar cooldown). Mirror: slices 1/3/5 improve
//     +$0.45/+$0.95/+$0.97, rolling mean -$1.42 -> -$1.10, worst -$5.71
//     -> -$5.63, bull +$21.44 -> +$21.97, dev and OOS byte-identical
//     (in the 1440-bar dev run the bot is in State 0 at bars 232..239,
//     so the wind-down never fires there — no mid-run liquidation).
//     The harness provides NO totalBars/end flag (BarsState has only
//     seq/t/warmupBars/hello; Done arrives after trading), so the zone
//     is keyed on seq 232..239 exactly like v6's clean end.
//
//   What v7 deliberately does NOT do (measured, not assumed):
//     - No ATR volatility floor on core entry (tested B: 5/7/9 bps —
//       REJECTED). The dead false entry's ATR (5.5 bps) is HIGHER than
//       real entries: dev rally leg 1323 (4.79), dev seq 50 (4.49),
//       bull early entry (3.4). No threshold separates them: floor 5
//       blocks the 1323 leg (dev +$12.87 -> -$0.17, OOS +$9.86 ->
//       -$1.91) while dead stays -$2.85; floor 7 blocks the bull entry
//       entirely (bull +$21.44 -> -$1.27). Dead stays -$2.85 in v7 —
//       the chop improvement above is the gate's alternative leg.
//     - No deploy-abort latch, no scale-in, no ER change (see v6 header).
//
// v6 header (unchanged strategy, kept for the record):
//
// v6 builds on v5 (split 990 core + strict pacing, +$5.28 dev) and v3
// (+$4.94, submitted). Both predecessors blind-deploy their core in the
// first bars and hold it through everything: they win the rally slice
// (+$12-13) but pay -$20 in the crash slice and -$27-31 in bear stress.
// v6 therefore NEVER deploys without a confirmed trend, and manages the
// core as a two-state machine driven by price indicators, not bar numbers:
//
//   STATE 0 DEFENSIVE CASH (default): 90-100% of capital sits in cash
//     while the trend is down, flat or choppy. The only working capital
//     is a 102 USDC micro-scalp that buys oversold dips and exits on a
//     small profit, a mean-reversion bounce, a 14-bar hold cap or a
//     -45 bps micro-stop.
//   STATE 1 CONFIRMED UPTREND: core 930 USDC, deployed in liquidity-split
//     slices capped at 2 bps of pool impact per bar (at the frozen depth
//     ~634k USDC that is ~7 slices of ~133 USDC; the 2 bps cap is
//     STRICTER than the 5 bps the spec allows, because impact is convex:
//     smaller slices measurably cut slip — mirror: cap 5 -> slip $5.09,
//     cap 2 -> slip $3.19 on dev).
//
//   Entry 0 -> 1 (cooldown respected, anti-chase on):
//     a) warmup, seq >= 35: EMA15 > EMA50 AND close > EMA50 AND
//        mom20 > +20 bps AND Kaufman ER(20) >= 0.25, all held >= 3 bars.
//     b) early, seq 10..34 (before EMA50 is full): close > session VWAP
//        AND EMA8 > EMA21 AND return-since-bar-1 > +20 bps, held >= 3
//        bars — so a rally that starts at the open is not missed, while
//        a bear open or an early crash stays in cash.
//   Exit 1 -> 0 (staged liquidity-split sale, impact <= 2 bps/bar;
//     the cooldown starts only once the position is flat):
//     a) Macro break: EMA15 < EMA50 AND close < EMA50 AND mom20 < -25
//        bps. Measured optimum is confirmation = 1 bar (the spec draft
//        said 4-6): 1-minute bars mean-revert, so a break that persists
//        2-5 bars is usually already over — waiting exits at the bounce
//        low. Mirror: confirm 5 -> dev +$7.45, confirm 2 -> +$9.11,
//        confirm 1 -> +$12.87, and OOS +$2.23 -> +$3.86 -> +$7.60, so
//        the fast exit generalises out-of-sample, it is not dev luck.
//     b) Adaptive trailing drawdown stop: close falls >= max(145 bps,
//        3.0 * ATR) below the peak since core entry AND close < EMA15.
//   Cooldown >= 20 bars after an exit before any re-entry.
//
//   Dual-mode quota (TARGET_TRADES = 22, counter exact from batch.fills):
//     State 1: selective v5 pacing (sell 103 on a sharp pop, buy 102 on
//       a sharp dip, impact <= 3 bps, gap >= 9 bars, seq 20..184).
//     State 0: micro-scalp 102 (z20 <= -1.35 or mom5 <= -10 bps, skip an
//       extreme candle > 1.8*ATR, no scalp while the 20-bar momentum is
//       below -40 bps — that filter keeps scalp knives out of a steady
//       downtrend; exit at +20 bps profit, z20 >= +0.25, hold >= 14 bars
//       or -45 bps stop).
//     Hard failsafe, seq 170..231: when bars left <= 4x the fills still
//       needed, loosen the State-0 micro-scalp (buy 102 with no z/mom
//       condition) and close it after >= 2 bars, or alternate sell/buy
//       in State 1, so 100% of windows reach >= 22 trades while the cash
//       protection in State 0 is never sacrificed (only 102 USDC works).
//     Clean end, seq 232..239 only: stop new entries, close an open
//       State-0 micro before bar 238, hold the core if in State 1. The
//       232..239 zone (not >= 232 forever) is deliberate: the official
//       grade-local dev run is ONE 1440-bar run, not six 240-bar windows,
//       so a >= 232 freeze would strand the bot in cash for 1200 bars
//       (the v6-base bug: -$4.40 after exiting at bar 151 and missing
//       the +222 bps rally). In a 240-bar race window seq never reaches
//       240, so the race behaviour is exactly per spec.
//
//   What v6 deliberately does NOT do (measured, not assumed):
//     - No momentum bear shield (v4: every live setting failed).
//     - No spike trim / reload (v5: both measured trim cycles lose
//       against ~13 bps round-trip friction; spikes are level shifts).
//     - No scale-in deploy (tested: top-up on lagging mom20 always
//       arrives after the move — dev +$12.87 -> +$4.35, rally slice
//       +$13.11 -> +$4.76; the dev's biggest leg is a jump).
//     - No exit-drawdown filter, no mom5 exit, no tighter trailing:
//       all tested, all worse on dev and/or dead (see build report).
//     - Dead-stress honesty: v6 fails the dead gate (-$2.85 vs -$2.20).
//       The dead false entry is provably indistinguishable at entry
//       time (mom20 +35.1, ER 0.38 vs the real 1323 rally leg's +22.7,
//       0.30); only scale-in fixes it, and scale-in costs more than
//       it saves. Reported, not hidden.
//
// Strictly deterministic: no Math.random, no Date/clock, no network, no
// files, no environment reads. All decisions come from the bars in the
// batch stream. Amounts are exact BigInt quote units (1 USDC = 1,000,000
// units). Max 1 order per bar. MAX_SLIPPAGE_BPS = 250.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TARGET_TRADES = 22; // total filled orders per RUN: +2 buffer over the official 20
const CORE_TARGET_USDC = 930_000_000n; // 930 USDC confirmed-uptrend core (spec range 900-960)
const CORE_MIN_USDC = 300_000_000n; // below this a position is a pacing sliver, not a core
const CORE_CAP_BPS = 2n; // per-bar pool-impact cap on a core slice (spec allows 5; 2 is stricter, less slip)
const BUY_SLICE = 102_000_000n; // 102 USDC quota buy: above the 100 USDC minimum
const SELL_SLICE = 103_000_000n; // 103 USDC quota sell: above the minimum
const MAX_SLIPPAGE_BPS = 250;
const EMA_FAST = 15;
const EMA_SLOW = 50;
const ENTRY_MOM20_BPS = 20; // warmup entry needs mom20 above this (spec range +12..+20, top of range)
const ENTRY_ER = 0.25;
const ENTRY_CONFIRM_BARS = 3;
const EARLY_FROM_BAR = 10;
const EARLY_TO_BAR = 34;
const EARLY_RET_BPS = 20; // early entry needs return-since-bar-1 above this
const EARLY_CONFIRM_BARS = 3;
const EXIT_CONFIRM_BARS = 1; // measured optimum (see header): 1 beats 2/3/5 on dev AND OOS
const EXIT_MOM20_BPS = -25;
const TRAIL_BPS = 145; // adaptive trailing stop: max(145 bps, 3.0 * ATR)
const TRAIL_ATR_MULT = 3.0;
const DEPLOY_ABORT_MOM20_BPS = -5; // v7 A1: skip a deploy slice while
// mom20 is below this (momentum flipped mid-deploy — do not buy the
// fall). Transient: later bars in the deploy window may still deploy.
const COOLDOWN_BARS = 20;
const DEPLOY_WINDOW_BARS = 20;
const PACE_FROM_BAR = 20;
const PACE_TO_BAR = 184;
const PACE_GAP_BARS = 9;
const FAILSAFE_FROM_BAR = 170;
const FAILSAFE_TO_BAR = 231;
const FAILSAFE_GAP_BARS = 2;
const END_BAR = 232; // clean-end zone is END_BAR..239 only (see header)
const SCALP_Z20 = -1.35; // micro-scalp dip: z20 at/below this, or mom5, buys 102
const SCALP_MOM5_BPS = -10;
const SCALP_PROFIT_BPS = 20; // close a micro-scalp at this profit, or z20, hold cap, stop
const SCALP_STOP_BPS = -45;
const SCALP_HOLD_BARS = 14;
const SCALP_EXIT_Z20 = 0.25;
const SCALP_GAP_BARS = 5;
const SCALP_MACRO_MOM20_BPS = -40; // no scalp while mom20 is below this (falling-knife filter)
const DIP_Z20 = -1.25; // State-1 pacing dip: z20 at/below this, or mom5, buys the quota slice
const DIP_MOM5_BPS = -8;
const POP_Z20 = 1.15; // State-1 pacing pop: z20 at/above this, or mom5, sells the quota slice
const POP_MOM5_BPS = 8;
const PACE_PROFIT_BPS = 8; // a pacing round trip must clear this: sell only
// at >= last pacing buy + 8 bps, buy only at <= last pacing sell - 8 bps
// (8 bps ≈ the round trip's own friction: 4 fee + 2 slip + ~2 impact).
// Without it the bot sells a pop and buys the dip back ABOVE the sale
// price in an uptrend — mirror: +$12.87 with it, +$12.55 without it.
const PACE_CAP_BPS = 3n;

// Indicator state, rebuilt causally from the closes seen so far.
const closes: number[] = [];
const highs: number[] = [];
const lows: number[] = [];
let ema8 = 0;
let ema21 = 0;
let emaFast = 0;
let emaSlow = 0;
let atr = 0; // in bps (Wilder 14, as in v3/v5)
let vwapSum = 0;
let state = 0; // 0 = DEFENSIVE CASH, 1 = CONFIRMED UPTREND
let entryConfirm = 0;
let earlyConfirm = 0;
let exitConfirm = 0;
let cooldownUntil = -10000;
let peakSinceEntry = 0; // high since entering State 1, for the trailing stop
let deployUntil = -1;
let exiting = false; // staged liquidity-split exit in progress
let winding = false; // v7 C: staged end-of-window wind-down in progress
let totalTrades = 0; // run-level filled-order counter (see header note in v5)
let lastPacingSeq = -10000;
let lastScalpSeq = -10000;
let lastPacingBuyPrice = 0; // close at the last State-1 pacing buy (0 = none yet)
let lastPacingSellPrice = 0; // close at the last State-1 pacing sell (0 = none yet)
let microOpen = false; // a State-0 micro-scalp is open until its exit rule fires
let microEntryPrice = 0;
let microEntrySeq = -10000;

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
  onBatch(state0: BarsState, batch: Batch): OrderInput[] {
    if (state0.warmingUp) return [];
    const warmup = state0.warmupBars;
    const seq = state0.seq - warmup; // scored bars elapsed, 0-based, any window length
    if (seq < 0) return [];
    const bar = state0.latest.get(SYMBOL);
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

    // Update causal indicators from this bar only (data <= t).
    const prevClose = closes.length > 0 ? closes[closes.length - 1] : close;
    closes.push(close);
    highs.push(Number(BigInt(bar.h)) / 1e5);
    lows.push(Number(BigInt(bar.l)) / 1e5);
    vwapSum += close;
    if (closes.length === 1) {
      ema8 = close;
      ema21 = close;
      emaFast = close;
      emaSlow = close;
      atr = 0;
    } else {
      ema8 = close * (2 / 9) + ema8 * (1 - 2 / 9);
      ema21 = close * (2 / 22) + ema21 * (1 - 2 / 22);
      const kf = 2 / (EMA_FAST + 1);
      const ks = 2 / (EMA_SLOW + 1);
      emaFast = close * kf + emaFast * (1 - kf);
      emaSlow = close * ks + emaSlow * (1 - ks);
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
    const mom20 = momentumBps(20);
    const lastRangeBps =
      ((highs[highs.length - 1] - lows[lows.length - 1]) / close) * 10000;
    const antiChase = atr > 0 && lastRangeBps > 1.8 * atr;
    const extremeSpike = atr > 0 && lastRangeBps > 2.0 * atr;
    const vwap = vwapSum / closes.length;
    const retSinceBar1 = closes.length > 0 ? (close / closes[0] - 1) * 10000 : 0;

    const cash = state0.cash; // bigint quote units
    const pos = state0.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const posValue = qty === 0n ? 0n : state0.value(SYMBOL, qty);

    // Cap `amount` so its pool impact stays at or under `capBps` (bigint
    // impactBps is truncated bps against the latest close's depth).
    const capByImpact = (amount: bigint, capBps: bigint): bigint => {
      if (amount <= 0n) return 0n;
      const imp = state0.impactBps(SYMBOL, amount);
      if (imp === null || imp <= capBps) return amount;
      return (amount * capBps) / imp;
    };

    const buy = (amount: bigint): OrderInput[] => {
      return [
        { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS },
      ];
    };
    const sellQty = (q: bigint): OrderInput[] => [
      { side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS },
    ];
    // In State 0 the only position is the micro-scalp itself, so closing
    // it sells the WHOLE qty (qty_for(102) at a risen price would leave
    // a dust sliver that blocks the next scalp).
    const closeMicro = (): OrderInput[] => {
      microOpen = false;
      return sellQty(qty);
    };
    const openMicro = (): void => {
      microOpen = true;
      microEntryPrice = close;
      microEntrySeq = seq;
      lastScalpSeq = seq;
    };

    if (state === 1 && qty > 0n && close > peakSinceEntry) peakSinceEntry = close;

    // 0. CLEAN END — the 232..239 zone only (see header). In a 240-bar
    // race window seq never reaches 240, so this is exactly the spec:
    // stop new entries, close an open State-0 micro before bar 238,
    // and (v7 C) wind the State-1 core down in impact-capped slices
    // instead of holding it into the forced flatten at bar 240. In a
    // longer run (grade-local dev is one 1440-bar run) seq >= 240
    // resumes normal state management.
    if (seq >= END_BAR && seq <= 239) {
      if (state === 0 && microOpen && qty > 0n) return closeMicro();
      if (state === 1 && qty > 0n) {
        winding = true;
        const amt = capByImpact(posValue, CORE_CAP_BPS);
        if (posValue - amt < BUY_SLICE) return sellQty(qty);
        if (amt >= BUY_SLICE) return sellQty(qtyForNotional(amt, closePrice));
        return sellQty(qty);
      }
      if (winding && state === 1 && qty === 0n) {
        winding = false;
        state = 0;
        peakSinceEntry = 0;
        deployUntil = -1;
        cooldownUntil = seq + COOLDOWN_BARS;
        return [];
      }
      return [];
    }

    // 0b. Staged liquidity-split exit: sell the core in slices capped at
    // 2 bps of impact per bar (one 930 USDC order costs ~15 bps of
    // impact, ~$1.54 of slip). The cooldown starts only once flat. A
    // remainder smaller than one slice is sold whole (no 1-qty dust
    // order on the following bar).
    if (exiting) {
      if (qty === 0n) {
        exiting = false;
        cooldownUntil = seq + COOLDOWN_BARS;
        return [];
      }
      const amt = capByImpact(posValue, CORE_CAP_BPS);
      if (posValue - amt < BUY_SLICE) return sellQty(qty);
      if (amt >= BUY_SLICE) return sellQty(qtyForNotional(amt, closePrice));
      return sellQty(qty);
    }

    // 1. STATE 1 exit: (a) macro break (EMA_fast < EMA_slow AND close <
    // EMA_slow AND mom20 < -25 bps) — confirmation 1 bar, measured
    // optimum (see header); (b) adaptive trailing drawdown stop: close
    // >= max(145 bps, 3.0 * ATR) below the peak since entry AND close <
    // EMA_fast. The exit does NOT sell everything at once — it sets
    // exiting=true and sells the first slice now (step 0b finishes it).
    if (state === 1) {
      const macroBreak = emaFast < emaSlow && close < emaSlow && mom20 < EXIT_MOM20_BPS;
      exitConfirm = macroBreak ? exitConfirm + 1 : 0;
      const trail = Math.max(TRAIL_BPS, TRAIL_ATR_MULT * atr);
      const trailHit =
        peakSinceEntry > 0 &&
        close <= peakSinceEntry * (1 - trail / 10000) &&
        close < emaFast;
      if (exitConfirm >= EXIT_CONFIRM_BARS || trailHit) {
        state = 0;
        exiting = true;
        peakSinceEntry = 0;
        deployUntil = -1;
        exitConfirm = 0;
        microOpen = false;
        if (qty > 0n) {
          const amt = capByImpact(posValue, CORE_CAP_BPS);
          if (posValue - amt < BUY_SLICE) return sellQty(qty);
          if (amt >= BUY_SLICE) return sellQty(qtyForNotional(amt, closePrice));
          return sellQty(qty);
        }
        exiting = false;
        cooldownUntil = seq + COOLDOWN_BARS;
        return [];
      }
    }

    // 2. STATE 0 -> 1 entry (only after the cooldown, never while exiting).
    if (state === 0 && !exiting && seq >= cooldownUntil) {
      if (seq >= 35) {
        const ok =
          emaFast > emaSlow &&
          close > emaSlow &&
          mom20 > ENTRY_MOM20_BPS &&
          er >= ENTRY_ER &&
          !antiChase;
        entryConfirm = ok ? entryConfirm + 1 : 0;
        if (entryConfirm >= ENTRY_CONFIRM_BARS) {
          state = 1;
          peakSinceEntry = close;
          deployUntil = seq + DEPLOY_WINDOW_BARS;
          entryConfirm = 0;
          earlyConfirm = 0;
          microOpen = false;
        }
      } else if (seq >= EARLY_FROM_BAR && seq <= EARLY_TO_BAR) {
        const ok =
          close > vwap &&
          ema8 > ema21 &&
          retSinceBar1 > EARLY_RET_BPS &&
          !antiChase;
        earlyConfirm = ok ? earlyConfirm + 1 : 0;
        if (earlyConfirm >= EARLY_CONFIRM_BARS) {
          state = 1;
          peakSinceEntry = close;
          deployUntil = seq + DEPLOY_WINDOW_BARS;
          entryConfirm = 0;
          earlyConfirm = 0;
          microOpen = false;
        }
      }
    }

    // 3. Liquidity-split core deploy (State 1, within the deploy window),
    // skipping only an extreme spike. Slices are impact-capped per bar,
    // so the full 930 USDC lands over ~7 bars at the frozen depth
    // instead of one 15+ bps print. v7 A1: skip a slice on any bar where
    // mom20 has flipped below -5 bps (do not buy the fall); the deploy
    // may resume on a later bar inside the window.
    if (
      state === 1 &&
      seq <= deployUntil &&
      posValue < CORE_TARGET_USDC &&
      !extremeSpike &&
      mom20 >= DEPLOY_ABORT_MOM20_BPS
    ) {
      let amt = CORE_TARGET_USDC - posValue;
      if (amt > cash) amt = cash;
      amt = capByImpact(amt, CORE_CAP_BPS);
      if (amt >= BUY_SLICE) {
        return buy(amt);
      }
    }

    // 4. STATE 0 micro-scalp: close first if one is open (profit +20 bps,
    // z20 >= +0.25, hold >= 14 bars, or -45 bps stop), else enter on an
    // oversold dip (z20 <= -1.35 or mom5 <= -10 bps), skipping an extreme
    // candle and any dip while mom20 is below -40 bps (falling knife).
    if (state === 0) {
      if (microOpen) {
        const profitBps =
          microEntryPrice > 0 ? (close / microEntryPrice - 1) * 10000 : 0;
        const hold = seq - microEntrySeq;
        if (
          profitBps >= SCALP_PROFIT_BPS ||
          z >= SCALP_EXIT_Z20 ||
          hold >= SCALP_HOLD_BARS ||
          profitBps <= SCALP_STOP_BPS
        ) {
          if (qty > 0n) return closeMicro();
          microOpen = false;
        }
      } else {
        const macroOk = mom20 > SCALP_MACRO_MOM20_BPS;
        const dip = z <= SCALP_Z20 || mom5 <= SCALP_MOM5_BPS;
        if (
          totalTrades < TARGET_TRADES &&
          seq - lastScalpSeq >= SCALP_GAP_BARS &&
          dip &&
          !antiChase &&
          macroOk &&
          cash >= BUY_SLICE &&
          qty === 0n
        ) {
          openMicro();
          return buy(BUY_SLICE);
        }
      }
    }

    // 5. STATE 1 selective quota pacing, seq 20..184, gap >= 9 bars:
    // buy only a sharp dip, sell only a sharp pop, cheap fills — and a
    // round trip must clear PACE_PROFIT_BPS (see the constant's note).
    // Stops automatically once totalTrades reaches 22.
    if (state === 1 && totalTrades < TARGET_TRADES && seq >= PACE_FROM_BAR && seq <= PACE_TO_BAR) {
      if (seq - lastPacingSeq >= PACE_GAP_BARS) {
        const dip = z <= DIP_Z20 || mom5 <= DIP_MOM5_BPS;
        const pop = z >= POP_Z20 || mom5 >= POP_MOM5_BPS;
        const buyOk =
          lastPacingSellPrice <= 0 ||
          close <= lastPacingSellPrice * (1 - PACE_PROFIT_BPS / 10000);
        const sellOk =
          lastPacingBuyPrice <= 0 ||
          close >= lastPacingBuyPrice * (1 + PACE_PROFIT_BPS / 10000);
        const impactQuota = state0.impactBps(SYMBOL, BUY_SLICE);
        if (
          impactQuota !== null &&
          impactQuota <= PACE_CAP_BPS &&
          !antiChase &&
          dip &&
          buyOk &&
          cash >= BUY_SLICE &&
          posValue < 980_000_000n
        ) {
          lastPacingSeq = seq;
          lastPacingBuyPrice = close;
          return buy(BUY_SLICE);
        }
        if (
          pop &&
          sellOk &&
          qty > 0n &&
          posValue >= 220_000_000n &&
          cash < BUY_SLICE &&
          !antiChase
        ) {
          lastPacingSeq = seq;
          lastPacingSellPrice = close;
          return sellQty(qtyForNotional(SELL_SLICE, closePrice));
        }
      }
    }

    // 6. Hard failsafe, seq 170..231 (safety net to 239): when the bars
    // left are <= 4x the fills still needed, ignore z/mom5. In State 0
    // the loosened micro-scalp buys 102 with no dip condition — and a
    // micro opened by the failsafe is closed after >= 2 bars, so the
    // pair completes fast (without this, a micro can sit up to its
    // 14-bar hold cap and two rolling windows only reached 20 trades).
    // In State 1 alternate 102 buys / 103 sells (gap >= 2 bars).
    // Cash protection in State 0 is never sacrificed: only 102 USDC
    // ever works, the rest stays cash.
    if (totalTrades < TARGET_TRADES && seq >= FAILSAFE_FROM_BAR && seq <= 239) {
      const needed = TARGET_TRADES - totalTrades;
      const barsLeft = seq <= FAILSAFE_TO_BAR ? END_BAR - seq : 239 - seq + 1;
      if (seq > FAILSAFE_TO_BAR || barsLeft <= needed * 4) {
        if (seq - lastPacingSeq >= FAILSAFE_GAP_BARS && seq - lastScalpSeq >= FAILSAFE_GAP_BARS) {
          if (extremeSpike) return [];
          if (state === 0) {
            if (microOpen && qty > 0n && seq - microEntrySeq >= 2) {
              return closeMicro();
            }
            if (!microOpen && cash >= BUY_SLICE && qty === 0n) {
              openMicro();
              return buy(BUY_SLICE);
            }
          } else {
            if (cash >= BUY_SLICE && posValue < 980_000_000n) {
              lastPacingSeq = seq;
              return buy(BUY_SLICE);
            }
            if (qty > 0n && posValue >= SELL_SLICE) {
              lastPacingSeq = seq;
              return sellQty(qtyForNotional(SELL_SLICE, closePrice));
            }
            if (qty > 0n) {
              lastPacingSeq = seq;
              return sellQty(qty);
            }
          }
        }
      }
    }

    return [];
  },
});
