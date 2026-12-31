import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLevel1, level1EffectivePublishedAt, type Level1FundamentalPoint } from './fairValue.level1.js';

const NOW = '2026-12-31';

function monthEnds(count: number, endYear = 2026, endMonth = 12): string[] {
  const dates: string[] = [];
  let year = endYear;
  let month = endMonth;
  for (let index = 0; index < count; index += 1) {
    dates.push(new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10));
    month -= 1;
    if (month === 0) { month = 12; year -= 1; }
  }
  return dates.reverse();
}

const priceSeries = (dates: string[], close: number | ((index: number) => number)) =>
  dates.map((monthEnd, index) => ({ monthEnd, close: typeof close === 'function' ? close(index) : close }));

const fundamental = (
  publishedAt: string | null,
  eps: number | null,
  bookValuePerShare: number | null,
  periodEnd = '2020-03-31',
): Level1FundamentalPoint => ({ periodEnd, publishedAt, eps, bookValuePerShare });

const oldPoint = (eps = 10, bookValuePerShare = 40) => fundamental('2021-06-29', eps, bookValuePerShare);
const freshPoint = (eps = 10, bookValuePerShare = 40, publishedAt = '2026-10-15') =>
  fundamental(publishedAt, eps, bookValuePerShare, '2026-03-31');

test('both ratios valid with 60 months: median and 25th/75th percentiles, fair is the average, high confidence', () => {
  const dates = monthEnds(60);
  const result = computeLevel1({
    monthlyPrices: priceSeries(dates, (index) => 101 + index),
    fundamentals: [oldPoint(), freshPoint()],
    now: NOW,
  });
  assert.equal(result.level, 'LEVEL_1');
  assert.equal(result.status, 'ok');
  assert.equal(result.confidence, 'high');
  // P/E ratio = price / 10, P/B ratio = price / 40. Current EPS 10 and BVPS 40
  // turn both ratio values back into the price. Sorted prices are 101..160.
  assert.equal(result.fair, 130.5);
  assert.equal(result.low, 115.75);
  assert.equal(result.high, 145.25);
  assert.ok(result.fair! >= result.low! && result.fair! <= result.high!);
  assert.ok(result.reasons.some((reason) => reason.includes('60 valid months')));
});

test('confidence medium when both ratios agree but the latest results are 6 to 12 months old', () => {
  const result = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(60), 200),
    fundamentals: [oldPoint(), freshPoint(10, 40, '2026-05-01')],
    now: NOW,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 200);
  assert.equal(result.confidence, 'medium');
});

test('confidence low when the latest results are over 12 months old', () => {
  const result = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(60), 200),
    fundamentals: [oldPoint(), freshPoint(10, 40, '2025-10-01')],
    now: NOW,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.confidence, 'low');
  assert.ok(result.reasons.some((reason) => reason.includes('over 12 months old')));
});

test('results age uses period end plus 90 days when the publish date is unknown', () => {
  assert.equal(level1EffectivePublishedAt({ periodEnd: '2025-06-30', publishedAt: null })?.toISOString().slice(0, 10), '2025-09-28');
  // 36 months ending Dec 2026 at price 200. Old results use EPS 10 / BVPS 40.
  // Results with period end 2025-06-30 and no publish date become usable on
  // 2025-09-28, so Oct 2025 to Dec 2026 (15 months) use EPS 20 / BVPS 80.
  // Most months still use the old ratios: median P/E 20 and median P/B 5.
  // Current EPS 20 -> P/E value 400; current BVPS 80 -> P/B value 400.
  const result = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(36), 200),
    fundamentals: [
      oldPoint(),
      fundamental(null, 20, 80, '2025-06-30'),
    ],
    now: NOW,
  }, { minValidMonths: 36 });
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 400);
  assert.equal(result.low, 200);
  assert.equal(result.high, 400);
});

