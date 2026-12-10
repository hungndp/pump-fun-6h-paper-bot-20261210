# pump-fun-6h-paper-bot-20261210

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/hungndp/pump-fun-6h-paper-bot-20261210/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/hungndp/pump-fun-6h-paper-bot-20261210/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deep-dip pullback paper-trading bot for the make.fun pump.fun replay
(`pumpfun-forward-6h`, scored by `net_pnl`). It trades 10 SOL of paper money
on a live 6-hour pump.fun bonding-curve replay. No real funds, no network
access, no external data — everything the bot runs ships in this repository.

## Strategy

Most new pump.fun curves die fast, so this bot never buys a launch. It only
buys a coin that has already proved itself — aged 40–1800 slots, holding at
least 15 real SOL, priced at least 2.5x its create price at its recent high
and still at least 1.8x now — and only when it pulls back 12–35% from a
recent high that was set within the last 40 slots, while buyers are stepping
back in (at least 7 buys in the last 12 trades, net inflow ≥ 0.3 SOL, no
single sell ≥ 2 SOL, creator has not sold). One single buy of 0.15 SOL per
coin, never a re-entry, never a pyramid.

- **Exits:** half the position out at +8% of cost; the rest rides to a stop
  loss at −6%, a stall exit after 60 slots held below +2%, a hard exit after
  300 slots, a breakdown exit when the price falls 25% below its recent
  high, or an immediate exit if the creator sells while held. A trailing
  stop was swept and disabled on purpose: every trail width measured worse
  than letting winners ride to the stall/hard/breakdown exits.
- **Breadth tier:** a 0.03 SOL quick-flip tier (looser dip, 12 SOL minimum,
  +5%/−6% exits, 90-slot cap) buys guardrail coins the main tier passes
  over, so the entry clears the 20-coin minimum bar more often. On the dev
  window it added 5 coins at roughly breakeven.
- **Determinism:** no clock, no environment, no randomness. It answers each
  batch with its orders and the harness fills them two slots later. A buy
  takes two slots to fill, so a position whose buy is still pending is kept
  on the books until the fill lands, and a sent sell is only forgotten once
  the holding is gone (a failed sell is re-sent).

## Local measurements

Dev grade (kit `grade-local`, process driver — see BUILD-NOTES.md in the
comp directory for the full sweep log): net PnL **+0.522 SOL** over 25 coins
/ 25 round trips, win rate 36%, max drawdown 1.5%, guardrails met on dev,
deterministic (two executions byte-identical). The net stays positive at 2x
fees (+0.427 SOL). Honest caveat: the edge is concentrated — the top 3 coins
made 91% of the gains and without them the dev net is −0.10 SOL — so on a
fresh 6-hour window this is a good lottery ticket, not a proven edge. The
stress test (20 rebuilt dev copies) is recorded in BUILD-NOTES.md.
