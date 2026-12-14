import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor, DEFAULT_SETTINGS, SPOT_INDEX, POLYMARKET_INDEX, POLYMARKET_ETH_INDEX, PREDICTFUN_INDEX, WEIGHTED_INDEX } from '../public/engine.js';
const START = 1800000000000;
function wire(venue, price, at, id, overrides = {}) {
  const ms = Math.floor(at);
  const messages = [
    { e: 'aggTrade', E: ms, s: 'BTCUSDT', p: String(price), T: ms, a: String(id) },
    { topic: 'publicTrade.BTCUSDT', type: 'snapshot', data: [{ s: 'BTCUSDT', S: 'Buy', p: String(price), T: ms, i: String(id) }] },
    { arg: { channel: 'trades', instId: 'BTC-USDT-SWAP' }, data: [{ instId: 'BTC-USDT-SWAP', px: String(price), ts: String(ms), tradeId: String(id) }] },
    { channel: 'trades', data: [{ coin: 'BTC', px: String(price), time: ms, tid: String(id) }] },
    { jsonrpc: '2.0', method: 'subscription', params: { channel: 'trades.BTC_USDC-PERPETUAL.100ms', data: [{ instrument_name: 'BTC_USDC-PERPETUAL', price, timestamp: ms, trade_id: String(id), mark_price: 999999 }] } },
    { feed: 'trade', product_id: 'PF_XBTUSD', price, time: ms, uid: String(id) },
    { e: 'aggTrade', E: ms, s: 'BTCUSDT', p: String(price), T: ms, a: String(id) },
    { event_type: 'last_trade_price', asset_id: 'poly-btc-5m-up', price: String(price), timestamp: String(ms), transaction_hash: String(id), side: 'BUY', size: '10' },
    { event_type: 'last_trade_price', asset_id: 'poly-eth-5m-up', price: String(price), timestamp: String(ms), transaction_hash: String(id), side: 'BUY', size: '10' },
    { type: 'M', topic: 'predictOrderbook/4304695', data: { marketId: 4304695, updateTimestampMs: ms, lastOrderSettled: { id: String(id), kind: 'LIMIT', marketId: 4304695, outcome: 'Yes', price: String(price), side: 'Ask' } } },
  ];
  return JSON.stringify({ ...messages[venue], ...overrides });
}
function send(m, venue, price, at, id) { return m.frame(venue, wire(venue, price, at, id), at); }
function warm(m, prices = [100, 200, 300, 400, 500, 600, 100, .5, .5, .5]) {
  prices.forEach((price, i) => { m.connection(i, true); send(m, i, price, START, 1); send(m, i, price, START + 200, 2); });
  m.state(START + 200);
}
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('wire executions retain quiet prices, reject replay/order errors and rebuild known Binance ID gaps', async t => {
  for (const venue of [0, SPOT_INDEX]) for (const gap of [1, 6000]) for (const contiguous of [true, false]) await t.test(`${venue}: ${gap}ms contiguous=${contiguous}`, () => {
    const m = new Monitor({ ...DEFAULT_SETTINGS, cooldownMs: 0 }, START); warm(m);
    const at = START + 200 + gap;
    if (gap > 200) { const quiet = m.state(at - 1); assert.equal(quiet.series[venue].ready, true); assert.equal(quiet.series[venue].move, 0); }
    const id = contiguous ? 3 : 4;
    send(m, venue, 110, at, id);
    let state = m.state(at);
    assert.equal(state.series[venue].ready, contiguous);
    assert.equal(state.series[venue].up, contiguous ? 1 : 0);
    assert.equal(state.series[venue].price, 110);
    assert.equal(state.series[venue].missed, contiguous ? 0 : 1);
    send(m, venue, 900, at + 1, id); send(m, venue, 900, at + 2, id - 1);
    state = m.state(at + 2);
    assert.equal(state.series[venue].price, 110); assert.equal(state.series[venue].updatedAt, at);
    send(m, venue, 110, at + 200, id + 1);
    state = m.state(at + 200);
    assert.equal(state.series[venue].ready, true); assert.equal(state.series[venue].move, 0);
    send(m, venue, 110.02, at + 201, id + 2);
    assert.equal(m.state(at + 201).series[venue].up, contiguous ? 2 : 1);
  });
});

test('weighted returns use each venue baseline and require two contributors with half the configured weight', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, weights: [4, 2, 1, 1, 0, 0] }, START); warm(m);
  [101, 204, 297, 400].forEach((price, i) => send(m, i, price, START + 300, 3));
  let s = m.state(START + 300); close(s.series[WEIGHTED_INDEX].move, .875); close(s.series[WEIGHTED_INDEX].price, 188.625);
  m.connection(0, false); s = m.state(START + 300);
  assert.equal(s.series[WEIGHTED_INDEX].ready, true); close(s.series[WEIGHTED_INDEX].move, .75); close(s.series[WEIGHTED_INDEX].price, 276.25);
  assert.equal(s.series[0].price, 101); assert.equal(s.series[0].ready, false); assert.equal(s.series[0].armed, false);
  m.connection(1, false); assert.equal(m.state(START + 300).series[WEIGHTED_INDEX].ready, false);
  m.connection(0, true); send(m, 0, 100, START + 400, 1); send(m, 0, 100, START + 600, 2);
  m.connection(2, false); m.connection(3, false);
  assert.equal(m.state(START + 600).series[WEIGHTED_INDEX].ready, false); // One venue's 50% is insufficient.
});

