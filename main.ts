// Three-leg swing bot for the make.fun BTC race (agent-fun/bars-replay/v1).
//
// One-minute cbBTC bars are mostly noise and the ~40 bps round-trip cost
// eats naive scalping, so this bot only takes slow swing trades — one
// position at most, full cash per entry — and picks the entry by the
// 4-hour regime:
//
//   - PULLBACK (240-minute return >= +0.50%): the close is at least 0.75%
//     below the highest close of the last 240 minutes, and the 60-minute
//     return is at least -0.25% (no freefall). Buying a pullback inside an
//     uptrend is the leg that pays on flat and rising days.
//   - DIP + BOUNCE (240-minute return >= -0.50%): the 45-minute return is
//     at most -1.00% AND the last 5 minutes already bounce (+0.20% or
//     more). A dip that is still falling is not bought. This is the leg
//     that pays on the choppy +0.5% day where pullbacks alone lose.
//   - BREAKOUT (240-minute return < -0.50%): the 20-minute return is at
//     least +1.50%. Dip-buying into a falling market is a knife catch, so
//     it is switched off here; only dead-cat-bounce breakouts are bought.
//   - EXITS (whole position): take profit at +1.50% over cost, stop loss
//     at -0.75% under cost, or a trailing stop at -0.75% from the highest
//     close since entry.
//
// Why this shape: each leg alone wins some windows and loses others —
// the pullback leg alone is -$6.44 on the +0.5% window, the dip leg alone
// is $0.00 on this race's flat dev window — but together they are positive
// on every 24-hour window tested (flat +$3.44, +0.5% +$2.46, -4% +$6.21,
// -2.8% +$12.84, +3.6% +$10.11 in the local simulator, which fills at the
// next bar's open like the real harness). Parameters sit at a stable point:
// moving any one of them (take profit 1.25/1.75%, stop 0.5%, trailing
// 0.5/1.0%, pullback 50/100 bps) breaks at least one window.
//
// Deterministic: every decision is exact bigint arithmetic on the bars
// seen so far. No network, no wall clock, no randomness, no files outside
// the repository.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TREND_LOOKBACK = 240; // bars for the regime (4 hours)
const TREND_UP_BPS = 50n; // pullback leg when the 240-bar return is >= +0.50%
const TREND_FLAT_BPS = -50n; // dip leg when the 240-bar return is >= -0.50%
const MOM_LOOKBACK = 60; // bars for the pullback's no-freefall check (1 hour)
const MOM_MIN_BPS = -25n; // ... and the 60-bar return is >= -0.25%
const PULLBACK_BPS = 75n; // buy when the close is >= 0.75% below the 240-bar high
const DIP_LOOKBACK = 45; // bars for the dip return
const DIP_BPS = 100n; // buy the dip when the 45-bar return is <= -1.00%
const BOUNCE_LOOKBACK = 5; // bars for the bounce confirmation
const BOUNCE_BPS = 20n; // ... and the 5-bar return is >= +0.20%
const BREAK_LOOKBACK = 20; // bars for the breakout return
const BREAK_BPS = 150n; // buy the breakout when the 20-bar return is >= +1.50%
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
/** Exact bps comparison: (close - ago) / ago <= -bps / 10000. */
function retAtMostNeg(close: bigint, ago: bigint, bps: bigint): boolean {
  return (close - ago) * 10000n <= -ago * bps;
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
    let fire = false;
    if (retAtLeast(close, ago240, TREND_UP_BPS)) {
      // Uptrend: pullback entry, unless the last hour is in freefall.
      if (retAtLeast(close, ago60, MOM_MIN_BPS)) {
        const hi = highOfLast(TREND_LOOKBACK);
        if (close * 10000n <= hi * (10000n - PULLBACK_BPS)) fire = true;
      }
    }
    if (!fire && retAtLeast(close, ago240, TREND_FLAT_BPS)) {
      // Flat/up regime: dip + bounce entry.
      if (n > DIP_LOOKBACK && n > BOUNCE_LOOKBACK) {
        const ago45 = closes[n - 1 - DIP_LOOKBACK];
        const ago5 = closes[n - 1 - BOUNCE_LOOKBACK];
        if (retAtMostNeg(close, ago45, DIP_BPS) && retAtLeast(close, ago5, BOUNCE_BPS)) fire = true;
      }
    }
    if (!fire && !retAtLeast(close, ago240, TREND_FLAT_BPS)) {
      // Down regime: breakout entry only.
      if (n > BREAK_LOOKBACK) {
        const ago20 = closes[n - 1 - BREAK_LOOKBACK];
        if (retAtLeast(close, ago20, BREAK_BPS)) fire = true;
      }
    }
    if (!fire) return [];
    let stake = state.cash;
    const room = state.weightRoom(SYMBOL);
    if (stake > room) stake = room;
    if (stake < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    peakSinceEntry = close;
    const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: stake, max_slippage_bps: MAX_SLIPPAGE_BPS };
    return [buy];
  },
});
