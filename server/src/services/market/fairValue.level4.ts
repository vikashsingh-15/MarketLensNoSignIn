import { VALUATION_CONFIG } from '../../config/valuation.js';
import {
  ACCOUNTING_STANDARD_LABELS,
  ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL,
  assessAccountingStandard,
  combineAccountingStandards,
  type StatementAccountingStandard,
} from './accountingStandard.js';
import type { FairValueLevelResult } from './fairValue.types.js';

// Level 4: profit on owners' money (return on equity).
//
// ROE for each year = profit attributable to owners / owners' equity.
// Average ROE = mean of the latest 3 years (each year needs profit data and
// positive owners' equity). g = growth from config. r = cost of equity from
// config (risk-free rate + 1.00 beta x equity risk premium).
//
// Fair = latest book value per share x (average ROE - g) / (r - g).
// Low   = same formula with r + 0.01.
// High  = same formula with r - 0.01.
//
// not_available when:
//   - 3 years of data are missing (fewer than 3 usable latest years),
//   - book value per share is 0 or less (or missing),
//   - average ROE <= g,
//   - r - g is under 0.02.
// Level is 4. Confidence is always Low. Missing data is null, never 0.

export const LEVEL4_LEVEL = 'LEVEL_4';
// Level 4 is shown only under "Other checks". It is never the main value.
export const LEVEL4_DISPLAY_SECTION = 'other_checks' as const;
export const LEVEL4_IS_MAIN_VALUE = false;
export const LEVEL4_YEARS = 3;
export const LEVEL4_RATE_STEP = 0.01;
export const LEVEL4_MIN_RATE_GAP = 0.02;
export const LEVEL4_GROWTH = VALUATION_CONFIG.rates.terminalGrowth;
export const LEVEL4_COST_OF_EQUITY = VALUATION_CONFIG.rates.riskFreeRate + VALUATION_CONFIG.rates.equityRiskPremium;

export interface Level4Year {
  // Fiscal period end as YYYY-MM-DD.
  periodEnd: string;
  // Accounting standard of this annual statement.
  accountingStandard: StatementAccountingStandard;
  // Profit attributable to owners of the parent, in INR.
  profitToOwners: number | null;
  // Owners' equity (shareholders' equity), in INR.
  ownersEquity: number | null;
}