test('spot prices, gaps and connection changes leave the weighted signal independent', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  const before = m.state(START + 200).series[WEIGHTED_INDEX];
  send(m, SPOT_INDEX, 1000, START + 201, 3);
  let state = m.state(START + 201);
  assert.equal(state.series[SPOT_INDEX].up, 1);
  assert.deepEqual(state.series[WEIGHTED_INDEX], before);
  send(m, SPOT_INDEX, 2000, START + 202, 5);
  state = m.state(START + 202);
  assert.equal(state.series[SPOT_INDEX].missed, 1);
  assert.equal(state.series[SPOT_INDEX].ready, false);
  assert.deepEqual(state.series[WEIGHTED_INDEX], before);
  m.connection(SPOT_INDEX, false); m.connection(SPOT_INDEX, true);
  assert.deepEqual(m.state(START + 203).series[WEIGHTED_INDEX], before);
  for (const i of [0, 1, 2, 4, 5]) m.connection(i, false);
  send(m, SPOT_INDEX, 500, START + 204, 1);
  send(m, SPOT_INDEX, 500, START + 404, 2);
  state = m.state(START + 404);
  assert.equal(state.series[SPOT_INDEX].ready, true);
  assert.equal(state.series[WEIGHTED_INDEX].ready, false); // Spot cannot supply a second contributor.
});

test('a spot execution cannot trigger weighted movement caused by an aging futures baseline', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START);
  for (let i = 0; i < 4; i++) {
    m.connection(i, true);
    send(m, i, 100, START, 1);
    send(m, i, 99, START + 100, 2);
    send(m, i, 100, START + 200, 3);
  }
  m.state(START + 250); // Futures movement is zero; weighted is armed.
  m.connection(SPOT_INDEX, true);
  send(m, SPOT_INDEX, 500, START + 301, 1);
  let weighted = m.state(START + 301).series[WEIGHTED_INDEX];
  assert.ok(weighted.move > 1);
  assert.equal(weighted.armed, true);
  assert.equal(weighted.up, 0);
  send(m, 0, 100, START + 302, 4);
  weighted = m.state(START + 302).series[WEIGHTED_INDEX];
  assert.equal(weighted.up, 1); // A futures execution authorizes the entry.
});

test('crossed-out markets reject trades and retain totals until a fresh reconnect baseline', async t => {
  for (const venue of [0, SPOT_INDEX]) await t.test(String(venue), () => {
    const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
    send(m, venue, 100.02, START + 201, 3);
    const before = m.state(START + 201).series[venue];
    assert.equal(before.up, 1);
    m.setEnabled(venue, false, START + 202);
    m.connection(venue, true); // A late socket-open callback cannot enable the market.
    assert.equal(send(m, venue, 1000, START + 203, 4), 0);
    let state = m.state(START + 1000), disabled = state.series[venue];
    assert.equal(disabled.status, 'disconnected');
    assert.equal(disabled.connected, false); assert.equal(disabled.ready, false);
    assert.equal(disabled.up, before.up); assert.equal(disabled.down, before.down);
    assert.equal(disabled.price, before.price); assert.equal(disabled.updatedAt, before.updatedAt);
    assert.equal(state.recent.filter(e => e.series === venue).length, 1);
    m.setEnabled(venue, true, START + 1000); m.connection(venue, true);
    assert.equal(send(m, venue, 200, START + 1000, 1000), 1);
    state = m.state(START + 1000);
    assert.equal(state.series[venue].ready, false); assert.equal(state.series[venue].missed, 0);
    send(m, venue, 200, START + 1200, 1001); m.state(START + 1200);
    send(m, venue, 200.04, START + 1201, 1002);
    assert.equal(m.state(START + 1201).series[venue].up, 2);
    m.setEnabled(venue, false, START + 1202); m.reset(DEFAULT_SETTINGS, START + 1300);
    assert.equal(m.state(START + 1300).series[venue].enabled, false);
  });
});

