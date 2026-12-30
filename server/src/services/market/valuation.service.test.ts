import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyStock,
  computeValuation,
  filterPeerMultiples,
  summarisePeerMultiple,
  type PeerMultiples,
  type PeerPercentiles,
  type StockClassification,
  type ValuationComputeInput,
} from './valuation.service.js';
import type { ValuationYear } from './yahooFinance.service.js';

const NOW = new Date('2026-12-30T00:00:00Z');

const year = (date: string, overrides: Partial<ValuationYear> = {}): ValuationYear => ({
  date: new Date(date),
  revenue: 10000,
  netIncome: 1000,
  freeCashFlow: 800,
  totalDebt: 1000,
  cash: 200,
  shares: 100,
  equity: 5000,
  interestExpense: 50,
  pretaxIncome: 1200,
  taxProvision: 300,
  ebitda: 1500,
  dividendPerShare: 5,
  ...overrides,
});

const fiveYears = (overrides: Partial<ValuationYear> = {}) => [
  year('2021-03-31', { freeCashFlow: 600, netIncome: 700, ebitda: 1200, ...overrides }),
  year('2022-03-31', { freeCashFlow: 700, netIncome: 800, ebitda: 1350, ...overrides }),
  year('2023-03-31', { freeCashFlow: 800, netIncome: 900, ebitda: 1500, ...overrides }),
  year('2024-03-31', { freeCashFlow: 900, netIncome: 1000, ebitda: 1650, ...overrides }),
  year('2025-03-31', { freeCashFlow: 1000, netIncome: 1100, ebitda: 1800, ...overrides }),
];

const peer = (p25: number, p50: number, p75: number, level: 'industry' | 'sector' = 'industry', count = 8): PeerPercentiles => ({ p25, p50, p75, count, level });

const peers: PeerMultiples = {
  pe: peer(15, 20, 25),
  pb: peer(1.5, 2, 2.5),
  evEbitda: peer(6, 8, 10),
  industry: 'Software',
  sector: 'Technology',
};

const financial: StockClassification = { type: 'financial', sector: 'Financial Services', industry: 'Banks—Regional', known: true, basis: 'test' };
const dividendStable: StockClassification = { type: 'dividend-stable', sector: 'Utilities', industry: 'Utilities—Regulated Electric', known: true, basis: 'test' };
const cyclical: StockClassification = { type: 'cyclical', sector: 'Basic Materials', industry: 'Steel', known: true, basis: 'test' };
const general: StockClassification = { type: 'general', sector: 'Technology', industry: 'Software—Application', known: true, basis: 'test' };
const unknown: StockClassification = { type: 'general', sector: null, industry: null, known: false, basis: 'test' };

const baseInput = (overrides: Partial<ValuationComputeInput> = {}): ValuationComputeInput => ({
  currentPrice: 400,
  currency: 'INR',
  statementCurrency: 'INR',
  classification: general,
  years: fiveYears(),
  trailingEps: 25,
  trailingEpsReliable: true,
  trailingEpsSource: 'Yahoo trailing 12-month EPS',
  bookValuePerShare: 200,
  roe: 0.18,
  growth: { rate: 0.08, basis: 'Net income CAGR of 8.0% over 4.0 years' },
  costOfEquity: 0.12,
  costOfEquityBasis: 'cost of equity 12.0%',
  discountRate: 0.10,
  discountRateBasis: 'WACC 10.0%',
  dividendPerShare: 10,
  dividendPerShareBasis: 'latest dividend per share',
  dividendYield: 0.04,
  peers,
  aaaBondYield: 0.08,
  now: NOW,
  ...overrides,
});

