// Rate assumptions and method settings for the fair value estimates.
// Update the as-of date when the market rate assumptions change.
export const VALUATION_CONFIG = {
  asOf: '2026-12-30',
  rates: {
    riskFreeRate: 0.0727, // 10-year G-sec yield
    equityRiskPremium: 0.07,
    terminalGrowth: 0.05,
    longTermGrowth: 0.05, // used by justified P/B and the dividend discount model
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
    longTermGrowthPoints: 0.01,
    discountPoints: 0.01,
  },
  classification: {
    minDividendYears: 5,
    minPayoutRatio: 0.4,
  },
  confidence: {
    maxSpreadHigh: 0.25,
    maxSpreadMedium: 0.5,
    highMethodCount: 3,
    mediumMethodCount: 2,
    maxAgeHighMonths: 15,
    maxAgeLowMonths: 18,
  },
  // Weights per stock type. The base value is the weighted average of the
  // applicable methods, with the weights normalised over the methods that
  // return a value.
  typeWeights: {
    financial: { JUSTIFIED_PB: 60, PEER_PB: 40 },
    cyclical: { EV_EBITDA_AVG: 70, PEER_PB: 30 },
    'dividend-stable': { DDM: 50, PEER_PE: 25, DCF: 25 },
    general: { DCF: 50, PEER_PE: 25, PEER_EV_EBITDA: 25 },
  } as Record<string, Record<string, number>>,
} as const;

export type ValuationConfig = typeof VALUATION_CONFIG;