test('crossing out Weighted stops its entries while individual markets continue', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  m.setEnabled(WEIGHTED_INDEX, false, START + 200);
  [100, 200, 300, 400].forEach((price, i) => send(m, i, price * 1.001, START + 201, 3));
  let state = m.state(START + 201);
  assert.ok(state.series.slice(0, 4).every(s => s.up === 1));
  assert.equal(state.series[WEIGHTED_INDEX].status, 'disconnected');
  assert.equal(state.series[WEIGHTED_INDEX].up, 0);
  assert.ok(state.recent.every(e => e.series !== WEIGHTED_INDEX));
  m.setEnabled(WEIGHTED_INDEX, true, START + 202);
  send(m, 0, 100.2, START + 203, 4);
  assert.equal(m.state(START + 203).series[WEIGHTED_INDEX].up, 0); // Still outside the threshold; disarmed.
  m.state(START + 500); // Quiet movement returns inside the threshold.
  send(m, 0, 100.4, START + 501, 5);
  state = m.state(START + 501);
  assert.equal(state.series[WEIGHTED_INDEX].up, 1);
});

test('offline demo toggles freeze counters, preserve weighted quorum and warm up on resume', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START, true);
  for (let ms = 0; ms <= 3000; ms += 50) m.state(START + ms);
  const before = m.state(START + 3000).series[SPOT_INDEX];
  assert.ok(before.up + before.down > 0);
  m.setEnabled(SPOT_INDEX, false, START + 3000);
  for (const i of [0, 1, 2, 4, 5]) m.setEnabled(i, false, START + 3000);
  for (let ms = 3050; ms <= 6000; ms += 50) m.state(START + ms);
  let state = m.state(START + 6000);
  assert.equal(state.series[SPOT_INDEX].up, before.up); assert.equal(state.series[SPOT_INDEX].down, before.down);
  assert.equal(state.series[SPOT_INDEX].updatedAt, before.updatedAt);
  assert.equal(state.series[WEIGHTED_INDEX].ready, false);
  m.setEnabled(SPOT_INDEX, true, START + 6000);
  assert.equal(m.state(START + 6199).series[SPOT_INDEX].ready, false);
  state = m.state(START + 6200);
  assert.equal(state.series[SPOT_INDEX].ready, true);
  assert.equal(state.series[WEIGHTED_INDEX].ready, false); // Spot cannot complete futures quorum.
});

test('only valid current-session executions affect price; event age does not exclude ordered trades', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  for (let i = 0; i <= SPOT_INDEX; i++) {
    const before = m.state(START + 201).series[i];
    assert.equal(m.frame(i, wire(i, 900, START + 201, 9, { isSnapshot: true }), START + 201), 0);
    assert.equal(m.frame(i, wire(i, 'NaN', START + 201, 3), START + 201), 0);
    assert.equal(m.frame(i, wire(i, -1, START + 201, 3), START + 201), 0);
    assert.equal(m.frame(i, '{broken', START + 201), 0);
    assert.equal(m.frame(i, '{"e":"bookTicker","s":"BTCUSDT","a":"9001","b":"9000"}', START + 201), 0);
    assert.equal(m.state(START + 201).series[i].price, before.price);
    // Receipt is ten seconds later than execution; the event is ordered.
    assert.equal(m.frame(i, wire(i, before.price, START + 300, 3), START + 10300), 1);
    assert.equal(m.state(START + 10300).series[i].ready, true);
    // The same event at another receipt is a replay, even for UUID-based venues.
    assert.equal(m.frame(i, wire(i, 900, START + 300, 3), START + 10301), 0);
    assert.equal(m.frame(i, wire(i, 900, START + 200, 4), START + 10302), 0);
    m.connection(i, false); m.connection(i, true);
    assert.equal(m.state(START + 10303).series[i].ready, false);
  }
});

test('counters process every execution without a chart tick and rearm only inside threshold', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, cooldownMs: 0 }, START); warm(m);
  send(m, 0, 100.02, START + 201, 3);
  send(m, 0, 100.03, START + 202, 4);
  send(m, 0, 99.98, START + 203, 5); // Crossing direction outside the band does not rearm.
  send(m, 0, 100, START + 204, 6);
  send(m, 0, 99.98, START + 205, 7);
  const state = m.state(START + 206);
  assert.equal(state.series[0].up, 1); assert.equal(state.series[0].down, 1);
  const before = state.series[0].up + state.series[0].down;
  m.state(START + 500); m.state(START + 600);
  assert.equal(m.state(START + 700).series[0].up + m.state(START + 700).series[0].down, before);
});

test('maximum lookback survives bursts and quiet intervals retain the exact final tick', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, lookbackMs: 15000 }, START); m.connection(0, true);
  for (let i = 0; i <= 50000; i++) send(m, 0, 100 + i / 1000, START + i * .4, i);
  const s = m.state(START + 20000).series[0]; assert.equal(s.ready, true); close(s.move, (150 - 112.5) / 112.5 * 100);
  // Two trades share a 2ms bucket; the last one must survive a quiet window.
  const n = new Monitor(DEFAULT_SETTINGS, START); n.connection(0, true);
  send(n, 0, 100, START, 1); send(n, 0, 100, START + 200, 2); send(n, 0, 110, START + 201, 3);
  assert.equal(n.state(START + 10000).series[0].move, 0);
  send(n, 0, 121, START + 10001, 4); close(n.state(START + 10001).series[0].move, 10);
});

