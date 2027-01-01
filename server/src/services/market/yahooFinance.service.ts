import YahooFinance from 'yahoo-finance2';
import type { QuoteSummaryResult } from 'yahoo-finance2/modules/quoteSummary-iface';
import type { IStock } from '../../models/Stock.js';
import { MARKET_DATA_TTL, databaseFirstMarketData } from './marketDataCache.service.js';
import { textExplicitlyMentionsStock } from '../stock/normalization.service.js';
import { fetchYahooChartRaw, fetchYahooFundamentalsRaw, fetchYahooQuoteSummaryRaw, searchYahooNewsRaw } from './yahooRaw.service.js';
import { fetchNseInsiderActivity, fetchScreenerInstitutionalOwnership } from './indianMarketFallback.service.js';
import { extractOwnersStatementAmounts } from './fairValue.statement.js';
import {
  resolveAnnualStatementStandard,
  resolveCurrentMetricsStandard,
  type StatementAccountingStandard,
} from './accountingStandard.js';

const QUOTE_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const FUNDAMENTAL_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const STOCK_NEWS_CACHE_MS = 15 * 60 * 1000;
const DEGRADED_FALLBACK_TTL_MS = 5 * 60 * 1000;
const CRUMB_COOLDOWN_MS = 10 * 60 * 1000;
const CRUMB_URL_PATTERN = /\/v1\/test\/getcrumb/;
const COOKIE_URL_PATTERN = /fc\.yahoo\.com/;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const crumbRateLimitError = () => new Error('Failed to get crumb, status 429, statusText: Too Many Requests');
const isCrumbRateLimitError = (error: unknown) => /get crumb|status 429|too many requests/i.test(error instanceof Error ? error.message : String(error));
let crumbCooldownUntil = 0;

// Retry Yahoo rate limits with backoff. Switch the crumb host between attempts.
// When Yahoo blocks the crumb or cookie handshake, stop early and cool down so
// the server does not keep sending requests that will get 429 again.
const resilientFetch: typeof fetch = async (input, init) => {
  const requestedUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const crumbRequest = CRUMB_URL_PATTERN.test(requestedUrl);
  const cookieRequest = COOKIE_URL_PATTERN.test(requestedUrl);
  const handshakeRequest = crumbRequest || cookieRequest;
  if (handshakeRequest && Date.now() < crumbCooldownUntil) throw crumbRateLimitError();
  const maxAttempts = handshakeRequest ? 2 : 4;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const target = crumbRequest && attempt % 2 === 1
      ? requestedUrl.replace('https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com')
      : input;
    try {
      const response = await fetch(target, init);
      if (!RETRY_STATUSES.has(response.status)) return response;
      lastError = response.status === 429 ? crumbRateLimitError() : new Error(`Yahoo Finance request failed with status ${response.status}`);
      await response.arrayBuffer().catch(() => undefined);
      if (response.status === 429 && handshakeRequest) {
        crumbCooldownUntil = Date.now() + CRUMB_COOLDOWN_MS;
        throw lastError;
      }
    } catch (error) {
      lastError = error;
      if (Date.now() < crumbCooldownUntil) throw lastError;
    }
    if (attempt < maxAttempts - 1) await sleep(300 * 2 ** attempt + Math.floor(Math.random() * 200));
  }
  if (handshakeRequest) crumbCooldownUntil = Date.now() + CRUMB_COOLDOWN_MS;
  throw lastError instanceof Error ? lastError : new Error('Yahoo Finance request failed');
};

export const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'], fetch: resilientFetch });

const numberOrNull = (value: number | undefined) => Number.isFinite(value) ? value! : null;
type StatementRow = Record<string, unknown>;
const statementNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

export const yahooCandidates = (stock: Pick<IStock, 'symbol' | 'exchange'>) => {
  const symbol = stock.symbol.toUpperCase();
  if (symbol.endsWith('.NS') || symbol.endsWith('.BO')) return [symbol];
  return stock.exchange.toUpperCase() === 'BSE' ? [`${symbol}.BO`, `${symbol}.NS`] : [`${symbol}.NS`, `${symbol}.BO`];
};

export interface YahooStockNewsItem {
  id: string;
  title: string;
  url: string;
  publisher: string;
  publishedAt: Date;
  relatedTickers: string[];
}

const stockNewsCache = new Map<string, { expiresAt: number; items: YahooStockNewsItem[] }>();

export async function getYahooStockNews(stock: Pick<IStock, 'symbol' | 'companyName' | 'exchange' | 'aliases'>, limit = 12) {
  const safeLimit = Math.max(1, Math.min(Math.floor(limit), 30));
  const cacheKey = `${stock.exchange}:${stock.symbol}:${safeLimit}`;
  const cached = stockNewsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const candidateSymbols = yahooCandidates(stock);
  const searchQueries = [...candidateSymbols, stock.companyName];
  const canonicalCandidates = new Set(candidateSymbols.map((value) => value.toUpperCase()));
  let lastError: unknown;
  for (const query of searchQueries) {
    try {
      let rawItems: YahooStockNewsItem[];
      try {
        const result = await yahooFinance.search(query, {
          quotesCount: 0,
          newsCount: safeLimit * 2,
          enableFuzzyQuery: false,
        });
        rawItems = result.news.map((item) => ({
          id: item.uuid,
          title: item.title,
          url: item.link,
          publisher: item.publisher || 'Yahoo Finance',
          publishedAt: item.providerPublishTime,
          relatedTickers: item.relatedTickers || [],
        }));
      } catch (searchError) {
        console.warn(`Yahoo Finance search failed for ${query}; trying raw search endpoint:`, searchError instanceof Error ? searchError.message : searchError);
        rawItems = await searchYahooNewsRaw(query, safeLimit * 2);
      }
      const items = rawItems.filter((item) => {
        const exactRelatedTicker = item.relatedTickers.some((ticker) => canonicalCandidates.has(ticker.toUpperCase()));
        return exactRelatedTicker || textExplicitlyMentionsStock(item.title, stock);
      }).slice(0, safeLimit);
      if (items.length) {
        stockNewsCache.set(cacheKey, { expiresAt: Date.now() + STOCK_NEWS_CACHE_MS, items });
        return items;
      }
    } catch (error) { lastError = error; }
  }
  if (lastError) console.warn(`Yahoo Finance stock news failed for ${stock.symbol}:`, lastError instanceof Error ? lastError.message : lastError);
  stockNewsCache.set(cacheKey, { expiresAt: Date.now() + Math.min(STOCK_NEWS_CACHE_MS, 2 * 60 * 1000), items: [] });
  return [];
}

type MarketDataModule = 'price' | 'summaryDetail' | 'assetProfile' | 'defaultKeyStatistics' | 'financialData' | 'recommendationTrend' | 'majorHoldersBreakdown' | 'netSharePurchaseActivity' | 'institutionOwnership';

