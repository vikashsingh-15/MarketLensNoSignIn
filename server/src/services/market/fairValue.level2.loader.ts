import { fetchYahooChartRaw } from './yahooRaw.service.js';
import { loadValuationHistory, yahooCandidates } from './yahooFinance.service.js';
import type { Level2Input } from './fairValue.level2.js';
import type { StatementAccountingStandard } from './accountingStandard.js';

// Builds Level 2 input from existing Yahoo Finance data only:
// - daily split-adjusted closes and split/bonus events from the chart endpoint,
// - annual net income, equity and reported share count from the statements.
// Yahoo has no publish date for annual results, so publishedAt stays null and
// Level 1 uses period end + 90 days.

export interface Level2StatementYear {
  periodEnd: string;
  // Accounting standard of this annual statement.
  accountingStandard: StatementAccountingStandard;
  // Profit attributable to owners of the parent.
  netIncome: number | null;
  // Equity attributable to owners of the parent.
  equity: number | null;
  shares: number | null;
  equityIncludingMinority: number | null;
  minorityInterest: number | null;
  profitIncludingMinority: number | null;
  minorityProfit: number | null;
}

export interface Level2LoadedData extends Level2Input {
  yahooSymbol: string;
  statementYears: Level2StatementYear[];
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const positive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export async function loadLevel2InputFromYahoo(
  stock: { symbol: string; exchange?: string },
  now = new Date(),
): Promise<Level2LoadedData> {
  const exchange = stock.exchange || 'NSE';
  const period1 = new Date(now.getFullYear() - 10, now.getMonth(), now.getDate());
  let chart: Awaited<ReturnType<typeof fetchYahooChartRaw>> | null = null;
  let yahooSymbol = '';
  let lastError: unknown;
  for (const candidate of yahooCandidates({ symbol: stock.symbol, exchange })) {
    try {
      chart = await fetchYahooChartRaw(candidate, { period1, period2: now, interval: '1d' });
      yahooSymbol = candidate;
      break;
    } catch (error) { lastError = error; }
  }
  if (!chart) {
    throw lastError instanceof Error ? lastError : new Error(`Yahoo Finance chart unavailable for ${stock.symbol}`);
  }

  const history = await loadValuationHistory({ symbol: stock.symbol, exchange });
  const dailyPrices = chart.quotes
    .filter((quote): quote is typeof quote & { close: number } => positive(quote.close))
    .map((quote) => ({ date: isoDay(quote.date), close: quote.close }));
  const splits = chart.splits.map((split) => ({
    date: isoDay(split.date),
    numerator: split.numerator,
    denominator: split.denominator,
  }));
  const statementYears: Level2StatementYear[] = history.years.map((year) => ({
    periodEnd: isoDay(year.date),
    accountingStandard: year.accountingStandard,
    netIncome: year.netIncome,
    equity: year.equity,
    shares: positive(year.shares) ? year.shares : null,
    equityIncludingMinority: year.equityIncludingMinority ?? null,
    minorityInterest: year.minorityInterest ?? null,
    profitIncludingMinority: year.profitIncludingMinority ?? null,
    minorityProfit: year.minorityProfit ?? null,
  }));
  const fundamentals = statementYears.map((year) => ({
    periodEnd: year.periodEnd,
    publishedAt: null,
    accountingStandard: year.accountingStandard,
    eps: year.shares != null && year.netIncome != null ? year.netIncome / year.shares : null,
    bookValuePerShare: year.shares != null && year.equity != null ? year.equity / year.shares : null,
    shares: year.shares,
  }));

  return {
    yahooSymbol,
    dailyPrices,
    splits,
    fundamentals,
    statementYears,
    symbol: stock.symbol,
    statementCurrency: history.currency,
    now,
  };
}