test('classification uses Yahoo sector and industry, and unknown falls back to general with low confidence', () => {
  const years = fiveYears();
  assert.equal(classifyStock({ sector: 'Financial Services', industry: 'Banks—Regional', dividendYield: 0.01, years }).type, 'financial');
  assert.equal(classifyStock({ sector: 'Basic Materials', industry: 'Steel', dividendYield: 0.01, years }).type, 'cyclical');
  assert.equal(classifyStock({ sector: 'Utilities', industry: 'Utilities—Regulated Electric', dividendYield: 0.04, years }).type, 'dividend-stable');
  assert.equal(classifyStock({ sector: 'Technology', industry: 'Software—Application', dividendYield: 0.04, years }).type, 'dividend-stable');
  const tech = classifyStock({ sector: 'Technology', industry: 'Software—Application', dividendYield: 0, years: years.map((item) => ({ ...item, dividendPerShare: null })) });
  assert.equal(tech.type, 'general');
  assert.equal(tech.known, true);
  const missing = classifyStock({ sector: null, industry: null, dividendYield: null, years });
  assert.equal(missing.type, 'general');
  assert.equal(missing.known, false);
  assert.match(missing.basis, /missing/i);
});

test('peer multiples exclude negatives and outliers, use 25th/50th/75th percentile, and fall back to sector', () => {
  const filtered = filterPeerMultiples([-5, 0, 10, 12, 14, 16, 18, 200, 400], { min: 0.5, max: 150 });
  assert.deepEqual(filtered, [10, 12, 14, 16, 18]);
  const industry = summarisePeerMultiple([10, 12, 14, 16, 18, 20], [5, 6, 7, 8, 9, 10], { min: 0.5, max: 150 });
  assert.equal(industry?.level, 'industry');
  assert.equal(industry?.count, 6);
  assert.equal(industry?.p50, 15);
  assert.ok(industry && industry.p25 < industry.p50 && industry.p50 < industry.p75);
  const sector = summarisePeerMultiple([10, -2, null], [8, 9, 10, 11, 12, 13], { min: 0.5, max: 150 });
  assert.equal(sector?.level, 'sector');
  assert.equal(sector?.count, 6);
  const skipped = summarisePeerMultiple([10, 12], [8, 9, 10], { min: 0.5, max: 150 });
  assert.equal(skipped, null);
});

test('financial stocks use justified P/B and peer P/B only, with no DCF, Graham or EV/EBITDA', () => {
  const result = computeValuation(baseInput({
    classification: financial,
    peers: { ...peers, pb: peer(2, 2.5, 3) },
    dividendPerShare: 0,
    growth: { rate: 0.1, basis: 'test' },
    roe: 0.18,
    bookValuePerShare: 200,
    costOfEquity: 0.12,
  }));
  const keys = result.methods.map((method) => method.key);
  assert.deepEqual(keys, ['JUSTIFIED_PB', 'PEER_PB']);
  assert.ok(!keys.includes('DCF') && !keys.includes('GRAHAM_NUMBER') && !keys.includes('GRAHAM_GROWTH') && !keys.includes('EV_EBITDA_AVG'));
  const justified = result.methods.find((method) => method.key === 'JUSTIFIED_PB')!;
  // (0.18 - 0.10) / (0.12 - 0.10) x 200 = 800
  assert.equal(justified.fairValue, 800);
  assert.ok(justified.bearValue != null && justified.bullValue != null && justified.bearValue < justified.bullValue);
  const pbp = result.methods.find((method) => method.key === 'PEER_PB')!;
  assert.equal(pbp.fairValue, 500);
  assert.equal(pbp.bearValue, 400);
  assert.equal(pbp.bullValue, 600);
  // 0.6 x 800 + 0.4 x 500 = 680
  assert.equal(result.summary.baseValue, 680);
  assert.equal(result.summary.fairValueMedian, 680);
  assert.equal(result.summary.methodCount, 2);
  assert.equal(result.unavailable, false);
  assert.equal(result.summary.status, 'OK');
  assert.ok(result.summary.confidenceReasons.length > 0);
  assert.equal(result.reverseDcf.applicable, false);
  assert.match(result.reverseDcf.note, /not calculated for financial/i);
});

