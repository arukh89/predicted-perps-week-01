import assert from 'node:assert';
import { COINS, mixSignal, targetWeights, dayAction, planOrders } from '../node/strategy.mjs';
import { computeBindNonce } from '../node/bind.mjs';

// mixSignal: flat series -> 0; rising week + flat day -> positive
assert.strictEqual(mixSignal(Array(50).fill(100)), 0);
const rising = Array.from({ length: 50 }, (_, i) => 100 + i);
assert.ok(mixSignal(rising) > 0, 'rising trend positive');
// spike today only -> reversal term dominates negative
const spike = [...Array(49).fill(100), 110];
assert.ok(mixSignal(spike) < 0, 'one-day spike negative');
assert.strictEqual(mixSignal([1, 2, 3]), null);

// targetWeights: 4 long / 4 short at gross 1.2, each 0.15
const signals = new Map(COINS.map((c, i) => [c, i]));
const w = targetWeights(signals);
const gross = [...w.values()].reduce((a, b) => a + Math.abs(b), 0);
assert.ok(Math.abs(gross - 1.2) < 1e-9, `gross ${gross}`);
assert.strictEqual([...w.values()].filter((x) => x > 0).length, 4);
assert.strictEqual([...w.values()].filter((x) => x < 0).length, 4);
assert.ok(Math.abs([...w.values()].reduce((a, b) => a + b, 0)) < 1e-9, 'net flat');

// dayAction thresholds
assert.strictEqual(dayAction(-0.005, false), 'halt');
assert.strictEqual(dayAction(-0.006, true), 'halt');
assert.strictEqual(dayAction(0.006, false), 'lock');
assert.strictEqual(dayAction(0.006, true), 'hold');
assert.strictEqual(dayAction(0.001, false), 'hold');

// planOrders: band skips small deltas, chunks respect 0.2 cap
const cur = new Map(COINS.map((c) => [c, 0]));
const tgt = new Map(COINS.map((c) => [c, 0]));
tgt.set('BTC', 0.15); tgt.set('ETH', -0.15); tgt.set('SOL', 0.01);
let orders = planOrders(cur, tgt);
assert.strictEqual(orders.length, 2);
tgt.set('BTC', 0.45);
orders = planOrders(cur, tgt);
assert.ok(orders.filter((o) => o.coin === 'BTC').every((o) => Math.abs(o.deltaFrac) <= 0.2 + 1e-9));
assert.ok(Math.abs(orders.filter((o) => o.coin === 'BTC').reduce((a, o) => a + o.deltaFrac, 0) - 0.45) < 1e-9);

// bind nonce format + determinism
const nonce = computeBindNonce('predicted-perps-week-01', 'acct', 'agt_x');
assert.match(nonce, /^mf1:[a-z2-7]{40}$/);
assert.strictEqual(nonce, computeBindNonce('predicted-perps-week-01', 'acct', 'agt_x'));
assert.notStrictEqual(nonce, computeBindNonce('predicted-perps-week-01', 'acct', 'agt_y'));

console.log('all strategy tests passed');
