// Cakra Perps Desk strategy: cross-sectional mix of 7-day trend and 1-day reversal.
//
// Backtest (Hyperliquid 4h candles, 12 liquid perps, 2026-07-30..2026-12-27,
// 143 daily splits, 4.5 bps/fill fee): long top-4 / short bottom-4 at gross 1.2,
// daily rebalance, day stop -0.5% flatten+halt, day lock +0.6% trim to 1/3 gave
// total +41.4%, daily mean +0.253%, daily sd 1.329%, worst day -2.80%,
// rolling 7-day MPPM(gamma=10) median 0.486, 68% of weeks above par.
// Pure momentum (same universe) was negative over the same window, which is
// why the 1-day reversal term carries the larger weight.
export const COINS = ['BTC', 'ETH', 'SOL', 'HYPE', 'ZEC', 'XRP', 'NEAR', 'TAO', 'DOGE', 'AAVE', 'UNI', 'ENA'];
export const GROSS = 1.2;
export const SIDE_COUNT = 4;
export const DAY_STOP = -0.005;
export const DAY_LOCK = 0.006;
export const REBALANCE_BAND = 0.03;
export const MAX_ORDER_FRAC = 0.2;

export function symbolFor(coin) {
  return `${coin}-PERP.HYPERLIQUID`;
}

// closes: 4h closes oldest..newest, at least 43 bars (7 days + 1).
export function mixSignal(closes) {
  if (!Array.isArray(closes) || closes.length < 43) return null;
  const last = closes[closes.length - 1];
  const dayAgo = closes[closes.length - 7];
  const weekAgo = closes[closes.length - 43];
  if (!(last > 0 && dayAgo > 0 && weekAgo > 0)) return null;
  const ret1d = last / dayAgo - 1;
  const ret7d = last / weekAgo - 1;
  return 0.6 * (ret7d / 7) - 0.4 * ret1d;
}

// signals: Map coin -> signal. Returns Map coin -> target weight (fraction of equity).
export function targetWeights(signals, gross = GROSS, sideCount = SIDE_COUNT) {
  const ranked = [...signals.entries()]
    .filter(([, s]) => Number.isFinite(s))
    .sort((a, b) => b[1] - a[1])
    .map(([coin]) => coin);
  const weights = new Map(COINS.map((c) => [c, 0]));
  if (ranked.length < sideCount * 2) return weights;
  const per = gross / (sideCount * 2);
  for (const coin of ranked.slice(0, sideCount)) weights.set(coin, per);
  for (const coin of ranked.slice(-sideCount)) weights.set(coin, -per);
  return weights;
}

// Day risk state machine. dayReturn is equity change since UTC day start.
// Returns 'halt' (flatten, no re-entry today), 'lock' (trim to 1/3 once), or 'hold'.
export function dayAction(dayReturn, alreadyLocked) {
  if (dayReturn <= DAY_STOP) return 'halt';
  if (!alreadyLocked && dayReturn >= DAY_LOCK) return 'lock';
  return 'hold';
}

// Orders needed to move current weights to targets, respecting the band and
// the venue's per-order cap. Each order: {coin, deltaFrac} signed fraction.
export function planOrders(current, target, band = REBALANCE_BAND) {
  const orders = [];
  for (const coin of COINS) {
    const delta = (target.get(coin) ?? 0) - (current.get(coin) ?? 0);
    if (Math.abs(delta) < band) continue;
    let remaining = delta;
    while (Math.abs(remaining) > 1e-9) {
      const chunk = Math.sign(remaining) * Math.min(Math.abs(remaining), MAX_ORDER_FRAC);
      orders.push({ coin, deltaFrac: chunk });
      remaining -= chunk;
    }
  }
  return orders;
}