test('dividend-stable stocks use DDM, peer P/E and DCF, and Graham stays reference only', () => {
  const result = computeValuation(baseInput({ classification: dividendStable }));
  const keys = result.methods.map((method) => method.key);
  assert.deepEqual(keys, ['DDM', 'PEER_PE', 'DCF', 'GRAHAM_NUMBER', 'GRAHAM_GROWTH']);
  const ddm = result.methods.find((method) => method.key === 'DDM')!;
  // 10 x 1.08 / (0.12 - 0.08) = 270
  assert.equal(ddm.fairValue, 270);
  const peValue = result.methods.find((method) => method.key === 'PEER_PE')!;
  assert.equal(peValue.fairValue, 500);
  const dcf = result.methods.find((method) => method.key === 'DCF')!;
  assert.ok(dcf.fairValue != null && dcf.fairValue > 0);
  assert.ok(dcf.bearValue != null && dcf.bullValue != null && dcf.bearValue < dcf.bullValue);
  const reference = result.methods.filter((method) => method.referenceOnly);
  assert.equal(reference.length, 2);
  assert.ok(reference.every((method) => method.bearValue == null && method.bullValue == null));
  assert.equal(result.summary.methodCount, 3);
  assert.equal(result.summary.weighting.length, 3);
  assert.ok(result.summary.weighting.every((item) => item.key !== 'GRAHAM_NUMBER' && item.key !== 'GRAHAM_GROWTH'));
  const expected = (0.4 * 270 + 0.3 * 500 + 0.3 * dcf.fairValue!) / 1;
  assert.equal(result.summary.baseValue, Math.round(expected * 100) / 100);
  assert.ok(result.summary.bearValue != null && result.summary.bullValue != null);
  assert.ok(result.summary.bearValue! < result.summary.baseValue! && result.summary.baseValue! < result.summary.bullValue!);
  assert.ok(result.notes.some((note) => /reference only/i.test(note)));
});

test('cyclical stocks use EV/EBITDA on 5-year average EBITDA and peer P/B, without DCF', () => {
  const result = computeValuation(baseInput({
    classification: cyclical,
    peers: { ...peers, evEbitda: peer(6, 8, 10), pb: peer(1.25, 1.5, 1.75) },
    dividendPerShare: 5,
  }));
  const keys = result.methods.map((method) => method.key);
  assert.deepEqual(keys, ['EV_EBITDA_AVG', 'PEER_PB', 'GRAHAM_NUMBER', 'GRAHAM_GROWTH']);
  assert.ok(!keys.includes('DCF'));
  const ev = result.methods.find((method) => method.key === 'EV_EBITDA_AVG')!;
  // Average EBITDA = (1200 + 1350 + 1500 + 1650 + 1800) / 5 = 1500
  // (1500 x 8 - 1000 + 200) / 100 = 112
  assert.equal(ev.fairValue, 112);
  const pb = result.methods.find((method) => method.key === 'PEER_PB')!;
  // 200 x 1.5 = 300
  assert.equal(pb.fairValue, 300);
  // 0.6 x 112 + 0.4 x 300 = 187.2
  assert.equal(result.summary.baseValue, 187.2);
  assert.equal(result.summary.methodCount, 2);
});

test('general stocks use DCF, peer P/E and peer EV/EBITDA, with Graham reference only', () => {
  const result = computeValuation(baseInput({ classification: general }));
  const keys = result.methods.map((method) => method.key);
  assert.deepEqual(keys, ['DCF', 'PEER_PE', 'PEER_EV_EBITDA', 'GRAHAM_NUMBER', 'GRAHAM_GROWTH']);
  const peValue = result.methods.find((method) => method.key === 'PEER_PE')!;
  assert.equal(peValue.fairValue, 500);
  const ev = result.methods.find((method) => method.key === 'PEER_EV_EBITDA')!;
  // latest EBITDA 1800 x 8 = 14400 - 1000 + 200 = 13600 / 100 = 136
  assert.equal(ev.fairValue, 136);
  assert.equal(result.summary.methodCount, 3);
  assert.ok(result.reverseDcf.applicable);
  assert.ok(result.reverseDcf.impliedGrowth != null && Number.isFinite(result.reverseDcf.impliedGrowth));
});

