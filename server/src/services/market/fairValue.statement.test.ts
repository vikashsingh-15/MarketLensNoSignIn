import assert from 'node:assert/strict';
import test from 'node:test';
import { extractOwnersStatementAmounts } from './fairValue.statement.js';

const identity = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

test('owners amounts exclude minority interest; HDFC Bank FY2026 matches the annual report', () => {
  // HDFC Bank 20-F FY2026 (year ended 31 March 2026), values in INR.
  const row = {
    stockholdersEquity: 8167395600000,
    totalEquityGrossMinorityInterest: 9160694700000,
    minorityInterest: 993299100000,
    netIncomeCommonStockholders: 704793400000,
    netIncome: 704793400000,
    netIncomeIncludingNoncontrollingInterests: 727096400000,
    ordinarySharesNumber: 15393260762,
    shareIssued: 15393368328,
  };
  const result = extractOwnersStatementAmounts(row, identity, 'us_gaap');
  assert.equal(result.accountingStandard, 'us_gaap');
  assert.equal(result.ownersEquity, 8167395600000);
  assert.equal(result.minorityInterest, 993299100000);
  assert.equal(result.equityIncludingMinority, 9160694700000);
  assert.equal(result.profitToOwners, 704793400000);
  assert.equal(result.profitIncludingMinority, 727096400000);
  assert.equal(result.minorityProfit, 22303000000);
  assert.equal(result.shares, 15393260762);
  // Book value per share uses owners' equity only: 8167395600000 / 15393260762 = 530.58.
  assert.equal(Math.round(result.ownersEquity! / result.shares! * 100) / 100, 530.58);
  // ROE uses owners' profit and owners' equity only.
  const roe = result.profitToOwners! / result.ownersEquity!;
  assert.ok(roe > 0.086 && roe < 0.087);
});

test('owners equity falls back to total equity minus minority when stockholders equity is missing', () => {
  const result = extractOwnersStatementAmounts({
    totalEquityGrossMinorityInterest: 1000,
    minorityInterest: 250,
    netIncome: 80,
  }, identity);
  assert.equal(result.ownersEquity, 750);
  assert.equal(result.minorityInterest, 250);
  assert.equal(result.profitToOwners, 80);
  assert.equal(result.profitIncludingMinority, null);
  assert.equal(result.minorityProfit, null);
  assert.equal(result.shares, null);
});

test('missing data stays null and never becomes zero', () => {
  const result = extractOwnersStatementAmounts({}, identity);
  assert.equal(result.accountingStandard, 'unknown');
  assert.equal(result.ownersEquity, null);
  assert.equal(result.minorityInterest, null);
  assert.equal(result.equityIncludingMinority, null);
  assert.equal(result.profitToOwners, null);
  assert.equal(result.profitIncludingMinority, null);
  assert.equal(result.minorityProfit, null);
  assert.equal(result.shares, null);
});
