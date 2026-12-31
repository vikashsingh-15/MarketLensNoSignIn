import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLevel1 } from './fairValue.level1.js';
import { computeLevel2, prepareLevel2Inputs, type Level2RawFundamental } from './fairValue.level2.js';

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

const priceSeries = (dates: string[], close: number) => dates.map((date) => ({ date, close }));

const rawPoint = (
  periodEnd: string,
  eps: number | null,
  bookValuePerShare: number | null,
  shares: number | null,
  publishedAt: string | null = null,
): Level2RawFundamental => ({ periodEnd, eps, bookValuePerShare, shares, publishedAt });

const oldPoint = (shares = 100) => rawPoint('2020-03-31', 10, 40, shares, '2021-06-29');
const freshPoint = (publishedAt: string | null = '2026-10-15', eps = 10, bookValuePerShare = 40, shares = 100) =>
  rawPoint('2026-03-31', eps, bookValuePerShare, shares, publishedAt);

test('35 months is not enough and 36 months works; level is 2 and confidence is capped at medium', () => {
  const months35 = computeLevel2({
    dailyPrices: priceSeries(monthEnds(35), 200),
    fundamentals: [oldPoint(), freshPoint()],
    splits: [],
    now: NOW,
  });
  assert.equal(months35.level, 'LEVEL_2');
  assert.equal(months35.status, 'not_available');
  assert.equal(months35.fair, null);
  assert.equal(months35.confidence, null);
  assert.ok(months35.reasons.some((reason) => reason.includes('needs at least 36 valid months')));

  const months36 = computeLevel2({
    dailyPrices: priceSeries(monthEnds(36), 200),
    fundamentals: [oldPoint(), freshPoint()],
    splits: [],
    now: NOW,
  });
  assert.equal(months36.level, 'LEVEL_2');
  assert.equal(months36.status, 'ok');
  assert.equal(months36.fair, 200);
  assert.equal(months36.low, 200);
  assert.equal(months36.high, 200);
  // The same data gives Level 1 high confidence (results are under 6 months old).
  const level1 = computeLevel1({
    monthlyPrices: priceSeries(monthEnds(36), 200).map((item) => ({ monthEnd: item.date, close: item.close })),
    fundamentals: [
      { periodEnd: '2020-03-31', publishedAt: '2021-06-29', eps: 10, bookValuePerShare: 40 },
      { periodEnd: '2026-03-31', publishedAt: '2026-10-15', eps: 10, bookValuePerShare: 40 },
    ],
    now: NOW,
  }, { minValidMonths: 36 });
  assert.equal(level1.level, 'LEVEL_1');
  assert.equal(level1.confidence, 'high');
  // Level 2 caps the same high confidence at medium.
  assert.equal(months36.confidence, 'medium');
  assert.ok(months36.reasons.some((reason) => reason.includes('capped from high')));
});

test('results are used only from the publish date; unknown publish date uses period end plus 90 days', () => {
  // Fresh results have period end 2026-03-31 and no publish date, so they are
  // usable from 2026-06-29. January to June 2026 (6 months) use EPS 10 / BVPS 40.
  // July to December 2026 (6 months) use EPS 20 / BVPS 80.
  const result = computeLevel2({
    dailyPrices: priceSeries(monthEnds(36), 200),
    fundamentals: [oldPoint(), freshPoint(null, 20, 80)],
    splits: [],
    now: NOW,
  });
  assert.equal(result.level, 'LEVEL_2');
  assert.equal(result.status, 'ok');
  // 30 of 36 months have P/E 20 and P/B 5, so the medians stay 20x and 5x.
  // P/E value = 20 x 20 = 400; P/B value = 5 x 80 = 400; average = 400.
  assert.equal(result.fair, 400);
  assert.ok(result.reasons.some((reason) => reason.includes('Latest results date: 2026-06-29')));
  assert.equal(result.confidence, 'medium');
});