test('reverse DCF is available for non-financials and reflects the current price', () => {
  const cheap = computeValuation(baseInput({ currentPrice: 300 }));
  const rich = computeValuation(baseInput({ currentPrice: 900 }));
  assert.ok(cheap.reverseDcf.applicable && rich.reverseDcf.applicable);
  assert.ok(cheap.reverseDcf.impliedGrowth! < rich.reverseDcf.impliedGrowth!);
});

test('negative earnings or cash flow never produce a value', () => {
  const negative = fiveYears({ netIncome: -500, freeCashFlow: -300 });
  const result = computeValuation(baseInput({
    classification: general,
    years: negative,
    trailingEps: -5,
    trailingEpsReliable: true,
    bookValuePerShare: 200,
    peers,
    growth: null,
  }));
  const dcf = result.methods.find((method) => method.key === 'DCF')!;
  assert.equal(dcf.fairValue, null);
  assert.match(dcf.note ?? '', /negative/i);
  const pe = result.methods.find((method) => method.key === 'PEER_PE')!;
  assert.equal(pe.fairValue, null);
  assert.match(pe.note ?? '', /negative/i);
  const grahamNumber = result.methods.find((method) => method.key === 'GRAHAM_NUMBER')!;
  assert.equal(grahamNumber.fairValue, null);
  // Only peer EV/EBITDA can still return a value from positive EBITDA.
  assert.equal(result.methods.find((method) => method.key === 'PEER_EV_EBITDA')!.fairValue, 136);
  assert.equal(result.summary.baseValue, 136);
  assert.ok(result.summary.confidenceReasons.some((reason) => /positive earnings/i.test(reason)));
  assert.equal(result.reverseDcf.applicable, false);

  const allNegative = computeValuation(baseInput({
    classification: general,
    years: fiveYears({ netIncome: -500, freeCashFlow: -300, ebitda: -100 }),
    trailingEps: -5,
    peers: { pe: peer(15, 20, 25), pb: null, evEbitda: peer(6, 8, 10), industry: 'Software', sector: 'Technology' },
  }));
  // Peer EV/EBITDA still needs positive EBITDA, so no method applies.
  assert.equal(allNegative.unavailable, true);
  assert.equal(allNegative.summary.baseValue, null);
  assert.equal(allNegative.summary.status, 'NOT_ENOUGH_DATA');
});

test('missing data gives general low confidence and "Not enough data" with no invented values', () => {
  const result = computeValuation(baseInput({
    classification: unknown,
    years: [],
    trailingEps: null,
    trailingEpsReliable: false,
    trailingEpsSource: null,
    bookValuePerShare: null,
    roe: null,
    growth: null,
    peers: null,
    dividendPerShare: null,
    dividendPerShareBasis: null,
    dividendYield: null,
    upstreamMissingInputs: ['beta was missing, so 1.00 was assumed for the cost of equity'],
  }));
  assert.equal(result.unavailable, true);
  assert.equal(result.summary.status, 'NOT_ENOUGH_DATA');
  assert.equal(result.summary.baseValue, null);
  assert.equal(result.summary.bearValue, null);
  assert.equal(result.summary.bullValue, null);
  assert.equal(result.summary.confidence, 'LOW');
  assert.ok(result.summary.confidenceReasons.some((reason) => /sector and industry are unknown/i.test(reason)));
  assert.ok(result.summary.confidenceReasons.some((reason) => /Not enough data/i.test(reason)));
  assert.ok(result.summary.confidenceReasons.some((reason) => /beta was missing/i.test(reason)));
  assert.ok(result.methods.every((method) => method.fairValue == null));
  assert.ok(result.notes.some((note) => /Not enough data/i.test(note)));
});

