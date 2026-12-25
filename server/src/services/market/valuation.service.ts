import type { IStock } from '../../models/Stock.js';
import { MarketDataCache } from '../../models/MarketDataCache.js';
import { MARKET_DATA_TTL, databaseFirstMarketData } from './marketDataCache.service.js';
import { computeBetaVsNifty, getCoreMarketData, loadValuationHistory, type ValuationYear } from './yahooFinance.service.js';

const FUNDAMENTAL_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const DEGRADED_FALLBACK_TTL_MS = 5 * 60 * 1000;

// Assumptions stated in the request. Risk-free rate is the 10-year G-sec yield.
export const DEFAULT_RISK_FREE_RATE = 0.0727;
export const DEFAULT_EQUITY_RISK_PREMIUM = 0.07;
export const DEFAULT_TERMINAL_GROWTH = 0.05;
export const DEFAULT_AAA_BOND_YIELD = 0.08;
export const DEFAULT_MARGIN_OF_SAFETY = 0.25;

const MIN_AAA_BOND_YIELD = 0.04;
const MAX_AAA_BOND_YIELD = 0.20;
const MAX_MARGIN_OF_SAFETY = 0.60;
const FINANCIAL_INTEREST_RATIO = 0.25;
const DCF_YEARS = 5;
const MIN_GROWTH = 0;
const MAX_GROWTH = 0.20;
const FALLBACK_MARKET_PE = 20;
const MAX_REASONABLE_PE = 150;
const MIN_CACHED_PE_COUNT = 5;

export interface ValuationAssumptions { aaaBondYield: number; marginOfSafety: number }

const DEFAULT_ASSUMPTIONS: ValuationAssumptions = {
  aaaBondYield: DEFAULT_AAA_BOND_YIELD,
  marginOfSafety: DEFAULT_MARGIN_OF_SAFETY,
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number | null) => value == null ? null : Math.round(value * 100) / 100;
const pct = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

// Query values are percentages, for example aaaBondYield=8 and marginOfSafety=25.
export function parseValuationAssumptions(query: { aaaBondYield?: unknown; marginOfSafety?: unknown }):
  { ok: true; value: ValuationAssumptions } | { ok: false; message: string } {
  const yieldResult = parseAssumptionPercent(query.aaaBondYield, DEFAULT_AAA_BOND_YIELD, MIN_AAA_BOND_YIELD * 100, MAX_AAA_BOND_YIELD * 100, 'aaaBondYield');
  if (!yieldResult.ok) return yieldResult;
  const marginResult = parseAssumptionPercent(query.marginOfSafety, DEFAULT_MARGIN_OF_SAFETY, 0, MAX_MARGIN_OF_SAFETY * 100, 'marginOfSafety');
  if (!marginResult.ok) return marginResult;
  return { ok: true, value: { aaaBondYield: yieldResult.value, marginOfSafety: marginResult.value } };
}

function parseAssumptionPercent(
  raw: unknown,
  fallback: number,
  minPercent: number,
  maxPercent: number,
  name: string,
): { ok: true; value: number } | { ok: false; message: string } {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value == null || value === '') return { ok: true, value: fallback };
  const percent = typeof value === 'number' ? value : Number(String(value).trim().replace(/%$/, ''));
  if (!Number.isFinite(percent)) return { ok: false, message: `${name} must be a number in percent.` };
  if (percent < minPercent || percent > maxPercent) {
    return { ok: false, message: `${name} must be between ${minPercent}% and ${maxPercent}%.` };
  }
  return { ok: true, value: percent / 100 };
}