test('adjusted share counts and prices pass the basis check without adjustment', () => {
  const prepared = prepareLevel2Inputs({
    dailyPrices: [
      { date: '2025-07-31', close: 100 },
      { date: '2025-08-25', close: 100 },
      { date: '2025-08-26', close: 101 },
      { date: '2025-12-31', close: 110 },
    ],
    splits: [{ date: '2025-08-26', numerator: 2, denominator: 1 }],
    fundamentals: [
      rawPoint('2025-03-31', 10, 40, 100),
      rawPoint('2026-03-31', 10, 40, 100.5),
    ],
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.fundamentals[0]!.eps, 10);
  assert.equal(prepared.fundamentals[0]!.bookValuePerShare, 40);
  assert.equal(prepared.monthlyPrices.find((item) => item.monthEnd === '2025-07-31')!.close, 100);
  assert.ok(prepared.notes.some((note) => note.includes('share counts are already adjusted')));
  assert.ok(prepared.notes.some((note) => note.includes('prices are already adjusted')));
});

test('unadjusted share counts and prices are adjusted once to the current basis', () => {
  const prepared = prepareLevel2Inputs({
    dailyPrices: [
      { date: '2025-07-31', close: 204 },
      { date: '2025-08-25', close: 200 },
      { date: '2025-08-26', close: 101 },
      { date: '2026-12-31', close: 110 },
    ],
    splits: [{ date: '2025-08-26', numerator: 2, denominator: 1 }],
    fundamentals: [
      // Old-basis values: EPS 20 and BVPS 80 on 50 shares. After the 2:1 split
      // they must be divided by 2 to match the 100-share current basis.
      rawPoint('2025-03-31', 20, 80, 50),
      rawPoint('2026-03-31', 10, 40, 100.5),
    ],
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.fundamentals[0]!.eps, 10);
  assert.equal(prepared.fundamentals[0]!.bookValuePerShare, 40);
  assert.equal(prepared.fundamentals[1]!.eps, 10);
  assert.equal(prepared.fundamentals[1]!.bookValuePerShare, 40);
  // July price 204 / 2 = 102. August close 101 is after the split and stays 101.
  assert.equal(prepared.monthlyPrices.find((item) => item.monthEnd === '2025-07-31')!.close, 102);
  assert.equal(prepared.monthlyPrices.find((item) => item.monthEnd === '2025-08-26')!.close, 101);
  assert.ok(prepared.notes.some((note) => note.includes('share counts are not adjusted')));
  assert.ok(prepared.notes.some((note) => note.includes('prices are not adjusted')));
});

test('split after the latest annual result cannot be verified and returns not_available', () => {
  const result = computeLevel2({
    dailyPrices: [
      { date: '2026-05-29', close: 100 },
      { date: '2026-06-02', close: 50 },
      { date: '2026-12-31', close: 55 },
    ],
    fundamentals: [rawPoint('2026-03-31', 10, 40, 100, '2026-06-29')],
    splits: [{ date: '2026-06-01', numerator: 2, denominator: 1 }],
    now: NOW,
  });
  assert.equal(result.level, 'LEVEL_2');
  assert.equal(result.status, 'not_available');
  assert.equal(result.fair, null);
  assert.equal(result.confidence, null);
  assert.ok(result.reasons.some((reason) => reason.includes('after the latest annual results')));
});

test('unclear share or price moves around a split return not_available', () => {
  const unclearShares = prepareLevel2Inputs({
    dailyPrices: [
      { date: '2025-08-25', close: 100 },
      { date: '2025-08-26', close: 101 },
    ],
    splits: [{ date: '2025-08-26', numerator: 2, denominator: 1 }],
    fundamentals: [
      rawPoint('2025-03-31', 10, 40, 100),
      rawPoint('2026-03-31', 10, 40, 130),
    ],
  });
  assert.equal(unclearShares.ok, false);
  if (!unclearShares.ok) assert.ok(unclearShares.reason.includes('do not clearly show'));

  const unclearPrice = prepareLevel2Inputs({
    dailyPrices: [
      { date: '2025-08-25', close: 100 },
      { date: '2025-08-26', close: 84 },
    ],
    splits: [{ date: '2025-08-26', numerator: 2, denominator: 1 }],
    fundamentals: [
      rawPoint('2025-03-31', 10, 40, 100),
      rawPoint('2026-03-31', 10, 40, 100.5),
    ],
  });
  assert.equal(unclearPrice.ok, false);
  if (!unclearPrice.ok) assert.ok(unclearPrice.reason.includes('moved too much'));

  const missingShares = prepareLevel2Inputs({
    dailyPrices: [
      { date: '2025-08-25', close: 100 },
      { date: '2025-08-26', close: 101 },
    ],
    splits: [{ date: '2025-08-26', numerator: 2, denominator: 1 }],
    fundamentals: [
      rawPoint('2025-03-31', 10, 40, null),
      rawPoint('2026-03-31', 10, 40, 100.5),
    ],
  });
  assert.equal(missingShares.ok, false);
  if (!missingShares.ok) assert.ok(missingShares.reason.includes('are missing'));
});

test('only one ratio valid still works at 36 months and keeps confidence low', () => {
  // Latest EPS is negative, so P/E months after Oct 2026 are skipped and only
  // P/B stays usable. P/B value = 5 x 40 = 200.
  const result = computeLevel2({
    dailyPrices: priceSeries(monthEnds(36), 200),
    fundamentals: [oldPoint(), freshPoint('2026-10-15', -5, 40)],
    splits: [],
    now: NOW,
  });
  assert.equal(result.level, 'LEVEL_2');
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 200);
  assert.equal(result.confidence, 'low');
  assert.ok(result.reasons.some((reason) => reason.includes('Only P/B is usable')));
});
