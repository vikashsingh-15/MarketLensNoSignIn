import { fetchYahooScreenerIndustryRaw } from './yahooRaw.service.js';
import { loadYahooPeerTarget } from './yahooFinance.service.js';
import { level3SymbolBase, type Level3Input, type Level3Peer } from './fairValue.level3.js';
import { resolveCurrentMetricsStandard } from './accountingStandard.js';

// Builds Level 3 input from existing Yahoo Finance data only:
// - the stock's industry, trailing EPS and book value per share from quoteSummary,
// - other NSE companies in the same Yahoo industry from the Yahoo industry screen.
// The stock itself is excluded. Non-INR rows are not used.

export interface Level3LoadedData extends Level3Input {
  yahooSymbol: string;
  currentPrice: number | null;
  screenerIndustry: string;
  screenerRowCount: number;
}

const positive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export async function loadLevel3InputFromYahoo(
  stock: { symbol: string; exchange?: string },
  now = new Date(),
): Promise<Level3LoadedData> {
  const exchange = stock.exchange || 'NSE';
  const target = await loadYahooPeerTarget({ symbol: stock.symbol, exchange });
  const targetBase = level3SymbolBase(stock.symbol);

  if (!target.industry) {
    return {
      target: {
        symbol: stock.symbol,
        industry: null,
        marketCap: target.marketCap,
        eps: target.trailingEps,
        bookValuePerShare: target.bookValuePerShare,
        accountingStandard: target.accountingStandard,
        currency: target.currency,
      },
      peers: [],
      yahooSymbol: target.yahooSymbol,
      currentPrice: target.currentPrice,
      screenerIndustry: '',
      screenerRowCount: 0,
      now,
    };
  }

  // Yahoo's screener uses an em dash in industry names such as Banks—Regional.
  const screenerIndustry = target.industry.replace(/\s+-\s+/g, '\u2014');
  const rows = await fetchYahooScreenerIndustryRaw(screenerIndustry, 'in');
  const peers: Level3Peer[] = [];
  for (const row of rows) {
    // Keep one listing per company: NSE symbols only.
    if (!row.symbol.endsWith('.NS')) continue;
    if (level3SymbolBase(row.symbol) === targetBase) continue;
    if (!row.currency || row.currency.toUpperCase() !== 'INR') continue;
    const pe = positive(row.trailingPE)
      ? row.trailingPE
      : positive(row.price) && positive(row.eps) ? row.price / row.eps : null;
    const pb = positive(row.priceToBook)
      ? row.priceToBook
      : positive(row.price) && positive(row.bookValue) ? row.price / row.bookValue : null;
    peers.push({
      symbol: row.symbol,
      industry: target.industry,
      pe,
      pb,
      marketCap: row.marketCap,
      accountingStandard: resolveCurrentMetricsStandard(row.symbol),
    });
  }

  return {
    target: {
      symbol: stock.symbol,
      industry: target.industry,
      marketCap: target.marketCap,
      eps: target.trailingEps,
      bookValuePerShare: target.bookValuePerShare,
      accountingStandard: target.accountingStandard,
      currency: target.currency,
    },
    peers,
    yahooSymbol: target.yahooSymbol,
    currentPrice: target.currentPrice,
    screenerIndustry,
    screenerRowCount: rows.length,
    now,
  };
}
