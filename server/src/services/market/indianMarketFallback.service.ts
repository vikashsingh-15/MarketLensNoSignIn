// Free fallbacks for Indian stocks when Yahoo's cookie-protected endpoints fail.
// - Screener.in shareholding pattern gives FII + DII holding (institutional ownership).
// - NSE corporate insider trade filings (PIT) give insider buy/sell activity.
// Both sources are public pages and use a plain browser User-Agent. Failures return null.

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 9_000;
const NSE_BASE = 'https://www.nseindia.com';

export interface InsiderActivitySummary {
  period: string;
  buyCount: number;
  buyShares: number;
  sellCount: number;
  sellShares: number | null;
  netCount: number;
  netShares: number;
  netPercentInsiderShares: number | null;
}

export const nseSymbolFor = (stock: { symbol: string; exchange?: string }) =>
  stock.symbol.toUpperCase().replace(/\.(NS|BO)$/i, '');

const finiteNumber = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/,/g, '')) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

// Screener shareholding rows end at the next "View Shareholders" button.
function latestPercent(blocks: Map<string, number[]>, key: string) {
  const values = blocks.get(key);
  return values && values.length > 0 ? values[values.length - 1]! : null;
}

export async function fetchScreenerInstitutionalOwnership(stock: { symbol: string; exchange?: string }): Promise<number | null> {
  const symbol = nseSymbolFor(stock);
  for (const suffix of ['consolidated/', '']) {
    try {
      const response = await fetch(`https://www.screener.in/company/${encodeURIComponent(symbol)}/${suffix}`, {
        headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'text/html' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) continue;
      const html = await response.text();
      const blocks = new Map<string, number[]>();
      for (const chunk of html.split(/<button[^>]*showShareholders\(/).slice(1)) {
        const key = chunk.match(/^'([^']+)'/)?.[1];
        if (!key) continue;
        const values = [...chunk.matchAll(/(\d+(?:\.\d+)?)%/g)].map((match) => Number(match[1]));
        if (values.length > 0 && !blocks.has(key)) blocks.set(key, values);
      }
      const fii = latestPercent(blocks, 'foreign_institutions');
      const dii = latestPercent(blocks, 'domestic_institutions');
      if (fii != null && dii != null && fii + dii <= 100) return (fii + dii) / 100;
    } catch { /* try the next page layout */ }
  }
  return null;
}

const dateParts = (date: Date) => {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}-${month}-${date.getFullYear()}`;
};

export async function fetchNseInsiderActivity(stock: { symbol: string; exchange?: string }): Promise<InsiderActivitySummary | null> {
  const symbol = nseSymbolFor(stock);
  const to = new Date();
  const from = new Date(to.getFullYear() - 1, to.getMonth(), to.getDate());
  const params = new URLSearchParams({
    index: 'equities',
    from_date: dateParts(from),
    to_date: dateParts(to),
    symbol,
  });
  try {
    // The PIT API answer works without cookies when a browser Referer is sent.
    // Sending the homepage cookie here makes NSE hold the request open.
    const response = await fetch(`${NSE_BASE}/api/corporates-pit?${params}`, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        Referer: `${NSE_BASE}/`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = await response.json() as { data?: Array<Record<string, unknown>> };
    const rows = (body.data || []).filter((row) =>
      (!row.symbol || String(row.symbol).toUpperCase() === symbol)
      && String(row.secType || 'Equity Shares').toLowerCase().includes('equity'));
    if (rows.length === 0) return null;
    let buyCount = 0;
    let sellCount = 0;
    let buyShares = 0;
    let sellShares = 0;
    for (const row of rows) {
      // NSE puts the quantity in secAcq and the direction in tdpTransactionType
      // (Buy / Sell). ESOP and off-market rows have no direction, so count them as buys.
      const quantity = finiteNumber(row.secAcq) || finiteNumber(row.buyQuantity) || finiteNumber(row.sellquantity);
      if (quantity <= 0) continue;
      const side = String(row.tdpTransactionType || '').toLowerCase();
      const mode = String(row.acqMode || '').toLowerCase();
      if (side === 'sell') { sellCount += 1; sellShares += quantity; }
      else if (side === 'buy' || mode.includes('esop') || mode.includes('off market')) { buyCount += 1; buyShares += quantity; }
    }
    return {
      period: 'Last 12 months',
      buyCount,
      buyShares,
      sellCount,
      sellShares,
      netCount: buyCount - sellCount,
      netShares: buyShares - sellShares,
      netPercentInsiderShares: null,
    };
  } catch { return null; }
}
