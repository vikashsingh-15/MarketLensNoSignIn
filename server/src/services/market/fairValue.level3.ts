import { percentile } from './fairValue.level1.js';
import type { FairValueLevelResult } from './fairValue.types.js';

// Level 3: similar companies (peers) in the same industry.
//
// Each peer P/E and P/B comes from the same source for the same industry.
// The stock itself is excluded. A ratio needs at least 5 peers with a positive
// value after the extreme-value limit.
//
// Extreme-value limit:
//   1. Keep only positive values inside the fixed bounds (P/E 0.5x to 150x,
//      P/B 0.1x to 30x).
//   2. With at least 5 values, remove values outside the Tukey fences:
//      25th percentile - 1.5 x IQR and 75th percentile + 1.5 x IQR.
//
// P/E value = peer median P/E x current EPS. P/B value = peer median P/B x
// current book value per share. Fair value = average of the usable ratio
// values. Low and high use the peer 25th and 75th percentile multiples.
// A difference over 50% of the average gives range_only.
// Confidence is Medium when both ratios work, else Low. Missing data is null.

export const LEVEL3_LEVEL = 'LEVEL_3';
export const LEVEL3_MIN_PEERS = 5;
export const LEVEL3_IQR_LIMIT = 1.5;
export const LEVEL3_PE_BOUNDS = { min: 0.5, max: 150 };
export const LEVEL3_PB_BOUNDS = { min: 0.1, max: 30 };

export interface Level3Peer {
  symbol: string;
  industry: string | null;
  pe: number | null;
  pb: number | null;
}

export interface Level3Input {
  target: {
    symbol: string;
    industry: string | null;
    // Current trailing 12-month EPS in INR.
    eps: number | null;
    // Current book value per share in INR.
    bookValuePerShare: number | null;
  };
  peers: Level3Peer[];
  now?: string | Date;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPositive = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0;
const round2 = (value: number) => Math.round(value * 100) / 100;

// Treat "Banks - Regional" and "Banks—Regional" as the same industry name.
export function normalizeLevel3Industry(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().toLowerCase().replace(/[\u2013\u2014]/g, '-').replace(/\s*-\s*/g, ' - ');
}

// Symbol without a market suffix, so the stock cannot be used as its own peer.
export function level3SymbolBase(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/\.(NS|BO)$/, '');
}

