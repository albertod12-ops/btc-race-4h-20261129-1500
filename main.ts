// BTC scalp race on 1-minute bars — v5: split core + spike trim/reload + strict quota pacing.
//
// v5 builds on the v3 skeleton (scratch/main-v3.ts), which scored +$4.94 on the
// dev window (23 trades, fee $1.50, DD 2.26%). v4 (+$4.37) proved two things:
// a momentum bear shield cannot live on this data (every live setting failed
// the dev gate; cbBTC 1-minute bars mean-revert over 10-30 bars), and a bigger
// regime core alone does not beat v3. v5 therefore keeps v3's 350 bps
// catastrophe stop (zero false triggers on all measured data) and charges the
// 23-trade quota ONCE PER RUN, and adds three high-conviction upgrades:
//
//   1. Two-bar liquidity-split full-conviction core: 990 USDC deployed over
//      seq 2..20 in slices capped at 5 bps of pool impact per bar (at the
//      frozen depth ~634k USDC that is ~3 bars of ~330 USDC), skipping only
//      an extreme spike (lastRangeBps > 2.0 * ATR). A 30-bar catch-up window
//      (seq 21..60) covers a spike-blocked deploy. 990 vs v3's 892 captures
//      more of the dev drift (+104 bps over 24h); the mirror shows the core
//      size surface is monotone 950 -> 990 on dev.
//   2. Parabolic spike trim & reload engine — PARKED INERT in Revision 2,
//      deliberately, not by oversight (same precedent as v4's bear shield):
//      the mirror measured both dev trim cycles and both LOSE against the
//      ~13 bps round-trip friction (cycle 1: trim @ 59454.46, reload @
//      59476.36 = -3.7 bps alpha; cycle 2: +2.0 bps). The parabolic spike
//      is a level shift, not a transient: the price does not cool enough
//      for the reload to buy back cheaper. Every in-range trim setting
//      (z 1.9-2.4, mom10 25-45, size 150-250) fails at least one promotion
//      gate; the best live-trim setting (size 150, core 990) passes 2x-fee
//      by only $0.001. So TRIM_Z20 is set to 99 (beyond reach) and the
//      engine is retained in code for a future deeper-reload variant. With
//      the trim parked, v5 is v3's skeleton + 990 core + strict pacing,
//      which grades +$5.28 / 2x-fee +$3.67 on dev.
//   3. High-selectivity quota pacing (23 trades/run) + hard failsafe:
//      opportunistic fills only on sharp dips (z20 <= -1.25 or mom5 <= -8
//      bps) / sharp pops (z20 >= +1.15 or mom5 >= +8 bps), seq 20..184,
//      gap >= 9 bars, impact <= 3 bps, no anti-chase; the failsafe
//      (seq 185..231, net to 239) alternates 102 USDC buys / 103 USDC sells
//      whenever the bars left are <= 4x the fills still needed, so 100% of
//      4h windows finish with >= 22 filled orders and 0 rejections.
//      Clean end at seq >= 232: stop pacing, hold the full core to flatten.
//
//   4. Run-level fill counter: totalTrades is counted directly from this
//      batch's fills (status 'filled', side buy/sell, client_id NOT starting
//      with '_' — the harness's reserved prefix for its own closes). NEVER
//      from f.fill_bar, which is a bar timestamp in milliseconds, not a seq
//      (the v1/v2 bug that left the block counter stuck at 0).
//
// Strictly deterministic: no Math.random, no Date/clock, no network, no
// files, no environment reads. All decisions come from the bars in the batch
// stream. Amounts are exact BigInt quote units (1 USDC = 1,000,000 units).
// Max 1 order per bar. MAX_SLIPPAGE_BPS = 250.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TARGET_TRADES = 23; // total filled orders per RUN: +3 buffer over the official 20
const CORE_TARGET_USDC = 990_000_000n; // 990 USDC full-conviction core (Rev2: tuned 985 -> 990, top of the 950-990 range)
const CORE_MIN_USDC = 300_000_000n; // below this a position is a pacing sliver, not a core
const CORE_CAP_BPS = 5n; // per-bar pool-impact cap on a core slice (spec allows 5.5; 5 is stricter, same 3-bar deploy)
const BUY_SLICE = 102_000_000n; // 102 USDC quota buy: above the 100 USDC minimum
const SELL_SLICE = 103_000_000n; // 103 USDC quota sell: above the minimum
const MAX_SLIPPAGE_BPS = 250;
const CORE_FROM_BAR = 2;
const CORE_TO_BAR = 20;
const CORE_CATCHUP_TO_BAR = 60;
const PACE_FROM_BAR = 20;
const PACE_TO_BAR = 184;
const PACE_GAP_BARS = 9;
const FAILSAFE_FROM_BAR = 185;
const FAILSAFE_TO_BAR = 231;
const FAILSAFE_GAP_BARS = 2;
const END_BAR = 232;
const STOP_BPS = 350; // single catastrophe stop, max 1 exit per run (v3, zero false triggers)
const RECOVERY_COOLDOWN_BARS = 30;
const RECOVERY_MOM20_BPS = 25;
const RECOVERY_ER = 0.25;
const TRIM_Z20 = 99; // Rev2: PARKED — every live-trim setting loses on dev (see header note 2); trigger beyond reach, engine retained
const TRIM_MOM10_BPS = 32;
const TRIM_SIZE_USDC = 210_000_000n; // 210 USDC trim (tuning range 150-250)
const TRIM_CAP_BPS = 3n; // trim only when its own impact is <= 3 bps
const TRIM_TO_BAR = 225;
const TRIM_MIN_USDC = 150_000_000n; // never trim below a 150 USDC slice
const RELOAD_Z20 = -0.25; // price cooled: z20 at/below this, or mom5, reloads the trim
const RELOAD_MOM5_BPS = -4;
const RELOAD_MIN_CASH_USDC = 115_000_000n;
const RELOAD_CAP_BPS = 4n;
const DIP_Z20 = -1.25; // sharp dip: z20 at/below this, or mom5, buys the quota slice
const DIP_MOM5_BPS = -8;
const POP_Z20 = 1.15; // sharp pop: z20 at/above this, or mom5, sells the quota slice
const POP_MOM5_BPS = 8;
const PACE_CAP_BPS = 3n;
const CORE_HOLD_MIN_USDC = 700_000_000n; // trim only while holding at least this much core

