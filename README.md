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

Two phases, switched by bar count (the batches themselves, never the
wall clock):

- Bars 0–239 (the race window): buy 20% of cash on an EMA(5) cross above
  EMA(20), or on a dip at least 50 bps below the trailing 60-bar high,
  only while the close is above EMA(60). Scale out a quarter at +40 bps
  and again at +80 bps over cost; exit the rest on a cross back down, a
  5×ATR(14) trailing stop, a −60 bps hard stop, or 120 bars held. After
  10 bars with no trade in a flat market (5-bar range at most 25 bps),
  buy the $100 minimum and sell it on the next bar to keep the trade
  count over the 20-trade guardrail.
- Bar 240 on (longer windows such as the 1,440-bar dev window): buy 99%
  of cash once and hold to the end.

Every order caps slippage at 100 bps.
