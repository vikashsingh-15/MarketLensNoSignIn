import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountingStandardRejection,
  assessAccountingStandard,
  combineAccountingStandards,
  isUnverifiedStandardAllowed,
  resolveAnnualStatementStandard,
  resolveCurrentMetricsStandard,
} from './accountingStandard.js';
import { extractOwnersStatementAmounts } from './fairValue.statement.js';

const identity = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const round2 = (value: number) => Math.round(value * 100) / 100;

test('HDFC Bank: Yahoo annual rows match U.S. GAAP 20-F, not Indian GAAP consolidated results', () => {
  // Yahoo Finance annual row for HDFCBANK, year ended 31 March 2026, in INR.
  const yahooRow = {
    stockholdersEquity: 8167395600000,
    totalEquityGrossMinorityInterest: 9160694700000,
    minorityInterest: 993299100000,
    netIncomeCommonStockholders: 704793400000,
    netIncome: 704793400000,
    netIncomeIncludingNoncontrollingInterests: 727096400000,
    ordinarySharesNumber: 15393260762,
  };
  const standard = resolveAnnualStatementStandard('HDFCBANK.NS');
  assert.equal(standard, 'us_gaap');
  const extracted = extractOwnersStatementAmounts(yahooRow, identity, standard);
  assert.equal(extracted.accountingStandard, 'us_gaap');
  // The same figures as the U.S. GAAP 20-F.
  assert.equal(round2(extracted.ownersEquity! / 1e7), 816739.56);
  assert.equal(round2(extracted.profitToOwners! / 1e7), 70479.34);
  assert.equal(round2(extracted.equityIncludingMinority! / 1e7), 916069.47);
  assert.equal(round2(extracted.minorityInterest! / 1e7), 99329.91);

  // Indian GAAP consolidated results from the FY2026 annual report and 6-K:
  // capital 1,539.34 + ESOP 4,545.11 + reserves 579,975.02 = 586,059.47 cr.
  // Profit attributable to owners 76,025.97 cr; basic EPS 49.50.
  const indianOwnersEquity = round2(1539.34 + 4545.11 + 579975.02);
  const indianProfit = 76025.97;
  const indianBasicEps = 49.50;
  const usGaapBasicEps = 45.89; // 20-F reported basic EPS, weighted shares 15,357.5 m.
  assert.equal(indianOwnersEquity, 586059.47);
  assert.notEqual(round2(extracted.ownersEquity! / 1e7), indianOwnersEquity);
  assert.notEqual(round2(extracted.profitToOwners! / 1e7), indianProfit);
  assert.notEqual(usGaapBasicEps, indianBasicEps);
  // Current trailing metrics mix the two standards: trailing EPS 45.75 is
  // U.S. GAAP diluted EPS, while book value 394.84 uses latest-quarter Indian GAAP equity.
  assert.equal(resolveCurrentMetricsStandard('HDFCBANK'), 'mixed');
});

test('ICICI Bank Yahoo annual rows match Indian GAAP; U.S. GAAP figures are different', () => {
  const yahooRow = {
    stockholdersEquity: 3630604157000,
    totalEquityGrossMinorityInterest: 3795713776000,
    minorityInterest: 165109619000,
    netIncomeCommonStockholders: 542077028000,
    netIncome: 542077028000,
    netIncomeIncludingNoncontrollingInterests: 579362474000,
    ordinarySharesNumber: 7160112569,
  };
  const standard = resolveAnnualStatementStandard('ICICIBANK.NS');
  assert.equal(standard, 'indian_gaap');
  assert.equal(resolveCurrentMetricsStandard('ICICIBANK.NS'), 'indian_gaap');
  const extracted = extractOwnersStatementAmounts(yahooRow, identity, standard);
  assert.equal(extracted.accountingStandard, 'indian_gaap');
  assert.equal(round2(extracted.ownersEquity! / 1e7), 363060.42);
  assert.equal(round2(extracted.profitToOwners! / 1e7), 54207.70);
  // U.S. GAAP reconciliation in the 20-F: net income 56,037 cr and equity 4,09,093 cr.
  assert.notEqual(round2(extracted.profitToOwners! / 1e7), 56037);
  assert.notEqual(round2(extracted.ownersEquity! / 1e7), 409093);
});

