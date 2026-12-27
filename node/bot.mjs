// Cakra Perps Desk live bot for predicted-perps-week-01 (Node 22+, stdlib only).
// Runs outside the sandbox against https://api.predicted.gg, tagging every
// race order mf1.<commit8>.<n>. Prices/signals from Hyperliquid public API.
//
// Cadence: poll every 5 minutes for the day stop/lock; rebalance once per UTC
// day (first poll at/after 00:05 UTC, or immediately on first start) to the
// cross-sectional mix targets. A restart never rebalances by itself when a
// state file for today already exists; it only resumes risk polling.
// Final flatten at 2027-01-02T23:20:00Z, before the 23:48Z deadline lock.
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required),
//      PREDICTED_API_URL/CT_API_URL (default https://api.predicted.gg),
//      POLL_INTERVAL_SEC (default 300), STATE_FILE (default ./bot-state.json),
//      ONCE=1 single cycle, DRY_RUN=1 plan only, no orders.
import { readFileSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COINS, GROSS, symbolFor, mixSignal, targetWeights, dayAction, planOrders } from './strategy.mjs';

const FINAL_FLATTEN_AT = Date.parse('2027-01-02T23:20:00Z');
const UA = { 'user-agent': 'Mozilla/5.0' };

function requiredEnv(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, ...UA, ...(init.headers ?? {}) },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

async function hyperliquid(body) {
  const res = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...UA },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Hyperliquid HTTP ${res.status}`);
  return res.json();
}

async function fetchSignalsAndPrices() {
  const now = Date.now();
  const signals = new Map();
  const prices = new Map();
  // Parallel with per-coin failure isolation: one slow candle call must not
  // stall the risk poll (observed sequential fetch hanging >4 minutes).
  await Promise.all(COINS.map(async (coin) => {
    try {
      const rows = await hyperliquid({
        type: 'candleSnapshot',
        req: { coin, interval: '4h', startTime: now - 10 * 86400_000, endTime: now },
      });
      const closes = rows.map((r) => Number(r.c)).filter((x) => x > 0);
      const sig = mixSignal(closes);
      if (sig !== null) signals.set(coin, sig);
      if (closes.length) prices.set(coin, closes[closes.length - 1]);
    } catch (err) {
      console.warn(`signal fetch ${coin} failed: ${err.message}`);
    }
  }));
  return { signals, prices };
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: Math.floor(Date.now() / 1000), day: null, dayStartEquity: null, lockedDay: null, haltedDay: null, rebalancedDay: null, flattened: false };
}

function saveState(path, state) {
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

async function placeDelta(state, cfg, coin, deltaFrac, equity, price) {
  const symbol = symbolFor(coin);
  const notional = Math.abs(deltaFrac) * equity;
  if (notional < 50) return null;
  state.seq += 1;
  const clientOrderId = `mf1.${cfg.commit8}.${state.seq}`;
  const QTY_INC = { BTC: 0.00001, ETH: 0.0001, SOL: 0.01, HYPE: 0.01, ZEC: 0.01, XRP: 1, NEAR: 0.1 };
  const inc = QTY_INC[coin] ?? 0.0001;
  const sellQty = Math.floor((notional / price) / inc) * inc;
  const order = deltaFrac > 0
    ? { client_order_id: clientOrderId, symbol, asset_class: 'crypto', side: 'buy', type: 'market', notional: notional.toFixed(2), time_in_force: 'gtc' }
    : { client_order_id: clientOrderId, symbol, asset_class: 'crypto', side: 'sell', type: 'market', qty: sellQty.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''), time_in_force: 'gtc' };
  if (cfg.dryRun) {
    console.log(`[dry] ${order.side} ${symbol} $${notional.toFixed(2)} id=${clientOrderId}`);
    return { dry: true };
  }
  const accepted = await apiJson(cfg.baseUrl, cfg.apiKey, '/v1/orders', { method: 'POST', body: JSON.stringify(order) });
  console.log(`[${new Date().toISOString()}] ${order.side} ${symbol} $${notional.toFixed(2)} id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  return accepted;
}

