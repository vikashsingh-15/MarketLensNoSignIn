// Direct Yahoo Finance fetches for endpoints that need no cookie or crumb.
// This follows the old Indian-Stock-Market-API reference: /v8/finance/chart
// and /v1/finance/search work with a plain browser User-Agent.

const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const YAHOO_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const REQUEST_TIMEOUT_MS = 10_000;

async function fetchYahooJson(path: string): Promise<unknown> {
  let lastError: unknown;
  for (const host of YAHOO_HOSTS) {
    try {
      const response = await fetch(`${host}${path}`, {
        headers: { 'User-Agent': YAHOO_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        lastError = new Error(`Yahoo Finance request failed with status ${response.status}`);
        continue;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Yahoo Finance request failed');
}

export interface RawYahooChartQuote {
  date: Date;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  adjclose: number | null;
}

export interface RawYahooChartResult {
  meta: {
    currency?: string;
    regularMarketPrice?: number;
    chartPreviousClose?: number;
    previousClose?: number;
    fiftyTwoWeekLow?: number;
    fiftyTwoWeekHigh?: number;
    regularMarketDayHigh?: number;
    regularMarketDayLow?: number;
    regularMarketVolume?: number;
    regularMarketTime?: number;
  };
  quotes: RawYahooChartQuote[];
}

const finiteOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export async function fetchYahooChartRaw(
  yahooSymbol: string,
  options: { period1: Date; period2: Date; interval?: string },
): Promise<RawYahooChartResult> {
  const params = new URLSearchParams({
    period1: String(Math.floor(options.period1.getTime() / 1000)),
    period2: String(Math.floor(options.period2.getTime() / 1000)),
    interval: options.interval || '1d',
    includeAdjustedClose: 'true',
  });
  const body = await fetchYahooJson(`/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?${params}`) as {
    chart?: {
      result?: Array<{
        meta?: RawYahooChartResult['meta'];
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
          adjclose?: Array<{ adjclose?: Array<number | null> }>;
        };
      }>;
      error?: { description?: string };
    };
  };
  const result = body.chart?.result?.[0];
  if (!result?.meta) {
    throw new Error(`Yahoo Finance raw chart returned no data for ${yahooSymbol}: ${body.chart?.error?.description || 'empty response'}`);
  }
  const quote = result.indicators?.quote?.[0] || {};
  const adjusted = result.indicators?.adjclose?.[0]?.adjclose || [];
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quotes = timestamps.map((timestamp, index): RawYahooChartQuote => ({
    date: new Date(timestamp * 1000),
    open: finiteOrNull(quote.open?.[index]),
    high: finiteOrNull(quote.high?.[index]),
    low: finiteOrNull(quote.low?.[index]),
    close: finiteOrNull(quote.close?.[index]),
    volume: finiteOrNull(quote.volume?.[index]),
    adjclose: finiteOrNull(adjusted[index]),
  }));
  return { meta: result.meta, quotes };
}

export interface RawYahooNewsItem {
  id: string;
  title: string;
  url: string;
  publisher: string;
  publishedAt: Date;
  relatedTickers: string[];
}

export async function searchYahooNewsRaw(query: string, newsCount: number): Promise<RawYahooNewsItem[]> {
  const params = new URLSearchParams({ q: query, newsCount: String(newsCount), quotesCount: '0' });
  const body = await fetchYahooJson(`/v1/finance/search?${params}`) as {
    news?: Array<{
      uuid?: string;
      title?: string;
      link?: string;
      publisher?: string;
      providerPublishTime?: number;
      relatedTickers?: string[];
    }>;
  };
  return (body.news || [])
    .filter((item) => item.uuid && item.title && item.link)
    .map((item) => ({
      id: item.uuid!,
      title: item.title!,
      url: item.link!,
      publisher: item.publisher || 'Yahoo Finance',
      publishedAt: new Date((item.providerPublishTime || 0) * 1000),
      relatedTickers: item.relatedTickers || [],
    }));
}
