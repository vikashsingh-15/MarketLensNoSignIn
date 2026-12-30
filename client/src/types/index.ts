export type RecommendationValue = 'BUY' | 'HOLD' | 'SELL';
export interface CalendarEventHint { _id: string; date: string; eventTypes: CorporateEventType[]; purpose: string; status: 'SCHEDULED' | 'REVISED' }
export interface Stock { _id: string; symbol: string; companyName: string; exchange: string; aliases?: string[]; calendarEvents?: CalendarEventHint[] }
export interface Broker { _id: string; name: string }
export interface Publisher { _id: string; name: string; website?: string }
export type NewsSentimentLabel = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export interface Article { _id: string; title: string; url: string; description?: string; publishedAt: string; processed: boolean; publisher?: Publisher; sentimentLabel?: NewsSentimentLabel; sentimentScore?: number; sentimentConfidence?: number; sentimentReason?: string }
export interface MarketMood { score: number; index: number; label: NewsSentimentLabel; counts: Record<NewsSentimentLabel, number>; articleCount: number; rawArticleCount?: number; windowHours?: number; asOf?: string }
export type NewsSentimentMethod = 'CEREBRAS' | 'LEXICON_FALLBACK' | 'DETERMINISTIC';
export interface NewsStorySource { publisher?: Publisher; url: string; title: string; publishedAt: string }
export interface NewsStory { _id: string; storyKey: string; title: string; summary: string; publishedAt: string; sentimentLabel: NewsSentimentLabel; sentimentScore: number; sentimentConfidence: number; sentimentMethod?: NewsSentimentMethod; mentionedStocks: Stock[]; sources: NewsStorySource[]; articleCount: number }
export interface MarketNewsHighlights { bullish: NewsStory[]; bearish: NewsStory[]; windowHours: number; asOf: string }
export interface NewsSentimentArticle extends Article { sentimentLabel: NewsSentimentLabel; sentimentScore: number; sentimentConfidence: number; sentimentReason?: string; sentimentMethod: NewsSentimentMethod; mentionedStocks: Stock[]; analyzedAt?: string }
export interface StockNewsSentiment { stock: Stock; summary: MarketMood; items: NewsStory[] }
export interface NewsArchive { stock: Stock | null; items: NewsStory[]; counts: Record<NewsSentimentLabel | 'ALL', number>; pagination: { page: number; limit: number; total: number; pages: number } }
export interface Recommendation { _id: string; stock: Stock; broker: Broker; article?: Article; articles?: Article[]; recommendation: RecommendationValue; targetPrice?: number; previousTargetPrice?: number; recommendationDate: string; confidence: number }
export interface Analytics { stock: Stock; uniqueBrokerCount: number; buyCount: number; holdCount: number; sellCount: number; totalRecommendations: number; buyPercentage: number; holdPercentage: number; sellPercentage: number; averageTarget: number | null; medianTarget: number | null; consensus: RecommendationValue; latestCallDate: string | null; hotScore?: number }
export interface DashboardData { summary: { recommendationsToday: number; stocksCovered: number; buyRecommendations: number; sellRecommendations: number }; freshness: { latestRecommendationDate: string | null }; hotStocks: Analytics[]; strongBuys: Analytics[]; latest: Recommendation[]; marketMood: MarketMood; marketNews: MarketNewsHighlights }
export interface CacheMetadata { status: 'HIT' | 'REFRESHED' | 'STALE_FALLBACK'; fetchedAt: string; expiresAt: string; stale: boolean }
export interface YahooRecommendationTrend { period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number }
export interface StockMarketData {
  source: 'Yahoo Finance'; yahooSymbol: string; updatedAt: string; marketTime: string | null; exchangeDelayMinutes: number | null; currency: string;
  currentPrice: number | null; previousClose: number | null; change: number | null; changePercent: number | null;
  fiftyTwoWeekLow: number | null; fiftyTwoWeekHigh: number | null; rangePositionPercent: number | null;
  dayHigh: number | null; dayLow: number | null; dayRangePositionPercent: number | null;
  volume: number | null; averageVolume: number | null;
  trailingPE: number | null; forwardPE: number | null; forwardPEBasis?: string | null; marketCap: number | null;
  analystTarget: { mean: number | null; median: number | null; low: number | null; high: number | null; analystCount: number | null; upsidePercent: number | null };
  yahooRecommendation: { key: string | null; mean: number | null; trend: YahooRecommendationTrend | null };
  quality: { returnOnEquity: number | null; debtToEquityRatio: number | null; freeCashFlow: number | null; operatingMargin: number | null; pegRatio: number | null };
  screening: {
    priceToBook: number | null; trailingEps: number | null; bookValuePerShare: number | null; currentRatio: number | null;
    earningsGrowth: number | null; revenueGrowth: number | null; totalDebt: number | null; profitMargin: number | null;
    operatingCashFlow: number | null; dividendYield: number | null; institutionalOwnership: number | null;
    institutionPositionChange: number | null; institutionReportDate: string | null; institutionHolderCount: number;
  };
  extended: {
    open: number | null; fiftyDayAverage: number | null; twoHundredDayAverage: number | null;
    priceToSales: number | null; enterpriseValue: number | null; enterpriseToRevenue: number | null;
    forwardEps: number | null; oneYearChange: number | null; returnOnAssets: number | null;
    grossMargin: number | null; ebitdaMargin: number | null; profitMargin: number | null;
    totalRevenue: number | null; ebitda: number | null; grossProfit: number | null;
    totalCash: number | null; totalDebt: number | null; currentRatio: number | null; quickRatio: number | null;
    revenueGrowth: number | null; earningsGrowth: number | null;
  };
  degraded?: boolean; quoteFallback?: boolean; fundamentalsAvailable?: boolean; fundamentalsFallback?: boolean;
  cache: { quote: CacheMetadata; fundamentals: CacheMetadata };
}
export interface StockAdvancedMarketData {
  source: 'Yahoo Finance'; yahooSymbol: string; updatedAt: string; enterpriseToEbitda: number | null; beta: number | null;
  institutionalOwnership: number | null; institutionCount: number | null; dividendYield: number | null; payoutRatio: number | null;
  insiderActivity: null | { period: string; buyCount: number; buyShares: number; sellCount: number; sellShares: number | null; netCount: number; netShares: number; netPercentInsiderShares: number | null };
  unavailable?: boolean; fallback?: boolean; betaBasis?: string | null; unavailableMetrics?: string[];
  cache: CacheMetadata;
}
export type FairValueMethodKey = 'JUSTIFIED_PB' | 'PEER_PB' | 'DDM' | 'PEER_PE' | 'PEER_EV_EBITDA' | 'EV_EBITDA_AVG' | 'DCF' | 'GRAHAM_NUMBER' | 'GRAHAM_GROWTH';
export type ValuationStockType = 'financial' | 'dividend-stable' | 'cyclical' | 'general';
export type ValuationConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export interface FairValueMethod {
  key: FairValueMethodKey; name: string; fairValue: number | null; bearValue: number | null; bullValue: number | null;
  bearNote?: string | null; bullNote?: string | null;
  description: string; note: string | null; referenceOnly: boolean; weight?: number;
}
export interface PeerCoverage {
  industryCachedPeers: number; sectorCachedPeers: number;
  pe: { usable: number; level: 'industry' | 'sector' } | null;
  pb: { usable: number; level: 'industry' | 'sector' } | null;
  evEbitda: { usable: number; level: 'industry' | 'sector' } | null;
}
export interface PeerPercentiles { p25: number; p50: number; p75: number; count: number; level: 'industry' | 'sector' }
export interface StockValuation {
  source: 'MarketLens calculation'; formulaVersion?: number; yahooSymbol: string | null; updatedAt: string; currency: string;
  currentPrice: number | null; statementFiscalYearEnd: string | null;
  classification: { type: ValuationStockType; sector: string | null; industry: string | null; known: boolean; basis: string };
  methods: FairValueMethod[];
  summary: {
    fairValueLow: number | null; fairValueHigh: number | null; fairValueMedian: number | null;
    bearValue: number | null; bearNote?: string | null; baseValue: number | null; bullValue: number | null; bullNote?: string | null;
    marginOfSafetyPercent: number; buyBelowPrice: number | null; upsidePercent: number | null; methodCount: number;
    confidence: ValuationConfidence; confidenceReasons: string[]; status: 'OK' | 'NOT_ENOUGH_DATA';
    weighting: Array<{ key: FairValueMethodKey; name: string; weight: number; weightShare: number }>;
  };
  reverseDcf?: { applicable: boolean; impliedGrowth: number | null; note: string };
  inputs?: {
    trailingEps: number | null; trailingEpsSource: string | null; trailingEpsReliable: boolean;
    growthRate: number | null; growthBasis: string | null; bookValuePerShare: number | null; roe: number | null;
    normalisedFreeCashFlow: number | null; normalisedFreeCashFlowYears: number | null;
    normalisedEbitda: number | null; normalisedEbitdaYears: number | null;
    dividendPerShare: number | null; dividendPerShareBasis: string | null;
    costOfEquity: number; costOfEquityBasis: string; discountRate: number; discountRateBasis: string; terminalGrowth: number; longTermGrowth?: number;
    peerSample: { pe: PeerPercentiles | null; pb: PeerPercentiles | null; evEbitda: PeerPercentiles | null };
  };
  peerCoverage?: PeerCoverage;
  assumptions?: { aaaBondYield: number; marginOfSafety: number; asOf?: string; riskFreeRate?: number; equityRiskPremium?: number; terminalGrowth?: number; longTermGrowth?: number };
  guidance: Array<{ stockType: string; method: string }>;
  notes: string[];
  unavailable: boolean;
  cache: CacheMetadata;
}
export type CorporateEventType = 'EARNINGS' | 'DIVIDEND' | 'MERGER' | 'BUYBACK' | 'BONUS' | 'SPLIT' | 'FUND_RAISE' | 'AGM' | 'BOARD_MEETING' | 'OTHER';
export interface CorporateEvent { _id: string; stock?: Stock; source: 'BSE' | 'YAHOO' | 'NSE'; bseCode?: string; securityName: string; eventType: CorporateEventType; eventTypes?: CorporateEventType[]; purpose: string; eventDate: string; status: 'SCHEDULED' | 'REVISED'; sourceUrl: string; dividendAmount?: number }
export interface CalendarFocus { date: string; events: CorporateEvent[]; total: number }
export type StrategyKey = 'DEFENSIVE_VALUE' | 'GROWTH_AT_VALUE' | 'ASSET_BARGAIN' | 'TOTAL_RETURN_VALUE' | 'QUALITY_COMPOUNDER' | 'CONSISTENT_COMPOUNDER';
export type StrategyStatus = 'PASS' | 'NEAR' | 'FAIL' | 'INSUFFICIENT_DATA';
export interface StrategyDefinition { key: StrategyKey; name: string; inspiredBy: string; description: string }
export interface StrategyCriterion { key: string; label: string; value: number | null; displayValue: string; target: string; passed: boolean | null; note?: string }
export interface StrategyScreenResult { _id: string; stock: Stock | string; strategy: StrategyKey; status: StrategyStatus; score: number; dataCompleteness: number; criteria: StrategyCriterion[]; source: 'Yahoo Finance'; yahooSymbol: string; asOf: string }
export interface StrategyScreenOverview {
  strategies: StrategyDefinition[];
  results: StrategyScreenResult[];
  counts: Array<{ _id: { strategy: StrategyKey; status: StrategyStatus }; count: number }>;
  coverage: { scannedStocks: number; totalStocks: number };
  lastUpdated: string | null;
}
export type QuantEngineKey = 'MEAN_REVERSION' | 'MULTI_FACTOR' | 'TREND_BREAKOUT' | 'SMART_MONEY' | 'ML_ENSEMBLE';
export type QuantSignal = 'STRONG_BUY' | 'BUY' | 'HOLD' | 'SELL' | 'STRONG_SELL' | 'INSUFFICIENT_DATA';
export interface QuantMetric { key: string; label: string; value: number | null; displayValue: string; interpretation: string }
export interface QuantEngineResult { key: QuantEngineKey; name: string; focus: string; signal: QuantSignal; score: number; confidence: number; metrics: QuantMetric[]; evidence: string[]; limitations: string[] }
export interface QuantSignalResult {
  _id: string; stock: Stock | string; engines: QuantEngineResult[];
  meta: { signal: QuantSignal; score: number; confidence: number; regime: 'TRENDING' | 'RANGING' | 'MIXED'; weights: Array<{ engine: QuantEngineKey; weight: number }> };
  mlDiagnostics: { trainingSamples: number; validationSamples: number; validationAccuracy: number | null; positiveClassRate: number | null; horizonTradingDays: number; targetReturn: number };
  source: 'Yahoo Finance'; yahooSymbol: string; candleCount: number; latestCandleDate: string; asOf: string;
}
export interface QuantSignalOverview {
  engines: Array<{ key: QuantEngineKey | 'META'; name: string; description: string }>;
  results: QuantSignalResult[];
  engineCounts: Array<{ _id: { engine: QuantEngineKey; signal: QuantSignal }; count: number }>;
  metaCounts: Array<{ _id: QuantSignal; count: number }>;
  coverage: { scannedStocks: number; totalStocks: number };
  lastUpdated: string | null;
}