function trailingCagr(
  years: ValuationYear[],
  pick: (year: ValuationYear) => number | null,
  label: string,
): { rate: number; basis: string } | null {
  const points = years
    .map((year) => ({ date: year.date, value: pick(year) }))
    .filter((item): item is { date: Date; value: number } => item.value != null && item.value > 0)
    .slice(-6);
  if (points.length < 2) return null;
  const first = points[0]!;
  const last = points.at(-1)!;
  const span = (last.date.getTime() - first.date.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
  if (span < 0.75) return null;
  const rate = Math.pow(last.value / first.value, 1 / span) - 1;
  if (!Number.isFinite(rate)) return null;
  return { rate, basis: `${label} CAGR of ${pct(rate)} over ${span.toFixed(1)} years from annual statements` };
}

async function marketMedianPe(): Promise<{ pe: number; basis: string }> {
  try {
    const cached = await MarketDataCache.find({ kind: 'QUOTE' }).select('data.trailingPE').lean();
    const values = cached
      .map((item) => (item.data as { trailingPE?: unknown } | undefined)?.trailingPE)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < MAX_REASONABLE_PE);
    const value = values.length >= MIN_CACHED_PE_COUNT ? median(values) : null;
    if (value != null && value > 0) {
      return { pe: value, basis: `median trailing P/E of ${values.length} stocks with cached Yahoo quotes` };
    }
  } catch { /* fall through to the fixed proxy */ }
  return { pe: FALLBACK_MARKET_PE, basis: `assumed ${FALLBACK_MARKET_PE}x market P/E proxy` };
}

function discountedCashFlow(input: {
  freeCashFlow: number;
  growth: number;
  discountRate: number;
  terminalGrowth: number;
  cash: number;
  debt: number;
  shares: number;
}) {
  if (input.discountRate <= input.terminalGrowth + 0.005) return null;
  let presentValue = 0;
  let projected = input.freeCashFlow;
  for (let year = 1; year <= DCF_YEARS; year += 1) {
    projected *= 1 + input.growth;
    presentValue += projected / (1 + input.discountRate) ** year;
  }
  const terminalValue = projected * (1 + input.terminalGrowth) / (input.discountRate - input.terminalGrowth);
  const presentTerminal = terminalValue / (1 + input.discountRate) ** DCF_YEARS;
  const equityValue = presentValue + presentTerminal + input.cash - input.debt;
  return equityValue > 0 ? equityValue / input.shares : null;
}

function buildGrahamGrowth(eps: number | null, growth: number | null, growthBasis: string | null, aaaBondYield: number) {
  // Graham growth formula: EPS x (8.5 + 2g) x 4.4 / Y, with g and Y in percent.
  const value = eps != null && eps > 0 && growth != null
    ? eps * (8.5 + 2 * (growth * 100)) * 4.4 / (aaaBondYield * 100)
    : null;
  const description = `EPS x (8.5 + 2g) x 4.4 / Y with g = ${growth != null ? pct(growth) : 'missing'} growth and Y = ${pct(aaaBondYield)} assumed AAA corporate bond yield. ${growthBasis ? `Growth basis: ${growthBasis}.` : ''} The 4.4 base is Graham's US bond yield, so treat this as rough for India.`;
  const note = value == null ? 'Needs positive EPS and an earnings growth estimate.' : null;
  return { fairValue: round2(value), description, note };
}

export const VALUATION_GUIDANCE = [
  { stockType: 'Banks and NBFCs', method: 'Price/Book compared with return on equity' },
  { stockType: 'IT and FMCG', method: 'DCF and P/E' },
  { stockType: 'Metals, cement, cyclicals', method: 'EV/EBITDA on average earnings over a full cycle' },
  { stockType: 'Steady dividend payers, such as some PSUs', method: 'Dividend discount model' },
];

interface ValuationInputs { trailingEps: number | null; growthRate: number | null; growthBasis: string | null }

interface ValuationMethod {
  key: string;
  name: string;
  fairValue: number | null;
  description: string;
  note: string | null;
}

interface ValuationSummary {
  fairValueLow: number | null;
  fairValueHigh: number | null;
  fairValueMedian: number | null;
  marginOfSafetyPercent: number;
  buyBelowPrice: number | null;
  upsidePercent: number | null;
  methodCount: number;
}

interface ValuationBase extends Record<string, unknown> {
  currentPrice: number | null;
  methods: ValuationMethod[];
  summary: ValuationSummary;
  inputs?: ValuationInputs;
  assumptions?: ValuationAssumptions;
}

