// Shared result shape for fair value levels.
// Every level function returns this shape.
//
// status:
//   'ok'            -> fair has a single value per share. low and high give the range.
//   'range_only'    -> no single fair value. low and high give the usable range.
//   'not_available' -> no usable value. fair, low and high are null.
//
// Missing data is always null. Never use 0 to mean missing.
// confidence is null when the level has no value.

export type FairValueStatus = 'ok' | 'range_only' | 'not_available';
export type FairValueConfidence = 'high' | 'medium' | 'low';

export interface FairValueLevelResult {
  status: FairValueStatus;
  fair: number | null;
  low: number | null;
  high: number | null;
  level: string;
  confidence: FairValueConfidence | null;
  // Extra label that must stay with the result, for example when the
  // accounting standard is not verified.
  confidenceLabel?: string | null;
  reasons: string[];
}
