// Pure calculator for the stock page "Fair Value Calculator".
// The user types every value. Nothing here reads stock data or calls the server.

export type FairValueCalculatorStatus = 'ok' | 'range_only' | 'not_available';

export interface FairValueCalculatorInputs {
  eps: string;
  fairPe: string;
  bookValuePerShare: string;
  fairPb: string;
}

export interface FairValueCalculatorResult {
  status: FairValueCalculatorStatus;
  // fair is null when the methods differ by over 50% of their average.
  fair: number | null;
  low: number | null;
  high: number | null;
  peValue: number | null;
  pbValue: number | null;
  reasons: string[];
}

export const EMPTY_CALCULATOR_INPUTS: FairValueCalculatorInputs = {
  eps: '',
  fairPe: '',
  bookValuePerShare: '',
  fairPb: '',
};

// Over this share of the average, the two method values are too far apart for one fair value.
export const FAIR_VALUE_CALCULATOR_DISAGREEMENT = 0.5;

const round2 = (value: number) => Math.round(value * 100) / 100;

// An input is usable only when it is a finite number above zero.
export function parsePositiveInput(value: string | number | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function calculateFairValue(inputs: FairValueCalculatorInputs): FairValueCalculatorResult {
  const eps = parsePositiveInput(inputs.eps);
  const fairPe = parsePositiveInput(inputs.fairPe);
  const bookValuePerShare = parsePositiveInput(inputs.bookValuePerShare);
  const fairPb = parsePositiveInput(inputs.fairPb);

  // P/E value = EPS x fair P/E. P/B value = book value per share x fair P/B.
  const peValue = eps != null && fairPe != null ? eps * fairPe : null;
  const pbValue = bookValuePerShare != null && fairPb != null ? bookValuePerShare * fairPb : null;

  const reasons: string[] = [];
  if (peValue == null) reasons.push('P/E is ignored: enter a positive EPS and a positive fair P/E.');
  if (pbValue == null) reasons.push('P/B is ignored: enter a positive book value per share and a positive fair P/B.');

  if (peValue == null && pbValue == null) {
    reasons.push('No valid method. Enter positive values for one method.');
    return { status: 'not_available', fair: null, low: null, high: null, peValue: null, pbValue: null, reasons };
  }

  // Only one valid method: use it as the value.
  if (peValue == null || pbValue == null) {
    const value = (peValue ?? pbValue)!;
    const name = peValue != null ? 'P/E' : 'P/B';
    reasons.push(`Only ${name} is valid, so the fair value is the ${name} value.`);
    return {
      status: 'ok',
      fair: round2(value),
      low: round2(value),
      high: round2(value),
      peValue: peValue == null ? null : round2(peValue),
      pbValue: pbValue == null ? null : round2(pbValue),
      reasons,
    };
  }

  const average = (peValue + pbValue) / 2;
  const difference = Math.abs(peValue - pbValue) / average;
  const low = round2(Math.min(peValue, pbValue));
  const high = round2(Math.max(peValue, pbValue));
  const peRounded = round2(peValue);
  const pbRounded = round2(pbValue);

  // Values differ by over 50% of their average: show only the range.
  if (difference > FAIR_VALUE_CALCULATOR_DISAGREEMENT) {
    reasons.push(`P/E value ${peRounded.toFixed(2)} and P/B value ${pbRounded.toFixed(2)} differ by ${(difference * 100).toFixed(1)}% of their average, over 50%. Only the range is shown.`);
    return { status: 'range_only', fair: null, low, high, peValue: peRounded, pbValue: pbRounded, reasons };
  }

  reasons.push(`Fair value is the average of the P/E value ${peRounded.toFixed(2)} and the P/B value ${pbRounded.toFixed(2)}.`);
  return { status: 'ok', fair: round2(average), low, high, peValue: peRounded, pbValue: pbRounded, reasons };
}