async function quoteSummaryWithFallback(stock: Pick<IStock, 'symbol' | 'exchange'>, modules: MarketDataModule[]) {
  if (Date.now() < crumbCooldownUntil) throw crumbRateLimitError();
  let lastError: unknown;
  for (const yahooSymbol of yahooCandidates(stock)) {
    try {
      const result = await yahooFinance.quoteSummary(yahooSymbol, { modules });
      return { yahooSymbol, result };
    } catch (error) {
      lastError = error;
      if (isCrumbRateLimitError(error)) break;
      // Second path: plain REST quoteSummary with a manual cookie + crumb handshake.
      try {
        const result = await fetchYahooQuoteSummaryRaw(yahooSymbol, modules) as unknown as QuoteSummaryResult;
        return { yahooSymbol, result };
      } catch (rawError) {
        lastError = rawError;
        if (isCrumbRateLimitError(rawError)) {
          crumbCooldownUntil = Date.now() + CRUMB_COOLDOWN_MS;
          break;
        }
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance data unavailable for ${stock.symbol}`);
}

async function loadQuoteFromSummary(stock: Pick<IStock, 'symbol' | 'exchange'>) {
    const { yahooSymbol, result } = await quoteSummaryWithFallback(stock, ['price', 'summaryDetail', 'assetProfile']);
    const price = result.price;
    const summary = result.summaryDetail;
    const profile = result.assetProfile;
    const sector = typeof profile?.sector === 'string' && profile.sector.trim() ? profile.sector.trim() : null;
    const industry = typeof profile?.industry === 'string' && profile.industry.trim() ? profile.industry.trim() : null;
    const currentPrice = price?.regularMarketPrice;
    const low = summary?.fiftyTwoWeekLow;
    const high = summary?.fiftyTwoWeekHigh;
    const rangePositionPercent = currentPrice != null && low != null && high != null && high > low
      ? Math.max(0, Math.min(100, (currentPrice - low) / (high - low) * 100))
      : null;
    const dayHigh = price?.regularMarketDayHigh;
    const dayLow = price?.regularMarketDayLow;
    const dayRangePositionPercent = currentPrice != null && dayLow != null && dayHigh != null && dayHigh > dayLow
      ? Math.max(0, Math.min(100, (currentPrice - dayLow) / (dayHigh - dayLow) * 100))
      : null;
    return {
      source: 'Yahoo Finance' as const, yahooSymbol, updatedAt: new Date().toISOString(),
      marketTime: price?.regularMarketTime?.toISOString() || null,
      exchangeDelayMinutes: price?.exchangeDataDelayedBy ?? null,
      currency: price?.currency || summary?.currency || 'INR', currentPrice: numberOrNull(currentPrice),
      previousClose: numberOrNull(price?.regularMarketPreviousClose ?? summary?.previousClose),
      change: numberOrNull(price?.regularMarketChange), changePercent: numberOrNull(price?.regularMarketChangePercent),
      fiftyTwoWeekLow: numberOrNull(low), fiftyTwoWeekHigh: numberOrNull(high), rangePositionPercent,
      dayHigh: numberOrNull(dayHigh), dayLow: numberOrNull(dayLow), dayRangePositionPercent,
      volume: numberOrNull(price?.regularMarketVolume), averageVolume: numberOrNull(summary?.averageVolume),
      trailingPE: numberOrNull(summary?.trailingPE), marketCap: numberOrNull(summary?.marketCap ?? price?.marketCap),
      sector, industry,
      quoteFallback: false,
    };
}

interface ChartSeriesMeta {
  currency?: string;
  regularMarketPrice?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  fiftyTwoWeekLow?: number;
  fiftyTwoWeekHigh?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  regularMarketTime?: Date;
}

interface ChartSeriesQuote {
  date: Date;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  adjclose: number | null;
}

// Uses yahoo-finance2 first and a plain fetch to Yahoo's /v8/finance/chart endpoint second.
// The plain endpoint needs no crumb, so prices still load when the crumb is blocked.
async function loadChartSeries(
  yahooSymbol: string,
  period1: Date,
  period2: Date,
  interval: '1d',
): Promise<{ meta: ChartSeriesMeta; quotes: ChartSeriesQuote[] }> {
  try {
    const chart = await yahooFinance.chart(yahooSymbol, { period1, period2, interval, return: 'array' });
    const meta = chart.meta;
    return {
      meta: {
        currency: meta.currency,
        regularMarketPrice: meta.regularMarketPrice ?? undefined,
        chartPreviousClose: meta.chartPreviousClose ?? undefined,
        previousClose: meta.previousClose ?? undefined,
        fiftyTwoWeekLow: meta.fiftyTwoWeekLow ?? undefined,
        fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh ?? undefined,
        regularMarketDayHigh: meta.regularMarketDayHigh ?? undefined,
        regularMarketDayLow: meta.regularMarketDayLow ?? undefined,
        regularMarketVolume: meta.regularMarketVolume ?? undefined,
        regularMarketTime: meta.regularMarketTime ? new Date(meta.regularMarketTime) : undefined,
      },
      quotes: chart.quotes.map((quote) => ({
        date: quote.date,
        open: quote.open ?? null,
        high: quote.high ?? null,
        low: quote.low ?? null,
        close: quote.close ?? null,
        volume: quote.volume ?? null,
        adjclose: quote.adjclose ?? null,
      })),
    };
  } catch (error) {
    console.warn(`Yahoo Finance chart failed for ${yahooSymbol}; trying raw chart endpoint:`, error instanceof Error ? error.message : error);
    const raw = await fetchYahooChartRaw(yahooSymbol, { period1, period2, interval });
    return {
      meta: {
        currency: raw.meta.currency,
        regularMarketPrice: raw.meta.regularMarketPrice,
        chartPreviousClose: raw.meta.chartPreviousClose,
        previousClose: raw.meta.previousClose,
        fiftyTwoWeekLow: raw.meta.fiftyTwoWeekLow,
        fiftyTwoWeekHigh: raw.meta.fiftyTwoWeekHigh,
        regularMarketDayHigh: raw.meta.regularMarketDayHigh,
        regularMarketDayLow: raw.meta.regularMarketDayLow,
        regularMarketVolume: raw.meta.regularMarketVolume,
        regularMarketTime: typeof raw.meta.regularMarketTime === 'number' ? new Date(raw.meta.regularMarketTime * 1000) : undefined,
      },
      quotes: raw.quotes,
    };
  }
}

async function chartQuoteFallback(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  let lastError: unknown;
  for (const yahooSymbol of yahooCandidates(stock)) {
    try {
      // 7-day window: the last trading day may be more than 24 hours back after a holiday.
      const { meta } = await loadChartSeries(yahooSymbol, new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), new Date(), '1d');
      const currentPrice = numberOrNull(meta.regularMarketPrice ?? undefined);
      const previousClose = numberOrNull(meta.chartPreviousClose ?? meta.previousClose);
      const low = numberOrNull(meta.fiftyTwoWeekLow);
      const high = numberOrNull(meta.fiftyTwoWeekHigh);
      const dayHigh = numberOrNull(meta.regularMarketDayHigh);
      const dayLow = numberOrNull(meta.regularMarketDayLow);
      const change = currentPrice != null && previousClose != null ? currentPrice - previousClose : null;
      const changePercent = currentPrice != null && previousClose ? (currentPrice - previousClose) / previousClose : null;
      const rangePositionPercent = currentPrice != null && low != null && high != null && high > low
        ? Math.max(0, Math.min(100, (currentPrice - low) / (high - low) * 100)) : null;
      const dayRangePositionPercent = currentPrice != null && dayLow != null && dayHigh != null && dayHigh > dayLow
        ? Math.max(0, Math.min(100, (currentPrice - dayLow) / (dayHigh - dayLow) * 100)) : null;
      return {
        source: 'Yahoo Finance' as const, yahooSymbol, updatedAt: new Date().toISOString(),
        marketTime: meta.regularMarketTime ? new Date(meta.regularMarketTime).toISOString() : null,
        exchangeDelayMinutes: null as number | null,
        currency: meta.currency || 'INR', currentPrice, previousClose, change, changePercent,
        fiftyTwoWeekLow: low, fiftyTwoWeekHigh: high, rangePositionPercent,
        dayHigh, dayLow, dayRangePositionPercent,
        volume: numberOrNull(meta.regularMarketVolume), averageVolume: null as number | null,
        trailingPE: null as number | null, marketCap: null as number | null,
        sector: null as string | null, industry: null as string | null,
        quoteFallback: true,
      };
    } catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance data unavailable for ${stock.symbol}`);
}

function emptyFundamentals() {
  return {
    source: 'Yahoo Finance' as const, yahooSymbol: null as string | null, updatedAt: new Date().toISOString(),
    unavailable: true, fallback: false, sharesOutstanding: null as number | null, dividendPerShare: null as number | null,
    currency: 'INR', forwardPE: null as number | null,
    analystTarget: { mean: null as number | null, median: null as number | null, low: null as number | null, high: null as number | null, analystCount: null as number | null },
    yahooRecommendation: { key: null as string | null, mean: null as number | null, trend: null },
    quality: { returnOnEquity: null as number | null, debtToEquityRatio: null as number | null, freeCashFlow: null as number | null, operatingMargin: null as number | null, pegRatio: null as number | null },
    screening: {
      priceToBook: null as number | null, trailingEps: null as number | null, bookValuePerShare: null as number | null,
      currentRatio: null as number | null, earningsGrowth: null as number | null, revenueGrowth: null as number | null,
      totalDebt: null as number | null, profitMargin: null as number | null, operatingCashFlow: null as number | null,
      dividendYield: null as number | null, institutionalOwnership: null as number | null, institutionPositionChange: null as number | null,
      institutionReportDate: null as string | null, institutionHolderCount: 0,
    },
    extended: emptyExtendedFundamentals(),
  };
}

// Extra Yahoo fundamentals shown on the stock page. Money values are in the
// trading currency; ratios and growth values are decimals.
function emptyExtendedFundamentals() {
  return {
    open: null as number | null, fiftyDayAverage: null as number | null, twoHundredDayAverage: null as number | null,
    priceToSales: null as number | null, enterpriseValue: null as number | null, enterpriseToRevenue: null as number | null,
    forwardEps: null as number | null, oneYearChange: null as number | null,
    returnOnAssets: null as number | null, grossMargin: null as number | null, ebitdaMargin: null as number | null, profitMargin: null as number | null,
    totalRevenue: null as number | null, ebitda: null as number | null, grossProfit: null as number | null,
    totalCash: null as number | null, totalDebt: null as number | null,
    currentRatio: null as number | null, quickRatio: null as number | null,
    revenueGrowth: null as number | null, earningsGrowth: null as number | null,
  };
}

async function loadFundamentalsFromSummary(stock: Pick<IStock, 'symbol' | 'exchange'>) {
    const { yahooSymbol, result } = await quoteSummaryWithFallback(stock, [
      'summaryDetail', 'defaultKeyStatistics', 'financialData', 'recommendationTrend', 'majorHoldersBreakdown', 'institutionOwnership',
    ]);
    const summary = result.summaryDetail;
    const statistics = result.defaultKeyStatistics;
    const financial = result.financialData;
    // financialData values use financialCurrency, which can differ from the
    // trading currency used by the quote (for example USD statements for INFY).
    const tradingCurrency = (summary?.currency || 'INR').toUpperCase();
    const financialCurrency = financial?.financialCurrency ? String(financial.financialCurrency).toUpperCase() : tradingCurrency;
    const financialRate = financialCurrency === tradingCurrency ? 1 : await inrRateFor(financialCurrency);
    const money = (value: number | null | undefined) => {
      const parsed = typeof value === 'number' && Number.isFinite(value) ? value : null;
      return parsed == null ? null : parsed * financialRate;
    };
    const target = financial?.targetMeanPrice;
    const trend = result.recommendationTrend?.trend.find((item) => item.period === '0m') || result.recommendationTrend?.trend[0] || null;
    const ownership = result.institutionOwnership?.ownershipList || [];
    const ownershipChanges = ownership.map((holder) => {
      const previous = holder.pctChange != null && holder.pctChange > -1 ? holder.position / (1 + holder.pctChange) : null;
      return previous != null && previous > 0 ? { current: holder.position, previous } : null;
    }).filter((item): item is { current: number; previous: number } => item != null);
    const currentInstitutionPositions = ownershipChanges.reduce((sum, item) => sum + item.current, 0);
    const previousInstitutionPositions = ownershipChanges.reduce((sum, item) => sum + item.previous, 0);

    return {
      source: 'Yahoo Finance' as const, yahooSymbol, updatedAt: new Date().toISOString(),
      currency: tradingCurrency,
      forwardPE: numberOrNull(summary?.forwardPE ?? statistics?.forwardPE),
      analystTarget: {
        mean: numberOrNull(target), median: numberOrNull(financial?.targetMedianPrice),
        low: numberOrNull(financial?.targetLowPrice), high: numberOrNull(financial?.targetHighPrice),
        analystCount: numberOrNull(financial?.numberOfAnalystOpinions),
      },
      yahooRecommendation: {
        key: financial?.recommendationKey || null,
        mean: numberOrNull(financial?.recommendationMean),
        trend: trend ? { period: trend.period, strongBuy: trend.strongBuy, buy: trend.buy, hold: trend.hold, sell: trend.sell, strongSell: trend.strongSell } : null,
      },
      quality: {
        returnOnEquity: numberOrNull(financial?.returnOnEquity),
        debtToEquityRatio: financial?.debtToEquity != null ? financial.debtToEquity / 100 : null,
        freeCashFlow: money(financial?.freeCashflow),
        operatingMargin: numberOrNull(financial?.operatingMargins),
        pegRatio: numberOrNull(statistics?.pegRatio),
      },
      fallback: false,
      sharesOutstanding: null as number | null,
      dividendPerShare: null as number | null,
      screening: {
        priceToBook: numberOrNull(statistics?.priceToBook),
        trailingEps: numberOrNull(statistics?.trailingEps),
        bookValuePerShare: numberOrNull(statistics?.bookValue),
        currentRatio: numberOrNull(financial?.currentRatio),
        earningsGrowth: numberOrNull(financial?.earningsGrowth),
        revenueGrowth: numberOrNull(financial?.revenueGrowth),
        totalDebt: money(financial?.totalDebt),
        profitMargin: numberOrNull(financial?.profitMargins),
        operatingCashFlow: money(financial?.operatingCashflow),
        dividendYield: numberOrNull(summary?.dividendYield),
        institutionalOwnership: numberOrNull(result.majorHoldersBreakdown?.institutionsPercentHeld),
        institutionPositionChange: previousInstitutionPositions > 0 ? (currentInstitutionPositions - previousInstitutionPositions) / previousInstitutionPositions : null,
        institutionReportDate: ownership[0]?.reportDate?.toISOString() || null,
        institutionHolderCount: ownership.length,
      },
      extended: {
        open: numberOrNull(summary?.open),
        fiftyDayAverage: numberOrNull(summary?.fiftyDayAverage),
        twoHundredDayAverage: numberOrNull(summary?.twoHundredDayAverage),
        priceToSales: numberOrNull(summary?.priceToSalesTrailing12Months),
        // Yahoo returns enterprise value in the trading currency, not financialCurrency.
        enterpriseValue: numberOrNull(statistics?.enterpriseValue),
        enterpriseToRevenue: numberOrNull(statistics?.enterpriseToRevenue),
        forwardEps: numberOrNull(statistics?.forwardEps),
        oneYearChange: numberOrNull(statistics?.['52WeekChange']),
        returnOnAssets: numberOrNull(financial?.returnOnAssets),
        grossMargin: numberOrNull(financial?.grossMargins),
        ebitdaMargin: numberOrNull(financial?.ebitdaMargins),
        profitMargin: numberOrNull(financial?.profitMargins),
        totalRevenue: money(financial?.totalRevenue),
        ebitda: money(financial?.ebitda),
        grossProfit: money(financial?.grossProfits),
        totalCash: money(financial?.totalCash),
        totalDebt: money(financial?.totalDebt),
        currentRatio: numberOrNull(financial?.currentRatio),
        quickRatio: numberOrNull(financial?.quickRatio),
        revenueGrowth: numberOrNull(financial?.revenueGrowth),
        earningsGrowth: numberOrNull(financial?.earningsGrowth),
      },
      unavailable: false,
    };
}

const YAHOO_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

async function statementCurrencyFor(yahooSymbol: string, period1: Date, period2: Date) {
  try {
    const params = new URLSearchParams({
      symbol: yahooSymbol,
      type: 'annualNetIncome',
      period1: String(Math.floor(period1.getTime() / 1000)),
      period2: String(Math.floor(period2.getTime() / 1000)),
    });
    const response = await resilientFetch(`https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(yahooSymbol)}?${params}`, {
      headers: { 'User-Agent': YAHOO_USER_AGENT },
    });
    if (!response.ok) return null;
    const body = await response.json() as { timeseries?: { result?: Array<Record<string, unknown>> } };
    const rows = body.timeseries?.result?.[0]?.annualNetIncome as Array<{ currencyCode?: string }> | undefined;
    const currency = [...(rows || [])].reverse().find((row) => typeof row.currencyCode === 'string')?.currencyCode;
    return currency ? currency.toUpperCase() : null;
  } catch { return null; }
}

async function inrRateFor(currency: string) {
  if (currency === 'INR') return 1;
  const chart = await loadChartSeries(`${currency}INR=X`, new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), new Date(), '1d');
  const rate = statementNumber(chart.meta.regularMarketPrice ?? undefined);
  if (rate == null || rate <= 0) throw new Error(`No INR conversion rate for ${currency}`);
  return rate;
}

// Reads annual statements from yahoo-finance2 first, then from a plain fetch
// to the same endpoint. That endpoint needs no crumb.
async function loadStatementRows(yahooSymbol: string, period1: Date, period2: Date): Promise<StatementRow[]> {
  try {
    return await yahooFinance.fundamentalsTimeSeries(yahooSymbol, {
      period1,
      period2,
      type: 'annual',
      module: 'all',
      merge: true,
    }) as unknown as StatementRow[];
  } catch (error) {
    console.warn(`Yahoo Finance statement library call failed for ${yahooSymbol}; trying raw statements endpoint:`, error instanceof Error ? error.message : error);
    return await fetchYahooFundamentalsRaw(yahooSymbol, { period1, period2, type: 'annual' });
  }
}

// Yahoo's statement endpoint does not need a crumb. It fills fundamentals
// when the quoteSummary crumb endpoint is rate limited.
async function loadAnnualStatement(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  let lastError: unknown;
  for (const yahooSymbol of yahooCandidates(stock)) {
    try {
      const period1 = new Date(new Date().getFullYear() - 11, 0, 1);
      const period2 = new Date();
      const raw = await loadStatementRows(yahooSymbol, period1, period2);
      const rows = raw.map((row) => ({
        date: row.date instanceof Date ? row.date : new Date(String(row.date)),
        row,
      })).filter(({ date, row }) => Number.isFinite(date.getTime()) && [
        row.totalRevenue, row.operatingRevenue, row.netIncome, row.stockholdersEquity, row.ordinarySharesNumber,
      ].some((value) => statementNumber(value) != null))
        .sort((a, b) => a.date.getTime() - b.date.getTime());
      const latest = rows.at(-1);
      if (!latest) throw new Error(`No annual statements available for ${yahooSymbol}`);
      const rowCurrency = rows.map(({ row }) => typeof row.currencyCode === 'string' ? row.currencyCode.toUpperCase() : null).find(Boolean) ?? null;
      const statementCurrency = rowCurrency ?? await statementCurrencyFor(yahooSymbol, period1, period2) ?? 'INR';
      const inrRate = await inrRateFor(statementCurrency);
      const money = (value: unknown) => {
        const parsed = statementNumber(value);
        return parsed == null ? null : parsed * inrRate;
      };
      return {
        yahooSymbol,
        fiscalYearEnd: latest.date,
        current: latest.row,
        previous: rows.length > 1 ? rows.at(-2)!.row : null,
        money,
      };
    } catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance statements unavailable for ${stock.symbol}`);
}

export interface ValuationYear {
  date: Date;
  // Accounting standard of this annual statement row.
  accountingStandard: StatementAccountingStandard;
  revenue: number | null;
  netIncome: number | null;
  freeCashFlow: number | null;
  totalDebt: number | null;
  cash: number | null;
  shares: number | null;
  // Equity attributable to owners of the parent (excludes minority interest).
  equity: number | null;
  // Equity including minority interest, when reported.
  equityIncludingMinority?: number | null;
  // Non-controlling (minority) interest, when reported.
  minorityInterest?: number | null;
  // Profit before minority interest, when reported.
  profitIncludingMinority?: number | null;
  // Profit attributable to minority interest, when reported.
  minorityProfit?: number | null;
  interestExpense: number | null;
  pretaxIncome: number | null;
  taxProvision: number | null;
  ebitda: number | null;
  dividendPerShare: number | null;
}

// Annual statement rows converted to INR, used by the fair value estimates.
export async function loadValuationHistory(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  let lastError: unknown;
  for (const yahooSymbol of yahooCandidates(stock)) {
    try {
      const period1 = new Date(new Date().getFullYear() - 11, 0, 1);
      const period2 = new Date();
      const raw = await loadStatementRows(yahooSymbol, period1, period2);
      const rowCurrency = raw.map((row) => typeof row.currencyCode === 'string' ? row.currencyCode.toUpperCase() : null).find(Boolean) ?? null;
      const currency = rowCurrency ?? await statementCurrencyFor(yahooSymbol, period1, period2) ?? 'INR';
      const inrRate = await inrRateFor(currency);
      const money = (value: unknown) => {
        const parsed = statementNumber(value);
        return parsed == null ? null : parsed * inrRate;
      };
      const accountingStandard = resolveAnnualStatementStandard(yahooSymbol);
      const years = raw.map((row): ValuationYear | null => {
        const date = row.date instanceof Date ? row.date : new Date(String(row.date));
        if (!Number.isFinite(date.getTime())) return null;
        const owners = extractOwnersStatementAmounts(row, money, accountingStandard);
        const shares = owners.shares;
        const operatingCashFlow = money(row.operatingCashFlow);
        const capitalExpenditure = money(row.capitalExpenditure);
        const year: ValuationYear = {
          date,
          accountingStandard: owners.accountingStandard,
          revenue: money(row.totalRevenue) ?? money(row.operatingRevenue),
          netIncome: owners.profitToOwners,
          freeCashFlow: money(row.freeCashFlow) ?? (operatingCashFlow != null && capitalExpenditure != null ? operatingCashFlow + capitalExpenditure : null),
          totalDebt: money(row.totalDebt),
          cash: money(row.cashCashEquivalentsAndShortTermInvestments) ?? money(row.cashAndCashEquivalents),
          shares,
          equity: owners.ownersEquity,
          equityIncludingMinority: owners.equityIncludingMinority,
          minorityInterest: owners.minorityInterest,
          profitIncludingMinority: owners.profitIncludingMinority,
          minorityProfit: owners.minorityProfit,
          interestExpense: money(row.interestExpense),
          pretaxIncome: money(row.pretaxIncome),
          taxProvision: money(row.taxProvision),
          ebitda: money(row.normalizedEBITDA) ?? money(row.EBITDA) ?? (money(row.EBIT ?? row.operatingIncome) != null && money(row.depreciationAndAmortization ?? row.reconciledDepreciation) != null
            ? money(row.EBIT ?? row.operatingIncome)! + money(row.depreciationAndAmortization ?? row.reconciledDepreciation)!
            : null),
          dividendPerShare: money(row.dividendPerShare) ?? (shares != null && shares > 0 && (money(row.cashDividendsPaid) ?? money(row.commonStockDividendPaid)) != null
            ? Math.abs((money(row.cashDividendsPaid) ?? money(row.commonStockDividendPaid))!) / shares
            : null),
        };
        return [year.revenue, year.netIncome, year.freeCashFlow, year.equity].some((value) => value != null) ? year : null;
      }).filter((year): year is ValuationYear => year != null)
        .sort((a, b) => a.date.getTime() - b.date.getTime());
      if (years.length === 0) throw new Error(`No annual statements available for ${yahooSymbol}`);
      return { yahooSymbol, currency, years, accountingStandard };
    } catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance statements unavailable for ${stock.symbol}`);
}

async function loadStatementFundamentals(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  const { yahooSymbol, fiscalYearEnd, current, previous, money } = await loadAnnualStatement(stock);
  const shares = statementNumber(current.ordinarySharesNumber) ?? statementNumber(current.shareIssued);
  const equity = money(current.stockholdersEquity) ?? money(current.commonStockEquity);
  const revenue = money(current.totalRevenue) ?? money(current.operatingRevenue);
  const previousRevenue = previous ? (money(previous.totalRevenue) ?? money(previous.operatingRevenue)) : null;
  const netIncome = money(current.netIncomeCommonStockholders) ?? money(current.netIncome);
  const previousNetIncome = previous ? (money(previous.netIncomeCommonStockholders) ?? money(previous.netIncome)) : null;
  const operatingIncome = money(current.operatingIncome);
  const totalDebt = money(current.totalDebt);
  const currentAssets = money(current.currentAssets);
  const currentLiabilities = money(current.currentLiabilities);
  const operatingCashFlow = money(current.operatingCashFlow);
  const capitalExpenditure = money(current.capitalExpenditure);
  const freeCashFlow = money(current.freeCashFlow) ?? (operatingCashFlow != null && capitalExpenditure != null ? operatingCashFlow + capitalExpenditure : null);
  const positiveShares = shares != null && shares > 0 ? shares : null;
  const trailingEps = positiveShares && netIncome != null ? netIncome / positiveShares : null;
  const bookValuePerShare = positiveShares && equity != null ? equity / positiveShares : null;
  const returnOnEquity = equity != null && equity > 0 && netIncome != null ? netIncome / equity : null;
  const debtToEquityRatio = equity != null && equity > 0 && totalDebt != null ? totalDebt / equity : null;
  const operatingMargin = revenue != null && revenue > 0 && operatingIncome != null && operatingIncome > 0 ? operatingIncome / revenue : null;
  const profitMargin = revenue != null && revenue > 0 && netIncome != null ? netIncome / revenue : null;
  const currentRatio = currentAssets != null && currentLiabilities != null && currentLiabilities > 0 ? currentAssets / currentLiabilities : null;
  const earningsGrowth = previousNetIncome != null && previousNetIncome > 0 && netIncome != null ? netIncome / previousNetIncome - 1 : null;
  const revenueGrowth = previousRevenue != null && previousRevenue > 0 && revenue != null ? revenue / previousRevenue - 1 : null;
  const dividendsPaid = money(current.cashDividendsPaid) ?? money(current.commonStockDividendPaid);
  const dividendPerShare = money(current.dividendPerShare) ?? (positiveShares != null && dividendsPaid != null ? Math.abs(dividendsPaid) / positiveShares : null);
  const totalCash = money(current.cashCashEquivalentsAndShortTermInvestments) ?? money(current.cashAndCashEquivalents);
  const grossProfit = money(current.grossProfit);
  const depreciation = money(current.depreciationAndAmortization);
  const ebitda = money(current.normalizedEBITDA) ?? (operatingIncome != null && depreciation != null ? operatingIncome + depreciation : null);
  const totalAssets = money(current.totalAssets);
  const inventory = money(current.inventory);
  const quickRatio = currentAssets != null && currentLiabilities != null && currentLiabilities > 0
    ? (currentAssets - (inventory ?? 0)) / currentLiabilities
    : null;
  return {
    source: 'Yahoo Finance' as const,
    yahooSymbol,
    updatedAt: new Date().toISOString(),
    unavailable: false,
    fallback: true,
    statementFiscalYearEnd: fiscalYearEnd.toISOString(),
    sharesOutstanding: positiveShares,
    dividendPerShare,
    currency: 'INR',
    forwardPE: null as number | null,
    analystTarget: { mean: null as number | null, median: null as number | null, low: null as number | null, high: null as number | null, analystCount: null as number | null },
    yahooRecommendation: { key: null as string | null, mean: null as number | null, trend: null },
    quality: {
      returnOnEquity, debtToEquityRatio, freeCashFlow, operatingMargin,
      pegRatio: null as number | null,
    },
    screening: {
      priceToBook: null as number | null,
      trailingEps,
      bookValuePerShare,
      currentRatio,
      earningsGrowth,
      revenueGrowth,
      totalDebt,
      profitMargin,
      operatingCashFlow,
      dividendYield: null as number | null,
      institutionalOwnership: null as number | null,
      institutionPositionChange: null as number | null,
      institutionReportDate: null as string | null,
      institutionHolderCount: 0,
    },
    extended: {
      open: null as number | null, fiftyDayAverage: null as number | null, twoHundredDayAverage: null as number | null,
      priceToSales: null as number | null, enterpriseValue: null as number | null, enterpriseToRevenue: null as number | null,
      forwardEps: null as number | null, oneYearChange: null as number | null,
      returnOnAssets: totalAssets != null && totalAssets > 0 && netIncome != null ? netIncome / totalAssets : null,
      grossMargin: revenue != null && revenue > 0 && grossProfit != null ? grossProfit / revenue : null,
      ebitdaMargin: revenue != null && revenue > 0 && ebitda != null ? ebitda / revenue : null,
      profitMargin, totalRevenue: revenue, ebitda, grossProfit, totalCash, totalDebt,
      currentRatio, quickRatio, revenueGrowth, earningsGrowth,
    },
  };
}

// Current snapshot for the Level 3 peer method: industry plus the per-share
// values and multiples on the current basis.
export interface YahooPeerTargetSnapshot {
  yahooSymbol: string;
  accountingStandard: StatementAccountingStandard;
  sector: string | null;
  industry: string | null;
  currency: string;
  currentPrice: number | null;
  trailingPE: number | null;
  trailingEps: number | null;
  priceToBook: number | null;
  bookValuePerShare: number | null;
  marketCap: number | null;
}

export async function loadYahooPeerTarget(stock: Pick<IStock, 'symbol' | 'exchange'>): Promise<YahooPeerTargetSnapshot> {
  const { yahooSymbol, result } = await quoteSummaryWithFallback(stock, ['price', 'assetProfile', 'summaryDetail', 'defaultKeyStatistics', 'financialData']);
  const price = result.price;
  const profile = result.assetProfile;
  const summary = result.summaryDetail;
  const statistics = result.defaultKeyStatistics;
  const financial = result.financialData;
  const sector = typeof profile?.sector === 'string' && profile.sector.trim() ? profile.sector.trim() : null;
  const industry = typeof profile?.industry === 'string' && profile.industry.trim() ? profile.industry.trim() : null;
  const currency = String(price?.currency || summary?.currency || financial?.financialCurrency || 'INR').toUpperCase();
  const currentPrice = numberOrNull(price?.regularMarketPrice ?? financial?.currentPrice);
  const sharesOutstanding = numberOrNull(statistics?.sharesOutstanding);
  const marketCap = numberOrNull(price?.marketCap ?? summary?.marketCap)
    ?? (currentPrice != null && sharesOutstanding != null && sharesOutstanding > 0 ? currentPrice * sharesOutstanding : null);
  const trailingPE = numberOrNull(summary?.trailingPE);
  const priceToBook = numberOrNull(statistics?.priceToBook);
  const reportedEps = numberOrNull(statistics?.trailingEps);
  const reportedBookValue = numberOrNull(statistics?.bookValue);
  const trailingEps = reportedEps ?? (currentPrice != null && trailingPE != null && trailingPE > 0 ? currentPrice / trailingPE : null);
  const bookValuePerShare = reportedBookValue ?? (currentPrice != null && priceToBook != null && priceToBook > 0 ? currentPrice / priceToBook : null);
  return {
    yahooSymbol,
    accountingStandard: resolveCurrentMetricsStandard(yahooSymbol),
    sector,
    industry,
    currency,
    currentPrice,
    trailingPE,
    trailingEps,
    priceToBook,
    bookValuePerShare,
    marketCap,
  };
}

export async function getCoreMarketData(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  const quotePromise = databaseFirstMarketData(stock, 'QUOTE', async () => {
    try {
      return await loadQuoteFromSummary(stock);
    } catch (error) {
      console.warn(`Yahoo Finance quote summary failed for ${stock.symbol}; trying chart fallback:`, error instanceof Error ? error.message : error);
      return await chartQuoteFallback(stock);
    }
  }, QUOTE_MAX_STALE_MS, (data) => data.quoteFallback ? DEGRADED_FALLBACK_TTL_MS : MARKET_DATA_TTL.QUOTE);

  const fundamentalsPromise = databaseFirstMarketData(stock, 'FUNDAMENTALS', async () => {
    try {
      return await loadFundamentalsFromSummary(stock);
    } catch (error) {
      console.warn(`Yahoo Finance fundamentals failed for ${stock.symbol}; trying statement fallback:`, error instanceof Error ? error.message : error);
      try {
        return await loadStatementFundamentals(stock);
      } catch (fallbackError) {
        console.warn(`Yahoo Finance statement fallback failed for ${stock.symbol}; returning limited data:`, fallbackError instanceof Error ? fallbackError.message : fallbackError);
        return emptyFundamentals();
      }
    }
  }, FUNDAMENTAL_MAX_STALE_MS, (data) => data.unavailable ? DEGRADED_FALLBACK_TTL_MS : MARKET_DATA_TTL.FUNDAMENTALS);

  const [quote, fundamentals] = await Promise.all([quotePromise, fundamentalsPromise]);
  const price = quote.currentPrice;
  const trailingPE = quote.trailingPE ?? (price != null && fundamentals.screening.trailingEps != null && fundamentals.screening.trailingEps > 0 ? price / fundamentals.screening.trailingEps : null);
  const marketCap = quote.marketCap ?? (price != null && fundamentals.sharesOutstanding != null ? price * fundamentals.sharesOutstanding : null);
  const bookValuePerShare = fundamentals.screening.bookValuePerShare;
  const priceToBook = fundamentals.fallback && price != null && bookValuePerShare != null && bookValuePerShare > 0
    ? price / bookValuePerShare
    : fundamentals.screening.priceToBook;
  const dividendYield = fundamentals.fallback && price != null && fundamentals.dividendPerShare != null
    ? fundamentals.dividendPerShare / price
    : fundamentals.screening.dividendYield;
  const growth = fundamentals.screening.earningsGrowth;
  // Forward P/E from Yahoo when available. When the crumb is blocked, estimate it
  // from trailing EPS and the latest annual earnings growth (capped at 20%).
  const trailingEps = fundamentals.screening.trailingEps;
  const forwardGrowth = growth != null && growth > 0 ? Math.min(growth, 0.2) : null;
  const estimatedForwardPE = price != null && trailingEps != null && trailingEps > 0 && forwardGrowth != null
    ? price / (trailingEps * (1 + forwardGrowth))
    : null;
  const forwardPE = fundamentals.forwardPE ?? estimatedForwardPE;
  const forwardPEBasis = fundamentals.forwardPE != null
    ? 'Yahoo analyst estimate'
    : estimatedForwardPE != null && forwardGrowth != null
      ? `Estimated from ${(forwardGrowth * 100).toFixed(1)}% annual earnings growth`
      : null;
  const pegRatio = fundamentals.quality.pegRatio ?? (trailingPE != null && trailingPE > 0 && growth != null && growth > 0 ? trailingPE / (growth * 100) : null);
  const target = fundamentals.analystTarget.mean;
  const targetUpsidePercent = price && target != null ? (target - price) / price * 100 : null;
  // Yahoo's priceToSales and enterpriseToRevenue can mix trading and statement
  // currencies. Compute both from the converted totals when possible.
  const totalRevenue = fundamentals.extended.totalRevenue;
  const extendedPriceToSales = marketCap != null && totalRevenue != null && totalRevenue > 0
    ? marketCap / totalRevenue
    : fundamentals.extended.priceToSales;
  const extendedEnterpriseToRevenue = fundamentals.extended.enterpriseValue != null && totalRevenue != null && totalRevenue > 0
    ? fundamentals.extended.enterpriseValue / totalRevenue
    : fundamentals.extended.enterpriseToRevenue;
  return {
    ...quote,
    trailingPE,
    marketCap,
    currency: quote.currency || fundamentals.currency,
    forwardPE,
    forwardPEBasis,
    analystTarget: { ...fundamentals.analystTarget, upsidePercent: targetUpsidePercent },
    yahooRecommendation: fundamentals.yahooRecommendation,
    quality: { ...fundamentals.quality, pegRatio },
    screening: { ...fundamentals.screening, priceToBook, dividendYield },
    extended: { ...fundamentals.extended, priceToSales: extendedPriceToSales, enterpriseToRevenue: extendedEnterpriseToRevenue },
    degraded: Boolean(fundamentals.unavailable) || price == null,
    quoteFallback: Boolean(quote.quoteFallback),
    fundamentalsAvailable: !fundamentals.unavailable,
    fundamentalsFallback: Boolean(fundamentals.fallback),
    cache: { quote: quote.cache, fundamentals: fundamentals.cache },
  };
}

export interface DailyMarketCandle { date: string; open: number; high: number; low: number; close: number; volume: number }

export async function getDailyMarketHistory(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  return databaseFirstMarketData(stock, 'DAILY_CHART', async () => {
    let lastError: unknown;
    for (const yahooSymbol of yahooCandidates(stock)) {
      try {
        const chart = await loadChartSeries(yahooSymbol, new Date(new Date().setFullYear(new Date().getFullYear() - 4)), new Date(), '1d');
        const candles = chart.quotes.map((quote): DailyMarketCandle | null => {
          if (quote.open == null || quote.high == null || quote.low == null || quote.close == null || quote.volume == null) return null;
          const adjustment = quote.adjclose != null && quote.close !== 0 ? quote.adjclose / quote.close : 1;
          const candle = {
            date: quote.date.toISOString(), open: quote.open * adjustment, high: quote.high * adjustment,
            low: quote.low * adjustment, close: quote.close * adjustment, volume: quote.volume,
          };
          return Object.values(candle).every((value) => typeof value === 'string' || Number.isFinite(value)) ? candle : null;
        }).filter((candle): candle is DailyMarketCandle => candle != null).sort((a, b) => a.date.localeCompare(b.date));
        return { source: 'Yahoo Finance' as const, yahooSymbol, updatedAt: new Date().toISOString(), candles };
      } catch (error) { lastError = error; }
    }
    throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance price history unavailable for ${stock.symbol}`);
  }, QUOTE_MAX_STALE_MS);
}

export interface HistoricalQualityYear {
  year: number;
  totalRevenue: number | null;
  returnOnEquity: number | null;
  returnOnCapital: number | null;
  operatingCashFlow: number | null;
}

export async function getHistoricalQualityData(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  return databaseFirstMarketData(stock, 'FINANCIAL_HISTORY', async () => {
    let lastError: unknown;
    for (const yahooSymbol of yahooCandidates(stock)) {
      try {
        const raw = await loadStatementRows(yahooSymbol, new Date(new Date().getFullYear() - 11, 0, 1), new Date()) as Array<Record<string, unknown>>;
        const years = raw.map((row): HistoricalQualityYear | null => {
          const date = row.date instanceof Date ? row.date : new Date(String(row.date));
          const totalRevenue = numberOrNull((row.totalRevenue ?? row.operatingRevenue) as number | undefined);
          const equity = numberOrNull((row.stockholdersEquity ?? row.commonStockEquity) as number | undefined);
          const netIncome = numberOrNull(row.netIncome as number | undefined);
          const ebit = numberOrNull(row.EBIT as number | undefined);
          const investedCapital = numberOrNull(row.investedCapital as number | undefined);
          const capitalBase = investedCapital && investedCapital > 0 ? investedCapital : equity;
          if (!Number.isFinite(date.getTime()) || [totalRevenue, equity, netIncome, ebit, investedCapital].every((value) => value == null)) return null;
          return {
            year: date.getUTCFullYear(),
            totalRevenue,
            returnOnEquity: equity && equity > 0 && netIncome != null ? netIncome / equity : null,
            returnOnCapital: capitalBase && capitalBase > 0 && ebit != null ? ebit / capitalBase : null,
            operatingCashFlow: numberOrNull(row.operatingCashFlow as number | undefined),
          };
        }).filter((year): year is HistoricalQualityYear => year != null)
          .sort((a, b) => a.year - b.year)
          .slice(-10);
        return { source: 'Yahoo Finance' as const, yahooSymbol, updatedAt: new Date().toISOString(), years };
      } catch (error) { lastError = error; }
    }
    throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance history unavailable for ${stock.symbol}`);
  }, FUNDAMENTAL_MAX_STALE_MS);
}

