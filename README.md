# btc-race-4h-20261129-1500

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A deterministic 1-minute cbBTC/USDC scalp bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty ($100 in USDC). Paper money only; the bot trades one closed 1-minute bar at a time and every order fills at the next bar's open.

## Strategy v4 — Liquidity-Split Core + Dip-Alpha Sleeve + Parked Bear Shield

v4 keeps v3's cost discipline (run-level 23-trade quota, ~$1.50 fees, 0 rejections) and upgrades its core deployment: v3's single-bar buy was cut by pool impact to 548.92 USDC, leaving ~$450 idle during rallies. v4 splits the core across bars and adds a profitable dip sleeve:

- **Run-level fill counter:** totalTrades counted directly from each batch's fills (status `filled`, side buy/sell, client_id not starting with `_`). NEVER from `f.fill_bar`, which is a bar timestamp in milliseconds, not a seq.
- **Liquidity-split core:** targetCoreUsd 960 USDC (96%) in a Strong Bull Expansion (EMA8 > EMA21 > EMA50, close > EMA50, mom20 > +12 bps, Kaufman ER(20) >= 0.22), else 820 USDC (82%, ~180 USDC dry powder for Dip-Alpha). Buys are capped per bar so impactBps <= 5.5 (typically ~350–450 USDC/bar), deploying the full 820–960 USDC over 2 consecutive bars (1 order per bar) and cutting constant-product impact by >50%.
- **Dip-Alpha sleeve:** when not in Bear Breakdown and cash >= 115 USDC, buy a 135 USDC sleeve on sharp oversold dips (z20 <= -1.35 or mom10 <= -16 bps, impact <= 2.5 bps, anti-chase) and sell the excess on a bounce of +18 bps above entry (or z20 >= +0.5, min hold 3 bars).
- **Bear crash shield — PARKED INERT (honest note):** the triple-timeframe shield (EMA8 < EMA21 < EMA50, close < EMA89, plus mom20 < -35 / mom45 < -65 / drop > 280 bps from highSinceEntry, 25-bar lockout, structural-recovery re-entry) was built, tuned and measured — every live setting failed the dev gate (best -$2.30, worst -$21.16) because it sells pullbacks and buys back recoveries, stranding the bot in cash for ~1,190 bars in Rev1 (-$7.02). In Rev2 its triggers are set beyond reach (-999 / -999 / 99999 bps); the code path, lockout and recovery stay in place and can be re-armed with 3 constants. On a synthetic linear -3% bear it would save ~$13.50 vs v3, but in synthetic chop it loses -$19.33 to -$42.79 — no configuration wins in both regimes.
- **Pacing (target 23 filled orders per run):** quota buy 102 USDC / sell 103 USDC, micro mean-reversion (buy dip z20 <= -0.5 or mom5 <= -2, sell bounce z20 >= +0.4 or mom5 >= +2), min gap 9 bars, impact <= 3 bps, anti-chase, seq 20–174; hard failsafe seq 175–230 (bars left <= 4x fills needed, gap >= 2, alternating buy/sell) so 100% of 4h windows finish >= 22 filled orders, 0 rejections.
- **Clean end (seq >= 231, quota met):** stop new orders; hold the core through the final flatten.
- **Deterministic:** no randomness, no clock, no network, no files outside the repo, BigInt exact arithmetic, max 1 order per bar, max_slippage_bps 250.

## Local grade (dev window, kit grade-local, process driver, Node 24.22.1)

- Net PnL: **+$4.37** (dev gate > $0 — PASS), 23 trades, 0 rejected, max drawdown 2.24%, fees $1.64, slippage+impact $1.44, gross PnL +$7.44, (fee+slip) 41.4% of gross, 2x-fee PnL +$2.73, win rate 1.000, exposure 94.24%, Sharpe 0.0059
- Per 4h slice (fresh start, mirror exact vs grade-local): -$3.12 / -$5.40 / -$5.24 / -$2.74 / -$20.17 / +$14.24 — 23 trades each
- 41 rolling 4h windows, fresh start: mean -$5.03, median -$5.24, worst -$22.37, best +$14.30, 5/41 positive, min trades 23 (>= 22 in 41/41)
- Walk-forward: Split A train (0–959) -$3.40, test (960–1439) +$4.63; Split B train (480–1439) +$3.47, test (0–479) -$4.46 — no out-of-sample collapse
- Stress (240 bar, fresh start): bull +3% +$23.71, bear -3% -$29.69, high-vol chop +$25.42 (synthetic sine — the sleeve market-makes the regular wave; do not read as proof for real chop), low-vol dead + slippage 1.5x -$3.11 — 23 trades in all four
- Determinism: two independent grade-local runs reproduced byte for byte (`l1.reproduced: true`, action_log_sha256 `ccf3482b3b701adbe047f5512bc96fb8a4b43dcb8f22d7562333750fe679eb07` both runs, result_sha256 `635d1b03c19bc1425f26dcca67da6a9b0a87534de7e573a994515ee32928da6c`); the Python mirror reproduces the official result exactly

## Honest comparison with v1, v2 and v3 (same kit, same driver)

| | v1 | v2 | v3 (submitted) | v4 |
|---|---|---|---|---|
| Net PnL (dev 24h) | +$2.67 | -$11.85 | **+$4.94** | +$4.37 |
| Trades / rejected | 26 / 0 | 138 / 0 | 23 / 0 | 23 / 0 |
| Fees | $1.78 | $7.47 | $1.50 | $1.64 |
| Slippage+impact | ~$2.49 | $10.43 | $1.38 | $1.44 |
| 2x-fee PnL | +$0.89 | -$19.29 | +$3.44 | +$2.73 |
| Max drawdown | 1.90% | 3.36% | 2.26% | 2.24% |
| Dev gate | PASS | FAIL | PASS | PASS |

v4 does NOT beat v3 cleanly on the official dev window (+$4.37 vs +$4.94, -$0.57) and is worse on rolling fresh-start mean/median (-$5.03/-$5.24 vs -$4.69/-$4.90) and on Split B out-of-sample (-$4.46 vs -$3.84). It wins the rally slice (+$14.24 vs +$12.40), Split A out-of-sample (+$4.63 vs +$3.76) and the bull stress test (+$23.71 vs +$22.10). v3 (submission 01a22b90-34ac-70d0-a687-2a15a9c69670) remains the submitted entry; v4 is a candidate that only makes sense if the live race window is expected to crash hard (where a re-armed shield would help) — on measured dev data it should not replace v3.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) via the vendored kit SDK shim in `vendor/makefun-bars.ts` (byte-identical copy of the kit's `sdk/makefun-bars.ts`, sha256 `9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=transs123&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
