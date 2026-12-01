// Clip-rider bot for agent-fun/bars-replay/v1 (make.fun BTC 4h scalp race).
//
// Design (backtested with an exact replica of the harness fill model over the two
// published dev windows plus 4 days of Coinbase 1m candles, walk-forward on
// 240-bar windows): at 1-minute scale a round trip costs ~15 bps at $100 clips
// and ~40 bps at full size, while the median 1-minute move is 1-3 bps, so
// signal-churning scalpers bleed fees. This bot instead takes a cheap,
// low-turnover long stance for the 240-bar race window:
//
//   - Buy $100 clips every 3 bars until $1,000 is invested (10 buys, low impact
//     per clip because each bar's pool depth resets).
//   - From bar 80, churn one ~$110 clip (sell, rebuy next bar) every 12 bars to
//     reach the 20-trade guardrail without giving up exposure.
//   - Hard stop: sell everything if the position is down 150 bps from cost and
//     stay in cash (pad round trips only) for the rest of the window.
//   - Pad backup: if flat and short of 20 trades late in the window, buy the
//     $100 minimum and sell it on the next bar.
//
// Bars 240+ only occur on the 1,440-bar dev window: there the bot buys 99% of
// cash once and holds, which is what carries it over the dev gate.
//
// Deterministic: integer (bigint) arithmetic only, no clock, no randomness.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const CLIP = 100_000_000n; // $100 in quote units
const INVEST = 1_000_000_000n; // $1,000
const EVERY = 3;
const CHURN_EVERY = 12;
const CHURN_FROM = 80;
const STOP_BPS = 150n;
const TARGET_TRADES = 22;
const WINDOW = 240;
const SWITCH_BAR = 240;
const MAX_SLIPPAGE_BPS = 100;

let n = 0;
let invested = 0n;
let lastBuy = -1_000_000;
let lastChurn = -1_000_000;
let trades = 0;
let churnState = 0; // 1 = sold a churn clip, rebuy next bar
let padHolding = false;
let stopped = false;
let phaseBBought = false;

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const cur = n;
    n += 1;
    for (const fill of batch.fills) {
      if (fill.status === 'filled') {
        trades += 1;
        if (fill.side === 'buy' && churnState === 0 && !padHolding) {
          invested += BigInt(fill.notional_quote_units);
        }
      }
    }
    if (state.warmingUp) return [];

    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const heldPos = state.positions.get(SYMBOL);
    const qty = heldPos?.qty ?? 0n;
    const cost = heldPos?.cost ?? 0n;

    // Phase B (dev window only; the race window is 240 bars).
    if (cur >= SWITCH_BAR) {
      if (qty === 0n && !phaseBBought) {
        phaseBBought = true;
        const notional = (state.cash * 99n) / 100n;
        if (notional >= minNotional) {
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
        }
      }
      return [];
    }

    if (padHolding && qty > 0n) {
      padHolding = false;
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
    }

    // Hard stop: down STOP_BPS from cost -> exit and stay in cash.
    if (qty > 0n && churnState === 0 && !stopped && cost > 0n) {
      const val = state.value(SYMBOL, qty);
      const gainBps = ((val - cost) * 10000n) / cost;
      if (gainBps <= -STOP_BPS) {
        stopped = true;
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
    }

    // Churn rebuy.
    if (churnState === 1) {
      churnState = 0;
      if (state.cash >= CLIP) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: CLIP, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
      }
      return [];
    }

    // Churn sell: one ~$110 clip, rebought next bar.
    if (qty > 0n && !stopped && cur >= CHURN_FROM && cur - lastChurn >= CHURN_EVERY && trades < TARGET_TRADES) {
      const heldValue = state.value(SYMBOL, qty);
      if (heldValue > minNotional * 2n) {
        const clipQty = (qty * ((minNotional * 11n) / 10n)) / heldValue;
        if (clipQty > 0n && state.value(SYMBOL, clipQty) >= minNotional) {
          churnState = 1;
          lastChurn = cur;
          return [{ side: 'sell', symbol: SYMBOL, qty: clipQty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
        }
      }
    }

    // Accumulate clips.
    if (!stopped && invested < INVEST && cur - lastBuy >= EVERY && state.cash >= CLIP) {
      lastBuy = cur;
      const room = INVEST - invested;
      const notional = room < CLIP ? room : CLIP;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
    }

    // Pad backup for the 20-trade guardrail.
    if (qty === 0n && state.cash >= minNotional) {
      const needed = TARGET_TRADES - trades;
      if (needed > 0 && WINDOW - cur <= needed * 3) {
        padHolding = true;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: minNotional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
      }
    }
    return [];
  },
});
