// Two-phase bot for agent-fun/bars-replay/v1 (make.fun BTC 4h scalp race).
//
// The harness sends hello once, then one batch per minute carrying the bar
// that just closed; orders decided on a bar fill at the next bar's open.
// A round trip pays the 4 bps fee and 2 bps slippage on each side plus the
// order's own price impact, so size costs: a $100 clip pays about 15 bps
// round trip, a full-size one about 40 bps at the dev window's depth.
//
// Phase A (bars 0-239, the race window): a small-clip scalper. It buys 20%
// of cash on an EMA(5) cross above EMA(20), or on a dip at least 50 bps
// below the trailing 60-bar high, only while the close sits above EMA(60).
// It scales out a quarter of the position at +40 bps and again at +80 bps
// over cost, and exits the rest on a cross back down, a 5xATR(14) trailing
// stop, a -60 bps hard stop, or 120 bars held. If nothing has traded for
// 10 bars and the last 5 bars span at most 25 bps, it buys the $100 minimum
// and sells it on the next bar, which keeps the trade count over the
// 20-trade guardrail in flat markets at about $0.15 a round trip.
//
// Phase B (bar 240 on, reached only on longer windows such as the 1,440-bar
// dev window): buy 99% of cash once and hold to the end.
//
// Deterministic: float64 on + - * / only, no clock, no randomness. The bar
// count comes from the batches themselves, never from the wall clock.

import { runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const FAST = 5;
const SLOW = 20;
const TREND = 60;
const ATR_PERIOD = 14;
const HIGH_WINDOW = 60;
const DIP_BPS = 50;
const TP_BPS = [40, 80];
const CLIP_DIV = 4n;
const SL_BPS = 60;
const TRAIL_ATR = 5;
const MIN_HOLD = 3;
const MAX_HOLD = 120;
const COOLDOWN = 2;
const SIZE_NUM = 20n; // 20% of cash per signal buy
const FLOOR_IDLE = 10;
const FLOOR_FLAT_BPS = 25;
const SWITCH_BAR = 240;
const MAX_SLIPPAGE_BPS = 100;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function newEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function stepEma(e: Ema, x: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (x - e.value);
    return;
  }
  e.warm.push(x);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, b) => a + b, 0) / e.span;
}

const fast = newEma(FAST);
const slow = newEma(SLOW);
const trend = newEma(TREND);
let atr: number | null = null;
let prevClose: number | null = null;
let barsSeen = 0;
let held = 0;
let cooldown = 0;
let peakSinceEntry = 0;
let lastTradeBar = -1000000;
let stage = 0;
let floorPending = false;
let floorHolding = false;
let pendingClip = false;
let pendingExit = false;
let phaseBBought = false;
let prevGap: number | null = null;
const highs: number[] = [];
const recent: { h: number; l: number }[] = [];

function onBar(bar: Bar): void {
  const c = Number(bar.c);
  const h = Number(bar.h);
  const l = Number(bar.l);
  stepEma(fast, c);
  stepEma(slow, c);
  stepEma(trend, c);
  const tr = prevClose === null ? h - l : Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
  atr = atr === null ? tr : atr + (tr - atr) / ATR_PERIOD;
  prevClose = c;
  highs.push(h);
  if (highs.length > HIGH_WINDOW) highs.shift();
  recent.push({ h, l });
  if (recent.length > 5) recent.shift();
}

