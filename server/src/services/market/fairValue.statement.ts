// Extracts owners' amounts from one annual statement row.
//
// Owners' equity and profit attributable to owners of the parent come first.
// Minority (non-controlling) interest is kept separately and is never added to
// owners' amounts. A missing owners' value stays null, never 0.
// The accounting standard is stored with each statement row.

import type { StatementAccountingStandard } from './accountingStandard.js';

export interface OwnersStatementAmounts {
  // Accounting standard of this statement row.
  accountingStandard: StatementAccountingStandard;
  // Equity attributable to owners of the parent.
  ownersEquity: number | null;
  // Non-controlling (minority) interest.
  minorityInterest: number | null;
  // Total equity including minority interest.
  equityIncludingMinority: number | null;
  // Profit attributable to owners of the parent.
  profitToOwners: number | null;
  // Profit before minority interest.
  profitIncludingMinority: number | null;
  // Profit attributable to non-controlling (minority) interest.
  minorityProfit: number | null;
  // Reported share count for the fiscal year.
  shares: number | null;
}

type StatementRow = Record<string, unknown>;

const numberValue = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

export function extractOwnersStatementAmounts(
  row: StatementRow,
  money: (value: unknown) => number | null,
  accountingStandard: StatementAccountingStandard = 'unknown',
): OwnersStatementAmounts {
  const first = (...keys: string[]): number | null => {
    for (const key of keys) {
      const value = money(row[key]);
      if (value != null) return value;
    }
    return null;
  };

  const equityIncludingMinority = first('totalEquityGrossMinorityInterest');
  const minorityInterest = first('minorityInterest');
  // Stockholders' equity in Yahoo statements is the owners' share. If it is
  // missing, subtract minority interest from total equity instead.
  let ownersEquity = first('stockholdersEquity', 'commonStockEquity');
  if (ownersEquity == null && equityIncludingMinority != null && minorityInterest != null) {
    ownersEquity = equityIncludingMinority - minorityInterest;
  }

  const profitIncludingMinority = first('netIncomeIncludingNoncontrollingInterests');
  // Net income common stockholders and net income are the owners' share.
  const profitToOwners = first('netIncomeCommonStockholders', 'netIncome');
  const minorityProfit = profitIncludingMinority != null && profitToOwners != null
    ? profitIncludingMinority - profitToOwners
    : null;

  const rawShares = numberValue(row.ordinarySharesNumber) ?? numberValue(row.shareIssued);
  const shares = rawShares != null && rawShares > 0 ? rawShares : null;

  return {
    accountingStandard,
    ownersEquity,
    minorityInterest,
    equityIncludingMinority,
    profitToOwners,
    profitIncludingMinority,
    minorityProfit,
    shares,
  };
}