test('aggregate IDs remain exact at the signed int64 boundary', async t => {
  for (const venue of [0, SPOT_INDEX]) await t.test(String(venue), () => {
    const m = new Monitor(DEFAULT_SETTINGS, START); m.connection(venue, true);
    for (const [offset, id] of [[0, '9223372036854775804'], [200, '9223372036854775805']]) {
      const raw = wire(venue, 100, START + offset, id).replace(`"${id}"`, id);
      assert.equal(m.frame(venue, raw, START + offset), 1);
    }
    const id = '9223372036854775807';
    assert.equal(m.frame(venue, wire(venue, 110, START + 201, id).replace(`"${id}"`, id), START + 201), 1);
    assert.equal(m.state(START + 201).series[venue].ready, false);
    assert.equal(m.state(START + 201).series[venue].missed, 1);
  });
});

test('recent log spaces each market independently without dropping simultaneous entries or counts', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, cooldownMs: 0 }, START); warm(m);
  const prices = [100, 200, 300, 400];
  const burst = (offset, id, factor) => prices.forEach((price, i) => send(m, i, price * factor, START + offset, id));
  burst(201, 3, 1.001);
  let state = m.state(START + 201);
  assert.deepEqual(state.recent.map(e => e.series).sort((a, b) => a - b), [0, 1, 2, 3, WEIGHTED_INDEX]);
  assert.ok(state.recent.every(e => e.at === START + 201));
  m.state(START + 1000);
  burst(1000, 4, 1.001);
  burst(1200, 5, 1.002); // Same-market entries at 999ms are suppressed.
  assert.equal(m.state(START + 1200).recent.length, 5);
  burst(1201, 6, 1.001);
  burst(1201, 7, 1.002); // Exactly one second is eligible for every market.
  state = m.state(START + 1201);
  assert.equal(state.recent.length, 10);
  assert.deepEqual(state.recent.slice(5).map(e => e.series).sort((a, b) => a - b), [0, 1, 2, 3, WEIGHTED_INDEX]);
  assert.ok(state.recent.slice(5).every(e => e.at === START + 1201));
  assert.deepEqual(state.series.slice(0, 4).map(s => s.up + s.down), [3, 3, 3, 3]);
  m.reset({ ...DEFAULT_SETTINGS, cooldownMs: 0 }, START + 1300);
  m.state(START + 1500);
  send(m, 0, 101, START + 1501, 8);
  assert.deepEqual(m.state(START + 1501).recent.filter(e => e.series === 0).map(e => e.at), [START + 1501]);
});

test('Deribit batches every execution and Kraken snapshots never seed live history', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, cooldownMs: 0 }, START);
  m.connection(4, true); m.connection(5, true);
  const kraken = JSON.parse(wire(5, 100, START, 'first'));
  assert.equal(m.frame(5, JSON.stringify({ feed: 'trade_snapshot', product_id: 'PF_XBTUSD', trades: [kraken] }), START), 0);
  assert.equal(m.frame(5, JSON.stringify({ feed: 'heartbeat', time: START }), START), 0);
  assert.equal(m.state(START + 200).series[5].price, 0);
  assert.equal(m.frame(5, JSON.stringify({ ...kraken, product_id: 'PF_ETHUSD' }), START), 0);
  assert.equal(m.frame(5, JSON.stringify({ ...kraken, feed: 'ticker' }), START), 0);
  const frame = JSON.parse(wire(4, 100, START, 'first'));
  assert.equal(m.frame(4, JSON.stringify({ ...frame, params: { ...frame.params, channel: 'ticker.BTC_USDC-PERPETUAL.100ms' } }), START), 0);
  const foreign = { ...frame.params.data[0], instrument_name: 'BTC-PERPETUAL' };
  assert.equal(m.frame(4, JSON.stringify({ ...frame, params: { ...frame.params, data: [foreign] } }), START), 0);
  assert.equal(m.frame(4, JSON.stringify(frame), START), 1);
  send(m, 4, 100, START + 200, 'second'); m.state(START + 200);
  const trade = frame.params.data[0];
  frame.params.data = [
    { ...trade, price: 101, timestamp: START + 201, trade_id: 'third' },
    { ...trade, price: 100, timestamp: START + 202, trade_id: 'fourth' },
    { ...trade, price: 99, timestamp: START + 203, trade_id: 'fifth' },
  ];
  assert.equal(m.frame(4, JSON.stringify(frame), START + 203), 3);
  const state = m.state(START + 203).series[4];
  assert.equal(state.price, 99); assert.equal(state.up, 1); assert.equal(state.down, 1);
});

