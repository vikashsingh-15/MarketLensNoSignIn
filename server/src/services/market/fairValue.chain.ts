import type { FairValueConfidence, FairValueLevelResult, FairValueStatus } from './fairValue.types.js';

// Headline selection for fair value:
//   Level 2 first, then Level 3. Stop at the first ok or range_only.
//   Level 4 is never part of this chain; it stays under Other checks.
//
// A Level 2 result without a usable Level 3 cross-check is shown with Low
// confidence and the label "Not cross-checked".
// A range_only result shows the range only: no single value and no upside.

export const LEVEL2_LABEL = "Based on about 3 years of the stock's own valuation";
export const LEVEL3_LABEL = 'Based on similar companies in the same industry';
export const LEVEL2_NOT_CROSS_CHECKED_LABEL = 'Not cross-checked';

export interface FairValueLevelView extends FairValueLevelResult {
  title: string;
  label: string;
  usedForHeadline: boolean;
  skipped: boolean;
  skippedReason: string | null;
  confidenceLabel: string | null;
}

export interface FairValueSkippedLevel {
  level: 'LEVEL_2' | 'LEVEL_3';
  title: string;
  reason: string;
}

export interface FairValueHeadline {
  status: FairValueStatus;
  level: 'LEVEL_2' | 'LEVEL_3' | null;
  title: string | null;
  label: string | null;
  fair: number | null;
  low: number | null;
  high: number | null;
  confidence: FairValueConfidence | null;
  confidenceLabel: string | null;
  upsidePercent: number | null;
  reasons: string[];
  skippedLevels: FairValueSkippedLevel[];
  notEnoughData: boolean;
  calculatorPrompt: string | null;
}

export interface FairValueChainResult {
  headline: FairValueHeadline;
  level2: FairValueLevelView;
  level3: FairValueLevelView;
}

export interface FairValueOtherCheck {
  key: 'LEVEL_4' | 'DCF' | 'GRAHAM_NUMBER' | 'GRAHAM_GROWTH';
  name: string;
  status: FairValueStatus;
  fair: number | null;
  low: number | null;
  high: number | null;
  bearValue: number | null;
  bullValue: number | null;
  confidence: FairValueConfidence | null;
  description: string;
  note: string | null;
  reasons: string[];
}

