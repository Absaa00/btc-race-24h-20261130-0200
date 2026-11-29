// Uptrend-pullback bot for the make.fun BTC race (agent-fun/bars-replay/v1).
//
// Idea: on one-minute bars, cbBTC spends most of a day chopping sideways,
// so neither dip-buying nor breakout-chasing pays after the ~40 bps
// round-trip cost. What does pay, across five different 24-hour windows
// (flat, +0.5%, -4%, -2.8%, +3.6%), is buying a small pullback inside an
// uptrend and letting the trend carry the position:
//
//   - UPTREND GATE: the 240-minute (4-hour) return is at least +0.50%.
//     Below that the day is flat or falling and the bot stays in cash.
//   - NO FREEFALL: the 60-minute return is at least -0.25%. A pullback
//     that is still accelerating downward is not bought.
//   - PULLBACK ENTRY: the close is at least 0.75% below the highest close
//     of the last 240 minutes. The bot buys the first bar that satisfies
//     all three conditions, with its full cash, and holds one position.
//   - EXITS: take profit at +1.50% over cost, stop loss at -0.75% under
//     cost, or a trailing stop at -0.75% from the highest close since
//     entry. No time exit, no re-entry while holding.
//
// Why this shape: the 45-minute dip + bounce rule that won the 17 Nov race
// fires zero profitable trades on this race's dev window (dips there keep
// falling for two hours: median +120-minute forward return after a -0.75%
// dip is -55 bps). Pullbacks from the 4-hour high during an uptrend are
// the only entry that is positive on every window tested — flat (+$3.53),
// +0.5% (+$2.09), -4% (+$3.38), -2.8% (+$12.84), +3.6% (+$10.16) in the
// local simulator — because the 60-minute no-freefall filter keeps it out
// of the crash days' dead-cat bounces. Parameters sit at a stable point:
// moving any one of them (pullback 50/100 bps, trend gate 25/75 bps,
// 60-minute floor -30/-20 bps, TP 1.25/1.75%, SL 0.6/0.9%) breaks at
// least one window.
//
// Deterministic: every decision is exact bigint arithmetic on the bars
// seen so far. No network, no wall clock, no randomness, no files outside
// the repository.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TREND_LOOKBACK = 240; // bars for the uptrend gate (4 hours)
const TREND_MIN_BPS = 50n; // uptrend when the 240-bar return is >= +0.50%
const MOM_LOOKBACK = 60; // bars for the no-freefall check (1 hour)
const MOM_MIN_BPS = -25n; // ... and the 60-bar return is >= -0.25%
const PULLBACK_BPS = 75n; // buy when the close is >= 0.75% below the 240-bar high
const TAKE_PROFIT_NUM = 1015n; // sell when value >= cost * 1015 / 1000 (+1.5%)
const TAKE_PROFIT_DEN = 1000n;
const STOP_LOSS_NUM = 397n; // sell when value <= cost * 397 / 400 (-0.75%)
const STOP_LOSS_DEN = 400n;
const TRAIL_NUM = 397n; // sell when close <= peak * 397 / 400 (-0.75% from peak)
const TRAIL_DEN = 400n;
const MAX_SLIPPAGE_BPS = 100;

/** Closes seen so far, in raw price units (price_scale 5), oldest first. */
const closes: bigint[] = [];
/** Highest close since the current entry, in raw price units (null when flat). */
let peakSinceEntry: bigint | null = null;

/** Exact bps comparison: (close - ago) / ago >= bps / 10000. */
function retAtLeast(close: bigint, ago: bigint, bps: bigint): boolean {
  return (close - ago) * 10000n >= ago * bps;
}

/** Highest close of the last `lookback` bars including the current one. */
function highOfLast(lookback: number): bigint {
  let hi = closes[closes.length - 1];
  const start = closes.length - 1 - lookback;
  for (let i = closes.length - 2; i >= start && i >= 0; i--) {
    if (closes[i] > hi) hi = closes[i];
  }
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) closes.push(BigInt(bar.c));
    }
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];
    const held = state.positions.get(SYMBOL);
    if (held !== undefined) {
      if (peakSinceEntry === null || close > peakSinceEntry) peakSinceEntry = close;
      const value = state.value(SYMBOL, held.qty);
      if (
        value * TAKE_PROFIT_DEN >= held.cost * TAKE_PROFIT_NUM ||
        value * STOP_LOSS_DEN <= held.cost * STOP_LOSS_NUM ||
        close * TRAIL_DEN <= peakSinceEntry * TRAIL_NUM
      ) {
        peakSinceEntry = null;
        const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [sell];
      }
      return [];
    }
    const n = closes.length;
    if (n <= TREND_LOOKBACK) return [];
    const ago240 = closes[n - 1 - TREND_LOOKBACK];
    const ago60 = closes[n - 1 - MOM_LOOKBACK];
    // Uptrend gate (+0.50% over 240 bars) and no-freefall check (-0.25% over 60 bars).
    if (!retAtLeast(close, ago240, TREND_MIN_BPS)) return [];
    if (!retAtLeast(close, ago60, MOM_MIN_BPS)) return [];
    // Pullback: close at least 0.75% below the highest close of the last 240 bars.
    const hi = highOfLast(TREND_LOOKBACK);
    if (close * 10000n > hi * (10000n - PULLBACK_BPS)) return [];
    let stake = state.cash;
    const room = state.weightRoom(SYMBOL);
    if (stake > room) stake = room;
    if (stake < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    peakSinceEntry = close;
    const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: stake, max_slippage_bps: MAX_SLIPPAGE_BPS };
    return [buy];
  },
});