// EV/EBITDA in INR from the annual statement. Yahoo's summary value can mix
// the trading currency (INR) and the statement currency (USD).
async function computeEvEbitdaFromStatements(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  try {
    const [core, statement] = await Promise.all([getCoreMarketData(stock), loadAnnualStatement(stock)]);
    const current = statement.current;
    const shares = statementNumber(current.ordinarySharesNumber) ?? statementNumber(current.shareIssued);
    const positiveShares = shares != null && shares > 0 ? shares : null;
    const marketCap = core.marketCap ?? (core.currentPrice != null && positiveShares != null ? core.currentPrice * positiveShares : null);
    const money = statement.money;
    const totalDebt = money(current.totalDebt);
    const cash = money(current.cashCashEquivalentsAndShortTermInvestments) ?? money(current.cashAndCashEquivalents);
    const ebit = money(current.EBIT) ?? money(current.operatingIncome);
    const depreciation = money(current.depreciationAndAmortization) ?? money(current.reconciledDepreciation);
    const ebitda = money(current.normalizedEBITDA) ?? (ebit != null && depreciation != null ? ebit + depreciation : null);
    const enterpriseValue = marketCap != null && totalDebt != null && cash != null ? marketCap + totalDebt - cash : null;
    return enterpriseValue != null && ebitda != null && ebitda > 0 ? enterpriseValue / ebitda : null;
  } catch { return null; }
}

