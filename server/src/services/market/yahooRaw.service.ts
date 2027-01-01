// Direct Yahoo Finance fetches for endpoints that need no cookie or crumb.
// This follows the old Indian-Stock-Market-API reference: /v8/finance/chart
// and /v1/finance/search work with a plain browser User-Agent.

const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const YAHOO_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const REQUEST_TIMEOUT_MS = 10_000;
const CRUMB_TTL_MS = 50 * 60 * 1000;
const CRUMB_BLOCK_MS = 10 * 60 * 1000;
const RETRY_DELAYS_MS = [250, 700];
const crumbRateLimitError = () => new Error('Failed to get crumb, status 429, statusText: Too Many Requests');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchYahooJson(path: string): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length]!;
    try {
      const response = await fetch(`${host}${path}`, {
        headers: { 'User-Agent': YAHOO_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.ok) return await response.json();
      lastError = new Error(`Yahoo Finance request failed with status ${response.status}`);
      if (response.status !== 429 && response.status < 500) break;
      await response.arrayBuffer().catch(() => undefined);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 2) await sleep(RETRY_DELAYS_MS[attempt]! + Math.floor(Math.random() * 150));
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

export interface RawYahooSplit {
  date: Date;
  numerator: number;
  denominator: number;
  splitRatio: string;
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
  splits: RawYahooSplit[];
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
    events: 'div,splits',
    includeAdjustedClose: 'true',
  });
  const body = await fetchYahooJson(`/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?${params}`) as {
    chart?: {
      result?: Array<{
        meta?: RawYahooChartResult['meta'];
        timestamp?: number[];
        events?: {
          splits?: Record<string, { date?: number; numerator?: number; denominator?: number; splitRatio?: string }>;
        };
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
  const splits = Object.values(result.events?.splits || {})
    .filter((item) => typeof item.date === 'number' && typeof item.numerator === 'number' && typeof item.denominator === 'number'
      && item.numerator > 0 && item.denominator > 0 && Number.isFinite(item.date))
    .map((item): RawYahooSplit => ({
      date: new Date(item.date! * 1000),
      numerator: item.numerator!,
      denominator: item.denominator!,
      splitRatio: item.splitRatio || `${item.numerator}:${item.denominator}`,
    }))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  return { meta: result.meta, quotes, splits };
}

const FUNDAMENTAL_FIELDS = [
  'TotalRevenue', 'OperatingRevenue', 'NetIncome', 'NetIncomeCommonStockholders',
  'StockholdersEquity', 'CommonStockEquity', 'OrdinarySharesNumber', 'ShareIssued',
  'TotalDebt', 'CashCashEquivalentsAndShortTermInvestments', 'CashAndCashEquivalents',
  'EBIT', 'OperatingIncome', 'DepreciationAndAmortization', 'ReconciledDepreciation',
  'NormalizedEBITDA', 'CashDividendsPaid', 'CommonStockDividendPaid', 'DividendPerShare',
  'CurrentAssets', 'CurrentLiabilities', 'OperatingCashFlow', 'CapitalExpenditure',
  'FreeCashFlow', 'InvestedCapital', 'InterestExpense', 'PretaxIncome', 'TaxProvision',
  'TotalAssets', 'GrossProfit', 'Inventory',
  'MinorityInterest', 'TotalEquityGrossMinorityInterest', 'NetIncomeIncludingNoncontrollingInterests',
];

// Plain fetch to Yahoo's fundamentals timeseries endpoint. It needs no crumb.
// Returns one row per fiscal period, with the same field names as yahoo-finance2.
export async function fetchYahooFundamentalsRaw(
  yahooSymbol: string,
  options: { period1: Date; period2: Date; type?: 'annual' | 'quarterly' | 'trailing' },
): Promise<Array<Record<string, unknown>>> {
  const periodType = options.type || 'annual';
  const params = new URLSearchParams({
    symbol: yahooSymbol,
    type: FUNDAMENTAL_FIELDS.map((field) => `${periodType}${field}`).join(','),
    period1: String(Math.floor(options.period1.getTime() / 1000)),
    period2: String(Math.floor(options.period2.getTime() / 1000)),
  });
  const body = await fetchYahooJson(`/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(yahooSymbol)}?${params}`) as {
    timeseries?: { result?: Array<Record<string, unknown>>; error?: { description?: string } };
  };
  const merged = new Map<number, Record<string, unknown>>();
  for (const result of body.timeseries?.result || []) {
    const timestamps = result.timestamp;
    if (!Array.isArray(timestamps) || timestamps.length === 0) continue;
    const dataKey = Object.keys(result).find((key) => key !== 'meta' && key !== 'timestamp' && Array.isArray(result[key]));
    if (!dataKey) continue;
    const values = result[dataKey] as Array<Record<string, unknown> | null>;
    const short = dataKey.replace(/quarterly|annual|trailing/, '');
    const field = short === short.toUpperCase() ? short : short[0]!.toLowerCase() + short.slice(1);
    timestamps.forEach((rawTimestamp, index) => {
      const value = values[index];
      const reported = (value?.reportedValue as { raw?: unknown } | undefined)?.raw;
      if (typeof reported !== 'number' || !Number.isFinite(reported)) return;
      const seconds = Number(rawTimestamp);
      if (!Number.isFinite(seconds)) return;
      const timestampMs = seconds < 1e12 ? seconds * 1000 : seconds;
      const row = merged.get(timestampMs) || { date: new Date(timestampMs) };
      row[field] = reported;
      if (typeof value?.currencyCode === 'string') row.currencyCode = value.currencyCode;
      merged.set(timestampMs, row);
    });
  }
  const rows = [...merged.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row);
  if (rows.length === 0) {
    throw new Error(`Yahoo Finance raw fundamentals returned no data for ${yahooSymbol}: ${body.timeseries?.error?.description || 'empty response'}`);
  }
  return rows;
}

// Raw REST quoteSummary path, ported from the old Indian-Stock-Market-API repo.
// It gets a cookie from fc.yahoo.com and a crumb from /v1/test/getcrumb, then
// calls /v10/finance/quoteSummary. yahoo-finance2 does the same thing; this is
// a second route in case the library call fails.
interface CrumbSession { crumb: string; cookie: string; expiresAt: number }
let crumbSession: CrumbSession = { crumb: '', cookie: '', expiresAt: 0 };
let crumbBlockedUntil = 0;

const collectCookies = (response: Response) => {
  const setCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  return setCookies.map((item) => item.split(';')[0]?.trim()).filter(Boolean).join('; ');
};

async function getCrumbSession(forceRefresh = false): Promise<CrumbSession> {
  if (!forceRefresh && crumbSession.crumb && Date.now() < crumbSession.expiresAt) return crumbSession;
  if (Date.now() < crumbBlockedUntil) throw crumbRateLimitError();
  let cookie = '';
  for (const url of ['https://fc.yahoo.com', 'https://finance.yahoo.com/']) {
    try {
      const cookieResponse = await fetch(url, {
        headers: { 'User-Agent': YAHOO_USER_AGENT, Accept: '*/*' },
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      cookie = collectCookies(cookieResponse);
      await cookieResponse.arrayBuffer().catch(() => undefined);
      if (cookie) break;
    } catch { /* try the next cookie source */ }
  }
  if (!cookie) throw new Error('Yahoo Finance did not return a cookie');
  let lastError: unknown = new Error('Yahoo Finance did not return a crumb');
  for (const host of YAHOO_HOSTS) {
    try {
      const crumbResponse = await fetch(`${host}/v1/test/getcrumb`, {
        headers: { 'User-Agent': YAHOO_USER_AGENT, Cookie: cookie },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (crumbResponse.status === 429) {
        crumbBlockedUntil = Date.now() + CRUMB_BLOCK_MS;
        throw crumbRateLimitError();
      }
      if (!crumbResponse.ok) {
        lastError = new Error(`Yahoo Finance request failed with status ${crumbResponse.status}`);
        continue;
      }
      const crumb = (await crumbResponse.text()).trim();
      if (!crumb || crumb.length > 32 || crumb.includes('<')) {
        lastError = new Error('Yahoo Finance returned an empty crumb');
        continue;
      }
      crumbSession = { crumb, cookie, expiresAt: Date.now() + CRUMB_TTL_MS };
      return crumbSession;
    } catch (error) {
      lastError = error;
      if (Date.now() < crumbBlockedUntil) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Yahoo Finance did not return a crumb');
}

async function fetchYahooAuthed(urlForCrumb: (crumb: string) => string, init: RequestInit = {}): Promise<Response> {
  const request = (session: CrumbSession) => fetch(urlForCrumb(session.crumb), {
    ...init,
    headers: {
      'User-Agent': YAHOO_USER_AGENT,
      Accept: 'application/json',
      ...(init.headers as Record<string, string> | undefined),
      Cookie: session.cookie,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let session = await getCrumbSession();
  let response = await request(session);
  if (response.status === 401) {
    session = await getCrumbSession(true);
    response = await request(session);
  }
  if (response.status === 429) {
    crumbBlockedUntil = Date.now() + CRUMB_BLOCK_MS;
    throw crumbRateLimitError();
  }
  if (!response.ok) throw new Error(`Yahoo Finance request failed with status ${response.status}`);
  return response;
}

// Yahoo JSON wraps numbers as { raw, fmt }. Convert them to plain values.
function unwrapYahooJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unwrapYahooJson);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if ('raw' in record && (typeof record.raw === 'number' || typeof record.raw === 'string')) return record.raw;
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) output[key] = unwrapYahooJson(entry);
    return output;
  }
  return value;
}

export async function fetchYahooQuoteSummaryRaw(yahooSymbol: string, modules: string[]): Promise<Record<string, unknown>> {
  const response = await fetchYahooAuthed((crumb) =>
    `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(yahooSymbol)}?modules=${encodeURIComponent(modules.join(','))}&crumb=${encodeURIComponent(crumb)}`);
  const body = await response.json() as {
    quoteSummary?: { result?: Array<Record<string, unknown>>; error?: { description?: string } };
  };
  const result = body.quoteSummary?.result?.[0];
  if (!result) {
    throw new Error(`Yahoo Finance quote summary returned no data for ${yahooSymbol}: ${body.quoteSummary?.error?.description || 'empty response'}`);
  }
  const normalized = unwrapYahooJson(result) as Record<string, any>;
  const price = normalized.price as Record<string, unknown> | undefined;
  if (price && typeof price.regularMarketTime === 'number') price.regularMarketTime = new Date(price.regularMarketTime * 1000);
  const ownershipList = (normalized.institutionOwnership as { ownershipList?: Array<Record<string, unknown>> } | undefined)?.ownershipList;
  if (Array.isArray(ownershipList)) {
    for (const holder of ownershipList) {
      if (typeof holder.reportDate === 'number') holder.reportDate = new Date(holder.reportDate * 1000);
      else if (typeof holder.reportDate === 'string' && !Number.isNaN(Date.parse(holder.reportDate))) holder.reportDate = new Date(holder.reportDate);
    }
  }
  return normalized;
}

export interface RawYahooScreenerQuote {
  symbol: string;
  shortName: string | null;
  currency: string | null;
  price: number | null;
  trailingPE: number | null;
  priceToBook: number | null;
  eps: number | null;
  bookValue: number | null;
  marketCap: number | null;
}

// Lists equities in one Yahoo industry for one region (default India).
// Yahoo expects the industry label with an em dash (for example Banks—Regional).
export async function fetchYahooScreenerIndustryRaw(industry: string, region = 'in'): Promise<RawYahooScreenerQuote[]> {
  const size = 250;
  const maxResults = 1000;
  const quotes: RawYahooScreenerQuote[] = [];
  for (let offset = 0; offset < maxResults; offset += size) {
    const response = await fetchYahooAuthed(
      (crumb) => `https://query1.finance.yahoo.com/v1/finance/screener?crumb=${encodeURIComponent(crumb)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          size, offset, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY', topOperator: 'AND',
          query: { operator: 'AND', operands: [
            { operator: 'eq', operands: ['region', region] },
            { operator: 'eq', operands: ['industry', industry] },
          ] },
          userId: '', userIdType: 'guid',
        }),
      },
    );
    const body = await response.json() as {
      finance?: {
        result?: Array<{ total?: number; quotes?: Array<Record<string, unknown>> }>;
        error?: { description?: string };
      };
    };
    const result = body.finance?.result?.[0];
    if (!result) {
      throw new Error(`Yahoo Finance screener returned no data for industry ${industry}: ${body.finance?.error?.description || 'empty response'}`);
    }
    const page = result.quotes ?? [];
    for (const quote of page) {
      if (typeof quote.symbol !== 'string') continue;
      quotes.push({
        symbol: quote.symbol,
        shortName: typeof quote.shortName === 'string' ? quote.shortName : null,
        currency: typeof quote.currency === 'string' ? quote.currency : null,
        price: finiteOrNull(quote.regularMarketPrice),
        trailingPE: finiteOrNull(quote.trailingPE),
        priceToBook: finiteOrNull(quote.priceToBook),
        eps: finiteOrNull(quote.epsTrailingTwelveMonths),
        bookValue: finiteOrNull(quote.bookValue),
        marketCap: finiteOrNull(quote.marketCap) ?? finiteOrNull(quote.intradayMarketCap),
      });
    }
    const total = typeof result.total === 'number' ? result.total : page.length;
    if (page.length === 0 || quotes.length >= total || quotes.length >= maxResults) break;
  }
  return quotes;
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
