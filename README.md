# pump-fun-6h-paper-bot-20261210

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/hungndp/pump-fun-6h-paper-bot-20261210/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/hungndp/pump-fun-6h-paper-bot-20261210/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A two-tier pullback paper-trading bot for the make.fun pump.fun replay
(`pumpfun-forward-6h`, scored by `net_pnl`). It trades 10 SOL of paper money
on a live 6-hour pump.fun bonding-curve replay. No real funds, no network
access, no external data — everything the bot runs ships in this repository.

## Strategy (v2)

The final window is 6 hours and entries must round-trip at least 0.01 SOL on
at least 20 coins to rank above guardrail misses, so the bot is built as two
tiers with separate jobs:

- **Main tier (the money):** never buys a launch. It buys a proven runner —
  aged 40–1800 slots, at least 15 real SOL in the curve, priced at least
  2.5x its create price at a recent high set within 40 slots and still at
  least 1.8x now — only on a 12–35% pullback from that high while buyers
  step back in (at least 7 buys in the last 12 trades, net inflow at least
  0.3 SOL, no single sell of 2 SOL or more, creator has not sold). Stake is
  0.40 SOL, capped by the harness limit of 1% of the curve's real reserve.
  Exits: 34% out at +8% of cost; the rest rides to a −6% stop, a 60-slot
  stall below +2%, a 300-slot hard cap, a −25% breakdown from the recent
  high, or a creator sell.
- **Breadth tier (the coin bar):** minimum-size 0.01 SOL buys on looser
  pullbacks (age at least 20 slots, at least 6 real SOL, at least 1.1x
  create price, 2–45% below a high set within 160 slots, same buy-flow
  test), with lottery exits (+30% take, −15% stop, 900-slot cap) and a hard
  cap of 32 breadth buys per run so the tier stops spending once the bar is
  safely cleared.
- **Determinism:** no clock, no environment, no randomness. Orders fill two
  slots after they are decided; a position whose buy is still pending stays
  on the books, and a failed sell is re-sent.

## Local measurements

Measured with an independent local replay of the dev window (bonding-curve
fills, 1.25% curve fees per side, tx fees, 2-slot latency; the same replay
scores the v1 bot at +0.24 SOL / 27 coins against its +0.52 SOL / 25 coins
kit grade, so treat these as relative, not absolute): v2 nets **+0.55 SOL
over 51 coins** on the full 24h dev window with max drawdown 2.2%. Split
into four standalone 6h quarters it holds **26 / 25 / 37 / 32 coins**
(mean 30, all above the 20-coin bar) with quarter PnL
+0.023 / −0.001 / −0.029 / +0.508 SOL (median +0.011). A per-coin bootstrap
of 6h windows gives a median of +0.019 SOL with 57% of resamples positive.
Honest caveat: the upside is still concentrated in the main tier's runners —
without the top 3 coins the dev net is negative — so this is a
guardrail-safe lottery ticket with a much better floor than v1, not a
proven edge.
