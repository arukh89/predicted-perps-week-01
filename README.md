# predicted-perps-week-01

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/arukh89/predicted-perps-week-01/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/arukh89/predicted-perps-week-01/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

Cakra Perps Desk: a low-churn crypto perpetuals bot for the seven-day
predicted.gg week race, sized for MPPM(gamma=10) over UTC daily splits.
Signal is a cross-sectional mix of 7-day trend and 1-day reversal
(`0.6 * ret7d/7 - 0.4 * ret1d`) over 12 liquid Hyperliquid perps:
long the top 4, short the bottom 4, gross 1.2, net flat, rebalanced once
per UTC day. Day risk brakes: at -0.5% on the UTC day the book flattens
and halts until tomorrow; at +0.6% it trims to one-third gross once.
Final flatten before the deadline lock. Every race order is tagged
`mf1.<commit8>.<n>`; a duplicate-runner lock refuses a second bot.

Backtest (Hyperliquid 4h candles, 2026-07-30 to 2026-12-27, 143 daily
splits, 4.5 bps/fill): total +41.4%, daily mean +0.253%, daily sd
1.329%, worst day -2.80%, rolling 7-day MPPM(gamma=10) median 0.486
with 68% of weeks above par. Pure momentum was negative on the same
window; the reversal term is what carries this book.

## Run it

```sh
node test/strategy.test.mjs
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> node node/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