async function loadAdvancedFromSummary(stock: Pick<IStock, 'symbol' | 'exchange'>) {
    const [{ yahooSymbol, result }, calculatedBeta, calculatedEnterpriseToEbitda] = await Promise.all([
      quoteSummaryWithFallback(stock, [
        'summaryDetail', 'defaultKeyStatistics', 'majorHoldersBreakdown', 'netSharePurchaseActivity',
      ]),
      computeBetaVsNifty(stock),
      computeEvEbitdaFromStatements(stock),
    ]);
    const summary = result.summaryDetail;
    const statistics = result.defaultKeyStatistics;
    const holders = result.majorHoldersBreakdown;
    const insider = result.netSharePurchaseActivity;
    return {
      source: 'Yahoo Finance' as const,
      yahooSymbol,
      updatedAt: new Date().toISOString(),
      enterpriseToEbitda: calculatedEnterpriseToEbitda ?? numberOrNull(statistics?.enterpriseToEbitda),
      beta: calculatedBeta ?? numberOrNull(summary?.beta ?? statistics?.beta),
      institutionalOwnership: numberOrNull(holders?.institutionsPercentHeld ?? statistics?.heldPercentInstitutions),
      institutionCount: numberOrNull(holders?.institutionsCount),
      dividendYield: numberOrNull(summary?.dividendYield),
      payoutRatio: numberOrNull(summary?.payoutRatio),
      insiderActivity: insider ? {
        period: insider.period,
        buyCount: insider.buyInfoCount,
        buyShares: insider.buyInfoShares,
        sellCount: insider.sellInfoCount,
        sellShares: insider.sellInfoShares ?? null,
        netCount: insider.netInfoCount,
        netShares: insider.netInfoShares,
        netPercentInsiderShares: numberOrNull(insider.netPercentInsiderShares),
      } : null,
      unavailable: false,
      fallback: false,
      betaBasis: calculatedBeta != null ? '1-year daily prices vs NIFTY 50' : null as string | null,
      unavailableMetrics: [] as string[],
    };
}

