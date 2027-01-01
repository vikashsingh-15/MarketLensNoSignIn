import { loadValuationHistory } from './yahooFinance.service.js';
import type { Level4Input, Level4Year } from './fairValue.level4.js';

// Builds Level 4 input from existing Yahoo Finance annual statements only:
// - profit attributable to owners (netIncomeCommonStockholders when reported),
// - owners' equity (stockholdersEquity when reported),
// - latest book value per share = latest owners' equity / latest share count.
// No split adjustment is needed: ROE is a ratio of totals, and book value per
// share is only used as the base of the formula, not compared with prices.

export interface Level4LoadedData extends Level4Input {
  yahooSymbol: string;
  currency: string;
  years: Level4Year[];
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const positive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export async function loadLevel4InputFromYahoo(
  stock: { symbol: string; exchange?: string },
): Promise<Level4LoadedData> {
  const history = await loadValuationHistory({ symbol: stock.symbol, exchange: stock.exchange || 'NSE' });
  const years: Level4Year[] = history.years.map((year) => ({
    periodEnd: isoDay(year.date),
    accountingStandard: year.accountingStandard,
    profitToOwners: year.netIncome,
    ownersEquity: year.equity,
  }));
  const latest = history.years[history.years.length - 1];
  const bookValuePerShare = latest && positive(latest.shares) && latest.equity != null
    ? latest.equity / latest.shares
    : null;
  return {
    yahooSymbol: history.yahooSymbol,
    currency: history.currency,
    years,
    bookValuePerShare,
    symbol: stock.symbol,
    statementCurrency: history.currency,
  };
}
