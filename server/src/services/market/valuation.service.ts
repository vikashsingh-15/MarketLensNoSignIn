import type { IStock } from '../../models/Stock.js';
import { MarketDataCache } from '../../models/MarketDataCache.js';
import { VALUATION_CONFIG } from '../../config/valuation.js';
import { MARKET_DATA_TTL, databaseFirstMarketData } from './marketDataCache.service.js';
import { computeBetaVsNifty, getCoreMarketData, loadValuationHistory, type ValuationYear } from './yahooFinance.service.js';

const FUNDAMENTAL_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const DEGRADED_FALLBACK_TTL_MS = 5 * 60 * 1000;
export const VALUATION_FORMULA_VERSION = 3;

// Rate assumptions now live in config with an as-of date.
export const DEFAULT_RISK_FREE_RATE = VALUATION_CONFIG.rates.riskFreeRate;
export const DEFAULT_EQUITY_RISK_PREMIUM = VALUATION_CONFIG.rates.equityRiskPremium;
export const DEFAULT_TERMINAL_GROWTH = VALUATION_CONFIG.rates.terminalGrowth;
export const DEFAULT_LONG_TERM_GROWTH = VALUATION_CONFIG.rates.longTermGrowth;
export const DEFAULT_AAA_BOND_YIELD = VALUATION_CONFIG.rates.aaaBondYield;
export const DEFAULT_MARGIN_OF_SAFETY = VALUATION_CONFIG.rates.marginOfSafety;

const DCF_YEARS = VALUATION_CONFIG.limits.dcfYears;
const MIN_DISCOUNT_TERMINAL_GAP = VALUATION_CONFIG.limits.minDiscountTerminalGap;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number | null) => value == null ? null : Math.round(value * 100) / 100;
const round4 = (value: number | null) => value == null ? null : Math.round(value * 10000) / 10000;
const pct = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

export const median = (values: number[]) => percentile(values, 0.5);

export interface ValuationAssumptions { aaaBondYield: number; marginOfSafety: number }

const DEFAULT_ASSUMPTIONS: ValuationAssumptions = {
  aaaBondYield: DEFAULT_AAA_BOND_YIELD,
  marginOfSafety: DEFAULT_MARGIN_OF_SAFETY,
};