test('five-stock table and Level 3 peers have a verified accounting standard', () => {
  assert.equal(resolveAnnualStatementStandard('TCS.NS'), 'ind_as');
  assert.equal(resolveAnnualStatementStandard('TATASTEEL.NS'), 'ind_as');
  assert.equal(resolveAnnualStatementStandard('NTPC.NS'), 'ind_as');
  assert.equal(resolveAnnualStatementStandard('RELIANCE.NS'), 'ind_as');
  for (const symbol of ['TCS', 'TATASTEEL', 'NTPC', 'RELIANCE']) {
    assert.equal(resolveCurrentMetricsStandard(symbol), 'ind_as');
  }
  // Other U.S.-listed Indian stocks: Infosys 20-F uses IFRS and USD rows.
  assert.equal(resolveAnnualStatementStandard('INFY.NS'), 'ifrs');
  // Level 3 peers that stay in the Indian-stock peer sets.
  for (const symbol of ['JSWSTEEL', 'JINDALSTEL', 'LLOYDSME', 'WELCORP', 'SAIL', 'JSL', 'NMDC', 'HCLTECH', 'POWERGRID']) {
    assert.equal(resolveAnnualStatementStandard(symbol), 'ind_as');
    assert.equal(resolveCurrentMetricsStandard(symbol), 'ind_as');
  }
  for (const symbol of ['SBIN', 'KOTAKBANK', 'AXISBANK']) {
    assert.equal(resolveAnnualStatementStandard(symbol), 'indian_gaap');
    assert.equal(resolveCurrentMetricsStandard(symbol), 'indian_gaap');
  }
  assert.equal(resolveAnnualStatementStandard('UNKNOWNCO'), 'unknown');
  assert.equal(resolveCurrentMetricsStandard('UNKNOWNCO'), 'unknown');
});

test('standards are combined per statement set: one standard, mixed or unknown', () => {
  assert.equal(combineAccountingStandards(['ind_as', 'ind_as']), 'ind_as');
  assert.equal(combineAccountingStandards(['indian_gaap', 'indian_gaap']), 'indian_gaap');
  assert.equal(combineAccountingStandards(['ind_as', 'indian_gaap']), 'mixed');
  assert.equal(combineAccountingStandards(['us_gaap', 'ind_as']), 'mixed');
  assert.equal(combineAccountingStandards(['mixed', 'ind_as']), 'mixed');
  assert.equal(combineAccountingStandards(['ind_as', 'unknown']), 'unknown');
  assert.equal(combineAccountingStandards(['unknown']), 'unknown');
  assert.equal(combineAccountingStandards([]), 'unknown');
});

test('unverified standard is allowed only for NSE/BSE stocks without a US listing and with INR amounts', () => {
  assert.equal(isUnverifiedStandardAllowed('ITC', 'INR'), true);
  assert.equal(isUnverifiedStandardAllowed('LODHA.NS', 'INR'), true);
  assert.equal(isUnverifiedStandardAllowed('DRREDDY', 'INR'), false);
  assert.equal(isUnverifiedStandardAllowed('ITC', 'USD'), false);
  assert.equal(isUnverifiedStandardAllowed('', 'INR'), false);

  const indian = assessAccountingStandard({ symbol: 'TCS', standard: 'ind_as', currency: 'INR', levelName: 'Level 2' });
  assert.equal(indian.allowed, true);
  assert.equal(indian.unverified, false);

  const unverified = assessAccountingStandard({ symbol: 'ITC', standard: 'unknown', currency: 'INR', levelName: 'Level 2' });
  assert.equal(unverified.allowed, true);
  assert.equal(unverified.unverified, true);
  assert.ok(unverified.reason?.includes('Accounting standard not verified'));

  const usListed = assessAccountingStandard({ symbol: 'DRREDDY', standard: 'unknown', currency: 'INR', levelName: 'Level 2' });
  assert.equal(usListed.allowed, false);
  assert.ok(usListed.reason?.includes('US listing'));

  const usd = assessAccountingStandard({ symbol: 'ITC', standard: 'unknown', currency: 'USD', levelName: 'Level 2' });
  assert.equal(usd.allowed, false);
  assert.ok(usd.reason?.includes('currency or standard looks mixed'));

  const mixed = assessAccountingStandard({ symbol: 'ITC', standard: 'mixed', currency: 'INR', levelName: 'Level 2' });
  assert.equal(mixed.allowed, false);
  assert.equal(mixed.unverified, false);

  const usGaap = assessAccountingStandard({ symbol: 'HDFCBANK', standard: 'us_gaap', currency: 'INR', levelName: 'Level 2' });
  assert.equal(usGaap.allowed, false);
});

test('rejection reasons name the standard and the level; Indian standards pass', () => {
  assert.equal(accountingStandardRejection('ind_as', 'Level 2'), null);
  assert.equal(accountingStandardRejection('indian_gaap', 'Level 4'), null);

  const us = accountingStandardRejection('us_gaap', 'Level 2');
  assert.ok(us?.includes('U.S. GAAP'));
  assert.ok(us?.includes('not Indian reporting'));
  assert.ok(us?.includes('Level 2 returns not_available'));

  const ifrs = accountingStandardRejection('ifrs', 'Level 4');
  assert.ok(ifrs?.includes('IFRS'));
  assert.ok(ifrs?.includes('Level 4 returns not_available'));

  const mixed = accountingStandardRejection('mixed', 'Level 3', 'The current trailing EPS and book value per share');
  assert.ok(mixed?.includes('mix accounting standards'));
  assert.ok(mixed?.includes('Level 3 returns not_available'));

  const unknown = accountingStandardRejection('unknown', 'Level 2');
  assert.ok(unknown?.includes('unknown accounting standard'));
  assert.ok(unknown?.includes('Level 2 returns not_available'));
});
