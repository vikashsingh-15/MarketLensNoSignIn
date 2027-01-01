// Accounting standard labels for the statement data used by fair value.
//
// No new data source is added. Each symbol is verified against its annual
// report or 20-F filing, and the result is stored with every annual statement
// row. Levels 2, 3 and 4 use only Indian reporting (Indian GAAP or Ind AS),
// with the same standard for past and current values. Unknown or mixed
// standards return not_available.

export type StatementAccountingStandard =
  | 'ind_as'
  | 'indian_gaap'
  | 'us_gaap'
  | 'ifrs'
  | 'unknown'
  | 'mixed';

export type IndianAccountingStandard = 'ind_as' | 'indian_gaap';

export const ACCOUNTING_STANDARD_LABELS: Record<StatementAccountingStandard, string> = {
  ind_as: 'Indian Accounting Standards (Ind AS)',
  indian_gaap: 'Indian GAAP',
  us_gaap: 'U.S. GAAP',
  ifrs: 'IFRS',
  unknown: 'unknown',
  mixed: 'mixed',
};

// Label shown when an NSE/BSE stock has no verified standard but is still
// allowed to calculate with Low confidence.
export const ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL = 'Accounting standard not verified';

// Companies with a US listing. An unverified accounting standard is never
// allowed for these, even when the stock also trades on NSE or BSE.
export const US_LISTED_SYMBOLS: ReadonlySet<string> = new Set([
  'HDFCBANK',
  'ICICIBANK',
  'INFY',
  'WIPRO',
  'DRREDDY',
  'VEDL',
  'TATAMOTORS',
  'TMPV',
  'TMCV',
]);

export interface VerifiedAccountingStandard {
  annualStatements: StatementAccountingStandard;
  // Standard of the current trailing EPS and book value per share.
  currentMetrics: StatementAccountingStandard;
  basis: string;
}

// Verified from annual reports and 20-F filings for the stocks in the fair
// value table and the Level 3 peers used by those stocks.
export const VERIFIED_ACCOUNTING_STANDARDS: Record<string, VerifiedAccountingStandard> = {
  HDFCBANK: {
    annualStatements: 'us_gaap',
    currentMetrics: 'mixed',
    basis: 'Yahoo annual rows match the U.S. GAAP 20-F for FY2026 (owners equity INR 8,16,739.56 cr, profit INR 70,479.34 cr, basic EPS 45.89). Indian GAAP consolidated results are different (owners equity INR 5,86,059.47 cr, profit INR 76,025.97 cr, basic EPS 49.50). Yahoo trailing EPS 45.75 is U.S. GAAP, while book value 394.84 uses the latest-quarter Indian GAAP equity, so current metrics are mixed.',
  },
  ICICIBANK: {
    annualStatements: 'indian_gaap',
    currentMetrics: 'indian_gaap',
    basis: 'ICICI Bank 20-F includes consolidated financial statements under Indian GAAP. Yahoo FY2026 owners equity INR 3,63,060.42 cr and profit INR 54,207.70 cr match Indian GAAP (U.S. GAAP: INR 4,09,093 cr and INR 56,037 cr).',
  },
  TCS: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'Yahoo FY2026 owners equity INR 1,07,240 cr, profit INR 49,210 cr and NCI INR 1,238 cr match the TCS Ind AS consolidated statements.',
  },
  TATASTEEL: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'Yahoo FY2026 owners equity INR 1,02,167.65 cr, profit INR 10,793.87 cr and NCI INR 1,612.80 cr match the Tata Steel Ind AS consolidated statements.',
  },
  NTPC: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'Yahoo FY2026 owners equity INR 2,03,175.67 cr, profit INR 27,052.52 cr and NCI INR 7,977.39 cr match the NTPC Ind AS consolidated statements.',
  },
  RELIANCE: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'Yahoo FY2026 owners equity INR 9,04,030 cr, profit INR 80,775 cr and NCI INR 1,81,836 cr match the Reliance Ind AS consolidated statements.',
  },
  INFY: {
    annualStatements: 'ifrs',
    currentMetrics: 'ifrs',
    basis: 'Yahoo FY2026 rows are in USD and match the IFRS 20-F (equity USD 9,786 m, net income USD 3,313 m).',
  },
  WIPRO: {
    annualStatements: 'unknown',
    currentMetrics: 'unknown',
    basis: 'Wipro files a 20-F under IFRS, but the Yahoo annual rows were not verified against one standard. Not used.',
  },
  HCLTECH: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  SBIN: {
    annualStatements: 'indian_gaap',
    currentMetrics: 'indian_gaap',
    basis: 'Indian bank; statutory consolidated statements use Indian GAAP.',
  },
  KOTAKBANK: {
    annualStatements: 'indian_gaap',
    currentMetrics: 'indian_gaap',
    basis: 'Indian bank; statutory consolidated statements use Indian GAAP.',
  },
  AXISBANK: {
    annualStatements: 'indian_gaap',
    currentMetrics: 'indian_gaap',
    basis: 'Indian bank; statutory consolidated statements use Indian GAAP.',
  },
  JSWSTEEL: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  JINDALSTEL: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  LLOYDSME: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  WELCORP: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  SAIL: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  JSL: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  NMDC: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
  POWERGRID: {
    annualStatements: 'ind_as',
    currentMetrics: 'ind_as',
    basis: 'NSE-listed Indian company; statutory consolidated statements use Ind AS.',
  },
};

