import { percentile } from './fairValue.level1.js';
import {
  ACCOUNTING_STANDARD_LABELS,
  ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL,
  assessAccountingStandard,
  isUnverifiedStandardAllowed,
  type StatementAccountingStandard,
} from './accountingStandard.js';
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
// Keep only peers whose market value is within 0.25x to 4x of the stock's
// market value.
export const LEVEL3_MARKET_VALUE_MIN_RATIO = 0.25;
export const LEVEL3_MARKET_VALUE_MAX_RATIO = 4;

export interface Level3Peer {
  symbol: string;
  industry: string | null;
  pe: number | null;
  pb: number | null;
  // Market value (market capitalisation) in INR.
  marketCap: number | null;
  // Accounting standard of the peer's current EPS and book value.
  accountingStandard: StatementAccountingStandard;
}

export interface Level3Input {
  target: {
    symbol: string;
    industry: string | null;
    // Market value (market capitalisation) in INR.
    marketCap: number | null;
    // Current trailing 12-month EPS in INR.
    eps: number | null;
    // Current book value per share in INR.
    bookValuePerShare: number | null;
    // Accounting standard of the current trailing EPS and book value per share.
    accountingStandard: StatementAccountingStandard;
    // Trading currency, used to reject an unverified standard when it is not INR.
    currency?: string | null;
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

// Keep peers inside 0.25x to 4x of the stock's market value.
export function filterLevel3ByMarketValue(peers: Level3Peer[], targetMarketCap: number | null): Level3Peer[] {
  if (!isPositive(targetMarketCap)) return [];
  const min = targetMarketCap * LEVEL3_MARKET_VALUE_MIN_RATIO;
  const max = targetMarketCap * LEVEL3_MARKET_VALUE_MAX_RATIO;
  return peers.filter((peer) =>
    isPositive(peer.marketCap) && peer.marketCap >= min && peer.marketCap <= max);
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

  // The target's current EPS and book value must be on one Indian standard.
  // An unverified standard is allowed only for NSE/BSE stocks without a US
  // listing and with INR amounts.
  const targetStandard = target.accountingStandard ?? 'unknown';
  const assessment = assessAccountingStandard({
    symbol: target.symbol,
    standard: targetStandard,
    currency: target.currency,
    levelName: 'Level 3',
    subject: 'The current trailing EPS and book value per share',
  });
  if (!assessment.allowed) {
    return {
      status: 'not_available',
      fair: null,
      low: null,
      high: null,
      level,
      confidence: null,
      reasons: [assessment.reason!],
    };
  }
  const targetUnverified = assessment.unverified;
  if (targetUnverified) {
    reasons.push(assessment.reason!);
    reasons.push(`Accounting standard: ${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL} for the target current metrics and all used peers.`);
  } else {
    reasons.push(`Accounting standard: ${ACCOUNTING_STANDARD_LABELS[targetStandard]} for the target current metrics and all used peers.`);
  }

  const finalize = (result: FairValueLevelResult): FairValueLevelResult => {
    if (!targetUnverified) return result;
    return {
      ...result,
      confidence: 'low',
      confidenceLabel: ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL,
      reasons: [
        ...result.reasons,
        `Confidence is low and the result is labelled "${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL}" because the accounting standard is not verified.`,
      ],
    };
  };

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

  if (!isPositive(target.marketCap)) {
    return {
      status: 'not_available',
      fair: null,
      low: null,
      high: null,
      level,
      confidence: null,
      reasons: ['The market value of this stock is missing, so peers cannot be limited to 0.25x to 4x of it.'],
    };
  }

  reasons.push(`Target inputs: trailing EPS ${isPositive(target.eps) ? round2(target.eps).toFixed(2) : 'missing or not positive'}, book value per share ${isPositive(target.bookValuePerShare) ? round2(target.bookValuePerShare).toFixed(2) : 'missing or not positive'} (Yahoo latest quarter).`);

  // Same industry only. Never use unrelated companies or the stock itself.
  const sameIndustry = input.peers.filter((peer) =>
    typeof peer?.symbol === 'string'
    && level3SymbolBase(peer.symbol) !== targetSymbol
    && normalizeLevel3Industry(peer.industry) === targetIndustry);
  const sameIndustryLabel = sameIndustry.length;

  // Use only peers on the same accounting standard as the target. When the
  // target standard is unverified, peers must also be unverified NSE/BSE
  // companies without a US listing. Mixed and other standards are excluded so
  // peer multiples are not mixed.
  const peerStandard = (peer: Level3Peer) => peer.accountingStandard ?? 'unknown';
  const peerAllowed = (peer: Level3Peer) => targetUnverified
    ? peerStandard(peer) === 'unknown' && isUnverifiedStandardAllowed(peer.symbol)
    : peerStandard(peer) === targetStandard;
  const sameStandardPeers = sameIndustry.filter(peerAllowed);
  const excludedByStandard = sameIndustry.filter((peer) => !peerAllowed(peer));
  if (excludedByStandard.length > 0) {
    const shown = excludedByStandard.slice(0, 8);
    const more = excludedByStandard.length - shown.length;
    const excludedList = shown
      .map((peer) => `${level3SymbolBase(peer.symbol)} (${ACCOUNTING_STANDARD_LABELS[peerStandard(peer)]})`)
      .join(', ');
    const expected = targetUnverified
      ? `${ACCOUNTING_STANDARD_NOT_VERIFIED_LABEL} without a US listing`
      : ACCOUNTING_STANDARD_LABELS[targetStandard];
    reasons.push(`Accounting standard filter: excluded ${excludedByStandard.length} same-industry peer(s) that do not use ${expected}: ${excludedList}${more > 0 ? `, and ${more} more` : ''}.`);
  }

  // Keep peers within 0.25x to 4x of the stock's market value.
  const valuePeers = filterLevel3ByMarketValue(sameStandardPeers, target.marketCap);
  const inCrore = (value: number) => (value / 1e7).toFixed(0);
  const keptList = valuePeers
    .map((peer) => `${level3SymbolBase(peer.symbol)} (INR ${inCrore(peer.marketCap!)} cr)`)
    .join(', ');
  reasons.push(`Market value filter: kept ${valuePeers.length} same-industry peers within 0.25x to 4x of the stock's market value (INR ${inCrore(target.marketCap)} cr)${keptList ? `: ${keptList}` : ' (none)'}.`);

  if (valuePeers.length < LEVEL3_MIN_PEERS) {
    if (sameIndustryLabel === 0) {
      reasons.push(`No other company in the same industry (${target.industry}) was found.`);
    }
    reasons.push(`Only ${valuePeers.length} same-industry peers are within 0.25x to 4x of the stock's market value; at least ${LEVEL3_MIN_PEERS} are needed.`);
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

  const pePositive = valuePeers.filter((peer) => isPositive(peer.pe)).length;
  const pbPositive = valuePeers.filter((peer) => isPositive(peer.pb)).length;
  const peMultiples = filterLevel3Multiples(valuePeers.map((peer) => peer.pe), LEVEL3_PE_BOUNDS);
  const pbMultiples = filterLevel3Multiples(valuePeers.map((peer) => peer.pb), LEVEL3_PB_BOUNDS);

  const eps = isPositive(target.eps) ? target.eps : null;
  const bookValuePerShare = isPositive(target.bookValuePerShare) ? target.bookValuePerShare : null;
  const peEnough = peMultiples.length >= LEVEL3_MIN_PEERS;
  const pbEnough = pbMultiples.length >= LEVEL3_MIN_PEERS;
  const peUsable = peEnough && eps != null;
  const pbUsable = pbEnough && bookValuePerShare != null;

  if (!peUsable) {
    if (pePositive < LEVEL3_MIN_PEERS) {
      reasons.push(`P/E has ${pePositive} peers inside the market value limit with a positive value; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else if (!peEnough) {
      reasons.push(`P/E has ${pePositive} peers inside the market value limit with a positive value, but only ${peMultiples.length} remain after removing extreme values; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else {
      reasons.push('P/E has enough peers, but the current EPS is missing or not positive.');
    }
  }
  if (!pbUsable) {
    if (pbPositive < LEVEL3_MIN_PEERS) {
      reasons.push(`P/B has ${pbPositive} peers inside the market value limit with a positive value; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else if (!pbEnough) {
      reasons.push(`P/B has ${pbPositive} peers inside the market value limit with a positive value, but only ${pbMultiples.length} remain after removing extreme values; it needs at least ${LEVEL3_MIN_PEERS}.`);
    } else {
      reasons.push('P/B has enough peers, but the current book value per share is missing or not positive.');
    }
  }

  if (!peUsable && !pbUsable) {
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
    reasons.push(`P/E: ${peStats.values} peers after removing extreme values (${pePositive} positive before the limit), median ${peStats.p50.toFixed(2)}x, 25th-75th ${peStats.p25.toFixed(2)}x-${peStats.p75.toFixed(2)}x, value ${round2(peStats.fair).toFixed(2)}.`);
  }
  if (pbStats) {
    reasons.push(`P/B: ${pbStats.values} peers after removing extreme values (${pbPositive} positive before the limit), median ${pbStats.p50.toFixed(2)}x, 25th-75th ${pbStats.p25.toFixed(2)}x-${pbStats.p75.toFixed(2)}x, value ${round2(pbStats.fair).toFixed(2)}.`);
  }

  // Only one usable ratio: use it, confidence Low.
  if (!peStats || !pbStats) {
    const stats = (peStats ?? pbStats)!;
    const name = peStats ? 'P/E' : 'P/B';
    reasons.push(`Only ${name} is usable, so confidence is low.`);
    return finalize({
      status: 'ok',
      fair: round2(stats.fair),
      low: round2(stats.low),
      high: round2(stats.high),
      level,
      confidence: 'low',
      reasons,
    });
  }

  const fairValue = (peStats.fair + pbStats.fair) / 2;
  const lowValue = (peStats.low + pbStats.low) / 2;
  const highValue = (peStats.high + pbStats.high) / 2;
  const spread = fairValue > 0 ? Math.abs(peStats.fair - pbStats.fair) / fairValue : null;

  // Values differ by over 50% of their average: range_only, no fair value.
  if (spread != null && spread > 0.5) {
    reasons.push(`P/E value ${round2(peStats.fair).toFixed(2)} and P/B value ${round2(pbStats.fair).toFixed(2)} differ by ${(spread * 100).toFixed(1)}% of their average, over 50%. Only a range is shown, so confidence is low.`);
    return finalize({
      status: 'range_only',
      fair: null,
      low: round2(lowValue),
      high: round2(highValue),
      level,
      confidence: 'low',
      reasons,
    });
  }

  reasons.push('Both P/E and P/B are usable, so confidence is medium.');
  reasons.push('Fair value is the average of the P/E and P/B values.');
  return finalize({
    status: 'ok',
    fair: round2(fairValue),
    low: round2(lowValue),
    high: round2(highValue),
    level,
    confidence: 'medium',
    reasons,
  });
}