// Beta from 1 year of daily closes against the NIFTY 50 index. Price charts do not need a crumb.
export async function computeBetaVsNifty(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  try {
    const period1 = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const period2 = new Date();
    const indexChart = await loadChartSeries('^NSEI', period1, period2, '1d');
    const indexByDate = new Map<string, number>();
    for (const quote of indexChart.quotes) {
      if (quote.close != null && Number.isFinite(quote.close)) indexByDate.set(quote.date.toISOString().slice(0, 10), quote.close);
    }
    let stockQuotes: Array<{ date: Date; close?: number | null }> = [];
    for (const yahooSymbol of yahooCandidates(stock)) {
      try {
        const chart = await loadChartSeries(yahooSymbol, period1, period2, '1d');
        if (chart.quotes.length > 0) { stockQuotes = chart.quotes; break; }
      } catch { /* try the next exchange suffix */ }
    }
    const pairs = stockQuotes
      .map((quote) => ({ date: quote.date.toISOString().slice(0, 10), close: quote.close }))
      .filter((item): item is { date: string; close: number } => item.close != null && Number.isFinite(item.close) && indexByDate.has(item.date));
    const stockReturns: number[] = [];
    const indexReturns: number[] = [];
    for (let i = 1; i < pairs.length; i += 1) {
      const current = pairs[i]!;
      const previous = pairs[i - 1]!;
      const indexNow = indexByDate.get(current.date)!;
      const indexPrevious = indexByDate.get(previous.date)!;
      if (!previous.close || !indexPrevious) continue;
      stockReturns.push(current.close / previous.close - 1);
      indexReturns.push(indexNow / indexPrevious - 1);
    }
    if (stockReturns.length < 60) return null;
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const stockMean = mean(stockReturns);
    const indexMean = mean(indexReturns);
    let covariance = 0;
    let variance = 0;
    for (let i = 0; i < stockReturns.length; i += 1) {
      const stockDeviation = stockReturns[i]! - stockMean;
      const indexDeviation = indexReturns[i]! - indexMean;
      covariance += stockDeviation * indexDeviation;
      variance += indexDeviation * indexDeviation;
    }
    return variance > 0 ? covariance / variance : null;
  } catch { return null; }
}

