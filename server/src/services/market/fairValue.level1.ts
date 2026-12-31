import type { FairValueConfidence, FairValueLevelResult } from './fairValue.types.js';

// Level 1: own-history valuation multiples.
//
// For each month end in the last 10 years, take the split/bonus adjusted
// closing price and the latest consolidated INR results already published by
// that date. When a result has no publish date, use period end + 90 days.
// P/E = price / last-12-month EPS. P/B = price / book value per share.
// Months with EPS or book value at or below zero are skipped for that ratio.
//
// A ratio is usable only with at least minValidMonths valid months (default 60).
// The median multiple times the current metric gives the ratio value. Low and
// high use the 25th and 75th percentile multiples. Fair value is the average
// of the usable ratio values. Missing data is always null, never zero.

export const LEVEL1_DEFAULT_MIN_VALID_MONTHS = 60;
export const LEVEL1_PUBLISH_LAG_DAYS = 90;
export const LEVEL1_HISTORY_YEARS = 10;

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_MS = 30.4375 * DAY_MS;

export interface Level1MonthlyPrice {
  // Month-end date as YYYY-MM-DD. One entry per month.
  monthEnd: string;
  // Closing price in INR, adjusted for splits and bonus issues.
  close: number;
}

export interface Level1FundamentalPoint {
  // Fiscal period end as YYYY-MM-DD.
  periodEnd: string;
  // Date the results became public as YYYY-MM-DD. Use null or omit when unknown.
  publishedAt?: string | null;
  // Consolidated INR last-12-month EPS on the same split/bonus basis as the price.
  eps: number | null;
  // Consolidated INR book value per share on the same split/bonus basis as the price.
  bookValuePerShare: number | null;
}

export interface Level1Input {
  monthlyPrices: Level1MonthlyPrice[];
  fundamentals: Level1FundamentalPoint[];
  // Evaluation date. Defaults to today.
  now?: string | Date;
}

export interface Level1Options {
  // Minimum valid months needed for one ratio. Defaults to 60.
  minValidMonths?: number;
  // Result level label. Defaults to 'LEVEL_1'.
  level?: string;
  // Highest confidence this level can report. Defaults to no cap.
  maxConfidence?: FairValueConfidence;
}

const CONFIDENCE_RANK: Record<FairValueConfidence, number> = { low: 0, medium: 1, high: 2 };

interface DatedFundamental {
  periodEnd: Date;
  publishedAt: Date;
  eps: number | null;
  bookValuePerShare: number | null;
}

interface DatedPrice {
  time: number;
  close: number;
}