export interface OtherCheckMethod {
  key: string;
  name: string;
  fairValue: number | null;
  bearValue: number | null;
  bullValue: number | null;
  description: string;
  note: string | null;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPositive = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0;
const round2 = (value: number) => Math.round(value * 100) / 100;

// A level is usable when it has a positive single value or a valid range.
export function isUsableFairValueResult(result: FairValueLevelResult): boolean {
  if (result.status === 'ok') return isPositive(result.fair);
  if (result.status === 'range_only') {
    return isFiniteNumber(result.low) && isFiniteNumber(result.high) && result.high >= result.low && result.high > 0;
  }
  return false;
}

function reasonSummary(result: FairValueLevelResult): string {
  const reasons = result.reasons.filter((reason) => typeof reason === 'string' && reason.trim());
  return reasons.length > 0 ? reasons.join(' ') : 'This level did not return a usable value.';
}

function upsideFor(fair: number | null, price: number | null): number | null {
  if (!isPositive(fair) || !isPositive(price)) return null;
  return round2((fair - price) / price * 100);
}

export function buildFairValueChain(input: {
  level2: FairValueLevelResult;
  level3: FairValueLevelResult;
  currentPrice: number | null;
}): FairValueChainResult {
  const level2Usable = isUsableFairValueResult(input.level2);
  const level3Usable = isUsableFairValueResult(input.level3);
  const price = isPositive(input.currentPrice) ? input.currentPrice : null;

  // When Level 2 is not cross-checked and is more than 50% away from the
  // market price, show only the range, with no single value and no upside.
  const level2PriceGapOver50 = level2Usable
    && !level3Usable
    && input.level2.status === 'ok'
    && price != null
    && isPositive(input.level2.fair)
    && Math.abs(input.level2.fair - price) / price > 0.5;
  const level2RangeOnly = input.level2.status === 'range_only' || level2PriceGapOver50;

  let level2: FairValueLevelView;
  if (level2Usable) {
    const crossChecked = level3Usable;
    const confidence: FairValueConfidence = crossChecked && !level2PriceGapOver50 ? (input.level2.confidence ?? 'low') : 'low';
    const labels: string[] = [];
    if (input.level2.confidenceLabel) labels.push(input.level2.confidenceLabel);
    if (!crossChecked) labels.push(LEVEL2_NOT_CROSS_CHECKED_LABEL);
    const confidenceLabel = labels.length > 0 ? labels.join(' · ') : null;
    const reasons = [...input.level2.reasons];
    if (!crossChecked) {
      reasons.push(`Level 2 has no usable Level 3 cross-check, so confidence is low and the result is labelled "${LEVEL2_NOT_CROSS_CHECKED_LABEL}".`);
    }
    if (level2PriceGapOver50) {
      reasons.push(`Level 2 fair value ${round2(input.level2.fair!).toFixed(2)} differs from the market price ${round2(price!).toFixed(2)} by ${(Math.abs(input.level2.fair! - price!) / price! * 100).toFixed(1)}%, over 50%, and it is not cross-checked. Only the range is shown, with no single value and no upside.`);
    }
    level2 = {
      ...input.level2,
      status: level2RangeOnly ? 'range_only' : input.level2.status,
      fair: level2RangeOnly ? null : input.level2.fair,
      low: level2RangeOnly ? input.level2.low : input.level2.low,
      high: level2RangeOnly ? input.level2.high : input.level2.high,
      confidence,
      confidenceLabel,
      reasons,
      title: 'Level 2',
      label: LEVEL2_LABEL,
      usedForHeadline: true,
      skipped: false,
      skippedReason: null,
    };
  } else {
    level2 = {
      ...input.level2,
      title: 'Level 2',
      label: LEVEL2_LABEL,
      usedForHeadline: false,
      skipped: true,
      skippedReason: reasonSummary(input.level2),
      confidenceLabel: null,
    };
  }

  const level3Used = !level2Usable && level3Usable;
  const level3 = {
    ...input.level3,
    title: 'Level 3',
    label: LEVEL3_LABEL,
    usedForHeadline: level3Used,
    skipped: !level2Usable && !level3Usable,
    skippedReason: !level2Usable && !level3Usable ? reasonSummary(input.level3) : null,
    confidenceLabel: input.level3.confidenceLabel ?? null,
  } satisfies FairValueLevelView;

  let headline: FairValueHeadline;
  if (level2Usable) {
    const status = level2RangeOnly ? 'range_only' : input.level2.status;
    const fair = status === 'ok' ? input.level2.fair : null;
    headline = {
      status,
      level: 'LEVEL_2',
      title: 'Level 2',
      label: LEVEL2_LABEL,
      fair,
      low: input.level2.low,
      high: input.level2.high,
      confidence: level2.confidence,
      confidenceLabel: level2.confidenceLabel,
      upsidePercent: status === 'ok' ? upsideFor(fair, price) : null,
      reasons: level2.reasons,
      skippedLevels: [],
      notEnoughData: false,
      calculatorPrompt: null,
    };
  } else if (level3Usable) {
    const status = input.level3.status;
    const fair = status === 'ok' ? input.level3.fair : null;
    headline = {
      status,
      level: 'LEVEL_3',
      title: 'Level 3',
      label: LEVEL3_LABEL,
      fair,
      low: input.level3.low,
      high: input.level3.high,
      confidence: input.level3.confidence,
      confidenceLabel: input.level3.confidenceLabel ?? null,
      upsidePercent: status === 'ok' ? upsideFor(fair, price) : null,
      reasons: input.level3.reasons,
      skippedLevels: [{ level: 'LEVEL_2', title: 'Level 2', reason: level2.skippedReason! }],
      notEnoughData: false,
      calculatorPrompt: null,
    };
  } else {
    headline = {
      status: 'not_available',
      level: null,
      title: null,
      label: 'Not enough data',
      fair: null,
      low: null,
      high: null,
      confidence: null,
      confidenceLabel: null,
      upsidePercent: null,
      reasons: [],
      skippedLevels: [
        { level: 'LEVEL_2', title: 'Level 2', reason: level2.skippedReason! },
        { level: 'LEVEL_3', title: 'Level 3', reason: level3.skippedReason! },
      ],
      notEnoughData: true,
      calculatorPrompt: 'Both Level 2 and Level 3 failed, so no headline fair value is shown. Use the Fair Value Calculator to enter your own EPS, fair P/E, book value per share and fair P/B.',
    };
  }

  return { headline, level2, level3 };
}

// Level 4, DCF and Graham always stay under Other checks. They never enter the
// headline value.
export function buildOtherChecks(
  level4: FairValueLevelResult,
  methods: OtherCheckMethod[],
): FairValueOtherCheck[] {
  const checks: FairValueOtherCheck[] = [{
    key: 'LEVEL_4',
    name: "Level 4: Profit on owners' money (ROE)",
    status: level4.status,
    fair: level4.fair,
    low: level4.low,
    high: level4.high,
    bearValue: null,
    bullValue: null,
    confidence: level4.confidence,
    description: "Profit on owners' money (return on equity) method. Shown under Other checks only and never used as the headline value.",
    note: null,
    reasons: [...level4.reasons],
  }];

  // DCF and both Graham checks always appear under Other checks, even when the
  // stock type or missing inputs leave them without a value.
  const defaults: OtherCheckMethod[] = [
    {
      key: 'DCF', name: 'Discounted Cash Flow (DCF)', fairValue: null, bearValue: null, bullValue: null,
      description: '5-year free cash flow model.',
      note: 'DCF could not be calculated from the available data for this stock type.',
    },
    {
      key: 'GRAHAM_NUMBER', name: 'Graham Number (reference only)', fairValue: null, bearValue: null, bullValue: null,
      description: 'Square root of (22.5 x EPS x book value per share). Reference only; excluded from the headline.',
      note: 'Graham Number needs positive EPS and positive book value per share, and is not shown for financial stocks.',
    },
    {
      key: 'GRAHAM_GROWTH', name: 'Graham Growth Formula (reference only)', fairValue: null, bearValue: null, bullValue: null,
      description: 'EPS x (8.5 + 2g) x 4.4 / Y. Reference only; excluded from the headline.',
      note: 'Graham Growth needs positive EPS and an earnings growth estimate, and is not shown for financial stocks.',
    },
  ];
  for (const fallback of defaults) {
    const method = methods.find((item) => item.key === fallback.key) ?? fallback;
    checks.push({
      key: method.key as FairValueOtherCheck['key'],
      name: method.name,
      status: isPositive(method.fairValue) ? 'ok' : 'not_available',
      fair: method.fairValue,
      low: null,
      high: null,
      bearValue: method.bearValue,
      bullValue: method.bullValue,
      confidence: null,
      description: method.description,
      note: method.note,
      reasons: [],
    });
  }
  return checks;
}
