// Rate assumptions and method settings for the fair value estimates.
// Update the as-of date when the market rate assumptions change.
export const VALUATION_CONFIG = {
  asOf: '2026-12-30',
  rates: {
    riskFreeRate: 0.0727, // 10-year G-sec yield
    equityRiskPremium: 0.07,
    terminalGrowth: 0.05,
    aaaBondYield: 0.08,
    marginOfSafety: 0.25,
  },
  limits: {
    minAaaBondYield: 0.04,
    maxAaaBondYield: 0.2,
    maxMarginOfSafety: 0.6,
    minGrowth: 0,
    maxGrowth: 0.2,
    dcfYears: 5,
    normalisedFcfYears: 5,
    minNormalisedFcfYears: 3,
    minNormalisedEbitdaYears: 3,
    minPeers: 5,
    maxReasonablePe: 150,
    minDiscountTerminalGap: 0.01,
    peerBounds: {
      pe: { min: 0.5, max: 150 },
      pb: { min: 0.1, max: 30 },
      evEbitda: { min: 0.5, max: 50 },
    },
  },
  sensitivity: {
    growthPoints: 0.03,
    discountPoints: 0.01,
  },
  classification: {
    minDividendYield: 0.03,
    minDividendYears: 3,
  },
  confidence: {
    maxSpreadHigh: 0.25,
    maxSpreadMedium: 0.5,
    highMethodCount: 3,
    mediumMethodCount: 2,
    maxAgeHighYears: 1.5,
    maxAgeMediumYears: 3,
  },
  // Weights are normalised over the methods that return a value. The base
  // value is the weighted average of the method base values.
  methodWeights: {
    JUSTIFIED_PB: 0.6,
    PEER_PB: 0.4,
    DDM: 0.4,
    PEER_PE: 0.3,
    DCF: 0.3,
    EV_EBITDA_AVG: 0.6,
    PEER_EV_EBITDA: 0.3,
  } as Record<string, number>,
} as const;

export type ValuationConfig = typeof VALUATION_CONFIG;