// Apply the user's assumptions to the cached base result. No extra Yahoo call is needed.
function withAssumptions<T extends ValuationBase>(base: T, assumptions: ValuationAssumptions): T {
  const methods = base.methods.map((method) => {
    if (method.key !== 'GRAHAM_GROWTH') return method;
    if (base.inputs) {
      return { ...method, ...buildGrahamGrowth(base.inputs.trailingEps, base.inputs.growthRate, base.inputs.growthBasis, assumptions.aaaBondYield) };
    }
    if (method.fairValue == null) return method;
    const scaled = round2(method.fairValue * DEFAULT_AAA_BOND_YIELD / assumptions.aaaBondYield);
    const description = method.description.replace(/Y = [\d.]+% assumed AAA corporate bond yield/, `Y = ${pct(assumptions.aaaBondYield)} assumed AAA corporate bond yield`);
    return { ...method, fairValue: scaled, description };
  });
  const values = methods.map((method) => method.fairValue).filter((value): value is number => value != null && value > 0);
  const fairValueMedian = median(values);
  const price = base.currentPrice;
  const summary: ValuationSummary = {
    ...base.summary,
    fairValueLow: round2(values.length ? Math.min(...values) : null),
    fairValueHigh: round2(values.length ? Math.max(...values) : null),
    fairValueMedian: round2(fairValueMedian),
    marginOfSafetyPercent: assumptions.marginOfSafety,
    buyBelowPrice: round2(fairValueMedian != null ? fairValueMedian * (1 - assumptions.marginOfSafety) : null),
    upsidePercent: fairValueMedian != null && price != null && price > 0 ? round2((fairValueMedian - price) / price * 100) : null,
    methodCount: values.length,
  };
  return { ...base, methods, summary, assumptions } as T;
}

