import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLevel1 } from './fairValue.level1.js';
import { computeLevel2, prepareLevel2Inputs, type Level2RawFundamental } from './fairValue.level2.js';
import type { StatementAccountingStandard } from './accountingStandard.js';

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
  accountingStandard: StatementAccountingStandard = 'ind_as',
): Level2RawFundamental => ({ periodEnd, eps, bookValuePerShare, shares, publishedAt, accountingStandard });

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
  assert.ok(months36.reasons.some((reason) => reason.includes('Accounting standard: Indian Accounting Standards (Ind AS)')));
});

test('unknown, mixed or non-Indian accounting standards return not_available for Level 2', () => {
  const base = {
    dailyPrices: priceSeries(monthEnds(36), 200),
    splits: [],
    now: NOW,
  };
  for (const standard of ['unknown', 'mixed', 'us_gaap', 'ifrs'] as StatementAccountingStandard[]) {
    const result = computeLevel2({
      ...base,
      fundamentals: [
        { ...oldPoint(), accountingStandard: standard },
        { ...freshPoint(), accountingStandard: standard },
      ],
    });
    assert.equal(result.level, 'LEVEL_2');
    assert.equal(result.status, 'not_available');
    assert.equal(result.fair, null);
    assert.equal(result.low, null);
    assert.equal(result.high, null);
    assert.equal(result.confidence, null);
    assert.ok(result.reasons.some((reason) => reason.includes('Level 2 returns not_available')));
    if (standard === 'us_gaap') assert.ok(result.reasons.some((reason) => reason.includes('U.S. GAAP')));
    if (standard === 'ifrs') assert.ok(result.reasons.some((reason) => reason.includes('IFRS')));
    if (standard === 'mixed') assert.ok(result.reasons.some((reason) => reason.includes('mix accounting standards')));
    if (standard === 'unknown') assert.ok(result.reasons.some((reason) => reason.includes('unknown accounting standard')));
  }

  // Past and current annual statements must use one standard, not a mix of Indian standards.
  const mixedYears = computeLevel2({
    ...base,
    fundamentals: [
      { ...oldPoint(), accountingStandard: 'ind_as' },
      { ...freshPoint(), accountingStandard: 'indian_gaap' },
    ],
  });
  assert.equal(mixedYears.status, 'not_available');
  assert.ok(mixedYears.reasons.some((reason) => reason.includes('mix accounting standards')));
});

test('unverified NSE/BSE stock in INR is allowed with Low confidence and label; US-listed or non-INR is rejected', () => {
  const base = {
    dailyPrices: priceSeries(monthEnds(36), 200),
    splits: [],
    now: NOW,
  };
  const unverifiedFundamentals = [
    { ...oldPoint(), accountingStandard: 'unknown' as StatementAccountingStandard },
    { ...freshPoint(), accountingStandard: 'unknown' as StatementAccountingStandard },
  ];
  const allowed = computeLevel2({ ...base, symbol: 'ITC', statementCurrency: 'INR', fundamentals: unverifiedFundamentals });
  assert.equal(allowed.status, 'ok');
  assert.equal(allowed.confidence, 'low');
  assert.equal(allowed.confidenceLabel, 'Accounting standard not verified');
  assert.ok(allowed.reasons.some((reason) => reason.includes('Accounting standard not verified')));

  // A company with a US listing is not allowed even when the rows look unverified.
  const usListed = computeLevel2({ ...base, symbol: 'DRREDDY', statementCurrency: 'INR', fundamentals: unverifiedFundamentals });
  assert.equal(usListed.status, 'not_available');
  assert.ok(usListed.reasons.some((reason) => reason.includes('US listing')));

  // Non-INR statements look mixed, so the unverified allowance is not allowed.
  const usd = computeLevel2({ ...base, symbol: 'ITC', statementCurrency: 'USD', fundamentals: unverifiedFundamentals });
  assert.equal(usd.status, 'not_available');
  assert.ok(usd.reasons.some((reason) => reason.includes('USD')));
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

test('confidence drops to low when Level 2 fair value differs from usable Level 3 by over 50%', () => {
  const base = {
    dailyPrices: priceSeries(monthEnds(36), 200),
    fundamentals: [oldPoint(), freshPoint()],
    splits: [],
    now: NOW,
  };
  // Base Level 2 fair value is 200 with medium confidence.
  const within = computeLevel2(base, { status: 'ok', fair: 400, low: 300, high: 500 });
  assert.equal(within.fair, 200);
  // 200 vs 400 is exactly 50% of 400, not more than 50%: no change.
  assert.equal(within.confidence, 'medium');

  const far = computeLevel2(base, { status: 'ok', fair: 133, low: 100, high: 150 });
  assert.equal(far.confidence, 'low');
  assert.ok(far.reasons.some((reason) => reason.includes('differs from the Level 3 fair value 133.00')));

  const farOk = computeLevel2(base, { status: 'ok', fair: 50, low: 40, high: 60 });
  assert.equal(farOk.confidence, 'low');
  assert.ok(farOk.reasons.some((reason) => reason.includes('by 300.0%, over 50%, so confidence is low')));

  // range_only uses the nearest end: 100-120, nearest end to 200 is 120.
  const rangeFar = computeLevel2(base, { status: 'range_only', fair: null, low: 100, high: 120 });
  assert.equal(rangeFar.confidence, 'low');
  assert.ok(rangeFar.reasons.some((reason) => reason.includes('nearest end of the Level 3 range 100.00-120.00 (120.00)')));

  // range 150-250: nearest end to 200 is 150. Difference 50 / 150 = 33.3%, so no change.
  const rangeNear = computeLevel2(base, { status: 'range_only', fair: null, low: 150, high: 250 });
  assert.equal(rangeNear.confidence, 'medium');

  // A Level 3 result with no value does not change confidence.
  const unavailable = computeLevel2(base, { status: 'not_available', fair: null, low: null, high: null });
  assert.equal(unavailable.confidence, 'medium');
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
