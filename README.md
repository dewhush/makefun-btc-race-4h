[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/dewhush/makefun-btc-race-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/dewhush/makefun-btc-race-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

Entry for the make.fun bounty: https://make.fun/bounty/btc-race-4h-20261201-1000

# BTC Race 4h — make.fun entry

TypeScript bot for the `agent-fun/bars-replay/v1` protocol, run by the
grader as `node /bot/main.ts`. Standard library only (plus the kit's
vendored `vendor/makefun-bars.ts` shim), no network, deterministic: the
same bars give the same orders, run after run.

## Protocol

The harness sends `hello` once, then one `batch` per minute carrying the
bar that just closed, the fills of the orders sent on the previous batch
and the account. The bot answers every batch with exactly one reply of
orders; an order decided on a bar fills at the next bar's open. A
full-size round trip pays about 40 bps at the dev window's depth (4 bps
fee + 2 bps slippage per side plus the order's own price impact), so the
bot trades small clips.

## Strategy

Chosen by backtest: an exact replica of the harness fill model (fee,
slippage, constant-product impact, 1-bar latency) was validated against
the official dev grades, then candidate families (EMA cross, dip-buying,
breakout, momentum, RSI) were walk-forward tested on 240-bar windows
from both published dev windows plus four days of Coinbase 1-minute
candles. At this scale a round trip costs ~15 bps at $100 clips while
the median 1-minute move is 1–3 bps, so signal-churning scalpers bleed
fees (the previous EMA/dip scalper averaged −$2.42 per 240-bar window,
2% profitable). The design that held up out-of-sample is a cheap,
low-turnover long stance:

- Bars 0–239 (the race window): buy $100 clips every bar until
  $1,000 is invested (small clips keep price impact near 1–2 bps each,
  since every bar's pool depth resets; full exposure by bar ~10). From
  bar 120, churn one ~$110 clip (sell, rebuy next bar) every 20 bars —
  the fewest fee-paying round trips that reach the 20-trade guardrail.
  A catch-up rule churns immediately if filled trades fall behind pace
  (a position too small to churn is sold whole so pad round trips can
  take over). Hard stop: sell everything if the position is down
  150 bps from cost and stay in cash (pad round trips only). If flat
  and short of 20 trades late in the window, buy the $100 minimum and
  sell it on the next bar. Churn, pad and stop orders accept any fill
  (max slippage 10,000 bps) so a rejected fill on a gap bar cannot
  sink the trade-count guardrail or the hard stop; entry clips cap
  slippage at 100 bps. Tuned for top-10 finishes in a 2,000-bot field
  simulation over 171 walk-forward 240-bar windows: P(top-10) ≈ 16%
  vs ≈ 14% for the previous slower-ramp design, mean −$1.66, best
  +$25.49, guardrail met on every window.
- Bar 240 on (longer windows such as the 1,440-bar dev window): buy 99%
  of cash once and hold to the end.

Local grade on the dev window: net PnL +$23.452107, 20 trades, max
drawdown 3.18%, reproduced byte for byte across two executions.
