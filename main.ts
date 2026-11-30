// BTC scalp race on 1-minute bars — v3: high-exposure core + micro-MR quota, 1x per run.
//
// v3 is a synthesis of v1 and v2, written fresh in this session (Revision 1).
// Why v2 failed (-$11.85): it repeated 23 pacing fills in EVERY 240-bar block,
// 138 trades over the 6-block dev window (~$17.90 friction vs +$6.05 gross),
// and its tight 150-200 bps crash-exit + re-entry whipsawed catastrophically
// in chop (-$79.72). Why v2's pacing still won quiet markets: micro-MR 102/103
// USDC fills improved the 41-window fresh-start median by +$2.03 vs v1.
//
// v3 keeps the micro-MR pacing but charges the 23-trade quota ONCE PER RUN
// (not per block): in a 4h live race (240 bars) that is 23 fills; in the 24h
// dev window (1,440 bars) it is also 23 fills (~$1.50 fee total, not $7.47).
// The core is established early (seq 2..15, 892 USDC, ~89% equity) and, in
// this Revision 1, never sold: dev max drawdown is only ~2.3% and a -3% bear
// slice ~2.6%, both 10x below the 25% guardrail, so a tight stop can only
// whipsaw. Revision 2 adds a single 350 bps catastrophe stop as tail cover:
// it can fire at most once per run, only on a >3.5% drawdown from the high
// since entry, and allows at most one re-entry on a strongly confirmed
// recovery. On all measured data (dev, 6 slices, 41 rolling windows, 4 stress
// tests) the stop never fires, so Revision 2 scores identically to Revision 1
// and only insures the unobserved tail.
//
//   1. Run-level fill counter: totalTrades is counted directly from this
//      batch's fills (status 'filled', side buy/sell, client_id NOT starting
//      with '_' — the harness's reserved prefix for its own closes). NEVER
//      from f.fill_bar, which is a bar timestamp in milliseconds, not a seq
//      (the v1/v2 bug that left the block counter stuck at 0).
//   2. Core: 892 USDC at seq 2..15, skipping only an extreme spike
//      (lastRangeBps > 2.0 * ATR). Leaves ~108 USDC cash, so the first pacing
//      buy can push exposure to ~994 USDC (~99%) on a dip.
//   3. Micro-MR pacing, seq 16..174, gap >= 8 bars, impact <= 3 bps, no
//      anti-chase: buy 102 USDC on a dip (z <= -0.5 or mom5 <= -2 bps) when
//      cash allows; sell 103 USDC on a bounce (z >= +0.4 or mom5 >= +2 bps)
//      when cash is short and the position is >= 220 USDC. Stops the moment
//      totalTrades reaches 23.
//   4. Hard failsafe, seq 175..230 (safety net to 239): when the bars left
//      are <= 4x the fills still needed, ignore z/mom5 and alternate 102
//      USDC buys / 103 USDC sells (gap >= 2 bars) so 100% of 4h windows
//      finish with >= 22 filled orders and 0 rejections, even in chop/dead.
//   5. Clean end, seq >= 231 with the quota met: stop pacing, hold the core
//      through the flatten. Max 1 order per bar, so intra-bar pool impact
//      never compounds and the Python mirror stays exactly in parity.
//
// Strictly deterministic: no Math.random, no Date/clock, no network, no files,
// no environment reads. All decisions come from the bars in the batch stream.
// Amounts are exact BigInt quote units (1 USDC = 1,000,000 units).

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TARGET_TRADES = 23; // total filled orders per RUN: +3 buffer over the official 20
const CORE_USDC = 892_000_000n; // 892 USDC early core (~89% equity, ~99% after first dip-buy)
const CORE_MIN_USDC = 300_000_000n; // below this a position is a pacing sliver, not a core
const BUY_SLICE = 102_000_000n; // 102 USDC quota buy: above the 100 USDC minimum
const SELL_SLICE = 103_000_000n; // 103 USDC quota sell: above the minimum
const MAX_SLIPPAGE_BPS = 250;
const CORE_FROM_BAR = 2;
const CORE_TO_BAR = 15;
const PACE_FROM_BAR = 16;
const PACE_TO_BAR = 174;
const PACE_GAP_BARS = 8;
const FAILSAFE_FROM_BAR = 175;
const FAILSAFE_TO_BAR = 230;
const FAILSAFE_GAP_BARS = 2;
const END_BAR = 231;
const STOP_BPS = 350; // Revision 2: single catastrophe stop, max 1 exit per run
const RECOVERY_COOLDOWN_BARS = 30;
const RECOVERY_MOM20_BPS = 25;
const RECOVERY_ER = 0.25;