test('Deribit and Kraken returns can form futures quorum and reconnects require new baselines', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, weights: [0, 0, 0, 0, 1, 3] }, START);
  for (const i of [4, 5]) { m.connection(i, true); send(m, i, i === 4 ? 100 : 200, START, 'first'); }
  m.state(START + 200);
  send(m, 4, 101, START + 201, 'second'); send(m, 5, 204, START + 201, 'second');
  let weighted = m.state(START + 201).series[WEIGHTED_INDEX];
  assert.equal(weighted.ready, true); close(weighted.move, 1.75); assert.equal(weighted.up, 1);
  m.connection(4, false);
  assert.equal(m.state(START + 202).series[WEIGHTED_INDEX].ready, false);
  m.connection(4, true); send(m, 4, 100, START + 203, 'first');
  assert.equal(m.state(START + 203).series[WEIGHTED_INDEX].ready, false);
  assert.equal(m.state(START + 403).series[WEIGHTED_INDEX].ready, true);
  assert.throws(() => m.reset({ ...DEFAULT_SETTINGS, weights: [0, 0, 0, 0, 0, 1] }, START + 404), /At least two/);
});

test('Polymarket 5m tracks executed Up trades visually without simulated buy counts and resets on market rollover', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  m.market(POLYMARKET_INDEX, { slug: 'btc-updown-5m-6000000', assetId: 'up-token-1', expiresAt: START + 300000 });
  m.connection(POLYMARKET_INDEX, true);
  const weightedBefore = m.state(START + 200).series[WEIGHTED_INDEX];
  // Ignore book snapshots, price_change events, foreign Down tokens and out-of-range share prices.
  assert.equal(m.frame(POLYMARKET_INDEX, JSON.stringify([{ event_type: 'book', asset_id: 'up-token-1', bids: [{ price: '0.51', size: '100' }] }]), START + 201), 0);
  assert.equal(m.frame(POLYMARKET_INDEX, JSON.stringify({ event_type: 'price_change', price_changes: [{ asset_id: 'up-token-1', price: '0.52' }] }), START + 202), 0);
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .48, START + 203, 'tx-down', { asset_id: 'down-token-1' }), START + 203), 0);
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, 1.05, START + 204, 'tx-bad', { asset_id: 'up-token-1' }), START + 204), 0);
  assert.equal(m.frame(POLYMARKET_INDEX, 'PONG', START + 205), 0);
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .5, START + 210, 'tx-1', { asset_id: 'up-token-1' }), START + 210), 1);
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .55, START + 410, 'tx-2', { asset_id: 'up-token-1' }), START + 410), 1);
  let state = m.state(START + 410);
  const poly = state.series[POLYMARKET_INDEX];
  assert.equal(poly.ready, true);
  assert.equal(poly.price, .55);
  close(poly.move, 10);
  assert.equal(poly.up, 0);
  assert.equal(poly.down, 0);
  assert.ok(state.recent.every(e => e.series !== POLYMARKET_INDEX));
  assert.deepEqual(state.series[WEIGHTED_INDEX], weightedBefore);
  // Expiry invalidates the expired market and rollover to the next 5m market clears held price and baseline.
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .99, START + 300000, 'tx-expired', { asset_id: 'up-token-1' }), START + 300000), 0);
  assert.equal(m.state(START + 300000).series[POLYMARKET_INDEX].ready, false);
  m.market(POLYMARKET_INDEX, { slug: 'btc-updown-5m-6000300', assetId: 'up-token-2', expiresAt: START + 600000 });
  m.connection(POLYMARKET_INDEX, true);
  state = m.state(START + 300001);
  assert.equal(state.series[POLYMARKET_INDEX].price, 0);
  assert.equal(state.series[POLYMARKET_INDEX].ready, false);
  assert.equal(state.series[POLYMARKET_INDEX].slug, 'btc-updown-5m-6000300');
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .99, START + 300002, 'tx-stale', { asset_id: 'up-token-1' }), START + 300002), 0);
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .51, START + 300003, 'tx-new-1', { asset_id: 'up-token-2' }), START + 300003), 1);
  assert.equal(m.state(START + 300003).series[POLYMARKET_INDEX].price, .51);
});

test('Polymarket 5m accepts NEX last_trade_price events with empty transaction_hash and deduplicates replays', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  m.market(POLYMARKET_INDEX, { slug: 'btc-updown-5m-6000000', assetId: 'up-token-1', expiresAt: START + 300000 });
  m.connection(POLYMARKET_INDEX, true);
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .5, START + 210, '', { asset_id: 'up-token-1', size: '5', side: 'BUY' }), START + 210), 1);
  // Exact replay at same timestamp/price/size/side is deduplicated.
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .5, START + 210, '', { asset_id: 'up-token-1', size: '5', side: 'BUY' }), START + 211), 0);
  // Distinct price fill at the same timestamp is accepted.
  assert.equal(m.frame(POLYMARKET_INDEX, wire(POLYMARKET_INDEX, .55, START + 210, '', { asset_id: 'up-token-1', size: '3.2', side: 'BUY' }), START + 212), 1);
  assert.equal(m.state(START + 212).series[POLYMARKET_INDEX].price, .55);
});

