import type { IStock } from '../../models/Stock.js';
import { MarketDataCache } from '../../models/MarketDataCache.js';
import { MARKET_DATA_TTL, databaseFirstMarketData } from './marketDataCache.service.js';
import { loadLevel2InputFromYahoo, type Level2LoadedData } from './fairValue.level2.loader.js';
import { computeLevel2 } from './fairValue.level2.js';
import { loadLevel3InputFromYahoo, type Level3LoadedData } from './fairValue.level3.loader.js';
import { computeLevel3 } from './fairValue.level3.js';
import { loadLevel4InputFromYahoo } from './fairValue.level4.loader.js';
import { computeLevel4 } from './fairValue.level4.js';
import {
  buildFairValueChain,
  buildOtherChecks,
  type FairValueHeadline,
  type FairValueLevelView,
  type FairValueOtherCheck,
} from './fairValue.chain.js';
import type { FairValueLevelResult } from './fairValue.types.js';
import { loadBaseValuationUncached } from './valuation.service.js';

// New response shape: Level 2 then Level 3 headline fallback, with Level 4,
// DCF and Graham under Other checks. No weighted headline value is built.
export const FAIR_VALUE_FORMULA_VERSION = 8;
const FUNDAMENTAL_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const DEGRADED_FALLBACK_TTL_MS = 5 * 60 * 1000;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function notAvailable(level: string, reason: string): FairValueLevelResult {
  return { status: 'not_available', fair: null, low: null, high: null, level, confidence: null, reasons: [reason] };
}

export interface StockFairValue extends Record<string, unknown> {
  source: 'MarketLens calculation';
  formulaVersion: number;
  yahooSymbol: string | null;
  updatedAt: string;
  currency: string;
  currentPrice: number | null;
  statementFiscalYearEnd: string | null;
  headline: FairValueHeadline;
  levels: {
    level2: FairValueLevelView;
    level3: FairValueLevelView;
    level4: FairValueLevelView;
  };
  otherChecks: FairValueOtherCheck[];
  assumptions: {
    asOf: string;
    riskFreeRate: number;
    equityRiskPremium: number;
    terminalGrowth: number;
    longTermGrowth: number;
    aaaBondYield: number;
  };
  notes: string[];
}

