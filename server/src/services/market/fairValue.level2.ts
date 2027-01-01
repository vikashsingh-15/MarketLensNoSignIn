import { computeLevel1, type Level1FundamentalPoint, type Level1MonthlyPrice } from './fairValue.level1.js';
import {
  ACCOUNTING_STANDARD_LABELS,
  ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL,
  assessAccountingStandard,
  combineAccountingStandards,
  type StatementAccountingStandard,
} from './accountingStandard.js';
import type { FairValueLevelResult, FairValueStatus } from './fairValue.types.js';

// Level 2: Level 1 rules with a 36-month minimum history and a Medium
// confidence cap. Before the calculation, check that price, EPS and book value
// per share share the same split/bonus basis. If that cannot be verified, the
// result is not_available.

export const LEVEL2_MIN_VALID_MONTHS = 36;
export const LEVEL2_LEVEL = 'LEVEL_2';

// A split or bonus event from Yahoo Finance. Numerator / denominator is the
// share multiplier (for example 2:1 doubles the share count).
export interface Level2Split {
  date: string;
  numerator: number;
  denominator: number;
}

export interface Level2DailyPrice {
  date: string;
  close: number;
}

export interface Level2RawFundamental {
  periodEnd: string;
  publishedAt?: string | null;
  eps: number | null;
  bookValuePerShare: number | null;
  // Reported share count for this fiscal year, used only for the split check.
  shares: number | null;
  // Accounting standard of this annual statement.
  accountingStandard: StatementAccountingStandard;
}

export interface Level2Input {
  dailyPrices: Level2DailyPrice[];
  fundamentals: Level2RawFundamental[];
  splits: Level2Split[];
  // Symbol and statement currency are used to allow an unverified standard
  // only for NSE/BSE stocks without a US listing and with INR statements.
  symbol?: string;
  statementCurrency?: string | null;
  now?: string | Date;
}

// A usable Level 3 result for the same stock. Level 2 confidence is set to Low
// when its fair value differs from this result by more than 50%. For a Level 3
// range, the comparison uses the nearest end of the range.
export interface Level2Level3Reference {
  status: FairValueStatus;
  fair: number | null;
  low: number | null;
  high: number | null;
}

export type PreparedLevel2Data =
  | { ok: true; monthlyPrices: Level1MonthlyPrice[]; fundamentals: Level1FundamentalPoint[]; notes: string[]; unverifiedStandard: boolean }
  | { ok: false; reason: string };