export function accountingStandardSymbolBase(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/\.(NS|BO)$/, '');
}

export function resolveAnnualStatementStandard(symbol: string): StatementAccountingStandard {
  return VERIFIED_ACCOUNTING_STANDARDS[accountingStandardSymbolBase(symbol)]?.annualStatements ?? 'unknown';
}

export function resolveCurrentMetricsStandard(symbol: string): StatementAccountingStandard {
  return VERIFIED_ACCOUNTING_STANDARDS[accountingStandardSymbolBase(symbol)]?.currentMetrics ?? 'unknown';
}

export function isIndianAccountingStandard(
  standard: StatementAccountingStandard,
): standard is IndianAccountingStandard {
  return standard === 'ind_as' || standard === 'indian_gaap';
}

// One standard for every statement in a set. Different standards or any
// unknown statement give mixed or unknown.
export function combineAccountingStandards(
  standards: Array<StatementAccountingStandard | null | undefined>,
): StatementAccountingStandard {
  const values = standards.map((value) => value ?? 'unknown');
  if (values.length === 0) return 'unknown';
  if (values.includes('mixed')) return 'mixed';
  const known = new Set(values.filter((value) => value !== 'unknown'));
  if (known.size > 1) return 'mixed';
  if (known.size === 0 || values.includes('unknown')) return 'unknown';
  return values[0]!;
}

export function isUsListedSymbol(symbol: string): boolean {
  return US_LISTED_SYMBOLS.has(accountingStandardSymbolBase(symbol));
}

// True when an unverified standard is allowed for this stock: an NSE/BSE stock
// with no US listing and statements in INR. It still needs Low confidence and
// the "Accounting standard not verified" label.
export function isUnverifiedStandardAllowed(symbol: string, currency?: string | null): boolean {
  const base = accountingStandardSymbolBase(symbol);
  if (!base) return false;
  if (US_LISTED_SYMBOLS.has(base)) return false;
  if (currency != null && currency.trim() !== '' && currency.trim().toUpperCase() !== 'INR') return false;
  return true;
}

export interface AccountingStandardAssessment {
  standard: StatementAccountingStandard;
  allowed: boolean;
  // Allowed but no verified standard: force Low confidence and add the label.
  unverified: boolean;
  reason: string | null;
}

// Decide whether a level may calculate with this accounting standard.
export function assessAccountingStandard(params: {
  symbol: string;
  standard: StatementAccountingStandard;
  currency?: string | null;
  levelName: string;
  subject?: string;
}): AccountingStandardAssessment {
  const { symbol, standard, currency, levelName } = params;
  const subject = params.subject ?? 'The annual statements';
  if (isIndianAccountingStandard(standard)) {
    return { standard, allowed: true, unverified: false, reason: null };
  }
  if (standard !== 'unknown') {
    return {
      standard,
      allowed: false,
      unverified: false,
      reason: accountingStandardRejection(standard, levelName, subject),
    };
  }

  const base = accountingStandardSymbolBase(symbol);
  if (base && isUsListedSymbol(base)) {
    return {
      standard,
      allowed: false,
      unverified: false,
      reason: `${subject} have an accounting standard that is not verified, and ${base} has a US listing. Unverified standards are not allowed for companies with US listings. ${levelName} returns not_available.`,
    };
  }
  if (currency != null && currency.trim() !== '' && currency.trim().toUpperCase() !== 'INR') {
    return {
      standard,
      allowed: false,
      unverified: false,
      reason: `${subject} have an accounting standard that is not verified, and the amounts are in ${currency.trim().toUpperCase()}, not INR. The currency or standard looks mixed, so ${levelName} returns not_available.`,
    };
  }
  if (!base) {
    return {
      standard,
      allowed: false,
      unverified: false,
      reason: accountingStandardRejection('unknown', levelName, subject),
    };
  }
  return {
    standard,
    allowed: true,
    unverified: true,
    reason: `${subject} have an unverified accounting standard. The stock trades on NSE/BSE, is not on the US-listed list, and the amounts are in INR, so the calculation is allowed with Low confidence and the label "${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL}".`,
  };
}

// Returns null when the standard is Indian, else the reason the level must
// return not_available.
export function accountingStandardRejection(
  standard: StatementAccountingStandard,
  levelName: string,
  subject = 'The annual statements',
): string | null {
  if (isIndianAccountingStandard(standard)) return null;
  let detail: string;
  if (standard === 'us_gaap' || standard === 'ifrs') {
    detail = `${subject} use ${ACCOUNTING_STANDARD_LABELS[standard]}, not Indian reporting (Indian GAAP or Ind AS).`;
  } else if (standard === 'mixed') {
    detail = `${subject} mix accounting standards, so past and current values are not on one Indian standard.`;
  } else {
    detail = `${subject} have an unknown accounting standard.`;
  }
  return `${detail} ${levelName} returns not_available. Only Indian reporting (Indian GAAP or Ind AS) is used, with the same standard for past and current values.`;
}