export interface Level4Input {
  years: Level4Year[];
  // Latest book value per share, in INR.
  bookValuePerShare: number | null;
  // Symbol and statement currency are used to allow an unverified standard
  // only for NSE/BSE stocks without a US listing and with INR statements.
  symbol?: string;
  statementCurrency?: string | null;
  // Optional rate overrides for tests. Defaults come from config.
  growth?: number;
  costOfEquity?: number;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPositive = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0;
const round2 = (value: number) => Math.round(value * 100) / 100;
const pct = (value: number) => `${(value * 100).toFixed(2)}%`;

const toTime = (value: string | null | undefined): number | null => {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

function notAvailable(level: string, reasons: string[]): FairValueLevelResult {
  return { status: 'not_available', fair: null, low: null, high: null, level, confidence: null, reasons };
}

export function computeLevel4(input: Level4Input): FairValueLevelResult {
  const level = LEVEL4_LEVEL;
  const g = isFiniteNumber(input.growth) ? input.growth : LEVEL4_GROWTH;
  const r = isFiniteNumber(input.costOfEquity) ? input.costOfEquity : LEVEL4_COST_OF_EQUITY;
  const reasons: string[] = [];

  // All annual statements must use one Indian standard. Book value per share
  // comes from the latest annual statement, so it uses the same standard. An
  // unverified standard is allowed only for NSE/BSE stocks without a US listing
  // and with INR statements.
  const statementStandard = combineAccountingStandards(input.years.map((year) => year.accountingStandard));
  const assessment = assessAccountingStandard({
    symbol: input.symbol ?? '',
    standard: statementStandard,
    currency: input.statementCurrency,
    levelName: 'Level 4',
  });
  if (!assessment.allowed) return notAvailable(level, [assessment.reason!]);
  if (assessment.unverified) {
    reasons.push(assessment.reason!);
    reasons.push(`Accounting standard: ${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL} for all ${input.years.length} annual statements used.`);
  } else {
    reasons.push(`Accounting standard: ${ACCOUNTING_STANDARD_LABELS[statementStandard]} for all ${input.years.length} annual statements used.`);
  }
  const confidenceLabel = assessment.unverified ? ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL : null;

  const datedYears = input.years
    .map((year) => ({ year, time: toTime(year.periodEnd) }))
    .filter((item): item is { year: Level4Year; time: number } => item.time != null)
    .sort((a, b) => b.time - a.time);
  const latest3 = datedYears.slice(0, LEVEL4_YEARS);

  const usable = latest3.filter(({ year }) =>
    isFiniteNumber(year.profitToOwners) && isPositive(year.ownersEquity));
  if (latest3.length < LEVEL4_YEARS || usable.length < LEVEL4_YEARS) {
    if (datedYears.length < LEVEL4_YEARS) {
      reasons.push(`Only ${datedYears.length} year(s) of annual results were found; ${LEVEL4_YEARS} years are needed.`);
    } else {
      const issues = latest3
        .filter(({ year }) => !(isFiniteNumber(year.profitToOwners) && isPositive(year.ownersEquity)))
        .map(({ year }) => {
          const end = year.periodEnd.slice(0, 10);
          if (!isFiniteNumber(year.profitToOwners)) return `${end} (profit attributable to owners is missing)`;
          return `${end} (owners' equity is missing or not positive)`;
        });
      reasons.push(`The latest ${LEVEL4_YEARS} years need profit attributable to owners and positive owners' equity. Missing: ${issues.join('; ')}.`);
    }
    return notAvailable(level, reasons);
  }

  const roes = usable.map(({ year }) => year.profitToOwners! / year.ownersEquity!);
  const averageRoe = roes.reduce((sum, value) => sum + value, 0) / roes.length;
  const yearLabels = latest3.map(({ year }) => year.periodEnd.slice(0, 10));
  reasons.push(`ROE for ${yearLabels.join(', ')}: ${roes.map(pct).join(', ')}. Average ROE is ${pct(averageRoe)}.`);

  if (!isPositive(input.bookValuePerShare)) {
    reasons.push(`Book value per share is ${input.bookValuePerShare == null ? 'missing' : `${round2(input.bookValuePerShare).toFixed(2)}`}; it must be above zero.`);
    return notAvailable(level, reasons);
  }
  const bookValue = input.bookValuePerShare;
  reasons.push(`Latest book value per share: ${round2(bookValue).toFixed(2)}.`);

  if (r - g < LEVEL4_MIN_RATE_GAP) {
    reasons.push(`Cost of equity ${pct(r)} minus growth ${pct(g)} is ${(r - g).toFixed(4)}, under ${LEVEL4_MIN_RATE_GAP.toFixed(2)}.`);
    return notAvailable(level, reasons);
  }

  // Small tolerance so an average that equals g by arithmetic (for example
  // three years of 5%) counts as equal despite floating-point rounding.
  if (averageRoe <= g + 1e-12) {
    reasons.push(`Average ROE ${pct(averageRoe)} is not above growth ${pct(g)}.`);
    return notAvailable(level, reasons);
  }

  const value = (rate: number) => bookValue * (averageRoe - g) / (rate - g);
  const fair = value(r);
  const low = value(r + LEVEL4_RATE_STEP);
  const high = value(r - LEVEL4_RATE_STEP);

  reasons.push(`Growth g is ${pct(g)} and cost of equity r is ${pct(r)} (from config).`);
  reasons.push(`Fair value = ${round2(bookValue).toFixed(2)} x (${pct(averageRoe)} - ${pct(g)}) / (${pct(r)} - ${pct(g)}) = ${round2(fair).toFixed(2)}.`);
  reasons.push(`Low uses r + 0.01 (${pct(r + LEVEL4_RATE_STEP)}) = ${round2(low).toFixed(2)}; high uses r - 0.01 (${pct(r - LEVEL4_RATE_STEP)}) = ${round2(high).toFixed(2)}.`);
  reasons.push('Confidence is always low for Level 4.');

  return {
    status: 'ok',
    fair: round2(fair),
    low: round2(low),
    high: round2(high),
    level,
    confidence: 'low',
    confidenceLabel,
    reasons,
  };
}
