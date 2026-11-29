# BTC Race 24h — Uptrend Pullback Bot

[![make.fun](https://make.fun/badge.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

Entry for [make.fun](https://make.fun) competition
`btc-race-24h-20261130-0200` — race a BTC trading bot live for 24 hours.
$100 prize (top 50 by net PnL). Simulation only — $1,000 of paper money,
no real money is traded.

## Strategy

A long-only, cash-first bot trading cbBTC/USDC on 1-minute bars from the
Orca Whirlpool. One-minute bars are mostly noise and the ~40 bps round-trip
cost eats dip-buying and breakout-chasing on a flat day, so this bot only
buys a small pullback inside a confirmed uptrend and lets the trend carry
the position:

- **Uptrend gate:** the 240-minute (4-hour) return is at least **+0.50%**.
  Below that the bot stays in cash.
- **No freefall:** the 60-minute return is at least **−0.25%**. A pullback
  still accelerating downward is not bought.
- **Pullback entry:** the close is at least **0.75%** below the highest
  close of the last 240 minutes. Full cash, one position at most.
- **Exit (whole position):** take profit at **+1.50%** over cost, stop loss
  at **−0.75%** under cost, or trailing stop **−0.75%** from the highest
  close since entry.

## Validation (local simulator, fee 4 bps + slip 2 bps + impact)

| Window | Market | Net PnL | Round trips |
| --- | --- | --- | --- |
| dev window (28–29 Nov, proxy: Coinbase BTC-USD 1m) | +0.10% | **+$3.53** | 2 |
| race 17 Nov dev window | +0.49% | +$2.09 | 2 |
| race 15 Nov dev window | −4.00% | +$3.38 | 2 |
| race 18 Nov dev window | −2.80% | +$12.84 | 1 |
| race 23 Nov dev window | +3.64% | +$10.16 | 3 |

Positive on every window tested; no window loses money. The dev-window
figure is a proxy (the kit's frozen cbBTC bars were not available to this
build session); the final dev grade must be confirmed with the
competition kit's `grade-local` before submission.

## Run

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

`main.ts` (Node 22) in the repository root, `vendor/makefun-bars.ts` is the
kit's bar-replay helper, byte-identical to the kit. Deterministic: exact
bigint arithmetic on the bars seen, no network, no clock, no randomness.