// Build advanced metrics from annual statements and 1-year prices when the crumb is blocked.
async function loadAdvancedFallback(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  const [core, statement, beta, institutionalOwnership, insiderActivity] = await Promise.all([
    getCoreMarketData(stock),
    loadAnnualStatement(stock).catch(() => null),
    computeBetaVsNifty(stock),
    fetchScreenerInstitutionalOwnership(stock).catch(() => null),
    fetchNseInsiderActivity(stock).catch(() => null),
  ]);
  const price = core.currentPrice;
  const current = statement?.current;
  const shares = statement ? statementNumber(current?.ordinarySharesNumber) ?? statementNumber(current?.shareIssued) : null;
  const positiveShares = shares != null && shares > 0 ? shares : null;
  const money = statement?.money ?? ((value: unknown) => statementNumber(value));
  const marketCap = core.marketCap ?? (price != null && positiveShares != null ? price * positiveShares : null);
  const totalDebt = money(current?.totalDebt);
  const cash = money(current?.cashCashEquivalentsAndShortTermInvestments) ?? money(current?.cashAndCashEquivalents);
  const ebit = money(current?.EBIT) ?? money(current?.operatingIncome);
  const depreciation = money(current?.depreciationAndAmortization) ?? money(current?.reconciledDepreciation);
  const ebitda = money(current?.normalizedEBITDA) ?? (ebit != null && depreciation != null ? ebit + depreciation : null);
  const enterpriseValue = marketCap != null && totalDebt != null && cash != null ? marketCap + totalDebt - cash : null;
  const enterpriseToEbitda = enterpriseValue != null && ebitda != null && ebitda > 0 ? enterpriseValue / ebitda : null;
  const netIncome = money(current?.netIncomeCommonStockholders) ?? money(current?.netIncome);
  const trailingEps = core.screening?.trailingEps ?? (positiveShares != null && netIncome != null ? netIncome / positiveShares : null);
  const dividendsPaid = money(current?.cashDividendsPaid) ?? money(current?.commonStockDividendPaid);
  const dividendPerShare = money(current?.dividendPerShare) ?? (positiveShares != null && dividendsPaid != null ? Math.abs(dividendsPaid) / positiveShares : null);
  const dividendYield = price != null && price > 0 && dividendPerShare != null ? dividendPerShare / price : core.screening?.dividendYield ?? null;
  const payoutRatio = trailingEps != null && trailingEps > 0 && dividendPerShare != null ? dividendPerShare / trailingEps : null;
  const hasFallbackData = enterpriseToEbitda != null || dividendYield != null || payoutRatio != null || beta != null || institutionalOwnership != null || insiderActivity != null;
  const unavailableMetrics = [
    enterpriseToEbitda == null ? 'enterpriseToEbitda' : null,
    beta == null ? 'beta' : null,
    institutionalOwnership == null ? 'institutionalOwnership' : null,
    dividendYield == null ? 'dividendYield' : null,
    payoutRatio == null ? 'payoutRatio' : null,
    insiderActivity == null ? 'insiderActivity' : null,
  ].filter((item): item is string => item != null);
  return {
    source: 'Yahoo Finance' as const,
    yahooSymbol: core.yahooSymbol || statement?.yahooSymbol || null,
    updatedAt: new Date().toISOString(),
    unavailable: !hasFallbackData,
    fallback: hasFallbackData,
    betaBasis: beta != null ? '1-year daily prices vs NIFTY 50' : null,
    unavailableMetrics,
    enterpriseToEbitda,
    beta,
    institutionalOwnership: institutionalOwnership ?? null,
    institutionCount: null as number | null,
    dividendYield,
    payoutRatio,
    insiderActivity,
  };
}