// Keep positive values inside the fixed bounds, then apply the Tukey fences.
export function filterLevel3Multiples(values: Array<number | null>, bounds: { min: number; max: number }): number[] {
  const valid = values.filter((value): value is number =>
    isPositive(value) && value >= bounds.min && value <= bounds.max);
  if (valid.length < LEVEL3_MIN_PEERS) return valid;
  const q1 = percentile(valid, 0.25)!;
  const q3 = percentile(valid, 0.75)!;
  const iqr = q3 - q1;
  if (iqr <= 0) return valid;
  const lower = Math.max(bounds.min, q1 - LEVEL3_IQR_LIMIT * iqr);
  const upper = Math.min(bounds.max, q3 + LEVEL3_IQR_LIMIT * iqr);
  return valid.filter((value) => value >= lower && value <= upper);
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

function ratioStats(multiples: number[], currentMetric: number): RatioStats {
  const p25 = percentile(multiples, 0.25)!;
  const p50 = percentile(multiples, 0.5)!;
  const p75 = percentile(multiples, 0.75)!;
  return {
    values: multiples.length,
    p25,
    p50,
    p75,
    fair: p50 * currentMetric,
    low: p25 * currentMetric,
    high: p75 * currentMetric,
  };
}

export function computeLevel3(input: Level3Input): FairValueLevelResult {
  const level = LEVEL3_LEVEL;
  const target = input.target;
  const targetIndustry = normalizeLevel3Industry(target.industry);
  const targetSymbol = level3SymbolBase(target.symbol);
  const reasons: string[] = [];

  if (!targetIndustry) {
    return {
      status: 'not_available',
      fair: null,
      low: null,
      high: null,
      level,
      confidence: null,
      reasons: ['The industry of this stock is missing, so no similar companies can be selected.'],
    };
  }

  // Same industry only. Never use unrelated companies or the stock itself.
  const sameIndustry = input.peers.filter((peer) =>
    typeof peer?.symbol === 'string'
    && level3SymbolBase(peer.symbol) !== targetSymbol
    && normalizeLevel3Industry(peer.industry) === targetIndustry);
  const sameIndustryLabel = sameIndustry.length;

  const pePositive = sameIndustry.filter((peer) => isPositive(peer.pe)).length;
  const pbPositive = sameIndustry.filter((peer) => isPositive(peer.pb)).length;
  const peMultiples = filterLevel3Multiples(sameIndustry.map((peer) => peer.pe), LEVEL3_PE_BOUNDS);
  const pbMultiples = filterLevel3Multiples(sameIndustry.map((peer) => peer.pb), LEVEL3_PB_BOUNDS);

  const eps = isPositive(target.eps) ? target.eps : null;
  const bookValuePerShare = isPositive(target.bookValuePerShare) ? target.bookValuePerShare : null;
  const peEnough = peMultiples.length >= LEVEL3_MIN_PEERS;
  const pbEnough = pbMultiples.length >= LEVEL3_MIN_PEERS;
  const peUsable = peEnough && eps != null;
  const pbUsable = pbEnough && bookValuePerShare != null;

  if (!peUsable) {
    if (pePositive < LEVEL3_MIN_PEERS) {
      reasons.push(`P/E has ${pePositive} same-industry peers with a positive value; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else if (!peEnough) {
      reasons.push(`P/E has ${pePositive} same-industry peers with a positive value, but only ${peMultiples.length} remain after removing extreme values; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else {
      reasons.push('P/E has enough peers, but the current EPS is missing or not positive.');
    }
  }
  if (!pbUsable) {
    if (pbPositive < LEVEL3_MIN_PEERS) {
      reasons.push(`P/B has ${pbPositive} same-industry peers with a positive value; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else if (!pbEnough) {
      reasons.push(`P/B has ${pbPositive} same-industry peers with a positive value, but only ${pbMultiples.length} remain after removing extreme values; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else {
      reasons.push('P/B has enough peers, but the current book value per share is missing or not positive.');
    }
  }

  if (!peUsable && !pbUsable) {
    if (sameIndustryLabel === 0) {
      reasons.push(`No other company in the same industry (${target.industry}) was found.`);
    }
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

  const peStats = peUsable ? ratioStats(peMultiples, eps!) : null;
  const pbStats = pbUsable ? ratioStats(pbMultiples, bookValuePerShare!) : null;
  if (peStats) {
    reasons.push(`P/E: ${peStats.values} same-industry peers after removing extreme values (${pePositive} positive before the limit), median ${peStats.p50.toFixed(2)}x, 25th-75th ${peStats.p25.toFixed(2)}x-${peStats.p75.toFixed(2)}x, value ${round2(peStats.fair).toFixed(2)}.`);
  }
  if (pbStats) {
    reasons.push(`P/B: ${pbStats.values} same-industry peers after removing extreme values (${pbPositive} positive before the limit), median ${pbStats.p50.toFixed(2)}x, 25th-75th ${pbStats.p25.toFixed(2)}x-${pbStats.p75.toFixed(2)}x, value ${round2(pbStats.fair).toFixed(2)}.`);
  }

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
  const spread = fairValue > 0 ? Math.abs(peStats.fair - pbStats.fair) / fairValue : null;

  // Values differ by over 50% of their average: range_only, no fair value.
  if (spread != null && spread > 0.5) {
    reasons.push(`P/E value ${round2(peStats.fair).toFixed(2)} and P/B value ${round2(pbStats.fair).toFixed(2)} differ by ${(spread * 100).toFixed(1)}% of their average, over 50%. Only a range is shown, so confidence is low.`);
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

  reasons.push('Both P/E and P/B are usable, so confidence is medium.');
  reasons.push('Fair value is the average of the P/E and P/B values.');
  return {
    status: 'ok',
    fair: round2(fairValue),
    low: round2(lowValue),
    high: round2(highValue),
    level,
    confidence: 'medium',
    reasons,
  };
}