// Log-distance limit for "this looks like the split factor" versus "this looks
// like a normal change". About 16%.
const LOG_TOLERANCE = 0.15;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPositive = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0;
const toTime = (value: string | null | undefined): number | null => {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const round2 = (value: number) => Math.round(value * 100) / 100;

interface NormalisedSplit {
  time: number;
  date: string;
  ratio: number;
  numerator: number;
  denominator: number;
}

export function prepareLevel2Inputs(input: Level2Input): PreparedLevel2Data {
  const prices = input.dailyPrices
    .map((item) => ({ time: toTime(item.date), close: item.close }))
    .filter((item): item is { time: number; close: number } => item.time != null && isPositive(item.close))
    .sort((a, b) => a.time - b.time);
  if (prices.length === 0) {
    return { ok: false, reason: 'No daily prices were found, so the split/bonus basis cannot be verified.' };
  }

  const splits: NormalisedSplit[] = input.splits
    .map((item): NormalisedSplit | null => {
      const time = toTime(item.date);
      if (time == null || !isPositive(item.numerator) || !isPositive(item.denominator)) return null;
      return { time, date: isoDay(time), ratio: item.numerator / item.denominator, numerator: item.numerator, denominator: item.denominator };
    })
    .filter((item): item is NormalisedSplit => item != null)
    .sort((a, b) => a.time - b.time);

  const fundamentals = input.fundamentals
    .map((item) => ({ ...item, time: toTime(item.periodEnd) }))
    .filter((item): item is Level2RawFundamental & { time: number } => item.time != null)
    .sort((a, b) => a.time - b.time);
  if (fundamentals.length === 0) {
    return { ok: false, reason: 'No annual results were found, so the split/bonus basis cannot be verified.' };
  }

  // Only one Indian standard may be used across all annual statements. The
  // current EPS and book value come from the latest annual statement, so they
  // stay on the same standard. An unverified standard is allowed only for
  // NSE/BSE stocks without a US listing and with INR statements.
  const accountingStandard = combineAccountingStandards(fundamentals.map((item) => item.accountingStandard));
  const assessment = assessAccountingStandard({
    symbol: input.symbol ?? '',
    standard: accountingStandard,
    currency: input.statementCurrency,
    levelName: 'Level 2',
  });
  if (!assessment.allowed) return { ok: false, reason: assessment.reason! };
  const notes: string[] = assessment.unverified
    ? [
      `${assessment.reason}`,
      `Accounting standard: ${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL}. All ${fundamentals.length} annual statements are treated as one unverified standard. Current EPS and book value per share use the latest annual statement, so they use the same standard.`,
    ]
    : [
      `Accounting standard: ${ACCOUNTING_STANDARD_LABELS[accountingStandard]} for all ${fundamentals.length} annual statements. Current EPS and book value per share use the latest annual statement, so they use the same standard.`,
    ];

  const earliestPeriodEnd = fundamentals[0]!.time;
  const latestPeriodEnd = fundamentals[fundamentals.length - 1]!.time;
  // Splits at or before the first fiscal year end apply to every result and
  // every price we use, so they need no adjustment. Check every later split.
  // A 1:1 event does not change the share basis.
  const relevantSplits = splits.filter((split) => split.time > earliestPeriodEnd && split.ratio !== 1);
  if (relevantSplits.length === 0) {
    notes.push(`No split or bonus events after ${isoDay(earliestPeriodEnd)}. EPS, book value and price need no split adjustment.`);
  }

  const shareUnadjustedSplits: NormalisedSplit[] = [];
  const priceUnadjustedSplits: NormalisedSplit[] = [];

  for (const split of relevantSplits) {
    // Share-count check: the split must sit between two annual period ends.
    let shareChecked = false;
    for (let index = 0; index < fundamentals.length - 1; index += 1) {
      const before = fundamentals[index]!;
      const after = fundamentals[index + 1]!;
      if (!(before.time < split.time && split.time <= after.time)) continue;
      if (!isPositive(before.shares) || !isPositive(after.shares)) {
        return { ok: false, reason: `Share counts around the ${split.date} split/bonus (${split.numerator}:${split.denominator}) are missing, so the EPS and book value basis cannot be verified.` };
      }
      const shareRatio = after.shares / before.shares;
      const dOne = Math.abs(Math.log(shareRatio));
      const dSplit = Math.abs(Math.log(shareRatio / split.ratio));
      if (dOne <= LOG_TOLERANCE && dOne <= dSplit) {
        notes.push(`Split/bonus ${split.date} (${split.numerator}:${split.denominator}): reported share counts are already adjusted (share ratio ${shareRatio.toFixed(3)}).`);
      } else if (dSplit <= LOG_TOLERANCE && dSplit < dOne) {
        shareUnadjustedSplits.push(split);
        notes.push(`Split/bonus ${split.date} (${split.numerator}:${split.denominator}): reported share counts are not adjusted (share ratio ${shareRatio.toFixed(3)}). Earlier EPS and book value are divided by ${split.ratio}.`);
      } else {
        return { ok: false, reason: `Share counts around the ${split.date} split/bonus (${split.numerator}:${split.denominator}) do not clearly show whether they are adjusted (share ratio ${shareRatio.toFixed(3)}), so the EPS and book value basis cannot be verified.` };
      }
      shareChecked = true;
      break;
    }
    if (!shareChecked) {
      const label = `${split.date} split/bonus (${split.numerator}:${split.denominator})`;
      return {
        ok: false,
        reason: split.time > latestPeriodEnd
          ? `${label} is after the latest annual results, so the EPS, book value and price basis cannot be verified.`
          : `No annual results bracket the ${label}, so the EPS and book value basis cannot be verified.`,
      };
    }

    // Price check: compare the last close before the ex-date with the first
    // close on or after it. An adjusted series moves like a normal trading day.
    const beforePrice = [...prices].reverse().find((price) => price.time < split.time);
    const afterPrice = prices.find((price) => price.time >= split.time);
    if (!beforePrice || !afterPrice) {
      return { ok: false, reason: `Prices around the ${split.date} split/bonus (${split.numerator}:${split.denominator}) are missing, so the price basis cannot be verified.` };
    }
    const priceRatio = afterPrice.close / beforePrice.close;
    const pOne = Math.abs(Math.log(priceRatio));
    const pUnadjusted = Math.abs(Math.log(priceRatio * split.ratio));
    if (pOne <= LOG_TOLERANCE && pOne <= pUnadjusted) {
      notes.push(`Split/bonus ${split.date}: prices are already adjusted (close ratio ${priceRatio.toFixed(3)} across the ex-date).`);
    } else if (pUnadjusted <= LOG_TOLERANCE && pUnadjusted < pOne) {
      priceUnadjustedSplits.push(split);
      notes.push(`Split/bonus ${split.date}: prices are not adjusted (close ratio ${priceRatio.toFixed(3)} across the ex-date). Earlier prices are divided by ${split.ratio}.`);
    } else {
      return { ok: false, reason: `Prices around the ${split.date} split/bonus moved too much to verify the basis (close ratio ${priceRatio.toFixed(3)}), so the price basis cannot be verified.` };
    }
  }

  // Put per-share values on the current basis once. Totals do not change in a split.
  const adjustedFundamentals: Level1FundamentalPoint[] = fundamentals.map((item) => {
    const factor = shareUnadjustedSplits
      .filter((split) => split.time > item.time)
      .reduce((product, split) => product * split.ratio, 1);
    return {
      periodEnd: isoDay(item.time),
      publishedAt: item.publishedAt ?? null,
      eps: isFiniteNumber(item.eps) ? item.eps / factor : null,
      bookValuePerShare: isFiniteNumber(item.bookValuePerShare) ? item.bookValuePerShare / factor : null,
    };
  });

  // Put prices on the current basis once, then take the last close of each month.
  const adjustedPrices = prices.map((price) => {
    const factor = priceUnadjustedSplits
      .filter((split) => split.time > price.time)
      .reduce((product, split) => product * split.ratio, 1);
    return { time: price.time, date: isoDay(price.time), close: price.close / factor };
  });
  const byMonth = new Map<string, { time: number; date: string; close: number }>();
  for (const price of adjustedPrices) {
    const monthKey = price.date.slice(0, 7);
    const existing = byMonth.get(monthKey);
    if (!existing || existing.time < price.time) byMonth.set(monthKey, price);
  }
  const monthlyPrices = [...byMonth.values()]
    .sort((a, b) => a.time - b.time)
    .map((price) => ({ monthEnd: price.date, close: price.close }));

  return { ok: true, monthlyPrices, fundamentals: adjustedFundamentals, notes, unverifiedStandard: assessment.unverified };
}

// Lower confidence to Low when the Level 2 fair value is more than 50% away
// from a usable Level 3 result. A range_only result uses the nearest end.
function applyLevel3Comparison(
  result: FairValueLevelResult,
  level3?: Level2Level3Reference,
): FairValueLevelResult {
  if (!level3 || result.status !== 'ok' || !isPositive(result.fair)) return result;

  let reference: number | null = null;
  let referenceLabel = '';
  if (level3.status === 'ok' && isPositive(level3.fair)) {
    reference = level3.fair;
    referenceLabel = `the Level 3 fair value ${round2(level3.fair).toFixed(2)}`;
  } else if (level3.status === 'range_only' && isPositive(level3.low) && isPositive(level3.high)) {
    const low = level3.low;
    const high = level3.high;
    if (result.fair < low) reference = low;
    else if (result.fair > high) reference = high;
    else reference = Math.abs(result.fair - low) <= Math.abs(high - result.fair) ? low : high;
    referenceLabel = `the nearest end of the Level 3 range ${round2(low).toFixed(2)}-${round2(high).toFixed(2)} (${round2(reference).toFixed(2)})`;
  }
  if (reference == null || !isPositive(reference)) return result;

  const difference = Math.abs(result.fair - reference) / reference;
  if (difference <= 0.5) return result;
  return {
    ...result,
    confidence: 'low',
    reasons: [
      ...result.reasons,
      `Level 2 fair value ${round2(result.fair).toFixed(2)} differs from ${referenceLabel} by ${(difference * 100).toFixed(1)}%, over 50%, so confidence is low.`,
    ],
  };
}

export function computeLevel2(input: Level2Input, level3?: Level2Level3Reference): FairValueLevelResult {
  const prepared = prepareLevel2Inputs(input);
  if (!prepared.ok) {
    return {
      status: 'not_available',
      fair: null,
      low: null,
      high: null,
      level: LEVEL2_LEVEL,
      confidence: null,
      reasons: [prepared.reason],
    };
  }
  const result = computeLevel1(
    { monthlyPrices: prepared.monthlyPrices, fundamentals: prepared.fundamentals, now: input.now },
    { minValidMonths: LEVEL2_MIN_VALID_MONTHS, level: LEVEL2_LEVEL, maxConfidence: 'medium' },
  );
  let withNotes: FairValueLevelResult = { ...result, reasons: [...prepared.notes, ...result.reasons] };
  if (prepared.unverifiedStandard && result.status !== 'not_available') {
    withNotes = {
      ...withNotes,
      confidence: 'low',
      confidenceLabel: ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL,
      reasons: [
        ...withNotes.reasons,
        `Confidence is low and the result is labelled "${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL}" because the accounting standard is not verified.`,
      ],
    };
  }
  return applyLevel3Comparison(withNotes, level3);
}
