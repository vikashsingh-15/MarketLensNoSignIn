import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLevel4,
  LEVEL4_COST_OF_EQUITY,
  LEVEL4_DISPLAY_SECTION,
  LEVEL4_GROWTH,
  LEVEL4_IS_MAIN_VALUE,
  type Level4Year,
} from './fairValue.level4.js';
import type { StatementAccountingStandard } from './accountingStandard.js';

const year = (
  periodEnd: string,
  profitToOwners: number | null,
  ownersEquity: number | null,
  accountingStandard: StatementAccountingStandard = 'ind_as',
): Level4Year => ({ periodEnd, profitToOwners, ownersEquity, accountingStandard });

// Three years of ROE 17% with growth 5% and cost of equity 13%:
// 100 x (0.17 - 0.05) / (0.13 - 0.05) = 150.
const years17: Level4Year[] = [
  year('2023-03-31', 17, 100),
  year('2024-03-31', 18.7, 110),
  year('2025-03-31', 20.57, 121),
];

test('example: 3-year average ROE, book value, growth and cost of equity give fair, low and high', () => {
  const result = computeLevel4({ years: years17, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13 });
  assert.equal(result.level, 'LEVEL_4');
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 150);
  // Low: r + 0.01 = 0.14 -> 100 x 0.12 / 0.09 = 133.333... -> 133.33.
  assert.equal(result.low, 133.33);
  // High: r - 0.01 = 0.12 -> 100 x 0.12 / 0.07 = 171.428... -> 171.43.
  assert.equal(result.high, 171.43);
  assert.equal(result.confidence, 'low');
  assert.ok(result.reasons.some((reason) => reason.includes('Average ROE is 17.00%')));
});

test('uses the latest 3 years, not older years, and averages their ROE', () => {
  const result = computeLevel4({
    years: [
      year('2021-03-31', 50, 100), // old high ROE = 50%, must not be used
      year('2022-03-31', 50, 100),
      ...years17,
    ],
    bookValuePerShare: 100,
    growth: 0.05,
    costOfEquity: 0.13,
  });
  assert.equal(result.fair, 150);
});

test('default rates come from config and confidence is always low', () => {
  const result = computeLevel4({ years: years17, bookValuePerShare: 100 });
  assert.equal(result.confidence, 'low');
  assert.equal(result.status, 'ok');
  const expectedFair = Math.round(100 * (0.17 - LEVEL4_GROWTH) / (LEVEL4_COST_OF_EQUITY - LEVEL4_GROWTH) * 100) / 100;
  const expectedLow = Math.round(100 * (0.17 - LEVEL4_GROWTH) / (LEVEL4_COST_OF_EQUITY + 0.01 - LEVEL4_GROWTH) * 100) / 100;
  const expectedHigh = Math.round(100 * (0.17 - LEVEL4_GROWTH) / (LEVEL4_COST_OF_EQUITY - 0.01 - LEVEL4_GROWTH) * 100) / 100;
  assert.equal(result.fair, expectedFair);
  assert.equal(result.low, expectedLow);
  assert.equal(result.high, expectedHigh);
});

test('not_available when fewer than 3 years exist or a latest year has missing data', () => {
  const twoYears = computeLevel4({ years: years17.slice(0, 2), bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13 });
  assert.equal(twoYears.status, 'not_available');
  assert.equal(twoYears.confidence, null);
  assert.equal(twoYears.fair, null);
  assert.ok(twoYears.reasons.some((reason) => reason.includes('Only 2 year(s)')));

  const missingProfit = computeLevel4({
    years: [years17[0]!, years17[1]!, year('2025-03-31', null, 121)],
    bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13,
  });
  assert.equal(missingProfit.status, 'not_available');
  assert.ok(missingProfit.reasons.some((reason) => reason.includes('profit attributable to owners is missing')));

  const missingEquity = computeLevel4({
    years: [years17[0]!, years17[1]!, year('2025-03-31', 20, null)],
    bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13,
  });
  assert.equal(missingEquity.status, 'not_available');
  assert.ok(missingEquity.reasons.some((reason) => reason.includes("owners' equity is missing or not positive")));

  const zeroEquity = computeLevel4({
    years: [years17[0]!, years17[1]!, year('2025-03-31', 20, 0)],
    bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13,
  });
  assert.equal(zeroEquity.status, 'not_available');
});

test('not_available when book value per share is 0, negative or missing', () => {
  for (const bookValue of [0, -5, null]) {
    const result = computeLevel4({ years: years17, bookValuePerShare: bookValue, growth: 0.05, costOfEquity: 0.13 });
    assert.equal(result.status, 'not_available');
    assert.equal(result.fair, null);
    assert.equal(result.low, null);
    assert.equal(result.high, null);
    assert.ok(result.reasons.some((reason) => reason.includes('Book value per share')));
  }
});