async function loadStockFairValue(stock: Pick<IStock, 'symbol' | 'exchange'>): Promise<StockFairValue> {
  const now = new Date();

  let level3Input: Level3LoadedData | null = null;
  let level3Result: FairValueLevelResult;
  try {
    level3Input = await loadLevel3InputFromYahoo(stock, now);
    level3Result = computeLevel3(level3Input);
  } catch (error) {
    level3Result = notAvailable('LEVEL_3', `Level 3 could not be checked: ${errorText(error)}`);
  }

  let level2Input: Level2LoadedData | null = null;
  let level2Result: FairValueLevelResult;
  try {
    level2Input = await loadLevel2InputFromYahoo(stock, now);
    level2Result = computeLevel2(level2Input, level3Result);
  } catch (error) {
    level2Result = notAvailable('LEVEL_2', `Level 2 could not be checked: ${errorText(error)}`);
  }

  let level4Result: FairValueLevelResult;
  try {
    const level4Input = await loadLevel4InputFromYahoo(stock);
    level4Result = computeLevel4(level4Input);
  } catch (error) {
    level4Result = notAvailable('LEVEL_4', `Level 4 could not be checked: ${errorText(error)}`);
  }

  // DCF and Graham are the only old methods kept. The weighted headline result
  // is removed.
  let legacy: Awaited<ReturnType<typeof loadBaseValuationUncached>> | null = null;
  let otherCheckError: string | null = null;
  try {
    legacy = await loadBaseValuationUncached(stock);
  } catch (error) {
    otherCheckError = errorText(error);
  }

  const lastDailyClose = level2Input?.dailyPrices.length
    ? [...level2Input.dailyPrices].sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.close ?? null
    : null;
  const currentPrice = legacy?.currentPrice ?? level3Input?.currentPrice ?? lastDailyClose ?? null;
  const yahooSymbol = legacy?.yahooSymbol ?? level3Input?.yahooSymbol ?? level2Input?.yahooSymbol ?? null;
  const latestStatementEnd = level2Input?.statementYears.at(-1)?.periodEnd ?? null;
  const statementFiscalYearEnd = legacy?.statementFiscalYearEnd ?? latestStatementEnd;

  const chain = buildFairValueChain({ level2: level2Result, level3: level3Result, currentPrice });
  const otherChecks = buildOtherChecks(level4Result, legacy?.methods ?? []);
  if (otherCheckError) {
    otherChecks.push({
      key: 'DCF',
      name: 'DCF and Graham checks',
      status: 'not_available',
      fair: null,
      low: null,
      high: null,
      bearValue: null,
      bullValue: null,
      confidence: null,
      description: 'The DCF and Graham checks could not be loaded from the existing data.',
      note: otherCheckError,
      reasons: [],
    });
  }

  const level4View: FairValueLevelView = {
    ...level4Result,
    title: 'Level 4',
    label: "Profit on owners' money (ROE)",
    usedForHeadline: false,
    skipped: false,
    skippedReason: null,
    confidenceLabel: level4Result.confidenceLabel ?? null,
  };

  return {
    source: 'MarketLens calculation',
    formulaVersion: FAIR_VALUE_FORMULA_VERSION,
    yahooSymbol,
    updatedAt: new Date().toISOString(),
    currency: legacy?.currency ?? 'INR',
    currentPrice,
    statementFiscalYearEnd,
    headline: chain.headline,
    levels: {
      level2: chain.level2,
      level3: chain.level3,
      level4: level4View,
    },
    otherChecks,
    assumptions: {
      asOf: legacy?.assumptions?.asOf ?? '',
      riskFreeRate: legacy?.assumptions?.riskFreeRate ?? 0,
      equityRiskPremium: legacy?.assumptions?.equityRiskPremium ?? 0,
      terminalGrowth: legacy?.assumptions?.terminalGrowth ?? 0,
      longTermGrowth: legacy?.assumptions?.longTermGrowth ?? 0,
      aaaBondYield: legacy?.assumptions?.aaaBondYield ?? 0,
    },
    notes: [
      'Level 2 is checked first, then Level 3. Stop at the first usable value or range. Level 4, DCF and Graham are shown under Other checks only and never set the headline value.',
      'Levels 2, 3 and 4 use verified Indian reporting (Indian GAAP or Ind AS). An unverified NSE/BSE stock without a US listing and with INR statements is allowed with Low confidence and the label "Accounting standard not verified". Companies with US listings, and mixed currency or standard, are not allowed.',
      'When Level 2 has no Level 3 cross-check and differs from the market price by more than 50%, only the range is shown, with no single value and no upside.',
      'Values are estimates from third-party data. They are not a recommendation from MarketLens or a financial advisor.',
    ],
  };
}

async function loadFairValueBase(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  return databaseFirstMarketData(stock, 'VALUATION', () => loadStockFairValue(stock), FUNDAMENTAL_MAX_STALE_MS, (data) =>
    data.headline.status === 'not_available' ? DEGRADED_FALLBACK_TTL_MS : MARKET_DATA_TTL.VALUATION);
}

export async function getStockFairValue(stock: Pick<IStock, 'symbol' | 'exchange'>): Promise<StockFairValue> {
  let base = await loadFairValueBase(stock);
  // Recalculate results stored by the old weighted valuation shape.
  if ((base as { formulaVersion?: number }).formulaVersion !== FAIR_VALUE_FORMULA_VERSION) {
    await MarketDataCache.deleteMany({
      symbol: stock.symbol.toUpperCase(),
      exchange: stock.exchange.toUpperCase(),
      kind: 'VALUATION',
    });
    base = await loadFairValueBase(stock);
  }
  return base as unknown as StockFairValue;
}

