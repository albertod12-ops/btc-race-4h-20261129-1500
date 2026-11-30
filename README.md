# btc-race-4h-20261129-1500

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A deterministic 1-minute cbBTC/USDC scalp bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty ($100 in USDC). Paper money only; the bot trades one closed 1-minute bar at a time and every order fills at the next bar's open.

## Strategy v3 — High-Exposure Core + Micro-MR Quota, 1x per Run

1-minute cbBTC moves are tiny (median |move| ~1.9 bps, 30% of bars flat) and a full-size round trip costs ~15–26 bps in fees, slippage and pool impact. The bot therefore holds a large core long and meets the >=20-trades guardrail with the cheapest possible fills — charged ONCE PER RUN, not once per block. v2 failed (-$11.85) because it repeated 23 pacing fills in every 240-bar block (138 trades over the dev window, ~$17.90 friction vs +$6.05 gross) and its tight 150–200 bps crash-exit whipsawed catastrophically in chop (-$79.72). v3 fixes both:

- **Run-level fill counter:** totalTrades is counted directly from each batch's fills (status `filled`, side buy/sell, client_id not starting with `_`). NEVER from `f.fill_bar`, which is a bar timestamp in milliseconds, not a seq (the v1/v2 bug that left the block counter stuck at 0).
- **Core:** 892 USDC (~89% equity) established early, seq 2–15, skipping only an extreme spike (lastRangeBps > 2.0 x ATR14); scaled down only if pool impact exceeds 8 bps. Leaves ~108 USDC cash, so the first pacing buy can push exposure to ~994 USDC (~99%) on a dip. No trend gate: the 24h dev drift (+104 bps) is captured by being in, and walk-forward testing shows an early always-on core beats waiting for confirmation on every split.
- **Zero whipsaw:** NO tight stops and NO stop-out/re-entry loops. A single catastrophe stop (350 bps from the high since entry, max 1 exit per run) exists only as tail cover for a >3.5% crash; it never fires on any measured data (dev, 6 slices, 41 rolling windows, 4 stress tests), and allows at most one re-entry on a strongly confirmed recovery (EMA8 > EMA21, close > EMA50, mom20 > +25 bps, Kaufman ER(20) >= 0.25, 30-bar cooldown).
- **Pacing (target 23 filled orders per run):** quota buy 102 USDC / quota sell 103 USDC, timed by micro mean-reversion (buy the dip at z <= -0.5 or mom5 <= -2 bps, sell the bounce at z >= +0.4 or mom5 >= +2 bps), min gap 8 bars, impact <= 3 bps, anti-chase filter (skip buys after spike candles > 1.8x ATR). Pacing runs while holding the core as well as while flat, seq 16–174, and stops automatically once 23 fills are reached.
- **Hard failsafe (seq 175–230, safety net to 239):** when the bars left are <= 4x the fills still needed, relax the mean-reversion conditions and alternate buy 102 / sell 103 with gap >= 2 bars, so 100% of 4h windows finish with >= 22 filled orders and 0 rejections, even in chop or dead markets.
- **Clean end (seq >= 231, quota met):** stop pacing, hold the core through the final flatten.
- **Deterministic:** no randomness, no clock, no network, no files outside the repo, BigInt exact arithmetic, max 1 order per bar, max_slippage_bps 250.

## Local grade (dev window, kit grade-local, process driver, Node 24.22.1)

- Net PnL: **+$4.94** (dev gate > $0 — PASS), 23 trades, 0 rejected, max drawdown 2.26%, fees $1.50, slippage+impact $1.38, gross PnL +$7.83, (fee+slip) 36.9% of gross, 2x-fee PnL +$3.44, win rate 1.000, exposure 93.16%, Sharpe 0.0067
- Per 4h slice (fresh start, mirror exact vs grade-local): -$2.51 / -$4.61 / -$5.68 / -$3.17 / -$19.73 / +$12.40 — 23 trades each
- 41 rolling 4h windows, fresh start: mean -$4.69, median -$4.90, worst -$20.90, best +$15.35, 5/41 positive, min trades 23 (>= 22 in 41/41)
- 41 rolling 4h windows, continuous sub-windows: mean -$0.59, median -$0.92, worst -$17.49, best +$23.10, 16/41 positive (continuous windows are not the race — the race is a fresh 240-bar run, where the quota is met 41/41)
- Walk-forward: Split A train (0–959) -$2.79, test (960–1439) +$3.76; Split B train (480–1439) +$4.01, test (0–479) -$3.84 — no out-of-sample collapse
- Stress (240 bar, fresh start): bull +3% +$22.10, bear -3% -$27.62, high-vol chop -$6.50 (DD 3.16%), low-vol dead + slippage 1.5x -$1.48 — 23 trades in all four, no chop blowup
- Determinism: two independent grade-local runs reproduced byte for byte (`l1.reproduced: true`, action_log_sha256 `6620539a2bdf64e46356726aa69e3fe02682f1571551aa7d8bbe53f3b641a6de` both runs, result_sha256 `559f4113ec0d0541954af8dac9a88d3fbd4589732c7ac0558fa930f2ee6c8ece`); the Python mirror reproduces all 23 official orders exactly (seq, side, amount)
- The catastrophe stop (350 bps, max 1 exit) never fires on any measured data, so v3 Revision 2 scores identically to Revision 1 and only insures the unobserved >3.5% crash tail.

## Honest comparison with v1 and v2 (same kit, same driver)

| | v1 | v2 | v3 |
|---|---|---|---|
| Net PnL (dev 24h) | +$2.67 | -$11.85 | **+$4.94** |
| Trades / rejected | 26 / 0 | 138 / 0 | 23 / 0 |
| Fees | $1.78 | $7.47 | $1.50 |
| Slippage+impact | ~$2.49 | $10.43 | $1.38 |
| 2x-fee PnL | +$0.89 | -$19.29 | +$3.44 |
| Max drawdown | 1.90% | 3.36% | 2.26% |
| Dev gate | PASS | FAIL | PASS |

v3 beats v1 cleanly on full-dev Net PnL (+$4.94 vs +$2.67), 2x-fee PnL (+$3.44 vs +$0.89), rolling fresh-start mean (-$4.69 vs -$5.93) and median (-$4.90 vs -$6.36), both walk-forward out-of-sample tests, the rally slice (+$12.40 vs +$12.00), the bull stress test (+$22.10 vs +$19.30) and the chop stress test (-$6.50 vs -$30.81). v1 is slightly better only on the crash slice (-$18.81 vs -$19.73) and the bear stress test (-$26.90 vs -$27.62). v3 is the entry to submit.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) via the vendored kit SDK shim in `vendor/makefun-bars.ts` (byte-identical copy of the kit's `sdk/makefun-bars.ts`, sha256 `9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=transs123&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