// Indicator state, rebuilt causally from the closes seen so far.
const closes: number[] = [];
const highs: number[] = [];
const lows: number[] = [];
let ema8 = 0;
let ema21 = 0;
let ema50 = 0;
let atr = 0; // in bps
let lastPacingSeq = -10000;
let totalTrades = 0; // run-level filled-order counter (see header note 1)
let highSinceEntry = 0; // Revision 2: high since (re-)entry, for the catastrophe stop
let stoppedOnce = false; // Revision 2: the catastrophe stop may fire at most once per run
let exitSeq = -10000;
let reentries = 0; // Revision 2: at most one re-entry after a catastrophe exit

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
    const mom20 = momentumBps(20);
    const lastRangeBps =
      ((highs[highs.length - 1] - lows[lows.length - 1]) / close) * 10000;
    const antiChase = atr > 0 && lastRangeBps > 1.8 * atr;
    const extremeSpike = atr > 0 && lastRangeBps > 2.0 * atr;
    const impactQuota = state.impactBps(SYMBOL, BUY_SLICE);

    const cash = state.cash; // bigint quote units
    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const posValue = qty === 0n ? 0n : state.value(SYMBOL, qty);

    const buy = (amount: bigint): OrderInput[] => [
      { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS },
    ];
    const sellQty = (q: bigint): OrderInput[] => [
      { side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS },
    ];

    if (qty > 0n && close > highSinceEntry) highSinceEntry = close;

    // Revision 2 — single catastrophe stop: full exit to cash only on a
    // >3.5% drawdown from the high since entry, at most once per run. No
    // tight stop, no re-entry loop: this cannot whipsaw in chop (chop DD
    // is ~3.2%, below the trigger) and only insures a real crash.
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
      return sellQty(qty);
    }

    // Revision 2 — single re-entry after a catastrophe exit, only on a
    // strongly confirmed recovery after a 30-bar cooldown. While waiting,
    // the bot stays in cash; pacing below still runs on that cash.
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
        let amt = CORE_USDC - posValue;
        if (amt > cash) amt = cash;
        const impactCore = state.impactBps(SYMBOL, amt > 0n ? amt : 1n);
        if (impactCore !== null && impactCore > 8n && amt > 0n) {
          amt = (amt * 8n) / impactCore;
        }
        if (amt >= BUY_SLICE) {
          reentries = 1;
          highSinceEntry = close;
          return buy(amt);
        }
      }
    }

    // Early core establishment (seq 2..15), skipping only an extreme spike.
    // No trend gate: the 24h dev drift (+104 bps) is captured by being in,
    // and the mirror shows an early always-on core beats waiting for
    // confirmation on every walk-forward split.
    if (posValue < CORE_MIN_USDC && seq >= CORE_FROM_BAR && seq <= CORE_TO_BAR && !extremeSpike && !stoppedOnce) {
      let amt = CORE_USDC - posValue;
      if (amt > cash) amt = cash;
      // Scale the core down if its pool impact would exceed 8 bps.
      const impactCore = state.impactBps(SYMBOL, amt > 0n ? amt : 1n);
      if (impactCore !== null && impactCore > 8n && amt > 0n) {
        amt = (amt * 8n) / impactCore;
      }
      if (amt >= BUY_SLICE) {
        highSinceEntry = close;
        return buy(amt);
      }
    }

    // Clean end: quota met at seq >= 231 — stop pacing, hold core to flatten.
    if (seq >= END_BAR && totalTrades >= TARGET_TRADES) {
      return [];
    }

    // Micro-MR pacing, seq 16..174: buy the dip, sell the bounce, cheap fills.
    // Stops automatically once totalTrades reaches 23.
    if (totalTrades < TARGET_TRADES && seq >= PACE_FROM_BAR && seq <= PACE_TO_BAR) {
      if (seq - lastPacingSeq >= PACE_GAP_BARS) {
        const dip = z <= -0.5 || mom5 <= -2;
        const bounce = z >= 0.4 || mom5 >= 2;
        if (
          impactQuota !== null &&
          impactQuota <= 3n &&
          !antiChase &&
          dip &&
          cash >= BUY_SLICE &&
          posValue < 980_000_000n
        ) {
          lastPacingSeq = seq;
          return buy(BUY_SLICE);
        }
        if (
          bounce &&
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

    // Hard failsafe, seq 175..230 (safety net to 239): when the bars left
    // are <= 4x the fills still needed, ignore z/mom5 and alternate 102
    // USDC buys / 103 USDC sells (gap >= 2 bars) so the quota is met.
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