async function applyTargets(state, cfg, target, equity, prices, current) {
  const orders = planOrders(current, target);
  for (const o of orders) {
    const price = prices.get(o.coin);
    if (!price) { console.warn(`no price ${o.coin}, skipped`); continue; }
    try {
      await placeDelta(state, cfg, o.coin, o.deltaFrac, equity, price);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] ${o.coin} order refused: ${err.message}`);
    }
    saveState(cfg.stateFile, state);
  }
  return orders.length;
}

async function step(state, cfg) {
  const [account, posList] = await Promise.all([
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/account'),
    apiJson(cfg.baseUrl, cfg.apiKey, '/v1/positions'),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error('Account equity unavailable or non-positive');
  const current = new Map(COINS.map((c) => [c, 0]));
  const posQty = new Map();
  for (const p of posList.items ?? []) {
    const coin = String(p.symbol).replace(/-PERP\.HYPERLIQUID$/, '');
    if (current.has(coin)) {
      current.set(coin, Number(p.market_value ?? 0) / equity);
      posQty.set(coin, Number(p.qty ?? 0));
    }
  }
  const grossNow = [...current.values()].reduce((a, b) => a + Math.abs(b), 0);
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (state.day !== day) {
    state.day = day;
    state.dayStartEquity = equity;
    saveState(cfg.stateFile, state);
  }
  const dayReturn = equity / state.dayStartEquity - 1;
  console.log(`[${now.toISOString()}] equity $${equity.toFixed(2)} day ${(dayReturn * 100).toFixed(3)}% gross ${grossNow.toFixed(3)} halted=${state.haltedDay === day} locked=${state.lockedDay === day}`);

  const { signals, prices } = await fetchSignalsAndPrices();

  if (Date.now() >= FINAL_FLATTEN_AT && !state.flattened) {
    console.log('final flatten');
    await applyTargets(state, cfg, new Map(COINS.map((c) => [c, 0])), equity, prices, current);
    state.flattened = true;
    saveState(cfg.stateFile, state);
    return;
  }
  if (state.flattened) return;

  const action = dayAction(dayReturn, state.lockedDay === day);
  if (action === 'halt' && state.haltedDay !== day) {
    console.log(`day stop ${(dayReturn * 100).toFixed(3)}%: flatten + halt today`);
    await applyTargets(state, cfg, new Map(COINS.map((c) => [c, 0])), equity, prices, current);
    state.haltedDay = day;
    saveState(cfg.stateFile, state);
    return;
  }
  if (state.haltedDay === day) return;

  if (action === 'lock' && grossNow > 0.05) {
    console.log(`day lock ${(dayReturn * 100).toFixed(3)}%: trim to 1/3 gross`);
    const target = new Map([...current.entries()].map(([c, w]) => [c, w / 3]));
    await applyTargets(state, cfg, target, equity, prices, current);
    state.lockedDay = day;
    saveState(cfg.stateFile, state);
    return;
  }

  const minutesUtc = now.getUTCHours() * 60 + now.getUTCMinutes();
  const dueRebalance = state.rebalancedDay !== day && (minutesUtc >= 5 || state.rebalancedDay === null);
  if (dueRebalance && signals.size >= 6) {
    const target = targetWeights(signals, GROSS);
    const longs = [...target.entries()].filter(([, w]) => w > 0).map(([c]) => c);
    const shorts = [...target.entries()].filter(([, w]) => w < 0).map(([c]) => c);
    console.log(`rebalance ${day}: long ${longs.join(',')} short ${shorts.join(',')} gross ${GROSS}`);
    await applyTargets(state, cfg, target, equity, prices, current);
    state.rebalancedDay = day;
    saveState(cfg.stateFile, state);
  }
}

async function main() {
  const cfg = {
    baseUrl: process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg',
    apiKey: requiredEnv('CT_API_KEY'),
    commit8: requiredEnv('RACE_COMMIT8').toLowerCase(),
    pollSec: Math.max(60, Number(process.env.POLL_INTERVAL_SEC) || 300),
    stateFile: resolve(process.env.STATE_FILE?.trim() || './bot-state.json'),
    dryRun: process.env.DRY_RUN === '1',
  };
  if (!/^[0-9a-f]{8}$/.test(cfg.commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  // Single-runner guard: refuse to start if another bot holds the lock.
  const lockPath = `${cfg.stateFile}.lock`;
  let lockFd;
  try {
    lockFd = openSync(lockPath, 'wx');
    writeFileSync(lockFd, String(process.pid));
  } catch {
    console.error(`another bot holds ${lockPath}; refusing to start (duplicate guard)`);
    process.exit(2);
  }
  const cleanup = () => { try { closeSync(lockFd); unlinkSync(lockPath); } catch { /* already gone */ } };
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  process.on('SIGINT', () => { cleanup(); process.exit(0); });

  const state = loadState(cfg.stateFile);
  console.log(`Cakra Perps Desk bot start commit8=${cfg.commit8} poll=${cfg.pollSec}s dry=${cfg.dryRun} state=${cfg.stateFile}`);
  while (true) {
    try { await step(state, cfg); } catch (err) { console.error(`[${new Date().toISOString()}] cycle error: ${err.message}`); }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, cfg.pollSec * 1000));
  }
  cleanup();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