test('Polymarket ETH 5m tracks executed Up trades visually without simulated buy counts and resets on market rollover', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  m.market(POLYMARKET_ETH_INDEX, { slug: 'eth-updown-5m-6000000', assetId: 'up-eth-token-1', expiresAt: START + 300000 });
  m.connection(POLYMARKET_ETH_INDEX, true);
  const weightedBefore = m.state(START + 200).series[WEIGHTED_INDEX];
  // Ignore book snapshots, price_change events, foreign Down tokens and out-of-range share prices.
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, JSON.stringify([{ event_type: 'book', asset_id: 'up-eth-token-1', bids: [{ price: '0.51', size: '100' }] }]), START + 201), 0);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, JSON.stringify({ event_type: 'price_change', price_changes: [{ asset_id: 'up-eth-token-1', price: '0.52' }] }), START + 202), 0);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, .48, START + 203, 'tx-down', { asset_id: 'down-eth-token-1' }), START + 203), 0);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, 1.05, START + 204, 'tx-bad', { asset_id: 'up-eth-token-1' }), START + 204), 0);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, 'PONG', START + 205), 0);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, .5, START + 210, 'tx-1', { asset_id: 'up-eth-token-1' }), START + 210), 1);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, .55, START + 410, 'tx-2', { asset_id: 'up-eth-token-1' }), START + 410), 1);
  let state = m.state(START + 410);
  const polyEth = state.series[POLYMARKET_ETH_INDEX];
  assert.equal(polyEth.ready, true);
  assert.equal(polyEth.price, .55);
  close(polyEth.move, 10);
  assert.equal(polyEth.up, 0);
  assert.equal(polyEth.down, 0);
  assert.ok(state.recent.every(e => e.series !== POLYMARKET_ETH_INDEX));
  assert.deepEqual(state.series[WEIGHTED_INDEX], weightedBefore);
  // Expiry invalidates the expired market and rollover to the next 5m market clears held price and baseline.
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, .99, START + 300000, 'tx-expired', { asset_id: 'up-eth-token-1' }), START + 300000), 0);
  assert.equal(m.state(START + 300000).series[POLYMARKET_ETH_INDEX].ready, false);
  m.market(POLYMARKET_ETH_INDEX, { slug: 'eth-updown-5m-6000300', assetId: 'up-eth-token-2', expiresAt: START + 600000 });
  m.connection(POLYMARKET_ETH_INDEX, true);
  state = m.state(START + 300001);
  assert.equal(state.series[POLYMARKET_ETH_INDEX].price, 0);
  assert.equal(state.series[POLYMARKET_ETH_INDEX].ready, false);
  assert.equal(state.series[POLYMARKET_ETH_INDEX].slug, 'eth-updown-5m-6000300');
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, .99, START + 300002, 'tx-stale', { asset_id: 'up-eth-token-1' }), START + 300002), 0);
  assert.equal(m.frame(POLYMARKET_ETH_INDEX, wire(POLYMARKET_ETH_INDEX, .51, START + 300003, 'tx-new-1', { asset_id: 'up-eth-token-2' }), START + 300003), 1);
  assert.equal(m.state(START + 300003).series[POLYMARKET_ETH_INDEX].price, .51);
});

test('Predict.fun BTC 5m tracks lastOrderSettled visually, deduplicates orderbook repeats and resets on rollover', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m);
  m.market(PREDICTFUN_INDEX, { slug: 'btc-updown-5m-6000000', assetId: '4304695', expiresAt: START + 300000 });
  m.connection(PREDICTFUN_INDEX, true);
  const weightedBefore = m.state(START + 200).series[WEIGHTED_INDEX];
  // Ignore pure orderbook snapshots, foreign market IDs, out-of-range prices, and heartbeats.
  assert.equal(m.frame(PREDICTFUN_INDEX, JSON.stringify({ type: 'M', topic: 'predictOrderbook/4304695', data: { marketId: 4304695, updateTimestampMs: START + 201, bids: [[0.51, 10]] } }), START + 201), 0);
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, .48, START + 202, 'ord-other', { topic: 'predictOrderbook/9999999' }), START + 202), 0);
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, 1.05, START + 203, 'ord-bad'), START + 203), 0);
  assert.equal(m.frame(PREDICTFUN_INDEX, JSON.stringify({ type: 'M', topic: 'heartbeat', data: START + 204 }), START + 204), 0);
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, .5, START + 210, 'ord-1'), START + 210), 1);
  // Subsequent orderbook ticks repeat the same lastOrderSettled.id with a newer updateTimestampMs.
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, .5, START + 260, 'ord-1'), START + 260), 0);
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, .55, START + 410, 'ord-2'), START + 410), 1);
  let state = m.state(START + 410);
  const pf = state.series[PREDICTFUN_INDEX];
  assert.equal(pf.ready, true);
  assert.equal(pf.price, .55);
  close(pf.move, 10);
  assert.equal(pf.up, 0);
  assert.equal(pf.down, 0);
  assert.ok(state.recent.every(e => e.series !== PREDICTFUN_INDEX));
  assert.deepEqual(state.series[WEIGHTED_INDEX], weightedBefore);
  // Expiry invalidates the expired market and rollover clears held price and baseline.
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, .99, START + 300000, 'ord-exp'), START + 300000), 0);
  assert.equal(m.state(START + 300000).series[PREDICTFUN_INDEX].ready, false);
  m.market(PREDICTFUN_INDEX, { slug: 'btc-updown-5m-6000300', assetId: '4304700', expiresAt: START + 600000 });
  m.connection(PREDICTFUN_INDEX, true);
  state = m.state(START + 300001);
  assert.equal(state.series[PREDICTFUN_INDEX].price, 0);
  assert.equal(state.series[PREDICTFUN_INDEX].ready, false);
  assert.equal(state.series[PREDICTFUN_INDEX].slug, 'btc-updown-5m-6000300');
  assert.equal(m.frame(PREDICTFUN_INDEX, wire(PREDICTFUN_INDEX, .99, START + 300002, 'ord-stale'), START + 300002), 0);
  assert.equal(m.frame(PREDICTFUN_INDEX, JSON.stringify({ type: 'M', topic: 'predictOrderbook/4304700', data: { marketId: 4304700, updateTimestampMs: START + 300003, lastOrderSettled: { id: 'ord-new-1', marketId: 4304700, price: '0.51' } } }), START + 300003), 1);
  assert.equal(m.state(START + 300003).series[PREDICTFUN_INDEX].price, .51);
});