export async function getAdvancedMarketData(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  return databaseFirstMarketData(stock, 'ADVANCED', async () => {
    try {
      return await loadAdvancedFromSummary(stock);
    } catch (error) {
      console.warn(`Yahoo Finance advanced data failed for ${stock.symbol}; trying statement fallback:`, error instanceof Error ? error.message : error);
      try {
        return await loadAdvancedFallback(stock);
      } catch (fallbackError) {
        console.warn(`Yahoo Finance advanced fallback failed for ${stock.symbol}:`, fallbackError instanceof Error ? fallbackError.message : fallbackError);
        return {
          source: 'Yahoo Finance' as const, yahooSymbol: null as string | null, updatedAt: new Date().toISOString(),
          unavailable: true, fallback: false, betaBasis: null as string | null,
          unavailableMetrics: ['institutionalOwnership', 'insiderActivity'],
          enterpriseToEbitda: null as number | null, beta: null as number | null, institutionalOwnership: null as number | null,
          institutionCount: null as number | null, dividendYield: null as number | null, payoutRatio: null as number | null,
          insiderActivity: null,
        };
      }
    }
  }, FUNDAMENTAL_MAX_STALE_MS, (data) => data.unavailable || data.fallback ? DEGRADED_FALLBACK_TTL_MS : MARKET_DATA_TTL.ADVANCED);
}
