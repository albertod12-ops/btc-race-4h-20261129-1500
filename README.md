# btc-race-4h-20261129-1500

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A deterministic 1-minute cbBTC/USDC scalp bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty ($100 in USDC). Paper money only; the bot trades one closed 1-minute bar at a time and every order fills at the next bar's open.

## Strategy v7 — v6 champion + Deploy Guard (A1) + Staged End-of-Window Wind-Down (C)

v7 changes exactly two things on top of v6, both measured in the Python mirror (which reproduces v6's official grade-local result exactly — net and fee identical to 6 decimals) and both leaving v6's six calibrated core parameters and ENTRY_ER 0.25 untouched:

- **A1 Deploy Guard (transient):** while the staged core deploy is still in progress, a deploy slice is skipped on any bar where mom20 < -5 bps (momentum flipped mid-deploy — do not buy the fall). The guard is transient, not a latch: later bars inside the deploy window may still deploy. Effect (mirror): synthetic chop -$13.40 -> -$6.45; dev, OOS, rolling, bull, bear and dead byte-identical to v6. The permanent-abort latch variant was tested and rejected (rally slice +$13.03 -> +$12.27, rolling mean -$1.42 -> -$1.44).
- **C Staged Wind-Down:** in the final zone seq 232..239, a State-1 core is sold in impact-capped slices (<= 2 bps/bar, the same cap as the staged exit) instead of being held into the forced flatten at bar 240 (one 930 USDC sell ≈ 15 bps impact, ~$1.40). When flat inside the zone it counts as an exit (State 0 + 20-bar cooldown). Effect (mirror): slices 1/3/5 improve +$0.45/+$0.95/+$0.97, rolling mean -$1.42 -> -$1.10, worst -$5.71 -> -$5.63, bull +$21.44 -> +$21.97; dev and OOS byte-identical (in the 1440-bar dev run the bot is in State 0 at bars 232..239, so the wind-down never fires mid-run). The harness provides no totalBars/end flag (BarsState carries only seq/t/warmupBars/hello; Done arrives after trading), so the zone is keyed on seq 232..239 exactly like v6's clean end.
- **Rejected: ATR volatility floor on core entry (B, 5/7/9 bps).** The dead false entry's ATR14 (5.5 bps) is HIGHER than real entries — dev rally leg 1323 (4.79 bps), dev seq 50 (4.49 bps), bull early entry (3.4 bps) — so no threshold separates them. Floor 5 blocks the 1323 leg (dev +$12.87 -> -$0.17, OOS +$9.86 -> -$1.91) while dead stays -$2.85; floor 7 blocks the bull entry entirely (bull +$21.44 -> -$1.27). Dead stays -$2.85 in v7 — the chop improvement (A1) is the gate's alternative leg.

## Strategy v6 — Slow Macro-Regime Core + Dual-Mode Quota Engine

v6 is a structural break from v3/v4/v5: it never blind-deploys a near-full core at seq 2. Instead it sits in defensive cash by default and only deploys a confirmed uptrend core, exits on slow macro breaks, and keeps the 22-trade quota alive with micro-scalps while in cash:

- **State machine (2 states, price-indicator driven, no bar-number hardcoding):**
  - **STATE 0 — DEFENSIVE CASH (default, target core 0 USDC):** protects 90–100% of capital in downtrends, crashes and chop. The only working capital is a 102 USDC micro-scalp (dip oversold z20 <= -1.35 or mom5 <= -10 bps, skip extreme down candles > 1.8*ATR and mom20 < -40 bps; exit at profit >= +20 bps, z20 >= +0.25, hold >= 14 bars, or micro-stop -45 bps).
  - **STATE 1 — CONFIRMED UPTREND (target core 930 USDC, liquidity-split impact <= 2 bps/bar):** entered only on confirmed trend — after warmup (seq >= 35): EMA15 > EMA50 AND close > EMA50 AND mom20 > +20 bps AND Kaufman ER(20) >= 0.25 held >= 3 bars, plus !antiChase (lastRangeBps <= 1.8 * ATR); early phase (seq 10..34): close > session VWAP AND EMA8 > EMA21 AND return-since-bar-1 > +20 bps held >= 3 bars (catches Bull +3% early, stays in cash on Bear -3% / early crash).
  - **EXIT State 1 -> State 0 (slow hysteresis, far more responsive than v3/v5's 350 bps stop):** (a) Macro Break — EMA15 < EMA50 AND close < EMA50 AND mom20 < -25 bps, confirmed 1 bar (measured: 1 bar beats 2/3/5 on dev AND OOS, because 1-minute bars mean-revert and a break that lasts 2–5 bars is usually already over — waiting means exiting at the bounce); or (b) Adaptive Trailing Drawdown Stop — close down >= max(145 bps, 3.0 * ATR20) from the peak since core entry AND close < EMA15. Exit is staged (impact <= 2 bps/bar); cooldown 20 bars after flat before re-entry.
  - **Why no momentum bear shield:** v4 proved every live momentum shield fails the dev gate (best -$2.30, worst -$21.16) — selling after a drop sells the bottom in a mean-reverting 1-minute market. v6's exit is a slow trend break, not a momentum panic.
- **Dual-mode quota engine (TARGET_TRADES = 22, counter exact from batch.fills):** State 1 uses v5's selective pacing (sell 103 USDC on sharp pops, buy 102 USDC on sharp dips, impact <= 3 bps, gap >= 9, seq 20..184) with one friction rule: a pacing round trip must clear >= 8 bps vs the last pacing price (≈ round-trip friction: fee 4 + slip 2 + impact ~2). State 0 runs the micro-scalp above. Hard failsafe seq 170..231 (bars left <= 4x fills needed, gap >= 2; State 0: buy 102 USDC with relaxed conditions + close after >= 2 bars; State 1: alternate sell/buy) so 100% of 4h windows finish >= 22 filled orders, 0 rejections, without ever sacrificing cash protection in State 0. Clean end only in zone seq 232..239 (a hard seq>=232 cutoff froze the bot in cash for 1200 bars of the 1440-bar dev run in an early revision — the zone fix was worth +$4.15).
- **Run-level fill counter:** totalTrades counted directly from each batch's fills (status `filled`, side buy/sell, client_id not starting with `_`). NEVER from `f.fill_bar`, which is a bar timestamp in milliseconds, not a seq.
- **Deterministic:** no randomness, no clock, no network, no files outside the repo, BigInt exact arithmetic, max 1 order per bar, max_slippage_bps 250.

## Local grade (dev window, kit grade-local, process driver, Node 24.22.1)

- **v7 (mirror, pending koordinator grade-local 2x):** Net PnL **+$12.87**, 56 trades, 0 rejected, max drawdown 0.79%, fees $3.29, slippage+impact $2.95, gross PnL +$19.10, 2x-fee PnL +$9.58 (mirror; official v6 2x-fee +$9.57 — mirror reads +$0.006 high on the 2x-fee replay, same as v5's +$0.004). Per 4h slice (fresh start): -$1.87 / -$1.60 / -$1.86 / -$3.92 / -$1.74 / +$13.82 — wins 5/6 against both v3 and v5 (only slice 3 loses). 41 rolling 4h windows, fresh start: mean -$1.10, median -$1.95, worst -$5.63, best +$13.82, 6/41 positive, min trades 22 (>= 22 in 41/41). Walk-forward OOS total +$9.86 (A test +$12.98, B test -$3.12). Stress: bull +3% +$21.97, bear -3% -$3.74, chop -$6.45 (A1 guard; still a synthetic sine period-17 artifact, not real chop evidence), dead + slippage 1.5x -$2.85 (unchanged — the one sub-gate still missed, gate >= -$2.20).
- **v6 (grade-local resmi 2x, byte-identik):** Net PnL: **+$12.87** (dev gate > $0 — PASS; promotion gate > +$5.50 — PASS, margin +$7.37), 56 trades, 0 rejected, max drawdown 0.79%, fees $3.29, slippage+impact $2.95, gross PnL +$19.10, (fee+slip) 32.7% of gross, 2x-fee PnL +$9.57, win rate 0.429, exposure 56.30%, Sharpe 0.0252
- Per 4h slice (fresh start, mirror exact vs grade-local): -$1.87 / -$2.05 / -$1.86 / -$4.87 / -$1.74 / +$13.03 — 22 trades each except rally slice (28, exit/re-entry mid-rally)
- 41 rolling 4h windows, fresh start: mean -$1.42, median -$2.05, worst -$5.71, best +$13.03, 5/41 positive, min trades 22 (>= 22 in 41/41)
- Walk-forward: Split A train (0–959) -$2.08, test (960–1439) +$12.98; Split B train (480–1439) +$9.41, test (0–479) -$3.12 — OOS total +$9.86 vs v3 -$0.08 / v5 -$0.16, the first candidate with a clean OOS edge
- Stress (240 bar, fresh start): bull +3% +$21.44, bear -3% -$3.74, high-vol chop -$13.40 (synthetic sine period-17 artifact — the early-entry leg rides the first sine upswing then macro-exits repeatedly; honest reading is no chop blowup, DD 1.47%, 22 trades), low-vol dead + slippage 1.5x -$2.85 — **the one promotion-gate miss** (gate >= -$2.20, miss $0.65; v5 also failed dead at -$2.75). Traced: one false entry at bar 50 (mom20 +35.1, ER 0.38 — stronger than a real rally leg's +22.7 / 0.30, so no threshold separates it), held 100 flat bars, exited bar 157; the loss is one false round-trip + $2.53 friction in a synthetic flat market. A structural scale-in fix was tested and rejected (dev +$12.87 -> +$4.35).
- Determinism: two independent grade-local runs reproduced byte for byte (`l1.reproduced: true`, action_log_sha256 `1bda412eee2a9a32da57f6ca9a71899f26dd94902ccadaecde4f9eeb7a81869f` both runs, result_sha256 `a498e92f…52ff`); the Python mirror reproduces the official result exactly (net and fee identical to 6 decimals)

## Honest comparison with v1, v2, v3, v4 and v5 (same kit, same driver)

| | v1 | v2 | v3 (submitted) | v4 | v5 | v6 | **v7 (mirror\*)** |
|---|---|---|---|---|---|---|---|
| Net PnL (dev 24h) | +$2.67 | -$11.85 | +$4.94 | +$4.37 | +$5.28 | +$12.87 | **+$12.87** |
| Trades / rejected | 26 / 0 | 138 / 0 | 23 / 0 | 23 / 0 | 23 / 0 | 56 / 0 | **56 / 0** |
| Fees | $1.78 | $7.47 | $1.50 | $1.64 | $1.61 | $3.29 | $3.29 |
| Slippage+impact | ~$2.49 | $10.43 | $1.38 | $1.44 | $1.44 | $2.95 | $2.95 |
| 2x-fee PnL | +$0.89 | -$19.29 | +$3.44 | +$2.73 | +$3.66 | +$9.57 | **+$9.58** |
| Max drawdown | 1.90% | 3.36% | 2.26% | 2.24% | 2.30% | 0.79% | **0.79%** |
| Dev gate | PASS | FAIL | PASS | PASS | PASS | PASS | PASS |

\* v7 numbers are mirror numbers (the mirror reproduces v6's official grade-local result exactly); the koordinator's grade-local 2x on the real `main.ts` is still pending at the time of writing — do not quote v7 as grade-local until that lands.

v6 beats every earlier version on the official dev window (+$12.87 vs v5 +$5.28 / v3 +$4.94) AND — unlike v4/v5 — the edge repeats out-of-sample: OOS total +$9.86 vs v3 -$0.08 / v5 -$0.16, rolling fresh-start mean -$1.42 vs -$4.69/-$5.24, worst window -$5.71 vs -$20.90/-$22.33, crash slice -$1.74 vs -$19.73/-$20.64, bear stress -$3.74 vs -$27.62/-$31.10, DD 0.79% vs 2.26%/2.30%. It wins 5/6 slices against both v3 and v5 (only slice 3 loses, -$4.87 vs v3 -$3.17; rally-slice margin over v5 is only +$0.02 — fragile, do not overstate). The one promotion-gate miss is synthetic Dead (-$2.85 vs gate -$2.20, miss $0.65; v5 also failed Dead at -$2.75): a single false entry in a perfectly flat synthetic market, proven inseparable at entry time from a real rally leg. v3 (submission 01a22b90-34ac-70d0-a687-2a15a9c69670) remains the submitted entry; v6 is the recommended replacement candidate, with the Dead miss disclosed — the submit decision stays with the user.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) via the vendored kit SDK shim in `vendor/makefun-bars.ts` (byte-identical copy of the kit's `sdk/makefun-bars.ts`, sha256 `9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=transs123&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
