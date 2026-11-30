# btc-race-4h-20261129-1500

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/albertod12-ops/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A deterministic 1-minute cbBTC/USDC scalp bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty ($100 in USDC). Paper money only; the bot trades one closed 1-minute bar at a time and every order fills at the next bar's open.

## Strategy v5 — Split 990 Core + Strict Quota Pacing + Parked Spike Trim

v5 keeps v3's cost discipline (run-level 23-trade quota, ~$1.50–$1.61 fees, 0 rejections) and fixes v3's under-deployed start: v3's single-bar buy was cut by pool impact to 548.92 USDC, leaving ~$450 idle during rallies. v5 deploys a near-full core early and paces the quota only on sharp local moves:

- **Run-level fill counter:** totalTrades counted directly from each batch's fills (status `filled`, side buy/sell, client_id not starting with `_`). NEVER from `f.fill_bar`, which is a bar timestamp in milliseconds, not a seq.
- **Liquidity-split core (98.5% target, 990 USDC):** deploy seq 2..20, skipping only an extreme spike (lastRangeBps > 2.0 * ATR), with each bar's slice capped so impactBps <= 5 (typically ~3 bars of ~330 USDC at the frozen ~634k USDC depth), plus catch-up seq 21..60 if deployment is blocked by a spike. This cuts constant-product impact by ~50% vs a one-shot buy while putting $990 to work immediately in rallies.
- **Spike trim & reload engine — PARKED INERT (honest note):** the parabolic-spike trim (sell 150–250 USDC at z20 >= +2.10 and mom10 >= +32 bps, reload on z20 <= -0.25 or mom5 <= -4 bps) was built, tuned over a 432-combination grid, and measured — every live setting failed at least one promotion gate. The two measured trim cycles earned -3.7 and +2.0 bps alpha vs ~13 bps round-trip cost (fee 8 + slip 4 + impact 1–2): parabolic spikes in this data are level shifts, not transients, so the reload fires 4–6 bars later at the same or a higher price. Rev1 (trim live) scored +$5.01 net but only +$3.14 2x-fee — gate FAIL. In Rev2 its trigger is set beyond reach (TRIM_Z20 = 99); the engine, reload logic and constants stay in the code and can be re-armed with one constant. A deeper-reload diagnostic (z -1.5 / mom5 -16) scored +$5.33 / +$3.46 but was rejected: outside the tuned range, built on exactly 2 reload prices, 2x-fee margin only +$0.02, no OOS edge.
- **Catastrophe-only stop (from v3):** single 350 bps stop, at most once per run, with at most one re-entry on a strongly confirmed recovery (EMA8 > EMA21, close > EMA50, mom20 > +25 bps, ER >= 0.25, cooldown >= 30 bars). No momentum bear shield — v4 proved every live momentum shield fails the dev gate (best -$2.30, worst -$21.16) because 1-minute cbBTC mean-reverts on 10–30 bar horizons.
- **High-selectivity pacing (target 23 filled orders per run):** quota buy 102 USDC ONLY on sharp dips (z20 <= -1.25 or mom5 <= -8 bps), sell 103 USDC ONLY on sharp pops (z20 >= +1.15 or mom5 >= +8 bps), seq 20–184, min gap 9 bars, impact <= 3 bps, anti-chase; hard failsafe seq 185–231 (bars left <= 4x fills needed, gap >= 2, alternating buy/sell; if cash < 102 USDC and the position is large, sell 103 USDC first — with a 990 core, cash is ~10 USDC) so 100% of 4h windows finish >= 22 filled orders, 0 rejections.
- **Clean end (seq >= 232, quota met):** stop new orders; hold the full core through the final flatten.
- **Deterministic:** no randomness, no clock, no network, no files outside the repo, BigInt exact arithmetic, max 1 order per bar, max_slippage_bps 250.

## Local grade (dev window, kit grade-local, process driver, Node 24.22.1)

- Net PnL: **+$5.28** (dev gate > $0 — PASS; promotion gate > +$4.95 — PASS), 23 trades, 0 rejected, max drawdown 2.30%, fees $1.61, slippage+impact $1.44, gross PnL +$8.33, (fee+slip) 36.7% of gross, 2x-fee PnL +$3.66, win rate 1.000, exposure 97.11%, Sharpe 0.0069
- Per 4h slice (fresh start, mirror exact vs grade-local): -$2.44 / -$6.32 / -$5.87 / -$3.74 / -$20.64 / +$13.01 — 23 trades each
- 41 rolling 4h windows, fresh start: mean -$5.24, median -$5.66, worst -$22.33, best +$15.29, 5/41 positive, min trades 23 (>= 22 in 41/41)
- Walk-forward: Split A train (0–959) -$2.73, test (960–1439) +$3.66; Split B train (480–1439) +$4.16, test (0–479) -$3.82 — 1–1 vs v3, no out-of-sample collapse
- Stress (240 bar, fresh start): bull +3% +$24.64, bear -3% -$31.10, high-vol chop +$9.32 (synthetic sine — the strict dip/pop pacing market-makes the regular wave; do not read as proof for real chop; the honest reading is no chop blowup, DD 2.96–2.98%), low-vol dead + slippage 1.5x -$2.75 — 23 trades in all four
- Determinism: two independent grade-local runs reproduced byte for byte (`l1.reproduced: true`, action_log_sha256 `7e4f6747a8741cc2d2c636744d7a35d63427c62544629a6172df73eb23075679` both runs, result_sha256 `de074b70…67ab`); the Python mirror reproduces the official result exactly (net and fee identical to 6 decimals)

## Honest comparison with v1, v2, v3 and v4 (same kit, same driver)

| | v1 | v2 | v3 (submitted) | v4 | v5 |
|---|---|---|---|---|---|
| Net PnL (dev 24h) | +$2.67 | -$11.85 | +$4.94 | +$4.37 | **+$5.28** |
| Trades / rejected | 26 / 0 | 138 / 0 | 23 / 0 | 23 / 0 | 23 / 0 |
| Fees | $1.78 | $7.47 | $1.50 | $1.64 | $1.61 |
| Slippage+impact | ~$2.49 | $10.43 | $1.38 | $1.44 | $1.44 |
| 2x-fee PnL | +$0.89 | -$19.29 | +$3.44 | +$2.73 | +$3.66 |
| Max drawdown | 1.90% | 3.36% | 2.26% | 2.24% | 2.30% |
| Dev gate | PASS | FAIL | PASS | PASS | PASS |

v5 beats v3 cleanly on the official dev window (+$5.28 vs +$4.94, +$0.34 net, +$0.23 2x-fee) and passes the promotion gate, but the edge is narrow and comes almost entirely from the larger core (990 vs 892 USDC) catching the dev window's +104 bps drift — it does NOT repeat on out-of-sample tests (Split A +$3.66 vs v3 +$3.76, Split B -$3.82 vs -$3.84), and v5 is worse than v3 on rolling fresh-start mean/median (-$5.24/-$5.66 vs -$4.69/-$4.90), 4 of 6 slices, bear stress (-$31.10 vs -$27.62) and dead stress (-$2.75 vs -$1.48). A bigger core is a bigger directional bet in both directions (bull +$24.64 vs +$22.10; bear -$31.10 vs -$27.62). v3 (submission 01a22b90-34ac-70d0-a687-2a15a9c69670) remains the submitted entry; v5 is a candidate that only makes sense if the live race window is expected to drift up — on measured out-of-sample data it has no clean edge over v3.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) via the vendored kit SDK shim in `vendor/makefun-bars.ts` (byte-identical copy of the kit's `sdk/makefun-bars.ts`, sha256 `9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=transs123&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
