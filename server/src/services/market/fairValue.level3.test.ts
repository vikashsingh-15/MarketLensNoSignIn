import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLevel3, filterLevel3Multiples, type Level3Peer } from './fairValue.level3.js';
import type { StatementAccountingStandard } from './accountingStandard.js';

const NOW = '2026-12-31';

const peer = (
  symbol: string,
  pe: number | null,
  pb: number | null,
  industry = 'Steel',
  marketCap: number | null = 100000,
  accountingStandard: StatementAccountingStandard = 'ind_as',
): Level3Peer => ({ symbol, industry, pe, pb, marketCap, accountingStandard });

const peers5: Level3Peer[] = [
  peer('P1', 10, 1),
  peer('P2', 12, 2),
  peer('P3', 14, 3),
  peer('P4', 16, 4),
  peer('P5', 18, 5),
];

const peers4: Level3Peer[] = peers5.slice(0, 4);

const target = (
  eps: number | null = 10,
  bookValuePerShare: number | null = 50,
  marketCap: number | null = 100000,
  accountingStandard: StatementAccountingStandard = 'ind_as',
) => ({ symbol: 'TEST', industry: 'Steel', marketCap, eps, bookValuePerShare, accountingStandard });

test('4 peers is not enough and 5 peers works; level is 3 and confidence is medium', () => {
  const four = computeLevel3({ target: target(), peers: peers4, now: NOW });
  assert.equal(four.level, 'LEVEL_3');
  assert.equal(four.status, 'not_available');
  assert.equal(four.fair, null);
  assert.equal(four.low, null);
  assert.equal(four.high, null);
  assert.equal(four.confidence, null);
  assert.ok(four.reasons.some((reason) => reason.includes('Only 4 same-industry peers are within 0.25x to 4x')));

  const five = computeLevel3({ target: target(), peers: peers5, now: NOW });
  assert.equal(five.level, 'LEVEL_3');
  assert.equal(five.status, 'ok');
  assert.equal(five.confidence, 'medium');
  // P/E median 14 x EPS 10 = 140; P/B median 3 x BVPS 50 = 150; average 145.
  assert.equal(five.fair, 145);
  // P/E 25th-75th 12x-16x -> 120-160; P/B 2x-4x -> 100-200; averages 110-180.
  assert.equal(five.low, 110);
  assert.equal(five.high, 180);
  assert.ok(five.reasons.some((reason) => reason.includes('kept 5 same-industry peers')));
  assert.ok(five.reasons.some((reason) => reason.includes('Both P/E and P/B are usable')));
});