async function loadBaseValuation(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  return databaseFirstMarketData(stock, 'VALUATION', async () => {
    const [core, history, beta, marketPe] = await Promise.all([
      getCoreMarketData(stock),
      loadValuationHistory(stock).catch(() => null),
      computeBetaVsNifty(stock),
      marketMedianPe(),
    ]);
    const price = core.currentPrice;
    const years = history?.years ?? [];
    const latest = years.at(-1) ?? null;
    const notes: string[] = [];

    // Prefer the same annual statement for EPS and book value, so the result does
    // not change when Yahoo's quoteSummary endpoint is blocked or uses other data.
    const statementEps = latest?.shares != null && latest.netIncome != null ? latest.netIncome / latest.shares : null;
    const statementBookValue = latest?.shares != null && latest.equity != null ? latest.equity / latest.shares : null;
    const eps = statementEps ?? core.screening.trailingEps;
    const bookValuePerShare = statementBookValue ?? core.screening.bookValuePerShare;

    // Banks and NBFCs report interest as a large part of revenue. Their deposits
    // and loans also make free cash flow and DCF meaningless, so DCF is skipped.
    const interestRatio = latest?.interestExpense != null && latest?.revenue != null && latest.revenue > 0
      ? latest.interestExpense / latest.revenue
      : null;
    const isFinancial = interestRatio != null && interestRatio > FINANCIAL_INTEREST_RATIO;

    const earningsGrowth = trailingCagr(years, (year) => year.netIncome, 'Net income')
      ?? (core.screening.earningsGrowth != null ? { rate: core.screening.earningsGrowth, basis: `latest annual earnings growth of ${pct(core.screening.earningsGrowth)}` } : null);
    const growth = earningsGrowth ? clamp(earningsGrowth.rate, MIN_GROWTH, MAX_GROWTH) : null;
    const growthBasis = earningsGrowth
      ? `${earningsGrowth.basis}${earningsGrowth.rate > MAX_GROWTH ? `, capped at ${pct(MAX_GROWTH)}` : earningsGrowth.rate < MIN_GROWTH ? ', floored at 0%' : ''}`
      : null;

    // Graham Number: sqrt(22.5 x EPS x book value per share).
    const grahamNumber = eps != null && eps > 0 && bookValuePerShare != null && bookValuePerShare > 0
      ? Math.sqrt(22.5 * eps * bookValuePerShare)
      : null;

    const grahamGrowth = buildGrahamGrowth(eps, growth, growthBasis, DEFAULT_AAA_BOND_YIELD);

    // Relative P/E: company EPS x a median P/E for peers.
    const relativePe = eps != null && eps > 0 ? eps * marketPe.pe : null;

    // DCF inputs: beta for cost of equity, then WACC when debt data is usable.
    const effectiveBeta = beta ?? 1;
    const betaAssumed = beta == null;
    const costOfEquity = DEFAULT_RISK_FREE_RATE + effectiveBeta * DEFAULT_EQUITY_RISK_PREMIUM;
    let discountRate = costOfEquity;
    let discountRateBasis = `cost of equity ${pct(costOfEquity)} (${pct(DEFAULT_RISK_FREE_RATE)} risk-free + ${effectiveBeta.toFixed(2)} beta x ${pct(DEFAULT_EQUITY_RISK_PREMIUM)} equity risk premium${betaAssumed ? ', beta assumed 1.00' : ''})`;
    const totalDebt = latest?.totalDebt ?? null;
    const cash = latest?.cash ?? null;
    const marketCap = core.marketCap;
    if (!isFinancial && totalDebt != null && totalDebt > 0 && marketCap != null && marketCap > 0
      && latest?.interestExpense != null && latest.interestExpense > 0
      && latest?.pretaxIncome != null && latest.pretaxIncome > 0
      && latest?.taxProvision != null && latest.taxProvision >= 0) {
      const taxRate = clamp(latest.taxProvision / latest.pretaxIncome, 0, 0.35);
      const costOfDebt = clamp(latest.interestExpense / totalDebt, 0, 0.25);
      const debtWeight = clamp(totalDebt / (totalDebt + marketCap), 0, 1);
      const wacc = (1 - debtWeight) * costOfEquity + debtWeight * costOfDebt * (1 - taxRate);
      if (wacc > 0) {
        discountRate = wacc;
        discountRateBasis = `WACC ${pct(wacc)} (${pct(debtWeight)} debt at ${pct(costOfDebt)} pre-tax cost of debt, ${pct(1 - debtWeight)} equity at ${pct(costOfEquity)} cost of equity, ${pct(taxRate)} tax rate)`;
      }
    }

    const fcfGrowth = trailingCagr(years, (year) => year.freeCashFlow, 'Free cash flow') ?? earningsGrowth;
    const dcfGrowth = fcfGrowth ? clamp(fcfGrowth.rate, MIN_GROWTH, MAX_GROWTH) : DEFAULT_TERMINAL_GROWTH;
    const dcfGrowthBasis = fcfGrowth
      ? `${fcfGrowth.basis}${fcfGrowth.rate > MAX_GROWTH ? `, capped at ${pct(MAX_GROWTH)}` : fcfGrowth.rate < MIN_GROWTH ? ', floored at 0%' : ''}`
      : `assumed ${pct(DEFAULT_TERMINAL_GROWTH)} growth because history is missing`;
    const freeCashFlow = latest?.freeCashFlow ?? null;
    const shares = latest?.shares ?? null;
    let dcfValue: number | null = null;
    let dcfNote: string | null = null;
    if (isFinancial) {
      dcfNote = 'Banks and NBFCs: deposits and loans distort free cash flow and debt, so DCF is not meaningful. Use Price/Book against Return on Equity instead.';
    } else if (freeCashFlow == null || freeCashFlow <= 0) {
      dcfNote = 'Latest annual free cash flow is negative, so a DCF on it is not meaningful. Use the earnings-based methods above.';
    } else if (shares == null) {
      dcfNote = 'Needs the share count in the latest annual statement.';
    } else if (discountRate <= DEFAULT_TERMINAL_GROWTH + 0.005) {
      dcfNote = 'The discount rate is too close to terminal growth for a stable estimate.';
    } else {
      dcfValue = discountedCashFlow({
        freeCashFlow, growth: dcfGrowth, discountRate,
        terminalGrowth: DEFAULT_TERMINAL_GROWTH, cash: cash ?? 0, debt: totalDebt ?? 0, shares,
      });
      if (dcfValue == null) dcfNote = 'Debt is higher than the estimated business value, so no positive value per share remains.';
      if (cash == null || totalDebt == null) notes.push('Cash or debt was missing in the annual statement, so it was treated as zero in the DCF.');
    }

    const dcfDescription = isFinancial
      ? 'Skipped for banks and NBFCs because deposits and loans distort free cash flow and debt. Use Price/Book against Return on Equity instead.'
      : `5-year free cash flow model at ${pct(dcfGrowth)} growth (${dcfGrowthBasis}), discounted at ${discountRateBasis}, terminal growth ${pct(DEFAULT_TERMINAL_GROWTH)}, plus cash minus debt, divided by shares.`;

    const methods: ValuationMethod[] = [
      {
        key: 'GRAHAM_NUMBER',
        name: 'Graham Number',
        fairValue: round2(grahamNumber),
        description: 'Square root of (22.5 x EPS x book value per share). Suits stable manufacturing and value stocks better than asset-light IT or FMCG companies.',
        note: grahamNumber == null ? 'Needs positive EPS and positive book value per share.' : null,
      },
      {
        key: 'GRAHAM_GROWTH',
        name: 'Graham Growth Formula',
        ...grahamGrowth,
      },
      {
        key: 'RELATIVE_PE',
        name: 'Relative P/E',
        fairValue: round2(relativePe),
        description: `Company EPS x ${marketPe.pe.toFixed(1)}x P/E (${marketPe.basis}). Sector data is not stored, so this is a broad market proxy, not a true peer or sector median.`,
        note: relativePe == null ? 'Needs positive EPS.' : null,
      },
      {
        key: 'DCF',
        name: 'Discounted Cash Flow (DCF)',
        fairValue: round2(dcfValue),
        description: dcfDescription,
        note: dcfNote,
      },
    ];

    const values = methods.map((method) => method.fairValue).filter((value): value is number => value != null && value > 0);
    const fairValueMedian = median(values);
    const fairValueLow = values.length ? Math.min(...values) : null;
    const fairValueHigh = values.length ? Math.max(...values) : null;
    const buyBelowPrice = fairValueMedian != null ? fairValueMedian * (1 - DEFAULT_MARGIN_OF_SAFETY) : null;
    const upsidePercent = fairValueMedian != null && price != null && price > 0 ? (fairValueMedian - price) / price * 100 : null;

    if (isFinancial) notes.push('Interest expense is a large share of revenue, so this looks like a bank or NBFC. DCF is skipped; compare Price/Book with Return on Equity.');
    if (values.length === 1) notes.push('Only one method returned a value, so the range is weak. Compare it with other data before you rely on it.');
    if (history && history.currency !== 'INR') notes.push(`Yahoo statements are in ${history.currency}; values were converted to INR.`);
    notes.push('Compare at least two methods and treat the answer as a range.');
    notes.push('Margin of safety: many investors buy 20-30% below their estimate, if it fits their own risk tolerance.');
    notes.push('These are estimates from third-party data. They are not a recommendation from MarketLens or a financial advisor.');

    return {
      source: 'MarketLens calculation' as const,
      yahooSymbol: history?.yahooSymbol ?? core.yahooSymbol ?? null,
      updatedAt: new Date().toISOString(),
      currency: 'INR',
      currentPrice: price ?? null,
      statementFiscalYearEnd: latest ? latest.date.toISOString() : null,
      methods,
      summary: {
        fairValueLow: round2(fairValueLow),
        fairValueHigh: round2(fairValueHigh),
        fairValueMedian: round2(fairValueMedian),
        marginOfSafetyPercent: DEFAULT_MARGIN_OF_SAFETY,
        buyBelowPrice: round2(buyBelowPrice),
        upsidePercent: upsidePercent == null ? null : round2(upsidePercent),
        methodCount: values.length,
      },
      assumptions: DEFAULT_ASSUMPTIONS,
      inputs: { trailingEps: eps, growthRate: growth, growthBasis } satisfies ValuationInputs,
      guidance: VALUATION_GUIDANCE,
      notes,
      unavailable: values.length === 0,
    };
  }, FUNDAMENTAL_MAX_STALE_MS, (data) => data.unavailable ? DEGRADED_FALLBACK_TTL_MS : MARKET_DATA_TTL.VALUATION);
}

export async function getStockValuation(
  stock: Pick<IStock, 'symbol' | 'exchange'>,
  assumptions: ValuationAssumptions = DEFAULT_ASSUMPTIONS,
) {
  let base = await loadBaseValuation(stock);
  // Old cache entries do not store inputs, so refresh them once with the current formulas.
  if (!base.inputs) {
    await MarketDataCache.deleteOne({ key: `${stock.exchange}:${stock.symbol}:VALUATION`.toUpperCase() });
    base = await loadBaseValuation(stock);
  }
  return withAssumptions(base, assumptions);
}