test('spread above 25% up to 50% gives medium confidence, and above 50% gives range_only with no fair value', () => {
  const dates = monthEnds(60);
  // Latest results publish in Oct 2026, so 57 months use EPS 10 / BVPS 50 and
  // 3 months use the new EPS. Median P/E stays 20, median P/B stays 4.
  const medium = computeLevel1({
    monthlyPrices: priceSeries(dates, 200),
    fundamentals: [oldPoint(10, 50), freshPoint(15, 50)],
    now: NOW,
  });
  // P/E value = 20 x 15 = 300, P/B value = 4 x 50 = 200, average = 250.
  // Difference = 100 / 250 = 40%.
  assert.equal(medium.status, 'ok');
  assert.equal(medium.fair, 250);
  assert.equal(medium.confidence, 'medium');

  const wide = computeLevel1({
    monthlyPrices: priceSeries(dates, 200),
    fundamentals: [oldPoint(10, 50), freshPoint(30, 50)],
    now: NOW,
  });
  // P/E value = 20 x 30 = 600, P/B value = 4 x 50 = 200, average = 400.
  // Difference = 400 / 400 = 100%, over 50%.
  assert.equal(wide.status, 'range_only');
  assert.equal(wide.fair, null);
  assert.equal(wide.low, 400);
  assert.equal(wide.high, 400);
  assert.ok(wide.reasons.some((reason) => reason.includes('over 50%')));
});

test('only one usable ratio is used and confidence is low', () => {
  const result = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(60), 200),
    fundamentals: [oldPoint(10, 40), freshPoint(0, 40)],
    now: NOW,
  });
  // Zero EPS in the latest 3 months makes only 57 valid P/E months, below 60.
  // P/B has 60 valid months. Current BVPS 40 x median P/B 5 = 200.
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 200);
  assert.equal(result.low, 200);
  assert.equal(result.high, 200);
  assert.equal(result.confidence, 'low');
  assert.ok(result.reasons.some((reason) => reason.includes('P/E has 57 valid months')));
  assert.ok(result.reasons.some((reason) => reason.includes('Only P/B is usable')));
});

test('zero or negative EPS and book value skip that ratio month', () => {
  const result = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(60), 200),
    fundamentals: [oldPoint(10, 40), freshPoint(-5, -1)],
    now: NOW,
  });
  // Both ratios lose the last 3 months, so both have 57 valid months.
  assert.equal(result.status, 'not_available');
  assert.equal(result.fair, null);
  assert.equal(result.low, null);
  assert.equal(result.high, null);
  assert.equal(result.confidence, null);
  assert.ok(result.reasons.some((reason) => reason.includes('P/E has 57 valid months')));
  assert.ok(result.reasons.some((reason) => reason.includes('P/B has 57 valid months')));
});

test('minimum valid months is a parameter: 59 months fails at 60 but works with 59; 35/36 months work at 36', () => {
  const fresh = freshPoint();
  const notEnough = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(59), 200),
    fundamentals: [oldPoint(), fresh],
    now: NOW,
  });
  assert.equal(notEnough.status, 'not_available');
  assert.equal(notEnough.fair, null);
  assert.equal(notEnough.confidence, null);
  assert.ok(notEnough.reasons.some((reason) => reason.includes('needs at least 60 valid months')));

  const custom59 = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(59), 200),
    fundamentals: [oldPoint(), fresh],
    now: NOW,
  }, { minValidMonths: 59 });
  assert.equal(custom59.status, 'ok');
  assert.equal(custom59.fair, 200);

  const sixty = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(60), 200),
    fundamentals: [oldPoint(), fresh],
    now: NOW,
  });
  assert.equal(sixty.status, 'ok');
  assert.equal(sixty.fair, 200);

  const months35 = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(35), 200),
    fundamentals: [oldPoint(), fresh],
    now: NOW,
  }, { minValidMonths: 36 });
  assert.equal(months35.status, 'not_available');

  const months36 = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(36), 200),
    fundamentals: [oldPoint(), fresh],
    now: NOW,
  }, { minValidMonths: 36 });
  assert.equal(months36.status, 'ok');
  assert.equal(months36.fair, 200);
});