test('the stock itself and companies from other industries are not used', () => {
  const self = peer('TEST.NS', 5, 1, 'Steel');
  const unrelated = Array.from({ length: 8 }, (_, index) => peer(`OTHER${index}`, 20, 4, 'Software'));
  const result = computeLevel3({ target: target(), peers: [self, ...unrelated], now: NOW });
  assert.equal(result.status, 'not_available');
  assert.ok(result.reasons.some((reason) => reason.includes('No other company in the same industry')));
  assert.ok(result.reasons.some((reason) => reason.includes('Only 0 same-industry peers are within 0.25x to 4x')));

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
  assert.ok(result.reasons.some((reason) => reason.includes('P/E: 5 peers after removing extreme values (6 positive before the limit)')));
  assert.ok(result.reasons.some((reason) => reason.includes('P/B: 5 peers after removing extreme values (6 positive before the limit)')));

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

test('peers are kept only within 0.25x to 4x of the stock market value and are listed', () => {
  const sized = [
    peer('P1', 10, 1, 'Steel', 250), // 0.25x, kept
    peer('P2', 12, 2, 'Steel', 300),
    peer('P3', 14, 3, 'Steel', 400),
    peer('P4', 16, 4, 'Steel', 500),
    peer('P5', 18, 5, 'Steel', 4000), // 4x, kept
    peer('TOO_SMALL', 10, 1, 'Steel', 249.99), // removed
    peer('TOO_LARGE', 10, 1, 'Steel', 4000.01), // removed
  ];
  const result = computeLevel3({ target: target(10, 50, 1000), peers: sized, now: NOW });
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 145);
  const listing = result.reasons.find((reason) => reason.startsWith('Market value filter:'))!;
  assert.ok(listing.includes('kept 5 same-industry peers within 0.25x to 4x of the stock\'s market value'));
  for (const symbol of ['P1', 'P2', 'P3', 'P4', 'P5']) assert.ok(listing.includes(symbol));
  assert.ok(!listing.includes('TOO_SMALL'));
  assert.ok(!listing.includes('TOO_LARGE'));
  assert.ok(!listing.includes('TEST'));

  // Four peers inside the market value window is not enough, even if their ratios are good.
  const tooFew = computeLevel3({
    target: target(10, 50, 1000),
    peers: [
      peer('P1', 10, 1, 'Steel', 250),
      peer('P2', 12, 2, 'Steel', 300),
      peer('P3', 14, 3, 'Steel', 400),
      peer('P4', 16, 4, 'Steel', 500),
      peer('TOO_SMALL', 10, 1, 'Steel', 200),
      peer('TOO_LARGE', 10, 1, 'Steel', 5000),
    ],
    now: NOW,
  });
  assert.equal(tooFew.status, 'not_available');
  assert.equal(tooFew.fair, null);
  assert.ok(tooFew.reasons.some((reason) => reason.includes('Only 4 same-industry peers are within 0.25x to 4x')));

  // Without the stock's market value the filter cannot run.
  const noMarketValue = computeLevel3({ target: target(10, 50, null), peers: sized, now: NOW });
  assert.equal(noMarketValue.status, 'not_available');
  assert.ok(noMarketValue.reasons.some((reason) => reason.includes('market value of this stock is missing')));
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

test('target with mixed or non-Indian accounting standard returns not_available', () => {
  for (const standard of ['mixed', 'us_gaap', 'ifrs'] as StatementAccountingStandard[]) {
    const result = computeLevel3({ target: target(10, 50, 100000, standard), peers: peers5, now: NOW });
    assert.equal(result.level, 'LEVEL_3');
    assert.equal(result.status, 'not_available');
    assert.equal(result.fair, null);
    assert.equal(result.low, null);
    assert.equal(result.high, null);
    assert.equal(result.confidence, null);
    assert.ok(result.reasons.some((reason) => reason.includes('Level 3 returns not_available')));
    if (standard === 'us_gaap') assert.ok(result.reasons.some((reason) => reason.includes('U.S. GAAP')));
    if (standard === 'ifrs') assert.ok(result.reasons.some((reason) => reason.includes('IFRS')));
    if (standard === 'mixed') assert.ok(result.reasons.some((reason) => reason.includes('mix accounting standards')));
  }
});

test('unverified NSE/BSE target in INR works with Low confidence and label; US-listed target is rejected', () => {
  const unverifiedPeers: Level3Peer[] = [
    peer('P1', 10, 1, 'Steel', 100000, 'unknown'),
    peer('P2', 12, 2, 'Steel', 100000, 'unknown'),
    peer('P3', 14, 3, 'Steel', 100000, 'unknown'),
    peer('P4', 16, 4, 'Steel', 100000, 'unknown'),
    peer('P5', 18, 5, 'Steel', 100000, 'unknown'),
  ];
  const targetItc = { symbol: 'ITC', industry: 'Steel', marketCap: 100000, eps: 10, bookValuePerShare: 50, accountingStandard: 'unknown' as StatementAccountingStandard, currency: 'INR' };
  const allowed = computeLevel3({ target: targetItc, peers: unverifiedPeers, now: NOW });
  assert.equal(allowed.status, 'ok');
  assert.equal(allowed.fair, 145);
  assert.equal(allowed.confidence, 'low');
  assert.equal(allowed.confidenceLabel, 'Accounting standard not verified');
  assert.ok(allowed.reasons.some((reason) => reason.includes('Accounting standard not verified')));

  // US-listed company is not allowed with an unverified standard.
  const usListed = computeLevel3({ target: { ...targetItc, symbol: 'DRREDDY' }, peers: unverifiedPeers, now: NOW });
  assert.equal(usListed.status, 'not_available');
  assert.ok(usListed.reasons.some((reason) => reason.includes('US listing')));

  // Non-INR target is not allowed.
  const usd = computeLevel3({ target: { ...targetItc, currency: 'USD' }, peers: unverifiedPeers, now: NOW });
  assert.equal(usd.status, 'not_available');
  assert.ok(usd.reasons.some((reason) => reason.includes('USD')));

  // Verified peers are excluded for an unverified target, so a peer set of
  // verified Indian peers leaves too few and returns not_available.
  const verifiedPeers = computeLevel3({ target: targetItc, peers: peers5, now: NOW });
  assert.equal(verifiedPeers.status, 'not_available');
  assert.ok(verifiedPeers.reasons.some((reason) => reason.includes('Accounting standard filter: excluded 5')));
});

test('peers with another, unknown or mixed accounting standard are excluded', () => {
  // Extra non-Indian peers do not change the five valid peers.
  const withExcluded = computeLevel3({
    target: target(),
    peers: [
      ...peers5,
      peer('USCO', 20, 2, 'Steel', 100000, 'us_gaap'),
      peer('MIXEDCO', 20, 2, 'Steel', 100000, 'mixed'),
      peer('UNKNOWNCO', 20, 2, 'Steel', 100000, 'unknown'),
      peer('BANKCO', 20, 2, 'Steel', 100000, 'indian_gaap'),
    ],
    now: NOW,
  });
  assert.equal(withExcluded.status, 'ok');
  assert.equal(withExcluded.fair, 145);
  const listing = withExcluded.reasons.find((reason) => reason.startsWith('Accounting standard filter:'))!;
  assert.ok(listing.includes('excluded 4 same-industry peer(s)'));
  for (const symbol of ['USCO', 'MIXEDCO', 'UNKNOWNCO', 'BANKCO']) assert.ok(listing.includes(symbol));
  assert.ok(listing.includes('U.S. GAAP'));
  assert.ok(listing.includes('unknown'));
  assert.ok(listing.includes('Indian GAAP'));

  // If standard exclusions leave fewer than 5 peers, Level 3 is not available.
  const tooFew = computeLevel3({
    target: target(),
    peers: [...peers4, peer('USCO', 20, 2, 'Steel', 100000, 'us_gaap')],
    now: NOW,
  });
  assert.equal(tooFew.status, 'not_available');
  assert.ok(tooFew.reasons.some((reason) => reason.includes('excluded 1 same-industry peer(s)')));
  assert.ok(tooFew.reasons.some((reason) => reason.includes('Only 4 same-industry peers are within 0.25x to 4x')));
});