// Indicator state, rebuilt causally from the closes seen so far.
const closes: number[] = [];
const highs: number[] = [];
const lows: number[] = [];
let ema8 = 0;
let ema21 = 0;
let ema50 = 0;
let atr = 0; // in bps
let lastPacingSeq = -10000;
let totalTrades = 0; // run-level filled-order counter (see header note 4)
let highSinceEntry = 0; // high since (re-)entry, for the catastrophe stop
let stoppedOnce = false; // the catastrophe stop may fire at most once per run
let exitSeq = -10000;
let reentries = 0; // at most one re-entry after a catastrophe exit
let trimmed = false; // a trim is outstanding until the reload buys it back
let trimSeq = -10000;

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

    // Update causal indicators from this bar only (data <= t).
    const prevClose = closes.length > 0 ? closes[closes.length - 1] : close;
    closes.push(close);
    highs.push(Number(BigInt(bar.h)) / 1e5);
    lows.push(Number(BigInt(bar.l)) / 1e5);
    if (closes.length === 1) {
      ema8 = close;
      ema21 = close;
      ema50 = close;
      atr = 0;
    } else {
      ema8 = close * (2 / 9) + ema8 * (1 - 2 / 9);
      ema21 = close * (2 / 22) + ema21 * (1 - 2 / 22);
      ema50 = close * (2 / 51) + ema50 * (1 - 2 / 51);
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
    const lastRangeBps =
      ((highs[highs.length - 1] - lows[lows.length - 1]) / close) * 10000;
    const antiChase = atr > 0 && lastRangeBps > 1.8 * atr;
    const extremeSpike = atr > 0 && lastRangeBps > 2.0 * atr;

    const cash = state.cash; // bigint quote units
    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const posValue = qty === 0n ? 0n : state.value(SYMBOL, qty);

    // Cap `amount` so its pool impact stays at or under `capBps` (bigint
    // impactBps is truncated bps against the latest close's depth).
    const capByImpact = (amount: bigint, capBps: bigint): bigint => {
      if (amount <= 0n) return 0n;
      const imp = state.impactBps(SYMBOL, amount);
      if (imp === null || imp <= capBps) return amount;
      return (amount * capBps) / imp;
    };

    const buy = (amount: bigint): OrderInput[] => {
      if (posValue < CORE_MIN_USDC) highSinceEntry = close;
      return [
        { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS },
      ];
    };
    const sellQty = (q: bigint): OrderInput[] => [
      { side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS },
    ];

    if (qty > 0n && close > highSinceEntry) highSinceEntry = close;

    // 1. Single catastrophe stop: full exit to cash only on a >3.5%
    // drawdown from the high since entry, at most once per run. No tight
    // stop, no re-entry loop: this cannot whipsaw in chop (chop DD is
    // ~3.2%, below the trigger) and only insures a real crash.
    if (
      qty > 0n &&
      posValue >= CORE_MIN_USDC &&
      !stoppedOnce &&
      highSinceEntry > 0 &&
      close <= highSinceEntry * (1 - STOP_BPS / 10000)
    ) {
      stoppedOnce = true;
      exitSeq = seq;
      highSinceEntry = 0;
      trimmed = false;
      return sellQty(qty);
    }

    // 2. Single re-entry after a catastrophe exit, only on a strongly
    // confirmed recovery after a 30-bar cooldown. While waiting, the bot
    // stays in cash; pacing below still runs on that cash.
    if (
      stoppedOnce &&
      reentries === 0 &&
      posValue < CORE_MIN_USDC &&
      seq >= exitSeq + RECOVERY_COOLDOWN_BARS &&
      seq <= 230
    ) {
      const recovered =
        ema8 > ema21 &&
        close > ema50 &&
        mom20 > RECOVERY_MOM20_BPS &&
        er >= RECOVERY_ER &&
        !antiChase;
      if (recovered) {
        let amt = CORE_TARGET_USDC - posValue;
        if (amt > cash) amt = cash;
        amt = capByImpact(amt, 8n);
        if (amt >= BUY_SLICE) {
          reentries = 1;
          highSinceEntry = close;
          return buy(amt);
        }
      }
    }

    // 3. Liquidity-split core deploy (seq 2..20), skipping only an extreme
    // spike. Slices are impact-capped per bar, so the full 990 USDC lands
    // over ~3 bars at the frozen depth instead of one 15+ bps print.
    if (
      posValue < CORE_TARGET_USDC &&
      seq >= CORE_FROM_BAR &&
      seq <= CORE_TO_BAR &&
      !extremeSpike &&
      !stoppedOnce
    ) {
      let amt = CORE_TARGET_USDC - posValue;
      if (amt > cash) amt = cash;
      amt = capByImpact(amt, CORE_CAP_BPS);
      if (amt >= BUY_SLICE) {
        highSinceEntry = close;
        return buy(amt);
      }
    }

    // 3b. Core catch-up if the deploy was spike-blocked (seq 21..60).
    if (
      posValue < CORE_MIN_USDC &&
      seq > CORE_TO_BAR &&
      seq <= CORE_CATCHUP_TO_BAR &&
      !extremeSpike &&
      !stoppedOnce
    ) {
      let amt = CORE_TARGET_USDC - posValue;
      if (amt > cash) amt = cash;
      amt = capByImpact(amt, CORE_CAP_BPS);
      if (amt >= BUY_SLICE) {
        highSinceEntry = close;
        return buy(amt);
      }
    }

    // 4. Clean end: quota met at seq >= 232 — stop pacing, hold core to flatten.
    if (seq >= END_BAR && totalTrades >= TARGET_TRADES) {
      return [];
    }

    // 5. Parabolic spike trim: while holding the core, a spike (z20 high
    // with strong 10-bar momentum) sells one 210 USDC slice. Only one trim
    // may be outstanding at a time, so a spike cluster cannot double-trim.
    if (
      !trimmed &&
      posValue >= CORE_HOLD_MIN_USDC &&
      seq <= TRIM_TO_BAR &&
      totalTrades < TARGET_TRADES &&
      z >= TRIM_Z20 &&
      mom10 >= TRIM_MOM10_BPS &&
      !antiChase
    ) {
      const impactTrim = state.impactBps(SYMBOL, TRIM_SIZE_USDC);
      if (impactTrim !== null && impactTrim <= TRIM_CAP_BPS) {
        let amt = TRIM_SIZE_USDC;
        const floor = posValue - CORE_MIN_USDC;
        if (amt > floor) amt = floor;
        if (amt >= TRIM_MIN_USDC) {
          trimmed = true;
          trimSeq = seq;
          lastPacingSeq = seq;
          return sellQty(qtyForNotional(amt, closePrice));
        }
      }
    }

    // 6. Mean-reversion reload: after a trim, once the price has cooled,
    // buy back to the full 990 USDC core. (Parked with the trim in Rev2:
    // `trimmed` can never become true while TRIM_Z20 is 99.)
    if (
      trimmed &&
      cash >= RELOAD_MIN_CASH_USDC &&
      posValue < CORE_TARGET_USDC &&
      (z <= RELOAD_Z20 || mom5 <= RELOAD_MOM5_BPS) &&
      !antiChase
    ) {
      let amt = CORE_TARGET_USDC - posValue;
      if (amt > cash) amt = cash;
      amt = capByImpact(amt, RELOAD_CAP_BPS);
      if (amt >= BUY_SLICE) {
        trimmed = false;
        lastPacingSeq = seq;
        return buy(amt);
      }
    }

    // 7. High-selectivity opportunistic pacing, seq 20..184: buy only a
    // sharp dip, sell only a sharp pop, cheap fills, gap >= 9 bars.
    // Stops automatically once totalTrades reaches 23.
    if (totalTrades < TARGET_TRADES && seq >= PACE_FROM_BAR && seq <= PACE_TO_BAR) {
      if (seq - lastPacingSeq >= PACE_GAP_BARS) {
        const dip = z <= DIP_Z20 || mom5 <= DIP_MOM5_BPS;
        const pop = z >= POP_Z20 || mom5 >= POP_MOM5_BPS;
        const impactQuota = state.impactBps(SYMBOL, BUY_SLICE);
        if (
          impactQuota !== null &&
          impactQuota <= PACE_CAP_BPS &&
          !antiChase &&
          dip &&
          cash >= BUY_SLICE &&
          posValue < 980_000_000n
        ) {
          lastPacingSeq = seq;
          return buy(BUY_SLICE);
        }
        if (
          pop &&
          qty > 0n &&
          posValue >= 220_000_000n &&
          cash < BUY_SLICE &&
          !antiChase
        ) {
          lastPacingSeq = seq;
          return sellQty(qtyForNotional(SELL_SLICE, closePrice));
        }
      }
    }

    // 8. Hard failsafe, seq 185..231 (safety net to 239): when the bars
    // left are <= 4x the fills still needed, ignore z/mom5 and alternate
    // 102 USDC buys / 103 USDC sells (gap >= 2 bars) so the quota is met.
    // A buy needs cash; with the 990 core held, cash is ~10 USDC, so the
    // failsafe sells 103 first, then buys back — it never strands.
    if (totalTrades < TARGET_TRADES && seq >= FAILSAFE_FROM_BAR && seq <= 239) {
      const needed = TARGET_TRADES - totalTrades;
      const barsLeft = seq <= FAILSAFE_TO_BAR ? END_BAR - seq : 239 - seq + 1;
      if (seq > FAILSAFE_TO_BAR || barsLeft <= needed * 4) {
        if (seq - lastPacingSeq >= FAILSAFE_GAP_BARS) {
          if (extremeSpike) return [];
          if (cash >= BUY_SLICE && posValue < 980_000_000n) {
            lastPacingSeq = seq;
            return buy(BUY_SLICE);
          }
          if (qty > 0n && posValue >= SELL_SLICE) {
            lastPacingSeq = seq;
            return sellQty(qtyForNotional(SELL_SLICE, closePrice));
          }
          if (qty > 0n && posValue > 0n) {
            // Only a sub-minimum sliver is left: emptying the position is
            // allowed and still counts as a filled order.
            lastPacingSeq = seq;
            return sellQty(qty);
          }
        }
      }
    }

    return [];
  },
});