interface RatioStats {
  values: number;
  p25: number;
  p50: number;
  p75: number;
  fair: number;
  low: number;
  high: number;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPositive = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0;
const round2 = (value: number) => Math.round(value * 100) / 100;

function toDate(value: string | Date | null | undefined): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function isoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

// The date a result became known. Unknown publish dates use period end + 90 days.
export function level1EffectivePublishedAt(point: Pick<Level1FundamentalPoint, 'periodEnd' | 'publishedAt'>): Date | null {
  const published = toDate(point.publishedAt);
  if (published) return published;
  const periodEnd = toDate(point.periodEnd);
  if (!periodEnd) return null;
  return new Date(periodEnd.getTime() + LEVEL1_PUBLISH_LAG_DAYS * DAY_MS);
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

function latestPublishedBefore(fundamentals: DatedFundamental[], time: number): DatedFundamental | null {
  for (let index = fundamentals.length - 1; index >= 0; index -= 1) {
    const point = fundamentals[index]!;
    if (point.publishedAt.getTime() <= time) return point;
  }
  return null;
}

function ratioStats(ratios: number[], currentMetric: number): RatioStats {
  const p25 = percentile(ratios, 0.25)!;
  const p50 = percentile(ratios, 0.5)!;
  const p75 = percentile(ratios, 0.75)!;
  return {
    values: ratios.length,
    p25,
    p50,
    p75,
    fair: p50 * currentMetric,
    low: p25 * currentMetric,
    high: p75 * currentMetric,
  };
}

function confidenceReason(confidence: FairValueConfidence, ageMonths: number, spread: number | null) {
  const age = `${ageMonths.toFixed(1)} months old`;
  if (confidence === 'high') {
    return `Confidence is high: both ratios agree within 25% (${(spread! * 100).toFixed(1)}% difference) and the latest results are under 6 months old (${age}).`;
  }
  if (confidence === 'low') {
    return `Confidence is low: the latest results are over 12 months old (${age}).`;
  }
  if (spread != null && spread > 0.25) {
    return `Confidence is medium: both ratios differ by ${(spread * 100).toFixed(1)}% of their average, above 25% (${age}).`;
  }
  return `Confidence is medium: the latest results are not under 6 months old (${age}).`;
}

export function computeLevel1(input: Level1Input, options: Level1Options = {}): FairValueLevelResult {
  const level = typeof options.level === 'string' && options.level.trim() ? options.level.trim() : 'LEVEL_1';
  const maxConfidence = options.maxConfidence;
  const minValidMonths = isFiniteNumber(options.minValidMonths)
    ? Math.max(1, Math.trunc(options.minValidMonths))
    : LEVEL1_DEFAULT_MIN_VALID_MONTHS;
  const now = toDate(input.now) ?? new Date();
  const nowTime = now.getTime();
  const cutoff = new Date(Date.UTC(
    now.getUTCFullYear() - LEVEL1_HISTORY_YEARS,
    now.getUTCMonth(),
    now.getUTCDate(),
  )).getTime();

  // Normalise monthly prices: one point per month, newest value in that month.
  const byMonth = new Map<string, DatedPrice>();
  for (const item of input.monthlyPrices) {
    const date = toDate(item.monthEnd);
    if (!date || !isFiniteNumber(item.close)) continue;
    const time = date.getTime();
    if (time < cutoff || time > nowTime) continue;
    const monthKey = isoDay(date).slice(0, 7);
    const existing = byMonth.get(monthKey);
    if (!existing || existing.time < time) byMonth.set(monthKey, { time, close: item.close });
  }
  const monthlyPrices = [...byMonth.values()].sort((a, b) => a.time - b.time);

  // Sort fundamentals by the date they became known.
  const fundamentals: DatedFundamental[] = [];
  for (const point of input.fundamentals) {
    const periodEnd = toDate(point.periodEnd);
    const publishedAt = level1EffectivePublishedAt(point);
    if (!periodEnd || !publishedAt) continue;
    fundamentals.push({
      periodEnd,
      publishedAt,
      eps: isFiniteNumber(point.eps) ? point.eps : null,
      bookValuePerShare: isFiniteNumber(point.bookValuePerShare) ? point.bookValuePerShare : null,
    });
  }
  fundamentals.sort((a, b) =>
    a.publishedAt.getTime() - b.publishedAt.getTime()
    || a.periodEnd.getTime() - b.periodEnd.getTime());

  // Build the monthly ratio samples.
  const peRatios: number[] = [];
  const pbRatios: number[] = [];
  for (const month of monthlyPrices) {
    if (!isPositive(month.close)) continue;
    const latest = latestPublishedBefore(fundamentals, month.time);
    if (!latest) continue;
    if (isPositive(latest.eps)) peRatios.push(month.close / latest.eps);
    if (isPositive(latest.bookValuePerShare)) pbRatios.push(month.close / latest.bookValuePerShare);
  }

  const latestNow = latestPublishedBefore(fundamentals, nowTime);
  const currentEps = latestNow && isPositive(latestNow.eps) ? latestNow.eps : null;
  const currentBookValue = latestNow && isPositive(latestNow.bookValuePerShare) ? latestNow.bookValuePerShare : null;
  const resultsAgeMonths = latestNow ? (nowTime - latestNow.publishedAt.getTime()) / MONTH_MS : null;
  const latestResultsDate = latestNow ? isoDay(latestNow.publishedAt) : null;

  const reasons: string[] = [];
  const minLabel = `at least ${minValidMonths} valid months`;
  const peEnough = peRatios.length >= minValidMonths;
  const pbEnough = pbRatios.length >= minValidMonths;
  const peUsable = peEnough && currentEps != null;
  const pbUsable = pbEnough && currentBookValue != null;
  const peIssue = peRatios.length < minValidMonths
    ? `P/E has ${peRatios.length} valid months; it needs ${minLabel}.`
    : 'P/E has enough history, but the current EPS is missing or not positive.';
  const pbIssue = pbRatios.length < minValidMonths
    ? `P/B has ${pbRatios.length} valid months; it needs ${minLabel}.`
    : 'P/B has enough history, but the current book value per share is missing or not positive.';
  if (!peUsable) reasons.push(peIssue);
  if (!pbUsable) reasons.push(pbIssue);

  if (!peUsable && !pbUsable) {
    if (monthlyPrices.length === 0) reasons.push('No month-end prices were found in the last 10 years.');
    if (!latestNow) reasons.push('No results were published on or before the evaluation date.');
    return {
      status: 'not_available',
      fair: null,
      low: null,
      high: null,
      level,
      confidence: null,
      reasons,
    };
  }

  const peStats = peUsable ? ratioStats(peRatios, currentEps!) : null;
  const pbStats = pbUsable ? ratioStats(pbRatios, currentBookValue!) : null;
  if (peStats) {
    reasons.push(`P/E: ${peStats.values} valid months, median ${peStats.p50.toFixed(2)}x, 25th-75th ${peStats.p25.toFixed(2)}x-${peStats.p75.toFixed(2)}x, value ${round2(peStats.fair).toFixed(2)}.`);
  }
  if (pbStats) {
    reasons.push(`P/B: ${pbStats.values} valid months, median ${pbStats.p50.toFixed(2)}x, 25th-75th ${pbStats.p25.toFixed(2)}x-${pbStats.p75.toFixed(2)}x, value ${round2(pbStats.fair).toFixed(2)}.`);
  }
  reasons.push(`Latest results date: ${latestResultsDate}.`);

  // Only one usable ratio: use it, confidence Low.
  if (!peStats || !pbStats) {
    const stats = (peStats ?? pbStats)!;
    const name = peStats ? 'P/E' : 'P/B';
    reasons.push(`Only ${name} is usable, so confidence is low.`);
    return {
      status: 'ok',
      fair: round2(stats.fair),
      low: round2(stats.low),
      high: round2(stats.high),
      level,
      confidence: 'low',
      reasons,
    };
  }

  const fairValue = (peStats.fair + pbStats.fair) / 2;
  const lowValue = (peStats.low + pbStats.low) / 2;
  const highValue = (peStats.high + pbStats.high) / 2;
  const averageValue = fairValue;
  const spread = averageValue > 0 ? Math.abs(peStats.fair - pbStats.fair) / averageValue : null;

  // Values differ by over 50% of their average: range_only, no fair value.
  if (spread != null && spread > 0.5) {
    reasons.push(`P/E value ${round2(peStats.fair).toFixed(2)} and P/B value ${round2(pbStats.fair).toFixed(2)} differ by ${(spread * 100).toFixed(1)}% of their average, over 50%. Only a range is shown.`);
    return {
      status: 'range_only',
      fair: null,
      low: round2(lowValue),
      high: round2(highValue),
      level,
      confidence: 'low',
      reasons,
    };
  }

  // High: both work, differ by 25% or less, results under 6 months old.
  // Low: results over 12 months old. Otherwise Medium.
  const ageMonths = resultsAgeMonths!;
  let confidence: FairValueConfidence;
  if (ageMonths > 12) confidence = 'low';
  else if (spread != null && spread <= 0.25 && ageMonths < 6) confidence = 'high';
  else confidence = 'medium';
  if (maxConfidence && CONFIDENCE_RANK[confidence] > CONFIDENCE_RANK[maxConfidence]) {
    const naturalConfidence = confidence;
    confidence = maxConfidence;
    reasons.push(`Confidence is ${confidence}: capped from ${naturalConfidence} by this level's rules (the latest results are ${ageMonths.toFixed(1)} months old).`);
  } else {
    reasons.push(confidenceReason(confidence, ageMonths, spread));
  }
  reasons.push(`Fair value is the average of the P/E and P/B values.`);

  return {
    status: 'ok',
    fair: round2(fairValue),
    low: round2(lowValue),
    high: round2(highValue),
    level,
    confidence,
    reasons,
  };
}