test('diagnostic lag tracks event age, contributes to weighted lag and resets on forward gap or reconnect', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, weights: [1, 1, 0, 0, 0, 0] }, START);
  m.connection(0, true);
  m.connection(1, true);

  m.frame(0, wire(0, 100, START + 100, 1, { T: START + 50 }), START + 100);
  let state = m.state(START + 100);
  assert.equal(state.series[0].lag, 50);
  assert.equal(state.point.lags[0], 50);

  m.frame(0, wire(0, 100, START + 300, 2, { T: START + 200 }), START + 300);
  state = m.state(START + 300);
  assert.equal(state.series[0].lag, 60);
  assert.equal(state.point.lags[0], 60);

  m.frame(1, wire(1, 200, START + 100, 'b1', { data: [{ s: 'BTCUSDT', S: 'Buy', p: '200', T: START, i: 'b1' }] }), START + 100);
  m.frame(1, wire(1, 200, START + 300, 'b2', { data: [{ s: 'BTCUSDT', S: 'Buy', p: '200', T: START + 200, i: 'b2' }] }), START + 300);
  state = m.state(START + 300);
  assert.equal(state.series[1].lag, 100);

  assert.equal(state.series[WEIGHTED_INDEX].ready, true);
  assert.equal(state.series[WEIGHTED_INDEX].lag, 80);
  assert.equal(state.point.lags[WEIGHTED_INDEX], 80);

  m.frame(0, wire(0, 100, START + 350, 4, { T: START + 320 }), START + 350);
  state = m.state(START + 350);
  assert.equal(state.series[0].lag, 30);
  assert.equal(state.series[0].missed, 1);

  m.connection(0, false);
  state = m.state(START + 360);
  assert.equal(state.series[0].connected, false);
  assert.equal(state.series[0].lag, 0);

  m.connection(0, true);
  state = m.state(START + 360);
  assert.equal(state.series[0].lag, 0);

  const demo = new Monitor(DEFAULT_SETTINGS, START, true);
  const demoState = demo.state(START + 500);
  assert.equal(demoState.series[0].lag, 0);
  assert.equal(demoState.series[1].lag, 45);
  assert.equal(demoState.series[SPOT_INDEX].lag, 0);
  assert.equal(demoState.series[POLYMARKET_INDEX].lag, 100);
  assert.equal(demoState.series[POLYMARKET_ETH_INDEX].lag, 110);
  assert.equal(demoState.series[PREDICTFUN_INDEX].lag, 120);
  assert.equal(demoState.series[WEIGHTED_INDEX].lag, 113);
});

test('cooldown and 50% rearm hysteresis stop edge-chatter signal spam and retain exact signal markers', () => {
  const m = new Monitor(DEFAULT_SETTINGS, START); warm(m); // default: threshold=0.01%, cooldownMs=1000
  send(m, 0, 100.015, START + 201, 3); // +0.015% -> UP #1
  send(m, 0, 100.008, START + 210, 4); // +0.008% -> still outside 50% rearm band (0.005%)
  send(m, 0, 100.015, START + 220, 5); // edge bounce -> blocked
  send(m, 0, 100.000, START + 230, 6); // returns inside 0.005% -> rearms
  send(m, 0, 100.015, START + 240, 7); // still inside 1000ms cooldown -> blocked
  let s = m.state(START + 250);
  assert.equal(s.series[0].up, 1);
  // Exact crossing marker preserves the +0.015% move at START+201 even after price reverted.
  const sig0 = s.signals.find(e => e.series === 0);
  assert.ok(sig0);
  assert.equal(sig0.at, START + 201);
  assert.equal(sig0.direction, 1);
  close(sig0.move, 0.015);
  // After cooldown elapses and movement re-arms cleanly, next impulse counts.
  send(m, 0, 100.000, START + 1000, 8);
  m.state(START + 1201);
  send(m, 0, 100.020, START + 1205, 9);
  assert.equal(m.state(START + 1205).series[0].up, 2);
});

