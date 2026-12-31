import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLevel3, filterLevel3Multiples, type Level3Peer } from './fairValue.level3.js';

const NOW = '2026-12-31';

const peer = (symbol: string, pe: number | null, pb: number | null, industry = 'Steel'): Level3Peer =>
  ({ symbol, industry, pe, pb });

const peers5: Level3Peer[] = [
  peer('P1', 10, 1),
  peer('P2', 12, 2),
  peer('P3', 14, 3),
  peer('P4', 16, 4),
  peer('P5', 18, 5),
];

const peers4: Level3Peer[] = peers5.slice(0, 4);

const target = (eps: number | null = 10, bookValuePerShare: number | null = 50) =>
  ({ symbol: 'TEST', industry: 'Steel', eps, bookValuePerShare });

test('4 peers is not enough and 5 peers works; level is 3 and confidence is medium', () => {
  const four = computeLevel3({ target: target(), peers: peers4, now: NOW });
  assert.equal(four.level, 'LEVEL_3');
  assert.equal(four.status, 'not_available');
  assert.equal(four.fair, null);
  assert.equal(four.low, null);
  assert.equal(four.high, null);
  assert.equal(four.confidence, null);
  assert.ok(four.reasons.some((reason) => reason.includes('P/E has 4 same-industry peers')));
  assert.ok(four.reasons.some((reason) => reason.includes('P/B has 4 same-industry peers')));

  const five = computeLevel3({ target: target(), peers: peers5, now: NOW });
  assert.equal(five.level, 'LEVEL_3');
  assert.equal(five.status, 'ok');
  assert.equal(five.confidence, 'medium');
  // P/E median 14 x EPS 10 = 140; P/B median 3 x BVPS 50 = 150; average 145.
  assert.equal(five.fair, 145);
  // P/E 25th-75th 12x-16x -> 120-160; P/B 2x-4x -> 100-200; averages 110-180.
  assert.equal(five.low, 110);
  assert.equal(five.high, 180);
  assert.ok(five.reasons.some((reason) => reason.includes('5 same-industry peers')));
  assert.ok(five.reasons.some((reason) => reason.includes('Both P/E and P/B are usable')));
});

test('the stock itself and companies from other industries are not used', () => {
  const self = peer('TEST.NS', 5, 1, 'Steel');
  const unrelated = Array.from({ length: 8 }, (_, index) => peer(`OTHER${index}`, 20, 4, 'Software'));
  const result = computeLevel3({ target: target(), peers: [self, ...unrelated], now: NOW });
  assert.equal(result.status, 'not_available');
  assert.ok(result.reasons.some((reason) => reason.includes('P/E has 0 same-industry peers')));
  assert.ok(result.reasons.some((reason) => reason.includes('P/B has 0 same-industry peers')));

  // Em dash and hyphen industry names are the same industry.
  const dashPeers = peers5.map((item) => ({ ...item, industry: 'Steel—Main' }));
  const dashed = computeLevel3({
    target: { ...target(), industry: 'Steel - Main' },
    peers: dashPeers,
    now: NOW,
  });
  assert.equal(dashed.status, 'ok');
  assert.equal(dashed.fair, 145);
});

test('extreme values are removed with the documented limit; 5 positive peers are needed after it', () => {
  // 100x is inside the P/E bounds but outside 1.5 x IQR from the 25th and 75th
  // percentiles, so it is removed. Five normal peers remain.
  const withOutlier = [...peers5, peer('EXTREME', 100, 100)];
  const result = computeLevel3({ target: target(), peers: withOutlier, now: NOW });
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 145);
  assert.ok(result.reasons.some((reason) => reason.includes('P/E: 5 same-industry peers after removing extreme values (6 positive before the limit)')));
  assert.ok(result.reasons.some((reason) => reason.includes('P/B: 5 same-industry peers after removing extreme values (6 positive before the limit)')));

  // A value outside the fixed bounds is also removed. With only 4 normal peers
  // left, both ratios have too few peers.
  const underBound = [...peers4, peer('TOO_HIGH', 500, 100)];
  const tooFew = computeLevel3({ target: target(), peers: underBound, now: NOW });
  assert.equal(tooFew.status, 'not_available');
  assert.ok(tooFew.reasons.some((reason) => reason.includes('only 4 remain after removing extreme values')));

  assert.deepEqual(filterLevel3Multiples([10, 12, 14, 16, 18, 100], { min: 0.5, max: 150 }), [10, 12, 14, 16, 18]);
  assert.deepEqual(filterLevel3Multiples([10, 12, 14, 16, 500], { min: 0.5, max: 150 }), [10, 12, 14, 16]);
  assert.deepEqual(filterLevel3Multiples([0, -2, null, 10, 12, 14, 16, 18], { min: 0.5, max: 150 }), [10, 12, 14, 16, 18]);
});

test('only one usable ratio is used and confidence is low', () => {
  const result = computeLevel3({ target: target(-5, 50), peers: peers5, now: NOW });
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 150);
  assert.equal(result.low, 100);
  assert.equal(result.high, 200);
  assert.equal(result.confidence, 'low');
  assert.ok(result.reasons.some((reason) => reason.includes('Only P/B is usable')));
  assert.ok(result.reasons.some((reason) => reason.includes('current EPS is missing or not positive')));
});

test('values over 50% apart give range_only with no fair value', () => {
  // P/E value = 14 x 30 = 420; P/B value = 3 x 10 = 30. Average 225.
  // Difference = 390 / 225 = 173%, over 50%.
  const result = computeLevel3({ target: target(30, 10), peers: peers5, now: NOW });
  assert.equal(result.level, 'LEVEL_3');
  assert.equal(result.status, 'range_only');
  assert.equal(result.fair, null);
  // Low = average(12 x 30, 2 x 10) = 190; high = average(16 x 30, 4 x 10) = 260.
  assert.equal(result.low, 190);
  assert.equal(result.high, 260);
  assert.ok(result.reasons.some((reason) => reason.includes('over 50%')));
});

test('missing industry or missing current metrics gives not_available with null values', () => {
  const noIndustry = computeLevel3({
    target: { ...target(), industry: null },
    peers: peers5,
    now: NOW,
  });
  assert.equal(noIndustry.status, 'not_available');
  assert.equal(noIndustry.fair, null);
  assert.equal(noIndustry.confidence, null);

  const noMetrics = computeLevel3({
    target: { ...target(), eps: null, bookValuePerShare: null },
    peers: peers5,
    now: NOW,
  });
  assert.equal(noMetrics.status, 'not_available');
  assert.equal(noMetrics.fair, null);
  assert.equal(noMetrics.low, null);
  assert.equal(noMetrics.high, null);
});