test('missing peers or dividend skip only the affected methods', () => {
  const noPeers = computeValuation(baseInput({ classification: general, peers: { pe: null, pb: null, evEbitda: null, industry: 'Software', sector: 'Technology' } }));
  assert.equal(noPeers.methods.find((method) => method.key === 'PEER_PE')!.fairValue, null);
  assert.match(noPeers.methods.find((method) => method.key === 'PEER_PE')!.note ?? '', /at least 5 comparable peers/i);
  assert.ok(noPeers.methods.find((method) => method.key === 'DCF')!.fairValue != null);
  assert.equal(noPeers.summary.confidence, 'LOW');

  const noDividend = computeValuation(baseInput({ classification: dividendStable, dividendPerShare: null, dividendPerShareBasis: null }));
  const ddm = noDividend.methods.find((method) => method.key === 'DDM')!;
  assert.equal(ddm.fairValue, null);
  assert.match(ddm.note ?? '', /dividend per share/i);
  assert.ok(noDividend.methods.find((method) => method.key === 'PEER_PE')!.fairValue != null);
});

test('currency and share units are handled consistently', () => {
  const inr = computeValuation(baseInput());
  const fx = 83;
  // Same statements converted from USD to INR at 83, with share count unchanged.
  const usdConverted = computeValuation(baseInput({
    currentPrice: 400 * fx,
    years: fiveYears().map((item) => ({
      ...item,
      revenue: item.revenue! * fx,
      netIncome: item.netIncome! * fx,
      freeCashFlow: item.freeCashFlow! * fx,
      totalDebt: item.totalDebt! * fx,
      cash: item.cash! * fx,
      equity: item.equity! * fx,
      interestExpense: item.interestExpense! * fx,
      pretaxIncome: item.pretaxIncome! * fx,
      taxProvision: item.taxProvision! * fx,
      ebitda: item.ebitda! * fx,
      dividendPerShare: item.dividendPerShare! * fx,
    })),
    trailingEps: 25 * fx,
    bookValuePerShare: 200 * fx,
    dividendPerShare: 10 * fx,
    statementCurrency: 'USD',
  }));
  // Method values are rounded to 2 decimals, so allow a small rounding difference.
  assert.ok(Math.abs(usdConverted.summary.baseValue! - inr.summary.baseValue! * fx) < 1);
  assert.equal(usdConverted.summary.upsidePercent, inr.summary.upsidePercent);
  assert.ok(usdConverted.notes.some((note) => /statements are in USD/i.test(note)));

  // A 2-for-1 share split keeps company totals and doubles shares; per-share value halves.
  const split = computeValuation(baseInput({
    currentPrice: 200,
    years: fiveYears().map((item) => ({
      ...item,
      dividendPerShare: item.dividendPerShare! / 2,
      shares: item.shares! * 2,
    })),
    trailingEps: 12.5,
    bookValuePerShare: 100,
    dividendPerShare: 5,
  }));
  // A 2-for-1 split halves the per-share value and halves the price, so upside is unchanged.
  assert.ok(Math.abs(split.summary.baseValue! - inr.summary.baseValue! / 2) < 1);
  assert.ok(split.summary.upsidePercent! != null && inr.summary.upsidePercent! != null);
  assert.ok(Math.abs(split.summary.upsidePercent! - inr.summary.upsidePercent!) < 0.1);
  assert.ok(split.reverseDcf.impliedGrowth != null && inr.reverseDcf.impliedGrowth != null);
  assert.ok(Math.abs(split.reverseDcf.impliedGrowth - inr.reverseDcf.impliedGrowth) < 0.002);
});