// Query values are percentages, for example aaaBondYield=8 and marginOfSafety=25.
export function parseValuationAssumptions(query: { aaaBondYield?: unknown; marginOfSafety?: unknown }):
  { ok: true; value: ValuationAssumptions } | { ok: false; message: string } {
  const yieldResult = parseAssumptionPercent(query.aaaBondYield, DEFAULT_AAA_BOND_YIELD, VALUATION_CONFIG.limits.minAaaBondYield * 100, VALUATION_CONFIG.limits.maxAaaBondYield * 100, 'aaaBondYield');
  if (!yieldResult.ok) return yieldResult;
  const marginResult = parseAssumptionPercent(query.marginOfSafety, DEFAULT_MARGIN_OF_SAFETY, 0, VALUATION_CONFIG.limits.maxMarginOfSafety * 100, 'marginOfSafety');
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

// ---------------------------------------------------------------------------
// Stock classification from Yahoo sector and industry.
// ---------------------------------------------------------------------------

export type StockType = 'financial' | 'dividend-stable' | 'cyclical' | 'general';

export interface StockClassification {
  type: StockType;
  sector: string | null;
  industry: string | null;
  known: boolean;
  basis: string;
}

const FINANCIAL_INDUSTRY_PATTERN = /bank|nbfc|insurance|financ|capital markets|asset management|credit|broker|mortgage|invest/i;
const CYCLICAL_SECTORS = new Set(['basic materials', 'energy', 'industrials', 'consumer cyclical', 'real estate']);
const CYCLICAL_INDUSTRY_PATTERN = /steel|cement|metal|mining|oil|gas|auto|construction|machinery|chemical|airline|shipping|textile|paper|aluminum|copper|coal|building|real estate/i;
export function classifyStock(input: {
  sector: string | null;
  industry: string | null;
  dividendYield: number | null;
  years: ValuationYear[];
}): StockClassification {
  const sector = text(input.sector);
  const industry = text(input.industry);
  const known = Boolean(sector || industry);
  if (!known) {
    return {
      type: 'general',
      sector: null,
      industry: null,
      known: false,
      basis: 'Yahoo sector and industry are missing; classified as general with low confidence.',
    };
  }
  const sectorLower = sector?.toLowerCase() ?? '';
  const industryLower = industry?.toLowerCase() ?? '';
  const label = [sector, industry].filter(Boolean).join(' / ');

  if (sectorLower === 'financial services' || FINANCIAL_INDUSTRY_PATTERN.test(industryLower)) {
    return { type: 'financial', sector, industry, known, basis: `Yahoo sector/industry "${label}" is a financial business, so P/B methods are used.` };
  }
  if (CYCLICAL_SECTORS.has(sectorLower) || CYCLICAL_INDUSTRY_PATTERN.test(industryLower)) {
    return { type: 'cyclical', sector, industry, known, basis: `Yahoo sector/industry "${label}" is cyclical, so EBITDA and P/B methods are used.` };
  }
  // Dividend-stable needs proof from the statements: dividends in each of the
  // last 5 years and a payout ratio of at least 40% of latest profit.
  const sortedYears = [...input.years].sort((a, b) => a.date.getTime() - b.date.getTime());
  const lastYears = sortedYears.slice(-VALUATION_CONFIG.classification.minDividendYears);
  const dividendsInAllYears = lastYears.length === VALUATION_CONFIG.classification.minDividendYears
    && lastYears.every((year) => year.dividendPerShare != null && year.dividendPerShare > 0);
  const latestYear = sortedYears.at(-1) ?? null;
  const latestEps = latestYear?.shares != null && latestYear.shares > 0 && latestYear.netIncome != null && latestYear.netIncome > 0
    ? latestYear.netIncome / latestYear.shares : null;
  const payoutRatio = latestEps != null && latestYear?.dividendPerShare != null && latestYear.dividendPerShare > 0
    ? latestYear.dividendPerShare / latestEps : null;
  const stableDividend = dividendsInAllYears && payoutRatio != null && payoutRatio >= VALUATION_CONFIG.classification.minPayoutRatio;
  if (stableDividend) {
    return {
      type: 'dividend-stable',
      sector,
      industry,
      known,
      basis: `Dividends were paid in each of the last ${VALUATION_CONFIG.classification.minDividendYears} years and the payout ratio is ${pct(payoutRatio!)} of profit, so dividend discount, peer P/E and DCF methods are used.`,
    };
  }
  const dividendReason = lastYears.length < VALUATION_CONFIG.classification.minDividendYears
    ? `dividend data for each of the last ${VALUATION_CONFIG.classification.minDividendYears} years is not available (only ${lastYears.length} annual statements)`
    : dividendsInAllYears
      ? `payout ratio ${payoutRatio != null ? pct(payoutRatio) : 'missing'} is below ${pct(VALUATION_CONFIG.classification.minPayoutRatio)}`
      : `dividends were not paid in each of the last ${VALUATION_CONFIG.classification.minDividendYears} years`;
  return { type: 'general', sector, industry, known, basis: `Yahoo sector/industry "${label}" is neither financial nor cyclical, and ${dividendReason}, so general methods are used.` };
}

// ---------------------------------------------------------------------------
// Peer multiples from cached quotes and fundamentals of other stocks.
// ---------------------------------------------------------------------------

export interface PeerPercentiles { p25: number; p50: number; p75: number; count: number; level: 'industry' | 'sector' }
export interface PeerMultiples {
  pe: PeerPercentiles | null;
  pb: PeerPercentiles | null;
  evEbitda: PeerPercentiles | null;
  industry: string | null;
  sector: string | null;
  industryCount: number;
  sectorCount: number;
}

export function filterPeerMultiples(values: number[], bounds: { min: number; max: number }): number[] {
  const valid = values.filter((value) => Number.isFinite(value) && value >= bounds.min && value <= bounds.max);
  if (valid.length < 5) return valid;
  const q1 = percentile(valid, 0.25)!;
  const q3 = percentile(valid, 0.75)!;
  const iqr = q3 - q1;
  if (iqr <= 0) return valid;
  const lower = Math.max(bounds.min, q1 - 1.5 * iqr);
  const upper = Math.min(bounds.max, q3 + 1.5 * iqr);
  return valid.filter((value) => value >= lower && value <= upper);
}

export function summarisePeerMultiple(
  industryValues: Array<number | null>,
  sectorValues: Array<number | null>,
  bounds: { min: number; max: number },
): PeerPercentiles | null {
  const usable = (values: Array<number | null>) => filterPeerMultiples(values.filter(isNumber), bounds);
  const industry = usable(industryValues);
  if (industry.length >= VALUATION_CONFIG.limits.minPeers) {
    return { p25: percentile(industry, 0.25)!, p50: percentile(industry, 0.5)!, p75: percentile(industry, 0.75)!, count: industry.length, level: 'industry' };
  }
  const sector = usable(sectorValues);
  if (sector.length >= VALUATION_CONFIG.limits.minPeers) {
    return { p25: percentile(sector, 0.25)!, p50: percentile(sector, 0.5)!, p75: percentile(sector, 0.75)!, count: sector.length, level: 'sector' };
  }
  return null;
}

interface PeerCandidate {
  sector: string | null;
  industry: string | null;
  pe: number | null;
  pb: number | null;
  evEbitda: number | null;
}

async function loadPeerMultiples(stock: Pick<IStock, 'symbol' | 'exchange'>, classification: StockClassification): Promise<PeerMultiples> {
  const empty: PeerMultiples = { pe: null, pb: null, evEbitda: null, industry: classification.industry, sector: classification.sector, industryCount: 0, sectorCount: 0 };
  if (!classification.industry && !classification.sector) return empty;
  const entries = await MarketDataCache.find({
    kind: { $in: ['QUOTE', 'FUNDAMENTALS', 'ADVANCED'] },
    symbol: { $ne: stock.symbol.toUpperCase() },
  }).select('symbol exchange kind data fetchedAt').lean();
  interface PeerRecord { stamps: Record<string, number>; quote?: Record<string, unknown>; fundamentals?: Record<string, unknown>; advanced?: Record<string, unknown> }
  const byPeer = new Map<string, PeerRecord>();
  for (const entry of entries) {
    const key = `${String(entry.exchange).toUpperCase()}:${String(entry.symbol).toUpperCase()}`;
    const record = byPeer.get(key) ?? { stamps: {} };
    const stamp = new Date(entry.fetchedAt).getTime();
    if (!(record.stamps[entry.kind] != null && record.stamps[entry.kind]! >= stamp)) {
      record.stamps[entry.kind] = stamp;
      record[entry.kind === 'QUOTE' ? 'quote' : entry.kind === 'FUNDAMENTALS' ? 'fundamentals' : 'advanced'] = entry.data as Record<string, unknown>;
    }
    byPeer.set(key, record);
  }
  const candidates: PeerCandidate[] = [];
  for (const record of byPeer.values()) {
    const quote = record.quote;
    if (!quote) continue;
    const currency = text(quote.currency);
    if (currency && currency.toUpperCase() !== 'INR') continue;
    const sector = text(quote.sector);
    const industry = text(quote.industry);
    if (!sector && !industry) continue;
    const fundamentals = record.fundamentals ?? {};
    const screening = (fundamentals.screening ?? {}) as Record<string, unknown>;
    const extended = (fundamentals.extended ?? {}) as Record<string, unknown>;
    const price = isNumber(quote.currentPrice) && quote.currentPrice > 0 ? quote.currentPrice : null;
    const marketCap = isNumber(quote.marketCap) && quote.marketCap > 0 ? quote.marketCap : null;
    const eps = isNumber(screening.trailingEps) ? screening.trailingEps : null;
    const bvps = isNumber(screening.bookValuePerShare) ? screening.bookValuePerShare : null;
    const trailingPe = isNumber(quote.trailingPE) ? quote.trailingPE : null;
    const pe = trailingPe != null && trailingPe > 0 ? trailingPe : price != null && eps != null && eps > 0 ? price / eps : null;
    const pb = isNumber(screening.priceToBook) && screening.priceToBook > 0
      ? screening.priceToBook
      : price != null && bvps != null && bvps > 0 ? price / bvps : null;
    const ebitda = isNumber(extended.ebitda) ? extended.ebitda : null;
    const totalDebt = isNumber(extended.totalDebt) ? extended.totalDebt : isNumber(screening.totalDebt) ? screening.totalDebt : null;
    const totalCash = isNumber(extended.totalCash) ? extended.totalCash : null;
    const advancedEv = isNumber(record.advanced?.enterpriseToEbitda) ? record.advanced!.enterpriseToEbitda as number : null;
    const evEbitda = advancedEv != null && advancedEv > 0
      ? advancedEv
      : marketCap != null && ebitda != null && ebitda > 0 && totalDebt != null && totalCash != null
        ? (marketCap + totalDebt - totalCash) / ebitda
        : null;
    candidates.push({ sector, industry, pe, pb, evEbitda });
  }
  const industryKey = classification.industry?.toLowerCase() ?? null;
  const sectorKey = classification.sector?.toLowerCase() ?? null;
  const sameIndustry = industryKey ? candidates.filter((peer) => peer.industry?.toLowerCase() === industryKey) : [];
  const sameSector = sectorKey ? candidates.filter((peer) => peer.sector?.toLowerCase() === sectorKey) : [];
  const bounds = VALUATION_CONFIG.limits.peerBounds;
  const metric = (key: 'pe' | 'pb' | 'evEbitda') => summarisePeerMultiple(
    sameIndustry.map((peer) => peer[key]),
    sameSector.map((peer) => peer[key]),
    bounds[key],
  );
  return {
    pe: metric('pe'),
    pb: metric('pb'),
    evEbitda: metric('evEbitda'),
    industry: classification.industry,
    sector: classification.sector,
    industryCount: sameIndustry.length,
    sectorCount: sameSector.length,
  };
}

// ---------------------------------------------------------------------------
// Method helpers.
// ---------------------------------------------------------------------------

function trailingCagr(
  years: ValuationYear[],
  pick: (year: ValuationYear) => number | null,
  label: string,
  maxYears: number,
): { rate: number; basis: string } | null {
  const points = years
    .map((year) => ({ date: year.date, value: pick(year) }))
    .filter((item): item is { date: Date; value: number } => item.value != null && item.value > 0)
    .slice(-maxYears);
  if (points.length < 2) return null;
  const first = points[0]!;
  const last = points.at(-1)!;
  const span = (last.date.getTime() - first.date.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
  if (span < 0.75) return null;
  const rate = Math.pow(last.value / first.value, 1 / span) - 1;
  if (!Number.isFinite(rate)) return null;
  return { rate, basis: `${label} CAGR of ${pct(rate)} over ${span.toFixed(1)} years from annual statements` };
}

export function growthEstimate(years: ValuationYear[], options: { allowFreeCashFlow?: boolean } = {}) {
  const freeCashFlowGrowth = options.allowFreeCashFlow === false
    ? null
    : trailingCagr(years, (year) => year.freeCashFlow, 'Free cash flow', VALUATION_CONFIG.limits.normalisedFcfYears);
  return freeCashFlowGrowth
    ?? trailingCagr(years, (year) => year.netIncome, 'Net income', VALUATION_CONFIG.limits.normalisedFcfYears);
}

export function normaliseFreeCashFlow(years: ValuationYear[]): { value: number; years: number; basis: string } | null {
  const points = [...years]
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .filter((year) => year.freeCashFlow != null && Number.isFinite(year.freeCashFlow))
    .slice(-VALUATION_CONFIG.limits.normalisedFcfYears);
  if (points.length < VALUATION_CONFIG.limits.minNormalisedFcfYears) return null;
  const value = mean(points.map((year) => year.freeCashFlow!));
  return { value, years: points.length, basis: `average free cash flow over ${points.length} annual statements` };
}

export function normaliseEbitda(years: ValuationYear[]): { value: number; years: number; basis: string } | null {
  const points = [...years]
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .filter((year) => year.ebitda != null && Number.isFinite(year.ebitda))
    .slice(-VALUATION_CONFIG.limits.normalisedFcfYears);
  if (points.length < VALUATION_CONFIG.limits.minNormalisedEbitdaYears) return null;
  const value = mean(points.map((year) => year.ebitda!));
  return { value, years: points.length, basis: `average EBITDA over ${points.length} annual statements` };
}

export function discountedCashFlow(input: {
  freeCashFlow: number;
  growth: number;
  discountRate: number;
  terminalGrowth: number;
  cash: number;
  debt: number;
  shares: number;
}) {
  if (input.shares <= 0) return null;
  if (input.discountRate <= input.terminalGrowth + MIN_DISCOUNT_TERMINAL_GAP) return null;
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

function dcfScenarios(input: {
  freeCashFlow: number;
  growth: number;
  discountRate: number;
  terminalGrowth: number;
  cash: number;
  debt: number;
  shares: number;
}) {
  const gp = VALUATION_CONFIG.sensitivity.growthPoints;
  const dp = VALUATION_CONFIG.sensitivity.discountPoints;
  const value = (growth: number, discountRate: number) => discountedCashFlow({
    ...input,
    growth,
    discountRate,
    terminalGrowth: Math.min(input.terminalGrowth, discountRate - MIN_DISCOUNT_TERMINAL_GAP),
  });
  return {
    bear: value(input.growth - gp, input.discountRate + dp),
    base: value(input.growth, input.discountRate),
    bull: value(input.growth + gp, input.discountRate - dp),
  };
}

function justifiedPbNote(roe: number | null, growth: number | null, costOfEquity: number, bookValuePerShare: number | null): string | null {
  if (roe == null || roe <= 0) return 'Needs positive return on equity.';
  if (bookValuePerShare == null || bookValuePerShare <= 0) return 'Needs positive book value per share.';
  if (growth == null) return 'Needs a long-term growth assumption.';
  if (costOfEquity <= growth + MIN_DISCOUNT_TERMINAL_GAP) return `The cost of equity (${pct(costOfEquity)}) is too close to growth (${pct(growth)}).`;
  if (roe <= growth) return 'Growth is at or above return on equity, so justified P/B is not positive.';
  return null;
}

function justifiedPbValue(roe: number | null, growth: number | null, costOfEquity: number, bookValuePerShare: number | null) {
  if (justifiedPbNote(roe, growth, costOfEquity, bookValuePerShare) != null) return null;
  const pb = (roe! - growth!) / (costOfEquity - growth!);
  return pb > 0 ? pb * bookValuePerShare! : null;
}

function justifiedPbScenarios(roe: number | null, growth: number | null, costOfEquity: number, bookValuePerShare: number | null, growthPoints: number) {
  if (growth == null) return { bear: null, base: null, bull: null };
  const dp = VALUATION_CONFIG.sensitivity.discountPoints;
  return {
    bear: justifiedPbValue(roe, growth - growthPoints, costOfEquity + dp, bookValuePerShare),
    base: justifiedPbValue(roe, growth, costOfEquity, bookValuePerShare),
    bull: justifiedPbValue(roe, growth + growthPoints, costOfEquity - dp, bookValuePerShare),
  };
}

function dividendDiscountNote(dividendPerShare: number | null, growth: number | null, costOfEquity: number): string | null {
  if (dividendPerShare == null || dividendPerShare <= 0) return 'Needs positive dividend per share from the annual statements.';
  if (growth == null) return 'Needs a long-term growth assumption.';
  if (costOfEquity <= growth + MIN_DISCOUNT_TERMINAL_GAP) return `The cost of equity (${pct(costOfEquity)}) is too close to growth (${pct(growth)}).`;
  return null;
}

function dividendDiscountValue(dividendPerShare: number | null, growth: number | null, costOfEquity: number) {
  if (dividendDiscountNote(dividendPerShare, growth, costOfEquity) != null) return null;
  const value = dividendPerShare! * (1 + growth!) / (costOfEquity - growth!);
  return value > 0 ? value : null;
}

function dividendDiscountScenarios(dividendPerShare: number | null, growth: number | null, costOfEquity: number, growthPoints: number) {
  if (growth == null) return { bear: null, base: null, bull: null };
  const dp = VALUATION_CONFIG.sensitivity.discountPoints;
  return {
    bear: dividendDiscountValue(dividendPerShare, growth - growthPoints, costOfEquity + dp),
    base: dividendDiscountValue(dividendPerShare, growth, costOfEquity),
    bull: dividendDiscountValue(dividendPerShare, growth + growthPoints, costOfEquity - dp),
  };
}

function dcfScenarioFailure(input: {
  freeCashFlow: number | null;
  growth: number | null;
  discountRate: number;
  terminalGrowth: number;
  cash: number | null;
  debt: number | null;
  shares: number | null;
}): string | null {
  if (input.freeCashFlow == null || input.freeCashFlow <= 0) return 'Normalised free cash flow is negative or missing.';
  if (input.growth == null) return 'Growth is missing.';
  if (input.shares == null || input.shares <= 0 || input.debt == null || input.cash == null) return 'Share count, total debt or cash is missing.';
  const terminalGrowth = Math.min(input.terminalGrowth, input.discountRate - MIN_DISCOUNT_TERMINAL_GAP);
  if (input.discountRate <= terminalGrowth + MIN_DISCOUNT_TERMINAL_GAP) return 'The scenario discount rate is too close to terminal growth.';
  return 'Debt is higher than the estimated business value in this case.';
}

function evEbitdaValue(ebitda: number | null, multiple: number, debt: number | null, cash: number | null, shares: number | null) {
  if (ebitda == null || ebitda <= 0 || debt == null || cash == null || shares == null || shares <= 0) return null;
  const equity = ebitda * multiple - debt + cash;
  return equity > 0 ? equity / shares : null;
}

function evEbitdaScenarios(ebitda: number | null, peer: PeerPercentiles | null, debt: number | null, cash: number | null, shares: number | null) {
  if (!peer) return { bear: null, base: null, bull: null };
  return {
    bear: evEbitdaValue(ebitda, peer.p25, debt, cash, shares),
    base: evEbitdaValue(ebitda, peer.p50, debt, cash, shares),
    bull: evEbitdaValue(ebitda, peer.p75, debt, cash, shares),
  };
}

function evEbitdaScenarioNote(ebitda: number | null, multiple: number, debt: number | null, cash: number | null, shares: number | null): string | null {
  if (ebitda == null || ebitda <= 0) return 'EBITDA is negative or missing.';
  if (debt == null || cash == null || shares == null || shares <= 0) return 'Share count, total debt or cash is missing.';
  const equity = ebitda * multiple - debt + cash;
  return equity > 0 ? null : `Debt is higher than the estimated business value at the ${multiple.toFixed(1)}x multiple.`;
}

function buildGrahamGrowth(eps: number | null, growth: number | null, growthBasis: string | null, aaaBondYield: number) {
  // Graham growth formula: EPS x (8.5 + 2g) x 4.4 / Y, with g and Y in percent.
  const value = eps != null && eps > 0 && growth != null
    ? eps * (8.5 + 2 * (growth * 100)) * 4.4 / (aaaBondYield * 100)
    : null;
  const description = `EPS x (8.5 + 2g) x 4.4 / Y with g = ${growth != null ? pct(growth) : 'missing'} growth and Y = ${pct(aaaBondYield)} assumed AAA corporate bond yield. ${growthBasis ? `Growth basis: ${growthBasis}.` : ''} The 4.4 base is Graham's US bond yield, so treat this as rough for India. Reference only.`;
  const note = value == null ? 'Needs positive EPS and an earnings growth estimate.' : null;
  return { fairValue: round2(value), description, note };
}

export const VALUATION_GUIDANCE = [
  { stockType: 'Banks, NBFCs and other financials', method: 'Justified P/B from ROE, growth and cost of equity, plus peer P/B. No DCF, Graham or EV/EBITDA.' },
  { stockType: 'Dividend-stable utilities and consumer defensive', method: 'Dividend discount model, peer P/E and DCF.' },
  { stockType: 'Metals, cement, energy and other cyclicals', method: 'EV/EBITDA on 5-year average EBITDA plus peer P/B.' },
  { stockType: 'General companies', method: 'DCF, peer P/E and peer EV/EBITDA.' },
  { stockType: 'Graham formulas', method: 'Reference only, excluded from the base value.' },
];

export type ValuationMethodKey = 'JUSTIFIED_PB' | 'PEER_PB' | 'DDM' | 'PEER_PE' | 'PEER_EV_EBITDA' | 'EV_EBITDA_AVG' | 'DCF' | 'GRAHAM_NUMBER' | 'GRAHAM_GROWTH';

export interface ValuationMethod {
  key: ValuationMethodKey;
  name: string;
  fairValue: number | null;
  bearValue: number | null;
  bullValue: number | null;
  bearNote: string | null;
  bullNote: string | null;
  description: string;
  note: string | null;
  referenceOnly: boolean;
  weight?: number;
}

export interface PeerCoverage {
  industryCachedPeers: number;
  sectorCachedPeers: number;
  pe: { usable: number; level: 'industry' | 'sector' } | null;
  pb: { usable: number; level: 'industry' | 'sector' } | null;
  evEbitda: { usable: number; level: 'industry' | 'sector' } | null;
}

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface ReverseDcfResult { applicable: boolean; impliedGrowth: number | null; note: string }

export interface ValuationInputs {
  trailingEps: number | null;
  trailingEpsSource: string | null;
  trailingEpsReliable: boolean;
  growthRate: number | null;
  growthBasis: string | null;
  bookValuePerShare: number | null;
  roe: number | null;
  normalisedFreeCashFlow: number | null;
  normalisedFreeCashFlowYears: number | null;
  normalisedEbitda: number | null;
  normalisedEbitdaYears: number | null;
  dividendPerShare: number | null;
  dividendPerShareBasis: string | null;
  costOfEquity: number;
  costOfEquityBasis: string;
  discountRate: number;
  discountRateBasis: string;
  terminalGrowth: number;
  longTermGrowth: number;
  peerSample: { pe: PeerPercentiles | null; pb: PeerPercentiles | null; evEbitda: PeerPercentiles | null };
}

export interface ValuationSummary {
  fairValueLow: number | null;
  fairValueHigh: number | null;
  fairValueMedian: number | null; // kept for compatibility; equals the base value
  bearValue: number | null;
  bearNote: string | null;
  baseValue: number | null;
  bullValue: number | null;
  bullNote: string | null;
  marginOfSafetyPercent: number;
  buyBelowPrice: number | null;
  upsidePercent: number | null;
  methodCount: number;
  confidence: ConfidenceLevel;
  confidenceReasons: string[];
  status: 'OK' | 'NOT_ENOUGH_DATA';
  weighting: Array<{ key: ValuationMethodKey; name: string; weight: number; weightShare: number }>;
}

export interface ValuationComputeInput {
  currentPrice: number | null;
  currency: string;
  statementCurrency: string | null;
  classification: StockClassification;
  years: ValuationYear[];
  trailingEps: number | null;
  trailingEpsReliable: boolean;
  trailingEpsSource: string | null;
  bookValuePerShare: number | null;
  roe: number | null;
  growth: { rate: number; basis: string } | null;
  costOfEquity: number;
  costOfEquityBasis: string;
  discountRate: number;
  discountRateBasis: string;
  dividendPerShare: number | null;
  dividendPerShareBasis: string | null;
  dividendYield: number | null;
  peers: PeerMultiples | null;
  aaaBondYield?: number;
  upstreamMissingInputs?: string[];
  now?: Date;
}

export interface ValuationComputeResult {
  classification: StockClassification;
  methods: ValuationMethod[];
  summary: ValuationSummary;
  reverseDcf: ReverseDcfResult;
  inputs: ValuationInputs;
  peerCoverage: PeerCoverage;
  notes: string[];
  unavailable: boolean;
}

function computeReverseDcf(input: {
  type: StockType;
  price: number | null;
  freeCashFlow: { value: number } | null;
  growth: number | null;
  discountRate: number;
  terminalGrowth: number;
  debt: number | null;
  cash: number | null;
  shares: number | null;
}): ReverseDcfResult {
  if (input.type === 'financial') {
    return { applicable: false, impliedGrowth: null, note: 'Reverse DCF is not calculated for financial stocks because free cash flow is distorted by deposits and loans.' };
  }
  if (input.freeCashFlow == null || input.freeCashFlow.value <= 0) {
    return { applicable: false, impliedGrowth: null, note: 'Reverse DCF needs 3-5 years of positive normalised free cash flow.' };
  }
  if (input.price == null || input.price <= 0 || input.shares == null || input.shares <= 0 || input.debt == null || input.cash == null) {
    return { applicable: false, impliedGrowth: null, note: 'Reverse DCF needs the current price, shares, total debt and cash.' };
  }
  if (input.growth == null) {
    return { applicable: false, impliedGrowth: null, note: 'Reverse DCF needs a base growth estimate from the annual statements.' };
  }
  const terminalGrowth = Math.min(input.terminalGrowth, input.discountRate - MIN_DISCOUNT_TERMINAL_GAP);
  if (input.discountRate <= terminalGrowth + MIN_DISCOUNT_TERMINAL_GAP) {
    return { applicable: false, impliedGrowth: null, note: 'The discount rate is too close to terminal growth for a reverse DCF.' };
  }
  const enterprisePresentValue = (growth: number) => {
    let presentValue = 0;
    let projected = input.freeCashFlow!.value;
    for (let year = 1; year <= DCF_YEARS; year += 1) {
      projected *= 1 + growth;
      presentValue += projected / (1 + input.discountRate) ** year;
    }
    const terminalValue = projected * (1 + terminalGrowth) / (input.discountRate - terminalGrowth);
    return presentValue + terminalValue / (1 + input.discountRate) ** DCF_YEARS;
  };
  const target = input.price * input.shares - input.cash + input.debt;
  if (target <= 0) {
    return { applicable: false, impliedGrowth: null, note: 'Net debt is higher than the market value of equity, so reverse DCF has no positive target.' };
  }
  let low = -0.75;
  let high = 1;
  const lowValue = enterprisePresentValue(low);
  const highValue = enterprisePresentValue(high);
  if (lowValue > target) {
    return { applicable: false, impliedGrowth: null, note: 'The price is below the value implied by a -75% yearly decline in free cash flow.' };
  }
  if (highValue < target) {
    return { applicable: false, impliedGrowth: null, note: 'The price implies more than 100% yearly growth, above the reverse DCF search range.' };
  }
  for (let i = 0; i < 80; i += 1) {
    const mid = (low + high) / 2;
    if (enterprisePresentValue(mid) < target) low = mid;
    else high = mid;
  }
  const impliedGrowth = (low + high) / 2;
  return {
    applicable: true,
    impliedGrowth: round4(impliedGrowth),
    note: `At the current price of ${input.price.toFixed(2)} and the base assumptions (${pct(input.discountRate)} discount rate, ${pct(terminalGrowth)} terminal growth), the 5-year DCF implies ${pct(impliedGrowth)} yearly free cash flow growth from the normalised base.`,
  };
}

export function assessConfidence(input: {
  classification: StockClassification;
  applicableValues: number[];
  baseValue: number | null;
  latestStatementDate: Date | null;
  missingInputs: string[];
  peerFallbackUsed: boolean;
  now: Date;
}): { level: ConfidenceLevel; reasons: string[] } {
  const rank: Record<ConfidenceLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
  let level: ConfidenceLevel = 'HIGH';
  const lowerTo = (next: ConfidenceLevel) => { if (rank[next] < rank[level]) level = next; };
  const reasons: string[] = [];
  const count = input.applicableValues.length;
  const cfg = VALUATION_CONFIG.confidence;

  if (!input.classification.known) {
    lowerTo('LOW');
    reasons.push('Yahoo sector and industry are unknown, so the stock is treated as general with low confidence.');
  }
  if (count === 0) {
    lowerTo('LOW');
    reasons.push('No applicable method returned a value, so the result is "Not enough data".');
  } else if (count === 1) {
    lowerTo('LOW');
    reasons.push('Only one applicable method returned a value.');
  } else if (count < cfg.highMethodCount) {
    lowerTo('MEDIUM');
    reasons.push(`${count} applicable methods returned a value.`);
  } else {
    reasons.push(`${count} applicable methods returned a value.`);
  }
  if (count >= 2 && input.baseValue != null && input.baseValue > 0) {
    const spread = (Math.max(...input.applicableValues) - Math.min(...input.applicableValues)) / input.baseValue;
    if (spread <= cfg.maxSpreadHigh) reasons.push(`Methods agree within ${pct(spread)} of the base value.`);
    else if (spread <= cfg.maxSpreadMedium) {
      lowerTo('MEDIUM');
      reasons.push(`Methods spread by ${pct(spread)} of the base value.`);
    } else {
      lowerTo('LOW');
      reasons.push(`Methods spread widely (${pct(spread)} of the base value).`);
    }
  }
  if (!input.latestStatementDate) {
    lowerTo('MEDIUM');
    reasons.push('The latest annual statement date is missing, so data age is unknown.');
  } else {
    const ageMonths = (input.now.getTime() - input.latestStatementDate.getTime()) / (30.4375 * 24 * 60 * 60 * 1000);
    if (ageMonths < cfg.maxAgeHighMonths) {
      reasons.push(`Latest annual statement is ${ageMonths.toFixed(1)} months old, under ${cfg.maxAgeHighMonths} months.`);
    } else if (ageMonths <= cfg.maxAgeLowMonths) {
      lowerTo('MEDIUM');
      reasons.push(`Latest annual statement is ${ageMonths.toFixed(1)} months old, between ${cfg.maxAgeHighMonths} and ${cfg.maxAgeLowMonths} months.`);
    } else {
      lowerTo('LOW');
      reasons.push(`Latest annual statement is ${ageMonths.toFixed(1)} months old, over ${cfg.maxAgeLowMonths} months.`);
    }
  }
  if (input.missingInputs.length > 0) {
    lowerTo(input.missingInputs.length >= 3 ? 'LOW' : 'MEDIUM');
    reasons.push(`Missing or limited inputs: ${input.missingInputs.join(', ')}.`);
  }
  if (input.peerFallbackUsed) {
    lowerTo('MEDIUM');
    reasons.push(`Peer multiples fell back to the sector because the industry had fewer than ${VALUATION_CONFIG.limits.minPeers} usable peers.`);
  }
  if (count === 0) level = 'LOW';
  return { level, reasons };
}

export function computeValuation(input: ValuationComputeInput): ValuationComputeResult {
  const cfg = VALUATION_CONFIG;
  const now = input.now ?? new Date();
  const years = [...input.years].sort((a, b) => a.date.getTime() - b.date.getTime());
  const latest = years.at(-1) ?? null;
  const { classification } = input;
  const minPeers = cfg.limits.minPeers;
  const gap = MIN_DISCOUNT_TERMINAL_GAP;

  const statementEps = latest?.shares != null && latest.shares > 0 && latest.netIncome != null ? latest.netIncome / latest.shares : null;
  const useTrailingEps = input.trailingEps != null && input.trailingEpsReliable;
  const eps = useTrailingEps ? input.trailingEps : statementEps;
  const epsSource = useTrailingEps
    ? (input.trailingEpsSource ?? 'trailing 12-month EPS')
    : statementEps != null ? 'latest annual statement EPS (trailing 12-month EPS unavailable)' : null;
  const statementBvps = latest?.shares != null && latest.shares > 0 && latest.equity != null ? latest.equity / latest.shares : null;
  const bvps = input.bookValuePerShare ?? statementBvps;
  const statementRoe = latest?.equity != null && latest.equity > 0 && latest.netIncome != null ? latest.netIncome / latest.equity : null;
  const roe = input.roe ?? statementRoe;
  const shares = latest?.shares ?? null;
  const debt = latest?.totalDebt ?? null;
  const cash = latest?.cash ?? null;
  const growthRaw = input.growth;
  const growth = growthRaw ? clamp(growthRaw.rate, cfg.limits.minGrowth, cfg.limits.maxGrowth) : null;
  const growthBasis = growthRaw
    ? `${growthRaw.basis}${growthRaw.rate > cfg.limits.maxGrowth ? `, capped at ${pct(cfg.limits.maxGrowth)}` : growthRaw.rate < cfg.limits.minGrowth ? ', floored at 0%' : ''}`
    : null;
  const fcfNormalised = normaliseFreeCashFlow(years);
  const avgEbitda = normaliseEbitda(years);
  const peerPe = input.peers?.pe ?? null;
  const peerPb = input.peers?.pb ?? null;
  const peerEv = input.peers?.evEbitda ?? null;
  const terminalGrowth = Math.min(cfg.rates.terminalGrowth, input.discountRate - gap);
  const longTermGrowth = cfg.rates.longTermGrowth;
  const aaaBondYield = input.aaaBondYield ?? DEFAULT_AAA_BOND_YIELD;
  const dp = cfg.sensitivity.discountPoints;
  const gp = cfg.sensitivity.growthPoints;
  const longTermGrowthPoints = cfg.sensitivity.longTermGrowthPoints;
  const typeWeights = cfg.typeWeights[classification.type] ?? {};

  const makeMethod = (
    key: ValuationMethodKey,
    name: string,
    scenario: { bear: number | null; base: number | null; bull: number | null },
    description: string,
    note: string | null,
    scenarioNotes: { bear?: string | null; bull?: string | null } = {},
  ): ValuationMethod => {
    const base = scenario.base;
    const bear = base != null && scenario.bear != null && scenario.bear > 0 ? scenario.bear : null;
    const bull = base != null && scenario.bull != null && scenario.bull > 0 ? scenario.bull : null;
    return {
      key,
      name,
      fairValue: round2(base),
      bearValue: round2(bear),
      bullValue: round2(bull),
      bearNote: base != null && bear == null ? (scenarioNotes.bear ?? 'Bear case could not be calculated with these inputs.') : null,
      bullNote: base != null && bull == null ? (scenarioNotes.bull ?? 'Bull case could not be calculated with these inputs.') : null,
      description,
      note: base == null ? (note ?? 'Not available.') : null,
      referenceOnly: false,
      weight: typeWeights[key],
    };
  };

  const methods: ValuationMethod[] = [];
  const addGrahamReference = () => {
    // Graham formulas stay in the list for reference only and never enter the result.
    const grahamNumber = eps != null && eps > 0 && bvps != null && bvps > 0 ? Math.sqrt(22.5 * eps * bvps) : null;
    methods.push({
      key: 'GRAHAM_NUMBER',
      name: 'Graham Number (reference only)',
      fairValue: round2(grahamNumber),
      bearValue: null,
      bullValue: null,
      bearNote: null,
      bullNote: null,
      description: 'Square root of (22.5 x EPS x book value per share). Reference only; excluded from the base value.',
      note: grahamNumber == null ? 'Needs positive EPS and positive book value per share.' : null,
      referenceOnly: true,
    });
    const grahamGrowth = buildGrahamGrowth(eps, growth, growthBasis, aaaBondYield);
    methods.push({
      key: 'GRAHAM_GROWTH',
      name: 'Graham Growth Formula (reference only)',
      fairValue: grahamGrowth.fairValue,
      bearValue: null,
      bullValue: null,
      bearNote: null,
      bullNote: null,
      description: grahamGrowth.description.replace(' Reference only.', ''),
      note: grahamGrowth.note,
      referenceOnly: true,
    });
  };

  if (classification.type === 'financial') {
    const justifiedNote = justifiedPbNote(roe, longTermGrowth, input.costOfEquity, bvps);
    const justifiedScenarios = justifiedPbScenarios(roe, longTermGrowth, input.costOfEquity, bvps, longTermGrowthPoints);
    methods.push(makeMethod(
      'JUSTIFIED_PB',
      'Justified P/B',
      justifiedScenarios,
      `Justified P/B = (ROE ${roe != null ? pct(roe) : 'missing'} - g ${pct(longTermGrowth)}) / (cost of equity ${pct(input.costOfEquity)} - g ${pct(longTermGrowth)}) x book value per share ${bvps != null ? bvps.toFixed(2) : 'missing'}. Long-term growth g = ${pct(longTermGrowth)} from config as of ${cfg.asOf}; it is not the 5-year CAGR. Bear and bull vary long-term growth by +/-${(longTermGrowthPoints * 100).toFixed(0)} point and cost of equity by +/-${(dp * 100).toFixed(0)} point.`,
      justifiedNote,
      {
        bear: justifiedPbNote(roe, longTermGrowth - longTermGrowthPoints, input.costOfEquity + dp, bvps),
        bull: justifiedPbNote(roe, longTermGrowth + longTermGrowthPoints, input.costOfEquity - dp, bvps),
      },
    ));
    const pbNote = peerPb == null ? `Needs at least ${minPeers} comparable peers with positive P/B in the same industry, or else the same sector.`
      : bvps == null || bvps <= 0 ? 'Needs positive book value per share.'
        : null;
    methods.push(makeMethod(
      'PEER_PB',
      'Peer P/B',
      peerPb && bvps != null && bvps > 0 ? { bear: bvps * peerPb.p25, base: bvps * peerPb.p50, bull: bvps * peerPb.p75 } : { bear: null, base: null, bull: null },
      peerPb
        ? `Book value per share x peer P/B (${peerPb.level} median ${peerPb.p50.toFixed(2)}x from ${peerPb.count} peers; 25th-75th percentile ${peerPb.p25.toFixed(2)}x-${peerPb.p75.toFixed(2)}x).`
        : `Peer P/B needs at least ${minPeers} comparable peers (same industry, else same sector). Fewer than ${minPeers} usable peers were available.`,
      pbNote,
    ));
  } else if (classification.type === 'dividend-stable') {
    const ddmNote = dividendDiscountNote(input.dividendPerShare, longTermGrowth, input.costOfEquity);
    methods.push(makeMethod(
      'DDM',
      'Dividend Discount Model',
      dividendDiscountScenarios(input.dividendPerShare, longTermGrowth, input.costOfEquity, longTermGrowthPoints),
      `Dividend per share ${input.dividendPerShare != null ? input.dividendPerShare.toFixed(2) : 'missing'} x (1 + g) / (cost of equity ${pct(input.costOfEquity)} - g). Long-term growth g = ${pct(longTermGrowth)} from config as of ${cfg.asOf}; it is not the 5-year CAGR. Bear and bull vary long-term growth by +/-${(longTermGrowthPoints * 100).toFixed(0)} point and cost of equity by +/-${(dp * 100).toFixed(0)} point.`,
      ddmNote,
      {
        bear: dividendDiscountNote(input.dividendPerShare, longTermGrowth - longTermGrowthPoints, input.costOfEquity + dp),
        bull: dividendDiscountNote(input.dividendPerShare, longTermGrowth + longTermGrowthPoints, input.costOfEquity - dp),
      },
    ));
    const peNote = peerPe == null ? `Needs at least ${minPeers} comparable peers with positive P/E in the same industry, or else the same sector.`
      : eps == null ? 'Needs trailing 12-month earnings per share.'
        : eps <= 0 ? 'Earnings per share are negative, so P/E does not give a meaningful value.'
          : null;
    methods.push(makeMethod(
      'PEER_PE',
      'Peer P/E',
      peerPe && eps != null && eps > 0 ? { bear: eps * peerPe.p25, base: eps * peerPe.p50, bull: eps * peerPe.p75 } : { bear: null, base: null, bull: null },
      peerPe
        ? `EPS ${eps != null ? eps.toFixed(2) : 'missing'} (${epsSource ?? 'missing'}) x peer P/E (${peerPe.level} median ${peerPe.p50.toFixed(1)}x from ${peerPe.count} peers; 25th-75th percentile ${peerPe.p25.toFixed(1)}x-${peerPe.p75.toFixed(1)}x).`
        : `Peer P/E needs at least ${minPeers} comparable peers (same industry, else same sector). Fewer than ${minPeers} usable peers were available.`,
      peNote,
    ));
    const dcfNote = fcfNormalised == null ? `Needs ${cfg.limits.minNormalisedFcfYears}-${cfg.limits.normalisedFcfYears} years of free cash flow data.`
      : fcfNormalised.value <= 0 ? 'Normalised free cash flow is negative, so a DCF is not meaningful.'
        : growth == null ? 'Needs a 3-5 year growth estimate from the annual statements.'
          : shares == null || shares <= 0 || debt == null || cash == null ? 'Needs share count, total debt and cash from the latest annual statement.'
            : input.discountRate <= terminalGrowth + gap ? 'The discount rate is too close to terminal growth for a stable estimate.'
              : null;
    const dcfScen = fcfNormalised && fcfNormalised.value > 0 && growth != null && shares != null && shares > 0 && debt != null && cash != null
      ? dcfScenarios({ freeCashFlow: fcfNormalised.value, growth, discountRate: input.discountRate, terminalGrowth, cash, debt, shares })
      : { bear: null, base: null, bull: null };
    methods.push(makeMethod(
      'DCF',
      'Discounted Cash Flow (DCF)',
      dcfScen,
      `5-year free cash flow model on ${fcfNormalised ? `normalised FCF ${fcfNormalised.value.toFixed(0)} (${fcfNormalised.basis})` : 'missing normalised FCF'} at ${growth != null ? pct(growth) : 'missing'} growth (${growthBasis ?? 'missing'}), discounted at ${input.discountRateBasis}, terminal growth ${pct(Math.max(0, terminalGrowth))}, plus cash minus debt, divided by shares. Bear and bull vary growth by +/-${(gp * 100).toFixed(0)} points and discount rate by +/-${(dp * 100).toFixed(0)} point.`,
      dcfScen.base == null && dcfNote == null ? 'Debt is higher than the estimated business value, so no positive value per share remains.' : dcfNote,
      growth != null ? {
        bear: dcfScenarioFailure({ freeCashFlow: fcfNormalised?.value ?? null, growth: growth - gp, discountRate: input.discountRate + dp, terminalGrowth, cash, debt, shares }),
        bull: dcfScenarioFailure({ freeCashFlow: fcfNormalised?.value ?? null, growth: growth + gp, discountRate: input.discountRate - dp, terminalGrowth, cash, debt, shares }),
      } : {},
    ));
    addGrahamReference();
  } else if (classification.type === 'cyclical') {
    const evNote = peerEv == null ? `Needs at least ${minPeers} comparable peers with positive EV/EBITDA in the same industry, or else the same sector.`
      : avgEbitda == null ? `Needs ${cfg.limits.minNormalisedEbitdaYears}-${cfg.limits.normalisedFcfYears} years of EBITDA data.`
        : avgEbitda.value <= 0 ? 'Average EBITDA over the cycle is negative, so EV/EBITDA is not meaningful.'
          : shares == null || shares <= 0 || debt == null || cash == null ? 'Needs share count, total debt and cash from the latest annual statement.'
            : null;
    const evScen = evEbitdaScenarios(avgEbitda?.value ?? null, peerEv, debt, cash, shares);
    methods.push(makeMethod(
      'EV_EBITDA_AVG',
      'EV/EBITDA on 5-Year Average EBITDA',
      evScen,
      `5-year average EBITDA ${avgEbitda ? `${avgEbitda.value.toFixed(0)} (${avgEbitda.basis})` : 'missing'} x peer EV/EBITDA (${peerEv ? `${peerEv.level} median ${peerEv.p50.toFixed(1)}x from ${peerEv.count} peers; 25th-75th percentile ${peerEv.p25.toFixed(1)}x-${peerEv.p75.toFixed(1)}x` : 'missing'}), minus total debt plus cash, divided by shares.`,
      evScen.base == null && evNote == null ? 'Debt is higher than the estimated business value, so no positive value per share remains.' : evNote,
      peerEv ? {
        bear: evEbitdaScenarioNote(avgEbitda?.value ?? null, peerEv.p25, debt, cash, shares),
        bull: evEbitdaScenarioNote(avgEbitda?.value ?? null, peerEv.p75, debt, cash, shares),
      } : {},
    ));
    const pbNote = peerPb == null ? `Needs at least ${minPeers} comparable peers with positive P/B in the same industry, or else the same sector.`
      : bvps == null || bvps <= 0 ? 'Needs positive book value per share.'
        : null;
    methods.push(makeMethod(
      'PEER_PB',
      'Peer P/B',
      peerPb && bvps != null && bvps > 0 ? { bear: bvps * peerPb.p25, base: bvps * peerPb.p50, bull: bvps * peerPb.p75 } : { bear: null, base: null, bull: null },
      peerPb
        ? `Book value per share x peer P/B (${peerPb.level} median ${peerPb.p50.toFixed(2)}x from ${peerPb.count} peers; 25th-75th percentile ${peerPb.p25.toFixed(2)}x-${peerPb.p75.toFixed(2)}x).`
        : `Peer P/B needs at least ${minPeers} comparable peers (same industry, else same sector). Fewer than ${minPeers} usable peers were available.`,
      pbNote,
    ));
    addGrahamReference();
  } else {
    const dcfNote = fcfNormalised == null ? `Needs ${cfg.limits.minNormalisedFcfYears}-${cfg.limits.normalisedFcfYears} years of free cash flow data.`
      : fcfNormalised.value <= 0 ? 'Normalised free cash flow is negative, so a DCF is not meaningful.'
        : growth == null ? 'Needs a 3-5 year growth estimate from the annual statements.'
          : shares == null || shares <= 0 || debt == null || cash == null ? 'Needs share count, total debt and cash from the latest annual statement.'
            : input.discountRate <= terminalGrowth + gap ? 'The discount rate is too close to terminal growth for a stable estimate.'
              : null;
    const dcfScen = fcfNormalised && fcfNormalised.value > 0 && growth != null && shares != null && shares > 0 && debt != null && cash != null
      ? dcfScenarios({ freeCashFlow: fcfNormalised.value, growth, discountRate: input.discountRate, terminalGrowth, cash, debt, shares })
      : { bear: null, base: null, bull: null };
    methods.push(makeMethod(
      'DCF',
      'Discounted Cash Flow (DCF)',
      dcfScen,
      `5-year free cash flow model on ${fcfNormalised ? `normalised FCF ${fcfNormalised.value.toFixed(0)} (${fcfNormalised.basis})` : 'missing normalised FCF'} at ${growth != null ? pct(growth) : 'missing'} growth (${growthBasis ?? 'missing'}), discounted at ${input.discountRateBasis}, terminal growth ${pct(Math.max(0, terminalGrowth))}, plus cash minus debt, divided by shares. Bear and bull vary growth by +/-${(gp * 100).toFixed(0)} points and discount rate by +/-${(dp * 100).toFixed(0)} point.`,
      dcfScen.base == null && dcfNote == null ? 'Debt is higher than the estimated business value, so no positive value per share remains.' : dcfNote,
      growth != null ? {
        bear: dcfScenarioFailure({ freeCashFlow: fcfNormalised?.value ?? null, growth: growth - gp, discountRate: input.discountRate + dp, terminalGrowth, cash, debt, shares }),
        bull: dcfScenarioFailure({ freeCashFlow: fcfNormalised?.value ?? null, growth: growth + gp, discountRate: input.discountRate - dp, terminalGrowth, cash, debt, shares }),
      } : {},
    ));
    const peNote = peerPe == null ? `Needs at least ${minPeers} comparable peers with positive P/E in the same industry, or else the same sector.`
      : eps == null ? 'Needs trailing 12-month earnings per share.'
        : eps <= 0 ? 'Earnings per share are negative, so P/E does not give a meaningful value.'
          : null;
    methods.push(makeMethod(
      'PEER_PE',
      'Peer P/E',
      peerPe && eps != null && eps > 0 ? { bear: eps * peerPe.p25, base: eps * peerPe.p50, bull: eps * peerPe.p75 } : { bear: null, base: null, bull: null },
      peerPe
        ? `EPS ${eps != null ? eps.toFixed(2) : 'missing'} (${epsSource ?? 'missing'}) x peer P/E (${peerPe.level} median ${peerPe.p50.toFixed(1)}x from ${peerPe.count} peers; 25th-75th percentile ${peerPe.p25.toFixed(1)}x-${peerPe.p75.toFixed(1)}x).`
        : `Peer P/E needs at least ${minPeers} comparable peers (same industry, else same sector). Fewer than ${minPeers} usable peers were available.`,
      peNote,
    ));
    const latestEbitda = latest?.ebitda ?? null;
    const evNote = peerEv == null ? `Needs at least ${minPeers} comparable peers with positive EV/EBITDA in the same industry, or else the same sector.`
      : latestEbitda == null || latestEbitda <= 0 ? 'Needs positive latest annual EBITDA.'
        : shares == null || shares <= 0 || debt == null || cash == null ? 'Needs share count, total debt and cash from the latest annual statement.'
          : null;
    const evScen = evEbitdaScenarios(latestEbitda, peerEv, debt, cash, shares);
    methods.push(makeMethod(
      'PEER_EV_EBITDA',
      'Peer EV/EBITDA',
      evScen,
      `Latest EBITDA ${latestEbitda != null ? latestEbitda.toFixed(0) : 'missing'} x peer EV/EBITDA (${peerEv ? `${peerEv.level} median ${peerEv.p50.toFixed(1)}x from ${peerEv.count} peers; 25th-75th percentile ${peerEv.p25.toFixed(1)}x-${peerEv.p75.toFixed(1)}x` : 'missing'}), minus total debt plus cash, divided by shares.`,
      evScen.base == null && evNote == null ? 'Debt is higher than the estimated business value, so no positive value per share remains.' : evNote,
      peerEv ? {
        bear: evEbitdaScenarioNote(latestEbitda, peerEv.p25, debt, cash, shares),
        bull: evEbitdaScenarioNote(latestEbitda, peerEv.p75, debt, cash, shares),
      } : {},
    ));
    addGrahamReference();
  }

  const applicable = methods.filter((method) => !method.referenceOnly && method.fairValue != null && method.fairValue > 0);
  let weightSum = 0;
  let baseSum = 0;
  let bearSum = 0;
  let bullSum = 0;
  const bearMissing: ValuationMethod[] = [];
  const bullMissing: ValuationMethod[] = [];
  for (const method of applicable) {
    const weight = typeWeights[method.key] ?? 1;
    weightSum += weight;
    baseSum += weight * method.fairValue!;
    if (method.bearValue != null) bearSum += weight * method.bearValue;
    else bearMissing.push(method);
    if (method.bullValue != null) bullSum += weight * method.bullValue;
    else bullMissing.push(method);
  }
  const baseValue = weightSum > 0 ? baseSum / weightSum : null;
  // Never copy the base value into a missing case. The summary case is null
  // when any applicable method cannot produce that case.
  const bearValue = weightSum > 0 && applicable.length > 0 && bearMissing.length === 0 ? bearSum / weightSum : null;
  const bullValue = weightSum > 0 && applicable.length > 0 && bullMissing.length === 0 ? bullSum / weightSum : null;
  const bearNote = bearMissing.length > 0
    ? `Bear case is not available: ${bearMissing.map((method) => `${method.name} (${method.bearNote ?? 'could not be calculated'})`).join('; ')}.`
    : null;
  const bullNote = bullMissing.length > 0
    ? `Bull case is not available: ${bullMissing.map((method) => `${method.name} (${method.bullNote ?? 'could not be calculated'})`).join('; ')}.`
    : null;
  const peerCoverage: PeerCoverage = {
    industryCachedPeers: input.peers?.industryCount ?? 0,
    sectorCachedPeers: input.peers?.sectorCount ?? 0,
    pe: peerPe ? { usable: peerPe.count, level: peerPe.level } : null,
    pb: peerPb ? { usable: peerPb.count, level: peerPb.level } : null,
    evEbitda: peerEv ? { usable: peerEv.count, level: peerEv.level } : null,
  };
  const applicableValues = applicable.map((method) => method.fairValue!);
  const price = input.currentPrice;
  const upsidePercent = baseValue != null && price != null && price > 0 ? (baseValue - price) / price * 100 : null;
  const buyBelowPrice = baseValue != null ? baseValue * (1 - DEFAULT_MARGIN_OF_SAFETY) : null;

  const reverseDcf = computeReverseDcf({
    type: classification.type,
    price,
    freeCashFlow: fcfNormalised,
    growth,
    discountRate: input.discountRate,
    terminalGrowth,
    debt,
    cash,
    shares,
  });

  const missingInputs = [...(input.upstreamMissingInputs ?? [])];
  if (eps == null) missingInputs.push('trailing 12-month EPS');
  else if (eps <= 0) missingInputs.push('positive earnings');
  if (fcfNormalised == null) missingInputs.push('3-5 year free cash flow');
  else if (fcfNormalised.value <= 0) missingInputs.push('positive normalised free cash flow');
  if (growth == null) missingInputs.push('growth estimate');
  if (debt == null || cash == null) missingInputs.push('cash or total debt');
  if (classification.type === 'financial') {
    if (!peerPb) missingInputs.push('peer P/B');
  } else if (classification.type === 'dividend-stable') {
    if (!peerPe) missingInputs.push('peer P/E');
    if (input.dividendPerShare == null || input.dividendPerShare <= 0) missingInputs.push('dividend per share');
  } else if (classification.type === 'cyclical') {
    if (!peerEv) missingInputs.push('peer EV/EBITDA');
    if (!peerPb) missingInputs.push('peer P/B');
    if (avgEbitda == null) missingInputs.push('3-5 year EBITDA');
  } else {
    if (!peerPe) missingInputs.push('peer P/E');
    if (!peerEv) missingInputs.push('peer EV/EBITDA');
  }
  const peerFallbackUsed = Boolean(input.peers && [input.peers.pe, input.peers.pb, input.peers.evEbitda].some((peer) => peer?.level === 'sector'));
  const confidence = assessConfidence({
    classification,
    applicableValues,
    baseValue,
    latestStatementDate: latest?.date ?? null,
    missingInputs,
    peerFallbackUsed,
    now,
  });

  const notes: string[] = [];
  if (input.statementCurrency && input.statementCurrency.toUpperCase() !== 'INR') {
    notes.push(`Yahoo statements are in ${input.statementCurrency}; amounts were converted to INR at the latest exchange rate.`);
  }
  if (input.trailingEps != null && !input.trailingEpsReliable) {
    notes.push('Yahoo trailing 12-month EPS was missing or looked unreliable, so the latest annual statement EPS was used where available.');
  }
  if (methods.some((method) => method.referenceOnly)) {
    notes.push('Graham Number and Graham Growth are shown for reference only and are excluded from the bear, base and bull values.');
  }
  if (applicable.length > 0) {
    notes.push(`Base value is a weighted average of the applicable methods with ${classification.type} weights: ${applicable.map((method) => `${method.name} ${typeWeights[method.key] ?? 1}/${weightSum}`).join(', ')}.`);
  }
  if (classification.type === 'financial' || classification.type === 'dividend-stable') {
    notes.push(`Justified P/B and the dividend discount model use the config long-term growth of ${pct(longTermGrowth)} as of ${cfg.asOf}, varied by +/-${(longTermGrowthPoints * 100).toFixed(0)} point. They do not use the 5-year CAGR.`);
  }
  if (classification.type === 'financial') {
    notes.push('Financial stocks use justified P/B and peer P/B. DCF, EV/EBITDA and Graham methods are excluded because deposits and loans distort cash flow and debt. Free cash flow growth is never used for financial stocks.');
  }
  if (bearNote) notes.push(bearNote);
  if (bullNote) notes.push(bullNote);
  if (peerFallbackUsed) notes.push('At least one peer multiple fell back to the sector because the same industry had fewer than 5 usable peers.');
  if (applicable.length === 0) notes.push('Not enough data: no applicable valuation method returned a value for this stock.');
  notes.push('Confidence uses the number of applicable methods, the spread between methods, the age of the latest annual statement, missing inputs and peer sample size.');
  notes.push('Margin of safety: many investors buy 20-30% below their estimate, if it fits their own risk tolerance.');
  notes.push('These are estimates from third-party data. They are not a recommendation from MarketLens or a financial advisor.');

  return {
    classification,
    methods,
    summary: {
      fairValueLow: round2(applicableValues.length ? Math.min(...applicableValues) : null),
      fairValueHigh: round2(applicableValues.length ? Math.max(...applicableValues) : null),
      fairValueMedian: round2(baseValue),
      bearValue: round2(bearValue),
      bearNote,
      baseValue: round2(baseValue),
      bullValue: round2(bullValue),
      bullNote,
      marginOfSafetyPercent: DEFAULT_MARGIN_OF_SAFETY,
      buyBelowPrice: round2(buyBelowPrice),
      upsidePercent: upsidePercent == null ? null : round2(upsidePercent),
      methodCount: applicable.length,
      confidence: confidence.level,
      confidenceReasons: confidence.reasons,
      status: applicable.length > 0 ? 'OK' : 'NOT_ENOUGH_DATA',
      weighting: applicable.map((method) => {
        const weight = typeWeights[method.key] ?? 1;
        return { key: method.key, name: method.name, weight, weightShare: weightSum > 0 ? weight / weightSum : 0 };
      }),
    },
    reverseDcf,
    peerCoverage,
    inputs: {
      trailingEps: eps,
      trailingEpsSource: epsSource,
      trailingEpsReliable: useTrailingEps,
      growthRate: growth,
      growthBasis,
      bookValuePerShare: bvps,
      roe,
      normalisedFreeCashFlow: fcfNormalised?.value ?? null,
      normalisedFreeCashFlowYears: fcfNormalised?.years ?? null,
      normalisedEbitda: avgEbitda?.value ?? null,
      normalisedEbitdaYears: avgEbitda?.years ?? null,
      dividendPerShare: input.dividendPerShare,
      dividendPerShareBasis: input.dividendPerShareBasis,
      costOfEquity: input.costOfEquity,
      costOfEquityBasis: input.costOfEquityBasis,
      discountRate: input.discountRate,
      discountRateBasis: input.discountRateBasis,
      terminalGrowth: Math.max(0, terminalGrowth),
      longTermGrowth,
      peerSample: { pe: peerPe, pb: peerPb, evEbitda: peerEv },
    },
    notes,
    unavailable: applicable.length === 0,
  };
}

interface ValuationBase extends Record<string, unknown> {
  formulaVersion: number;
  currentPrice: number | null;
  methods: ValuationMethod[];
  summary: ValuationSummary;
  inputs?: ValuationInputs;
  assumptions?: ValuationAssumptions & { asOf: string; riskFreeRate: number; equityRiskPremium: number; terminalGrowth: number; longTermGrowth: number };
  classification?: StockClassification;
  reverseDcf?: ReverseDcfResult;
  notes: string[];
}

// Apply the user's assumptions to the cached base result. No extra Yahoo call is needed.
function withAssumptions<T extends ValuationBase>(base: T, assumptions: ValuationAssumptions): T {
  const methods = base.methods.map((method) => {
    if (method.key !== 'GRAHAM_GROWTH') return method;
    if (base.inputs) {
      const graham = buildGrahamGrowth(base.inputs.trailingEps, base.inputs.growthRate, base.inputs.growthBasis, assumptions.aaaBondYield);
      return { ...method, ...graham, description: graham.description.replace(' Reference only.', '') };
    }
    if (method.fairValue == null) return method;
    const scaled = round2(method.fairValue * DEFAULT_AAA_BOND_YIELD / assumptions.aaaBondYield);
    const description = method.description.replace(/Y = [\d.]+% assumed AAA corporate bond yield/, `Y = ${pct(assumptions.aaaBondYield)} assumed AAA corporate bond yield`);
    return { ...method, fairValue: scaled, description };
  });
  const baseValue = base.summary.baseValue ?? base.summary.fairValueMedian;
  const price = base.currentPrice;
  const summary: ValuationSummary = {
    ...base.summary,
    marginOfSafetyPercent: assumptions.marginOfSafety,
    buyBelowPrice: round2(baseValue != null ? baseValue * (1 - assumptions.marginOfSafety) : null),
    upsidePercent: baseValue != null && price != null && price > 0 ? round2((baseValue - price) / price * 100) : null,
  };
  return {
    ...base,
    methods,
    summary,
    assumptions: {
      ...assumptions,
      asOf: VALUATION_CONFIG.asOf,
      riskFreeRate: DEFAULT_RISK_FREE_RATE,
      equityRiskPremium: DEFAULT_EQUITY_RISK_PREMIUM,
      terminalGrowth: DEFAULT_TERMINAL_GROWTH,
      longTermGrowth: DEFAULT_LONG_TERM_GROWTH,
    },
  } as T;
}

export async function loadBaseValuationUncached(stock: Pick<IStock, 'symbol' | 'exchange'>) {
    const [core, history, beta] = await Promise.all([
      getCoreMarketData(stock),
      loadValuationHistory(stock).catch(() => null),
      computeBetaVsNifty(stock),
    ]);
    const price = core.currentPrice;
    const years = history?.years ?? [];
    const latest = years.at(-1) ?? null;
    const dividendYield = core.screening.dividendYield ?? null;
    const classification = classifyStock({
      sector: core.sector ?? null,
      industry: core.industry ?? null,
      dividendYield,
      years,
    });
    const peers = await loadPeerMultiples(stock, classification).catch(() => null);
    const notesForData: string[] = [];

    const statementEps = latest?.shares != null && latest.shares > 0 && latest.netIncome != null ? latest.netIncome / latest.shares : null;
    const trailingEps = core.screening.trailingEps ?? null;
    const trailingEpsReliable = trailingEps != null && Number.isFinite(trailingEps)
      && !core.fundamentalsFallback
      && (price == null || price <= 0 || trailingEps === 0 || Math.abs(price / trailingEps) <= VALUATION_CONFIG.limits.maxReasonablePe);
    const trailingEpsSource = trailingEpsReliable ? 'Yahoo trailing 12-month EPS' : statementEps != null ? 'latest annual statement EPS' : null;
    const statementBookValue = latest?.shares != null && latest.shares > 0 && latest.equity != null ? latest.equity / latest.shares : null;
    const bookValuePerShare = statementBookValue ?? core.screening.bookValuePerShare ?? null;
    const statementRoe = latest?.equity != null && latest.equity > 0 && latest.netIncome != null ? latest.netIncome / latest.equity : null;
    const roe = core.quality.returnOnEquity ?? statementRoe;

    // Financial stocks never use free cash flow growth.
    const growthRaw = growthEstimate(years, { allowFreeCashFlow: classification.type !== 'financial' })
      ?? (core.screening.earningsGrowth != null ? { rate: core.screening.earningsGrowth, basis: `latest annual earnings growth of ${pct(core.screening.earningsGrowth)}` } : null);

    const statementDividend = [...years].reverse().find((year) => year.dividendPerShare != null && year.dividendPerShare > 0)?.dividendPerShare ?? null;
    const dividendPerShare = statementDividend ?? (dividendYield != null && price != null && price > 0 ? dividendYield * price : null);
    const dividendPerShareBasis = statementDividend != null
      ? 'latest dividend per share in the annual statement'
      : dividendPerShare != null ? 'dividend yield x current price' : null;

    // Cost of equity from beta, then WACC when debt data is usable. Financial
    // stocks keep cost of equity because debt is part of their business.
    const effectiveBeta = beta ?? 1;
    const betaAssumed = beta == null;
    if (betaAssumed) notesForData.push('beta was missing, so 1.00 was assumed for the cost of equity');
    const costOfEquity = DEFAULT_RISK_FREE_RATE + effectiveBeta * DEFAULT_EQUITY_RISK_PREMIUM;
    const costOfEquityBasis = `cost of equity ${pct(costOfEquity)} (${pct(DEFAULT_RISK_FREE_RATE)} risk-free + ${effectiveBeta.toFixed(2)} beta x ${pct(DEFAULT_EQUITY_RISK_PREMIUM)} equity risk premium${betaAssumed ? ', beta assumed 1.00' : ''})`;
    let discountRate = costOfEquity;
    let discountRateBasis = costOfEquityBasis;
    const totalDebt = latest?.totalDebt ?? null;
    const marketCap = core.marketCap;
    if (classification.type !== 'financial' && totalDebt != null && totalDebt > 0 && marketCap != null && marketCap > 0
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

    const computed = computeValuation({
      currentPrice: price ?? null,
      currency: 'INR',
      statementCurrency: history?.currency ?? null,
      classification,
      years,
      trailingEps,
      trailingEpsReliable,
      trailingEpsSource,
      bookValuePerShare,
      roe,
      growth: growthRaw,
      costOfEquity,
      costOfEquityBasis,
      discountRate,
      discountRateBasis,
      dividendPerShare,
      dividendPerShareBasis,
      dividendYield,
      peers,
      aaaBondYield: DEFAULT_AAA_BOND_YIELD,
      upstreamMissingInputs: notesForData,
      now: new Date(),
    });

    return {
      source: 'MarketLens calculation' as const,
      formulaVersion: VALUATION_FORMULA_VERSION,
      yahooSymbol: history?.yahooSymbol ?? core.yahooSymbol ?? null,
      updatedAt: new Date().toISOString(),
      currency: 'INR',
      currentPrice: price ?? null,
      statementFiscalYearEnd: latest ? latest.date.toISOString() : null,
      ...computed,
      assumptions: {
        ...DEFAULT_ASSUMPTIONS,
        asOf: VALUATION_CONFIG.asOf,
        riskFreeRate: DEFAULT_RISK_FREE_RATE,
        equityRiskPremium: DEFAULT_EQUITY_RISK_PREMIUM,
        terminalGrowth: DEFAULT_TERMINAL_GROWTH,
        longTermGrowth: DEFAULT_LONG_TERM_GROWTH,
      },
      guidance: VALUATION_GUIDANCE,
    };
}

async function loadBaseValuation(stock: Pick<IStock, 'symbol' | 'exchange'>) {
  return databaseFirstMarketData(stock, 'VALUATION', () => loadBaseValuationUncached(stock), FUNDAMENTAL_MAX_STALE_MS, (data) => data.unavailable ? DEGRADED_FALLBACK_TTL_MS : MARKET_DATA_TTL.VALUATION);
}

export async function getStockValuation(
  stock: Pick<IStock, 'symbol' | 'exchange'>,
  assumptions: ValuationAssumptions = DEFAULT_ASSUMPTIONS,
) {
  let base = await loadBaseValuation(stock);
  // Recalculate results from older formula versions or missing fields.
  if (base.formulaVersion !== VALUATION_FORMULA_VERSION || !base.inputs || !base.classification) {
    await MarketDataCache.deleteMany({
      symbol: stock.symbol.toUpperCase(),
      exchange: stock.exchange.toUpperCase(),
      kind: 'VALUATION',
    });
    base = await loadBaseValuation(stock);
  }
  return withAssumptions(base, assumptions);
}