test('Binance Spot parses real-time @trade frames with exact int64 IDs and resets on kind switch', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, cooldownMs: 0 }, START);
  m.connection(SPOT_INDEX, true);
  const spotTrade = (price, at, id) => JSON.stringify({ e: 'trade', E: at, s: 'BTCUSDT', p: String(price), T: at, t: id }).replace(`"${id}"`, id);
  assert.equal(m.frame(SPOT_INDEX, spotTrade(100, START, '9223372036854775803'), START), 1);
  assert.equal(m.frame(SPOT_INDEX, spotTrade(100, START + 200, '9223372036854775804'), START + 200), 1);
  assert.equal(m.frame(SPOT_INDEX, spotTrade(100.05, START + 201, '9223372036854775805'), START + 201), 1);
  let s = m.state(START + 201).series[SPOT_INDEX];
  assert.equal(s.ready, true);
  assert.equal(s.streamKind, 'trade');
  assert.equal(s.up, 1);
  // Duplicate / out-of-order @trade ID is rejected.
  assert.equal(m.frame(SPOT_INDEX, spotTrade(999, START + 202, '9223372036854775805'), START + 202), 0);
  // Forward ID gap resets baseline and increments missed.
  assert.equal(m.frame(SPOT_INDEX, spotTrade(100.1, START + 203, '9223372036854775807'), START + 203), 1);
  s = m.state(START + 203).series[SPOT_INDEX];
  assert.equal(s.ready, false);
  assert.equal(s.missed, 1);
  // Fallback from @trade to @aggTrade resets baseline cleanly without false ID gap.
  assert.equal(m.frame(SPOT_INDEX, wire(SPOT_INDEX, 100.1, START + 500, 10), START + 500), 1);
  assert.equal(m.state(START + 500).series[SPOT_INDEX].streamKind, 'aggTrade');
  assert.equal(m.state(START + 500).series[SPOT_INDEX].missed, 1);
});

test('multi-trade batches at the same timestamp anchor the settled end-of-batch price', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, lookbackMs: 200, cooldownMs: 0 }, START);
  m.connection(1, true);
  // Bybit batch at START containing 100 -> 105; settled end-of-batch price is 105.
  const batch = JSON.stringify({
    topic: 'publicTrade.BTCUSDT',
    type: 'snapshot',
    data: [
      { s: 'BTCUSDT', S: 'Buy', p: '100', T: START, i: 'b1' },
      { s: 'BTCUSDT', S: 'Buy', p: '105', T: START, i: 'b2' },
    ],
  });
  assert.equal(m.frame(1, batch, START), 2);
  // 50ms later, price stays at 105.
  assert.equal(m.frame(1, wire(1, 105, START + 50, 'b3'), START + 50), 1);
  // At START + 200, baseline at START must be settled 105 (not stale 100), so move is 0%.
  const s = m.state(START + 200).series[1];
  assert.equal(s.ready, true);
  close(s.move, 0);
});

test('dynamic volatility adapts effective threshold with 60s/240s realized vol and √lookback scaling', () => {
  const m = new Monitor({ ...DEFAULT_SETTINGS, lookbackMs: 1000, threshold: 0.01, dynamicVol: true, dynamicVolMult: 2, cooldownMs: 0 }, START);
  m.connection(0, true);
  // Feed 65 seconds of alternating +/-0.1% moves (1s sigma = 0.1%).
  let id = 1;
  for (let sec = 0; sec <= 65; sec++) {
    const p = sec % 2 === 0 ? 100 : 100.1;
    send(m, 0, p, START + sec * 1000, id++);
  }
  const s = m.state(START + 65000).series[0];
  assert.equal(s.volReady, true);
  assert.equal(s.dynamicActive, true);
  assert.ok(s.volPct > 0.08 && s.volPct < 0.12, `expected volPct ~0.10%, got ${s.volPct}`);
  assert.ok(s.effectiveThreshold > 0.16 && s.effectiveThreshold < 0.24, `expected effective ~0.20%, got ${s.effectiveThreshold}`);
  // A 0.05% move exceeds the 0.01% base floor but stays below the ~0.20% dynamic threshold.
  const beforeUp = s.up;
  send(m, 0, 100.15, START + 65200, id++);
  assert.equal(m.state(START + 65200).series[0].up, beforeUp);
});