test('not_available when average ROE is equal to or below growth', () => {
  // Three years of ROE 5% (profit 5 on equity 100).
  const equal = computeLevel4({
    years: [year('2023-03-31', 5, 100), year('2024-03-31', 5, 100), year('2025-03-31', 5, 100)],
    bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13,
  });
  assert.equal(equal.status, 'not_available');
  assert.ok(equal.reasons.some((reason) => reason.includes('not above growth')));

  const below = computeLevel4({
    years: [year('2023-03-31', 4, 100), year('2024-03-31', 4, 100), year('2025-03-31', 4, 100)],
    bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13,
  });
  assert.equal(below.status, 'not_available');

  const negative = computeLevel4({
    years: [year('2023-03-31', -10, 100), year('2024-03-31', -10, 100), year('2025-03-31', -10, 100)],
    bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13,
  });
  assert.equal(negative.status, 'not_available');
});

test('Level 4 is shown only under Other checks and is never the main value', () => {
  assert.equal(LEVEL4_DISPLAY_SECTION, 'other_checks');
  assert.equal(LEVEL4_IS_MAIN_VALUE, false);
  const result = computeLevel4({ years: years17, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13 });
  assert.equal(result.level, 'LEVEL_4');
  assert.equal(result.confidence, 'low');
});

test('not_available when r - g is under 0.02', () => {
  const under = computeLevel4({ years: years17, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.0699 });
  assert.equal(under.status, 'not_available');
  assert.ok(under.reasons.some((reason) => reason.includes('under 0.02')));

  // Exactly 0.02 is allowed.
  const equal = computeLevel4({ years: years17, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.07 });
  assert.equal(equal.status, 'ok');
  // Fair: 100 x 0.12 / 0.02 = 600.
  assert.equal(equal.fair, 600);
});

test('unverified NSE/BSE stock in INR works for Level 4 with label; US-listed or non-INR is rejected', () => {
  const unknownYears = years17.map((item) => ({ ...item, accountingStandard: 'unknown' as StatementAccountingStandard }));
  const allowed = computeLevel4({ years: unknownYears, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13, symbol: 'ITC', statementCurrency: 'INR' });
  assert.equal(allowed.status, 'ok');
  assert.equal(allowed.confidence, 'low');
  assert.equal(allowed.confidenceLabel, 'Accounting standard not verified');
  assert.ok(allowed.reasons.some((reason) => reason.includes('Accounting standard not verified')));

  const usListed = computeLevel4({ years: unknownYears, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13, symbol: 'DRREDDY', statementCurrency: 'INR' });
  assert.equal(usListed.status, 'not_available');
  assert.ok(usListed.reasons.some((reason) => reason.includes('US listing')));

  const usd = computeLevel4({ years: unknownYears, bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13, symbol: 'ITC', statementCurrency: 'USD' });
  assert.equal(usd.status, 'not_available');
  assert.ok(usd.reasons.some((reason) => reason.includes('USD')));

  // Mixed standard is still rejected even for an NSE stock in INR.
  const mixedYears = computeLevel4({ years: years17.map((item) => ({ ...item, accountingStandard: 'mixed' as StatementAccountingStandard })), bookValuePerShare: 100, growth: 0.05, costOfEquity: 0.13, symbol: 'ITC', statementCurrency: 'INR' });
  assert.equal(mixedYears.status, 'not_available');
});

test('unknown, mixed or non-Indian accounting standards return not_available for Level 4', () => {
  for (const standard of ['unknown', 'mixed', 'us_gaap', 'ifrs'] as StatementAccountingStandard[]) {
    const result = computeLevel4({
      years: years17.map((item) => ({ ...item, accountingStandard: standard })),
      bookValuePerShare: 100,
      growth: 0.05,
      costOfEquity: 0.13,
    });
    assert.equal(result.level, 'LEVEL_4');
    assert.equal(result.status, 'not_available');
    assert.equal(result.fair, null);
    assert.equal(result.low, null);
    assert.equal(result.high, null);
    assert.equal(result.confidence, null);
    assert.ok(result.reasons.some((reason) => reason.includes('Level 4 returns not_available')));
    if (standard === 'us_gaap') assert.ok(result.reasons.some((reason) => reason.includes('U.S. GAAP')));
    if (standard === 'ifrs') assert.ok(result.reasons.some((reason) => reason.includes('IFRS')));
    if (standard === 'mixed') assert.ok(result.reasons.some((reason) => reason.includes('mix accounting standards')));
    if (standard === 'unknown') assert.ok(result.reasons.some((reason) => reason.includes('unknown accounting standard')));
  }

  // One Indian standard across all annual statements is required.
  const mixedYears = computeLevel4({
    years: [
      { ...years17[0]!, accountingStandard: 'ind_as' },
      { ...years17[1]!, accountingStandard: 'indian_gaap' },
      { ...years17[2]!, accountingStandard: 'ind_as' },
    ],
    bookValuePerShare: 100,
    growth: 0.05,
    costOfEquity: 0.13,
  });
  assert.equal(mixedYears.status, 'not_available');
  assert.ok(mixedYears.reasons.some((reason) => reason.includes('mix accounting standards')));
});