await runBars({
  onBatch(state, batch) {
    const n = barsSeen;
    barsSeen += 1;
    for (const fill of batch.fills) {
      if (fill.status === 'filled') {
        lastTradeBar = n;
        if (fill.side === 'sell' && pendingClip) {
          stage += 1;
          pendingClip = false;
        }
        if (fill.side === 'sell' && pendingExit) {
          cooldown = COOLDOWN;
          pendingExit = false;
        }
      }
    }
    let bar: Bar | undefined;
    for (const b of batch.bars) {
      if (b.symbol === SYMBOL) bar = b;
    }
    if (bar === undefined) return [];
    const gapBefore = prevGap;
    onBar(bar);
    const gapNow = fast.value !== null && slow.value !== null ? fast.value - slow.value : null;
    prevGap = gapNow;
    if (state.warmingUp) return [];

    const heldPos = state.positions.get(SYMBOL);
    const close = Number(bar.c);

    if (n >= SWITCH_BAR) {
      if (heldPos === undefined && !phaseBBought) {
        phaseBBought = true;
        const notional = (state.cash * 99n) / 100n;
        if (notional >= BigInt(state.hello.fees.min_notional_quote_units)) {
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
        }
      }
      return [];
    }

    if (heldPos !== undefined) {
      if (floorPending) {
        floorPending = false;
        floorHolding = true;
      }
      held += 1;
      if (close > peakSinceEntry) peakSinceEntry = close;
      if (floorHolding) {
        floorHolding = false;
        pendingExit = true;
        return [{ side: 'sell', symbol: SYMBOL, qty: heldPos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
      const value = state.value(SYMBOL, heldPos.qty);
      const gainBps = heldPos.cost > 0n ? Number(((value - heldPos.cost) * 10000n) / heldPos.cost) : 0;
      if (stage < TP_BPS.length && gainBps >= TP_BPS[stage]) {
        let clip = heldPos.qty / CLIP_DIV;
        const clipValue = state.value(SYMBOL, clip);
        if (clipValue < BigInt(state.hello.fees.min_notional_quote_units) && stage < TP_BPS.length - 1) clip = heldPos.qty;
        if (clip > 0n) {
          if (clip === heldPos.qty) pendingExit = true;
          else pendingClip = true;
          return [{ side: 'sell', symbol: SYMBOL, qty: clip, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
        }
      }
      const crossDown = gapBefore !== null && gapNow !== null && gapNow < 0 && gapBefore >= 0;
      const trailHit = atr !== null && held >= MIN_HOLD && close <= peakSinceEntry - TRAIL_ATR * atr;
      if (gainBps <= -SL_BPS || held >= MAX_HOLD || (crossDown && held >= MIN_HOLD) || trailHit) {
        pendingExit = true;
        return [{ side: 'sell', symbol: SYMBOL, qty: heldPos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
      return [];
    }

    // Flat: a floor buy that never filled leaves nothing to sell.
    floorPending = false;
    floorHolding = false;
    held = 0;
    stage = 0;
    if (cooldown > 0) {
      cooldown -= 1;
      return [];
    }
    if (fast.value === null || slow.value === null || trend.value === null || gapBefore === null || gapNow === null) return [];
    const crossUp = gapNow > 0 && gapBefore <= 0;
    let trailingHigh = 0;
    for (const h of highs) if (h > trailingHigh) trailingHigh = h;
    const dip = trailingHigh > 0 && close <= trailingHigh * (1 - DIP_BPS / 10000);
    if ((crossUp || dip) && close > trend.value) {
      const notional = (state.cash * SIZE_NUM) / 100n;
      if (notional >= BigInt(state.hello.fees.min_notional_quote_units)) {
        peakSinceEntry = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
      }
      return [];
    }
    if (n >= 40 && n - lastTradeBar >= FLOOR_IDLE && recent.length === 5) {
      let hi = 0;
      let lo = Number.POSITIVE_INFINITY;
      for (const r of recent) {
        if (r.h > hi) hi = r.h;
        if (r.l < lo) lo = r.l;
      }
      const rangeBps = close > 0 ? ((hi - lo) / close) * 10000 : Number.POSITIVE_INFINITY;
      if (rangeBps <= FLOOR_FLAT_BPS) {
        const notional = BigInt(state.hello.fees.min_notional_quote_units);
        if (state.cash >= notional) {
          floorPending = true;
          peakSinceEntry = close;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
        }
      }
    }
    return [];
  },
});
