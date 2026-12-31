import { Activity, BrainCircuit, Calculator, ChevronDown, ChevronUp, Gauge, RefreshCw, ShieldCheck, Target, TriangleAlert, Users, WalletCards } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { ALL_DATE_RANGE, DateRangeFilter, dateInputValue, dateRangeParams, type DateRangeValue } from '../components/DateRangeFilter';
import { CollapsibleSection } from '../components/CollapsibleSection';
import { Loading } from '../components/Loading';
import { MetricTip } from '../components/MetricTip';
import { RecommendationBadge } from '../components/RecommendationBadge';
import { RecommendationsTable } from '../components/RecommendationsTable';
import { NewsSentimentFeed } from '../components/NewsSentimentFeed';
import { api, getApiErrorMessage } from '../services/api';
import type { MetricGlossaryId } from '../data/metricGlossary';
import type { Analytics, QuantSignal, QuantSignalResult, Recommendation, Stock, StockAdvancedMarketData, StockMarketData, StockNewsSentiment, StockValuation, StrategyKey, StrategyScreenResult } from '../types';
import { formatCurrency } from '../utils/format';
import { calculateFairValue, EMPTY_CALCULATOR_INPUTS, type FairValueCalculatorInputs, type FairValueCalculatorResult } from '../utils/fairValueCalculator';

const hasNumber = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);
const dash = '—';

function marketCurrency(value: number | null | undefined, currency = 'INR', compact = false) {
  if (!hasNumber(value)) return dash;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency', currency, notation: compact ? 'compact' : 'standard',
    maximumFractionDigits: compact ? 2 : 2,
  }).format(value);
}

const decimalPercent = (value: number | null | undefined) => hasNumber(value) ? `${(value * 100).toFixed(1)}%` : dash;
const percentPoints = (value: number | null | undefined) => hasNumber(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(1)}%` : dash;
const ratio = (value: number | null | undefined, suffix = 'x') => hasNumber(value) ? `${value.toFixed(2)}${suffix}` : dash;
const compactNumber = (value: number | null | undefined) => hasNumber(value) ? new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 }).format(value) : dash;
const strategyNames: Record<StrategyKey, string> = { DEFENSIVE_VALUE: 'Defensive Value', GROWTH_AT_VALUE: 'Growth at a Fair Price', ASSET_BARGAIN: 'Asset Bargain', TOTAL_RETURN_VALUE: 'Total Return Value', QUALITY_COMPOUNDER: 'Quality Compounder', CONSISTENT_COMPOUNDER: 'Consistent Compounder' };
const quantSignalLabels: Record<QuantSignal, string> = { STRONG_BUY: 'Strong Buy', BUY: 'Buy', HOLD: 'Hold', SELL: 'Sell', STRONG_SELL: 'Strong Sell', INSUFFICIENT_DATA: 'Insufficient Data' };
const strategyGlossaryIds: Record<StrategyKey, MetricGlossaryId> = { DEFENSIVE_VALUE: 'defensiveValue', GROWTH_AT_VALUE: 'growthAtFairPrice', ASSET_BARGAIN: 'assetBargain', TOTAL_RETURN_VALUE: 'totalReturnValue', QUALITY_COMPOUNDER: 'qualityCompounder', CONSISTENT_COMPOUNDER: 'consistentCompounder' };
const fairValueGlossaryIds: Record<StockValuation['methods'][number]['key'], MetricGlossaryId> = { JUSTIFIED_PB: 'justifiedPB', PEER_PB: 'peerPB', DDM: 'ddm', PEER_PE: 'peerPE', PEER_EV_EBITDA: 'peerEvEbitda', EV_EBITDA_AVG: 'evEbitdaAverage', DCF: 'discountedCashFlow', GRAHAM_NUMBER: 'grahamNumber', GRAHAM_GROWTH: 'grahamGrowthFormula' };
const stockTypeLabels: Record<StockValuation['classification']['type'], string> = { financial: 'Financial', 'dividend-stable': 'Dividend-stable', cyclical: 'Cyclical', general: 'General' };
const peerSampleLabel = (peer: { count: number; level: 'industry' | 'sector' } | null | undefined) => peer ? `${peer.count} ${peer.level} peers` : 'not available';
const quantEngineGlossaryIds: Record<QuantSignalResult['engines'][number]['key'], MetricGlossaryId> = { MEAN_REVERSION: 'meanReversion', MULTI_FACTOR: 'multiFactorScore', TREND_BREAKOUT: 'trendBreakout', SMART_MONEY: 'smartMoneyFlow', ML_ENSEMBLE: 'adaptiveMlProbability' };
const quantMetricGlossaryIds: Partial<Record<string, MetricGlossaryId>> = { rsi14: 'rsi14', lowerBand: 'lowerBollingerBand', trailingPE: 'trailingPE', ema20: 'ema20_50', ema50: 'ema20_50', cmf20: 'chaikinMoneyFlow', obvBreakout: 'obv', institutionOwnership: 'institutionalOwnership', probability: 'adaptiveMlProbability', validationAccuracy: 'balancedAccuracy' };
const calculatorFields: Array<{ key: keyof FairValueCalculatorInputs; label: string; description: string }> = [
  { key: 'eps', label: 'EPS (₹ per share)', description: 'The profit earned for each share in the last 12 months.' },
  { key: 'fairPe', label: 'Fair P/E (times)', description: 'The price you would pay for each rupee of yearly profit.' },
  { key: 'bookValuePerShare', label: 'Book value per share (₹)', description: 'The accounting net worth of the company for each share.' },
  { key: 'fairPb', label: 'Fair P/B (times)', description: 'The price you would pay for each rupee of accounting net worth.' },
];

function QualityCard({ label, value, description }: { label: ReactNode; value: ReactNode; description: string }) {
  return <article className="quality-card"><small>{label}</small><strong>{value}</strong><p>{description}</p></article>;
}

const na = 'N/A';
const currencyOrNa = (value: number | null | undefined, currency = 'INR', compact = false) => hasNumber(value) ? marketCurrency(value, currency, compact) : na;
const percentOrNa = (value: number | null | undefined) => hasNumber(value) ? decimalPercent(value) : na;
const ratioOrNa = (value: number | null | undefined) => hasNumber(value) ? ratio(value) : na;
const signedPercentOrNa = (value: number | null | undefined) => hasNumber(value) ? `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%` : na;

// Flag a new value when it is outside a plausible range, so a wrong Yahoo
// figure is shown with a warning instead of silently.
function flagFor(value: number | null | undefined, kind: 'price' | 'ratio' | 'money' | 'percent'): string | null {
  if (!hasNumber(value)) return null;
  if (kind === 'price') return value <= 0 ? 'Zero or negative price. Check the source.' : null;
  if (kind === 'ratio') return value < 0 ? 'Negative ratio. Check the source.' : null;
  if (kind === 'money') return value < 0 ? 'Negative amount. Check the source.' : null;
  return Math.abs(value) > 3 ? 'Unusually large value. Check the source.' : null;
}

function DataCard({ label, value, description, flag }: { label: ReactNode; value: ReactNode; description?: string; flag?: string | null }) {
  return <article className="quality-card"><small>{label}</small><strong>{value}</strong>{flag ? <p className="metric-flag"><TriangleAlert size={11}/>{flag}</p> : description ? <p>{description}</p> : null}</article>;
}

function PanelToggle({ title, subtitle, open, onToggle, aside }: { title: ReactNode; subtitle?: ReactNode; open: boolean; onToggle: () => void; aside?: ReactNode }) {
  return <div className="panel-heading collapsible-heading">
    <button type="button" className="panel-toggle" onClick={onToggle} aria-expanded={open}>
      <span className="panel-toggle-text"><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</span>
      <span className="panel-toggle-icon">{open ? <ChevronUp size={18}/> : <ChevronDown size={18}/>}</span>
    </button>
    {aside}
  </div>;
}

export function StockDetailsPage() {
  const { symbol = '' } = useParams();
  const [data, setData] = useState<{ stock: Stock; analytics: Analytics | null } | null>(null);
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [marketData, setMarketData] = useState<StockMarketData | null>(null);
  const [marketError, setMarketError] = useState('');
  const [newsSentiment, setNewsSentiment] = useState<StockNewsSentiment | null>(null);
  const [newsError, setNewsError] = useState('');
  const [advanced, setAdvanced] = useState<StockAdvancedMarketData | null>(null);
  const [advancedLoading, setAdvancedLoading] = useState(false);
  const [advancedError, setAdvancedError] = useState('');
  const [valuation, setValuation] = useState<StockValuation | null>(null);
  const [valuationSymbol, setValuationSymbol] = useState('');
  const [valuationLoading, setValuationLoading] = useState(true);
  const [valuationError, setValuationError] = useState('');
  const [fairValueOpen, setFairValueOpen] = useState(false);
  const [calculatorInputs, setCalculatorInputs] = useState<Record<string, FairValueCalculatorInputs>>({});
  const [calculatorResult, setCalculatorResult] = useState<{ symbol: string; result: FairValueCalculatorResult } | null>(null);
  const valuationRequestRef = useRef(0);
  const fairValueRef = useRef<HTMLElement>(null);
  const [sections, setSections] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) => setSections((current) => ({ ...current, [key]: !current[key] }));
  const [aaaBondYield, setAaaBondYield] = useState('8');
  const [marginOfSafety, setMarginOfSafety] = useState('25');
  const [strategyScreens, setStrategyScreens] = useState<StrategyScreenResult[]>([]);
  const [strategyLoading, setStrategyLoading] = useState(true);
  const [strategyError, setStrategyError] = useState('');
  const [quantResult, setQuantResult] = useState<QuantSignalResult | null>(null);
  const [quantLoading, setQuantLoading] = useState(true);
  const [quantError, setQuantError] = useState('');
  const [recommendationsExpanded, setRecommendationsExpanded] = useState(false);
  const [dateRange, setDateRange] = useState<DateRangeValue>(ALL_DATE_RANGE);

  useEffect(() => {
    const params = { ...dateRangeParams(dateRange), eventDate: dateRange.to || dateInputValue(new Date()) };
    Promise.all([api.get(`/stocks/${symbol}`, { params }), api.get(`/stocks/${symbol}/recommendations`, { params })])
      .then(([stock, recs]) => { setData(stock.data); setRecommendations(recs.data); });
  }, [symbol, dateRange]);

  useEffect(() => {
    setMarketData(null); setMarketError(''); setAdvanced(null); setAdvancedError('');
    api.get(`/stocks/${symbol}/market-data`)
      .then(({ data: response }) => setMarketData(response))
      .catch((error) => setMarketError(getApiErrorMessage(error, `Market data is unavailable for ${symbol}.`)));
  }, [symbol]);

  useEffect(() => {
    setNewsSentiment(null); setNewsError('');
    api.get<StockNewsSentiment>(`/stocks/${symbol}/news-sentiment`)
      .then(({ data: response }) => setNewsSentiment(response))
      .catch((error) => setNewsError(getApiErrorMessage(error, `News sentiment is unavailable for ${symbol}.`)));
  }, [symbol]);

  useEffect(() => {
    let cancelled = false;
    const loadQuantSignals = async () => {
      setQuantLoading(true); setQuantError(''); setQuantResult(null);
      try {
        let saved: QuantSignalResult | null = null;
        try { saved = (await api.get<QuantSignalResult>(`/quant-signals/stock/${symbol}`)).data; } catch { saved = null; }
        if (saved && new Date(saved.asOf).getTime() >= Date.now() - 24 * 60 * 60 * 1000) {
          if (!cancelled) setQuantResult(saved);
          return;
        }
        await api.post(`/strategy-screens/stock/${symbol}/refresh`);
        const { data: refreshed } = await api.get<QuantSignalResult>(`/quant-signals/stock/${symbol}`);
        if (!cancelled) setQuantResult(refreshed);
      } catch (error) {
        if (!cancelled) setQuantError(getApiErrorMessage(error, `AI and quantitative signals are temporarily unavailable for ${symbol}.`));
      } finally { if (!cancelled) setQuantLoading(false); }
    };
    void loadQuantSignals();
    return () => { cancelled = true; };
  }, [symbol]);

  useEffect(() => {
    let cancelled = false;
    const loadStrategyScreens = async () => {
      setStrategyLoading(true); setStrategyError(''); setStrategyScreens([]);
      try {
        const { data: saved } = await api.get<StrategyScreenResult[]>(`/strategy-screens/stock/${symbol}`);
        if (cancelled) return;
        setStrategyScreens(saved);
        const newest = saved.reduce((latest, item) => Math.max(latest, new Date(item.asOf).getTime()), 0);
        const needsRefresh = saved.length === 0 || newest < Date.now() - 24 * 60 * 60 * 1000;
        if (needsRefresh) {
          const { data: refreshed } = await api.post<StrategyScreenResult[]>(`/strategy-screens/stock/${symbol}/refresh`);
          if (!cancelled) setStrategyScreens(refreshed);
        }
      } catch (error) {
        if (!cancelled) setStrategyError(getApiErrorMessage(error, `Strategy screening is temporarily unavailable for ${symbol}.`));
      } finally { if (!cancelled) setStrategyLoading(false); }
    };
    void loadStrategyScreens();
    return () => { cancelled = true; };
  }, [symbol]);

  const loadValuation = async () => {
    const requestId = ++valuationRequestRef.current;
    setValuationSymbol(symbol);
    setValuationLoading(true); setValuationError('');
    try {
      const { data: response } = await api.get<StockValuation>(`/stocks/${symbol}/valuation`, {
        params: { aaaBondYield, marginOfSafety },
      });
      if (requestId !== valuationRequestRef.current) return;
      setValuation(response);
    }
    catch (error) {
      if (requestId !== valuationRequestRef.current) return;
      setValuationError(getApiErrorMessage(error, `Fair value estimates are unavailable for ${symbol}.`));
    }
    finally { if (requestId === valuationRequestRef.current) setValuationLoading(false); }
  };

  useEffect(() => {
    setValuation(null); setValuationError('');
    void loadValuation();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // Clear the calculator result when the stock changes. Inputs stay per stock.
  useEffect(() => {
    setCalculatorResult(null);
  }, [symbol]);

  const openFairValue = () => {
    setFairValueOpen(true);
    requestAnimationFrame(() => fairValueRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const loadAdvanced = async () => {
    setAdvancedLoading(true); setAdvancedError('');
    try { const { data: response } = await api.get(`/stocks/${symbol}/market-data/advanced`); setAdvanced(response); }
    catch (error) { setAdvancedError(getApiErrorMessage(error, `Advanced metrics are unavailable for ${symbol}.`)); }
    finally { setAdvancedLoading(false); }
  };

  const currentValuation = valuationSymbol === symbol ? valuation : null;
  const valuationDisplayLoading = valuationLoading || valuationSymbol !== symbol;
  const fairValueBase = currentValuation && !currentValuation.unavailable
    ? (currentValuation.summary.baseValue ?? currentValuation.summary.fairValueMedian) : null;
  const fairValueUpside = currentValuation && !currentValuation.unavailable ? currentValuation.summary.upsidePercent : null;
  const currentCalculatorInputs = calculatorInputs[symbol] ?? EMPTY_CALCULATOR_INPUTS;
  const setCalculatorInput = (field: keyof FairValueCalculatorInputs, value: string) => {
    setCalculatorInputs((current) => ({ ...current, [symbol]: { ...(current[symbol] ?? EMPTY_CALCULATOR_INPUTS), [field]: value } }));
    setCalculatorResult(null);
  };
  const ownFairValueResult = calculatorResult && calculatorResult.symbol === symbol ? calculatorResult.result : null;

  if (!data) return <Loading/>;
  const a = data.analytics;
  const chart = [
    { name: 'BUY', value: a?.buyCount || 0, color: '#16a66a' },
    { name: 'HOLD', value: a?.holdCount || 0, color: '#d5a022' },
    { name: 'SELL', value: a?.sellCount || 0, color: '#e14f4f' },
  ];
  const publisherCount = new Set(recommendations.flatMap((item) => [...(item.articles || []), ...(item.article ? [item.article] : [])].map((article) => article.publisher?._id).filter(Boolean))).size;
  const priceChangePositive = (marketData?.changePercent || 0) >= 0;
  const rangePosition = marketData?.rangePositionPercent == null ? 0 : Math.max(0, Math.min(100, marketData.rangePositionPercent));
  const dayRangePosition = marketData?.dayRangePositionPercent == null ? 0 : Math.max(0, Math.min(100, marketData.dayRangePositionPercent));
  const trend = marketData?.yahooRecommendation.trend;
  const ext = marketData?.extended;
  const screening = marketData?.screening;
  const analystScore = marketData?.yahooRecommendation.mean;
  const analystScoreFlag = hasNumber(analystScore) && (analystScore < 1 || analystScore > 5) ? 'Outside the 1 to 5 scale. Check the source.' : null;

  return <>
    <div className="stock-hero">
      <div><div className="stock-title"><span className="ticker-circle large">{data.stock.symbol.slice(0, 2)}</span><div><h1>{data.stock.symbol}</h1><p>{data.stock.companyName} · {data.stock.exchange}</p></div></div></div>
      <div className="stock-hero-prices">
        {marketData && <div className="hero-market-price"><small><MetricTip metric="currentPrice">Market price</MetricTip></small><strong>{marketCurrency(marketData.currentPrice, marketData.currency)}</strong><span className={priceChangePositive ? 'buy-text' : 'sell-text'}>{percentPoints(marketData.changePercent == null ? null : marketData.changePercent * 100)}</span></div>}
        <button type="button" className="hero-fair-value" onClick={openFairValue} aria-label="Open fair value estimates">
          <small>Fair Value</small>
          {valuationDisplayLoading ? <span className="hero-fair-value-loading"><span className="spinner"/>Loading…</span> : hasNumber(fairValueBase) ? <>
            <strong>{marketCurrency(fairValueBase, currentValuation?.currency)}</strong>
            {hasNumber(fairValueUpside) && <span className={fairValueUpside >= 0 ? 'buy-text' : 'sell-text'}>{`${fairValueUpside >= 0 ? '+' : ''}${fairValueUpside.toFixed(1)}%`}</span>}
          </> : <strong>{dash}</strong>}
        </button>
      </div>
    </div>

    {marketError && <div className="sync-status error">{marketError}</div>}
    {!marketData && !marketError && <section className="panel"><div className="market-data-loading"><span className="spinner"/>Loading Yahoo Finance market data…</div></section>}

    {marketData && <>
      <section className="panel market-snapshot-panel">
        <PanelToggle title={<>Market &amp; Valuation</>} subtitle={<>{marketData.yahooSymbol} · {marketData.exchangeDelayMinutes ? `${marketData.exchangeDelayMinutes}-minute delayed quote` : 'latest available quote'}</>} open={!!sections.market} onToggle={() => toggleSection('market')} aside={<span className={`data-provider${marketData.cache.quote.stale ? ' stale' : ''}`}>{marketData.cache.quote.stale ? 'Stale DB fallback' : 'DB-cached Yahoo Finance'}</span>}/>
        {sections.market && <>
        <div className="market-metrics-grid">
          <article className="market-metric primary"><small><MetricTip metric="currentPrice">Current Price</MetricTip></small><strong>{marketCurrency(marketData.currentPrice, marketData.currency)}</strong><span className={priceChangePositive ? 'buy-text' : 'sell-text'}>{hasNumber(marketData.change) ? `${marketData.change >= 0 ? '+' : ''}${marketData.change.toFixed(2)} (${percentPoints(marketData.changePercent == null ? null : marketData.changePercent * 100)})` : dash}</span></article>
          <article className="market-metric"><small><MetricTip metric="trailingPE">Trailing P/E</MetricTip></small><strong>{ratio(marketData.trailingPE)}</strong><p>Price versus reported earnings</p></article>
          <article className="market-metric"><small><MetricTip metric="forwardPE">Forward P/E</MetricTip></small><strong>{ratio(marketData.forwardPE)}</strong><p>{marketData.forwardPEBasis || 'Price versus forecast earnings'}</p></article>
          <article className="market-metric"><small><MetricTip metric="marketCap">Market Cap</MetricTip></small><strong>{marketCurrency(marketData.marketCap, marketData.currency, true)}</strong><p>Company size and liquidity context</p></article>
          <article className="market-metric target"><small><MetricTip metric="consensusTarget">Consensus Target</MetricTip></small><strong>{marketCurrency(marketData.analystTarget.mean, marketData.currency)}</strong><span className={(marketData.analystTarget.upsidePercent || 0) >= 0 ? 'buy-text' : 'sell-text'}>{percentPoints(marketData.analystTarget.upsidePercent)} upside/downside</span><p>{marketData.analystTarget.analystCount ?? 0} Yahoo analyst opinions</p></article>
          <article className="market-metric range"><small><MetricTip metric="range52Week">52-Week Range</MetricTip></small><div className="range-track"><span style={{ left: `${rangePosition}%` }}/></div><div className="range-labels"><em>{marketCurrency(marketData.fiftyTwoWeekLow, marketData.currency)}</em><strong>{rangePosition.toFixed(0)}%</strong><em>{marketCurrency(marketData.fiftyTwoWeekHigh, marketData.currency)}</em></div><p>{rangePosition < 35 ? 'Trading nearer its 52-week low' : rangePosition > 65 ? 'Trading nearer its 52-week high' : 'Trading near the middle of its yearly range'}</p></article>
          <article className="market-metric day-range"><small><MetricTip metric="dayRange">Day Range</MetricTip> &amp; <MetricTip metric="volume">Volume</MetricTip></small><div className="range-track"><span style={{ left: `${dayRangePosition}%` }}/></div><div className="range-labels"><em>{marketCurrency(marketData.dayLow, marketData.currency)}</em><strong>{dayRangePosition.toFixed(0)}%</strong><em>{marketCurrency(marketData.dayHigh, marketData.currency)}</em></div><p>Volume {compactNumber(marketData.volume)} shares · Avg {compactNumber(marketData.averageVolume)}</p></article>
        </div>
        <CollapsibleSection title={<>More Price &amp; Valuation Data</>} subtitle="Extra fields from the same Yahoo Finance quote and fundamentals call">
        <div className="quality-grid extended-grid">
          <DataCard label={<MetricTip metric="previousClose">Previous Close</MetricTip>} value={currencyOrNa(marketData.previousClose, marketData.currency)} flag={flagFor(marketData.previousClose, 'price')} description="Close of the previous trading day."/>
          <DataCard label={<MetricTip metric="openPrice">Open Price</MetricTip>} value={currencyOrNa(ext?.open, marketData.currency)} flag={flagFor(ext?.open, 'price')} description="First traded price of the session."/>
          <DataCard label={<MetricTip metric="fiftyDayAverage">50-Day Average</MetricTip>} value={currencyOrNa(ext?.fiftyDayAverage, marketData.currency)} flag={flagFor(ext?.fiftyDayAverage, 'price')} description="Average close over 50 trading days."/>
          <DataCard label={<MetricTip metric="twoHundredDayAverage">200-Day Average</MetricTip>} value={currencyOrNa(ext?.twoHundredDayAverage, marketData.currency)} flag={flagFor(ext?.twoHundredDayAverage, 'price')} description="Average close over 200 trading days."/>
          <DataCard label={<MetricTip metric="oneYearChange">1-Year Change</MetricTip>} value={signedPercentOrNa(ext?.oneYearChange)} flag={flagFor(ext?.oneYearChange, 'percent')} description="Price change over the past year."/>
          <DataCard label={<MetricTip metric="trailingEps">EPS (TTM)</MetricTip>} value={currencyOrNa(screening?.trailingEps, marketData.currency)} description="Earnings per share, last 12 months."/>
          <DataCard label={<MetricTip metric="forwardEps">Forward EPS</MetricTip>} value={currencyOrNa(ext?.forwardEps, marketData.currency)} description="Expected earnings per share, next year."/>
          <DataCard label={<MetricTip metric="bookValuePerShare">Book Value per Share</MetricTip>} value={currencyOrNa(screening?.bookValuePerShare, marketData.currency)} description="Accounting value of one share."/>
          <DataCard label={<MetricTip metric="priceToSales">Price / Sales</MetricTip>} value={ratioOrNa(ext?.priceToSales)} flag={flagFor(ext?.priceToSales, 'ratio')} description="Market cap divided by yearly revenue."/>
          <DataCard label={<MetricTip metric="priceToBook">Price / Book</MetricTip>} value={ratioOrNa(screening?.priceToBook)} flag={flagFor(screening?.priceToBook, 'ratio')} description="Price compared with accounting value."/>
          <DataCard label={<MetricTip metric="enterpriseValue">Enterprise Value</MetricTip>} value={currencyOrNa(ext?.enterpriseValue, marketData.currency, true)} flag={flagFor(ext?.enterpriseValue, 'money')} description="Market cap plus debt minus cash."/>
          <DataCard label={<MetricTip metric="evToRevenue">EV / Revenue</MetricTip>} value={ratioOrNa(ext?.enterpriseToRevenue)} flag={flagFor(ext?.enterpriseToRevenue, 'ratio')} description="Enterprise value divided by revenue."/>
        </div>
        </CollapsibleSection>
        <div className="yahoo-trend"><div><small><MetricTip metric="analystOpinion">Yahoo Analyst Opinion</MetricTip></small><strong>{marketData.yahooRecommendation.key?.replaceAll('_', ' ') || 'Not available'}</strong><p>A separate opinion from MarketLens broker consensus</p><p><MetricTip metric="analystScore">Analyst score</MetricTip> {hasNumber(analystScore) ? `${analystScore.toFixed(2)} / 5` : na}{analystScoreFlag ? <span className="metric-flag"><TriangleAlert size={11}/>{analystScoreFlag}</span> : null}</p><p><MetricTip metric="targetRange">Target range</MetricTip> {currencyOrNa(marketData.analystTarget.low, marketData.currency)} – {currencyOrNa(marketData.analystTarget.high, marketData.currency)} · Median {currencyOrNa(marketData.analystTarget.median, marketData.currency)}</p></div>{trend ? <div className="trend-tally"><span className="strong-buy"><b>{trend.strongBuy}</b>Strong Buy</span><span className="buy"><b>{trend.buy}</b>Buy</span><span className="hold"><b>{trend.hold}</b>Hold</span><span className="sell"><b>{trend.sell}</b>Sell</span><span className="strong-sell"><b>{trend.strongSell}</b>Strong Sell</span></div> : <span className="metric-unavailable">No analyst trend available</span>}</div>
      </>}
      </section>

      <section className="panel quality-panel">
        <PanelToggle title={<>Business Quality Checks</>} subtitle="Fundamentals that can strengthen or weaken a recommendation" open={!!sections.quality} onToggle={() => toggleSection('quality')} aside={<ShieldCheck size={19}/>}/>
        {sections.quality && <>
        <div className="quality-grid">
          <QualityCard label={<MetricTip metric="returnOnEquity">Return on Equity</MetricTip>} value={decimalPercent(marketData.quality.returnOnEquity)} description="Efficiency turning shareholder capital into profit."/>
          <QualityCard label={<MetricTip metric="debtToEquity">Debt to Equity</MetricTip>} value={ratio(marketData.quality.debtToEquityRatio)} description="Leverage risk; lower is generally more resilient."/>
          <QualityCard label={<MetricTip metric="freeCashFlow">Free Cash Flow</MetricTip>} value={marketCurrency(marketData.quality.freeCashFlow, marketData.currency, true)} description="Cash remaining after capital expenditure."/>
          <QualityCard label={<MetricTip metric="operatingMargin">Operating Margin</MetricTip>} value={decimalPercent(marketData.quality.operatingMargin)} description="Pricing power and operating cost discipline."/>
          <QualityCard label={<MetricTip metric="pegRatio">PEG Ratio</MetricTip>} value={ratio(marketData.quality.pegRatio, '')} description="P/E adjusted for expected earnings growth."/>
        </div>
        <CollapsibleSection title="More Fundamentals" subtitle="Profitability, balance sheet and growth fields from the same Yahoo Finance call">
        <div className="quality-grid extended-grid">
          <DataCard label={<MetricTip metric="profitMargin">Profit Margin</MetricTip>} value={percentOrNa(ext?.profitMargin ?? screening?.profitMargin)} flag={flagFor(ext?.profitMargin ?? screening?.profitMargin, 'percent')} description="Net profit as a share of revenue."/>
          <DataCard label={<MetricTip metric="grossMargin">Gross Margin</MetricTip>} value={percentOrNa(ext?.grossMargin)} flag={flagFor(ext?.grossMargin, 'percent')} description="Gross profit as a share of revenue."/>
          <DataCard label={<MetricTip metric="ebitdaMargin">EBITDA Margin</MetricTip>} value={percentOrNa(ext?.ebitdaMargin)} flag={flagFor(ext?.ebitdaMargin, 'percent')} description="EBITDA as a share of revenue."/>
          <DataCard label={<MetricTip metric="returnOnAssets">Return on Assets</MetricTip>} value={percentOrNa(ext?.returnOnAssets)} flag={flagFor(ext?.returnOnAssets, 'percent')} description="Profit earned on total assets."/>
          <DataCard label={<MetricTip metric="revenueGrowth">Revenue Growth</MetricTip>} value={percentOrNa(ext?.revenueGrowth ?? screening?.revenueGrowth)} flag={flagFor(ext?.revenueGrowth ?? screening?.revenueGrowth, 'percent')} description="Revenue change versus last year."/>
          <DataCard label={<MetricTip metric="earningsGrowth">Earnings Growth</MetricTip>} value={percentOrNa(ext?.earningsGrowth ?? screening?.earningsGrowth)} flag={flagFor(ext?.earningsGrowth ?? screening?.earningsGrowth, 'percent')} description="Profit change versus last year."/>
          <DataCard label={<MetricTip metric="currentRatio">Current Ratio</MetricTip>} value={ratioOrNa(ext?.currentRatio ?? screening?.currentRatio)} flag={flagFor(ext?.currentRatio ?? screening?.currentRatio, 'ratio')} description="Short-term assets versus short-term dues."/>
          <DataCard label={<MetricTip metric="quickRatio">Quick Ratio</MetricTip>} value={ratioOrNa(ext?.quickRatio)} flag={flagFor(ext?.quickRatio, 'ratio')} description="Current ratio without inventory."/>
          <DataCard label={<MetricTip metric="totalRevenue">Total Revenue</MetricTip>} value={currencyOrNa(ext?.totalRevenue, marketData.currency, true)} flag={flagFor(ext?.totalRevenue, 'money')} description="Sales in the last 12 months."/>
          <DataCard label={<MetricTip metric="grossProfit">Gross Profit</MetricTip>} value={currencyOrNa(ext?.grossProfit, marketData.currency, true)} flag={flagFor(ext?.grossProfit, 'money')} description="Revenue minus direct cost of sales."/>
          <DataCard label={<MetricTip metric="ebitda">EBITDA</MetricTip>} value={currencyOrNa(ext?.ebitda, marketData.currency, true)} description="Operating profit before interest, tax and depreciation."/>
          <DataCard label={<MetricTip metric="totalCash">Total Cash</MetricTip>} value={currencyOrNa(ext?.totalCash, marketData.currency, true)} flag={flagFor(ext?.totalCash, 'money')} description="Cash and short-term investments."/>
          <DataCard label={<MetricTip metric="totalDebt">Total Debt</MetricTip>} value={currencyOrNa(ext?.totalDebt ?? screening?.totalDebt, marketData.currency, true)} flag={flagFor(ext?.totalDebt ?? screening?.totalDebt, 'money')} description="All short-term and long-term borrowings."/>
          <DataCard label={<MetricTip metric="operatingCashFlow">Operating Cash Flow</MetricTip>} value={currencyOrNa(screening?.operatingCashFlow, marketData.currency, true)} flag={flagFor(screening?.operatingCashFlow, 'money')} description="Cash from normal business operations."/>
        </div>
        </CollapsibleSection>
        </>}
      </section>
    </>}

    <section className="panel fair-value-panel" ref={fairValueRef}>
      <div className="panel-heading fair-value-heading">
        <button type="button" className="panel-toggle" onClick={() => setFairValueOpen((value) => !value)} aria-expanded={fairValueOpen}>
          <span className="panel-toggle-text"><h2>Fair Value Estimates</h2><p>Methods chosen by stock type, with bear, base and bull cases · click to {fairValueOpen ? 'close' : 'open'}</p></span>
          <span className="panel-toggle-icon">{fairValueOpen ? <ChevronUp size={18}/> : <ChevronDown size={18}/>}</span>
        </button>
        <div className="fair-value-heading-actions">
          {currentValuation && !currentValuation.unavailable && fairValueBase != null && <span className="fair-value-peek">Base {marketCurrency(fairValueBase)}</span>}
          <button className="secondary-button" onClick={() => { setFairValueOpen(true); void loadValuation(); }} disabled={valuationLoading}><RefreshCw size={15} className={valuationLoading ? 'spin' : ''}/>{valuationLoading ? 'Calculating…' : 'Recalculate'}</button>
        </div>
      </div>
      {fairValueOpen && <>
        <div className="fair-value-controls">
          <label>AAA bond yield (%)<input type="number" min="4" max="20" step="0.1" value={aaaBondYield} onChange={(event) => setAaaBondYield(event.target.value)}/></label>
          <label>Margin of safety (%)<input type="number" min="0" max="60" step="1" value={marginOfSafety} onChange={(event) => setMarginOfSafety(event.target.value)}/></label>
          <button className="secondary-button" onClick={() => void loadValuation()} disabled={valuationLoading}>Apply assumptions</button>
          <p>AAA bond yield changes the Graham growth formula. Margin of safety changes the buy-below price. Values use the cached statements, so they do not call Yahoo again.</p>
        </div>
        {valuationError && <div className="inline-error">{valuationError}</div>}
        {valuationDisplayLoading && !currentValuation && <div className="market-data-loading"><span className="spinner"/>Calculating fair value estimates…</div>}
        {currentValuation?.unavailable && <div className="advanced-placeholder"><p><strong>Not enough data.</strong> No applicable valuation method returned a value for {symbol}. Yahoo Finance did not provide the inputs this stock type needs. Try again later.</p></div>}
        {currentValuation && !currentValuation.unavailable && <>
          <div className="fair-value-summary">
            <article className="fair-value-card fair-value-card-bear"><small>Bear Case</small><strong>{marketCurrency(currentValuation.summary.bearValue)}</strong><p>{currentValuation.summary.bearValue == null && currentValuation.summary.bearNote ? currentValuation.summary.bearNote : 'Growth lower by 3 points and discount rate higher by 1 point, or 25th percentile peer multiples.'}</p></article>
            <article className="fair-value-card fair-value-card-median"><small><MetricTip metric="baseFairValue">Fair Value (Base)</MetricTip></small><strong>{marketCurrency(currentValuation.summary.baseValue)}</strong><p>{currentValuation.summary.upsidePercent != null ? `${currentValuation.summary.upsidePercent >= 0 ? '+' : ''}${currentValuation.summary.upsidePercent.toFixed(1)}% versus current price ${marketCurrency(currentValuation.currentPrice)}` : 'Weighted average of the applicable methods.'} Weighted average of {currentValuation.summary.methodCount} applicable method(s).</p></article>
            <article className="fair-value-card fair-value-card-bull"><small>Bull Case</small><strong>{marketCurrency(currentValuation.summary.bullValue)}</strong><p>{currentValuation.summary.bullValue == null && currentValuation.summary.bullNote ? currentValuation.summary.bullNote : 'Growth higher by 3 points and discount rate lower by 1 point, or 75th percentile peer multiples.'}</p></article>
          </div>
          <div className="fair-value-meta">
            <article className={`fair-value-confidence ${currentValuation.summary.confidence.toLowerCase()}`}>
              <small><MetricTip metric="valuationConfidence">Confidence</MetricTip></small>
              <strong>{currentValuation.summary.confidence}</strong>
              <ul>{currentValuation.summary.confidenceReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            </article>
            <article className="fair-value-side"><small>Buy Below ({Math.round(currentValuation.summary.marginOfSafetyPercent * 100)}% Margin of Safety)</small><strong>{marketCurrency(currentValuation.summary.buyBelowPrice)}</strong><p>Base fair value minus the margin of safety. Method range {marketCurrency(currentValuation.summary.fairValueLow)} – {marketCurrency(currentValuation.summary.fairValueHigh)}.</p></article>
            <article className="fair-value-side"><small>Stock Type</small><strong>{stockTypeLabels[currentValuation.classification.type]}</strong><p>{currentValuation.classification.basis}</p></article>
          </div>
          <div className="fair-value-methods">
            {currentValuation.methods.map((method) => <article key={method.key} className={`fair-value-method${method.fairValue == null ? ' empty' : ''}${method.referenceOnly ? ' reference' : ''}`}>
              <header><h3><MetricTip metric={fairValueGlossaryIds[method.key]}>{method.name}</MetricTip></h3>{method.referenceOnly ? <span className="fair-value-ref">Reference only</span> : method.fairValue == null && <span>Not available</span>}</header>
              <strong>{marketCurrency(method.fairValue)}</strong>
              {!method.referenceOnly && method.fairValue != null && <span className="fair-value-method-range">Bear {hasNumber(method.bearValue) ? marketCurrency(method.bearValue) : `not available${method.bearNote ? ` (${method.bearNote})` : ''}`} · Bull {hasNumber(method.bullValue) ? marketCurrency(method.bullValue) : `not available${method.bullNote ? ` (${method.bullNote})` : ''}`}</span>}
              <p>{method.note ?? method.description}</p>
            </article>)}
          </div>
          <details className="fair-value-details" open>
            <summary>Assumptions, stock classification and method details</summary>
            <div className="fair-value-assumptions">
              <p><strong>Stock classification:</strong> {stockTypeLabels[currentValuation.classification.type]} · sector {currentValuation.classification.sector ?? 'not provided by Yahoo'} · industry {currentValuation.classification.industry ?? 'not provided by Yahoo'}.</p>
              {currentValuation.inputs && <>
                <p><strong>Trailing 12-month EPS:</strong> {marketCurrency(currentValuation.inputs.trailingEps)} ({currentValuation.inputs.trailingEpsSource ?? 'not available'}) · growth {hasNumber(currentValuation.inputs.growthRate) ? decimalPercent(currentValuation.inputs.growthRate) : dash}{currentValuation.inputs.growthBasis ? ` (${currentValuation.inputs.growthBasis})` : ''}</p>
                <p><strong>Normalised free cash flow:</strong> {marketCurrency(currentValuation.inputs.normalisedFreeCashFlow)}{currentValuation.inputs.normalisedFreeCashFlowYears ? ` over ${currentValuation.inputs.normalisedFreeCashFlowYears} years` : ' (not available)'} · average EBITDA {marketCurrency(currentValuation.inputs.normalisedEbitda)}{currentValuation.inputs.normalisedEbitdaYears ? ` over ${currentValuation.inputs.normalisedEbitdaYears} years` : ' (not available)'}</p>
                <p><strong>Dividend per share:</strong> {marketCurrency(currentValuation.inputs.dividendPerShare)} ({currentValuation.inputs.dividendPerShareBasis ?? 'not available'})</p>
                <p><strong>Cost of equity:</strong> {currentValuation.inputs.costOfEquityBasis}. <strong>Discount rate:</strong> {currentValuation.inputs.discountRateBasis}. <strong>Terminal growth:</strong> {decimalPercent(currentValuation.inputs.terminalGrowth)}.</p>
                <p><strong>Peer samples:</strong> P/E {peerSampleLabel(currentValuation.inputs.peerSample.pe)} · P/B {peerSampleLabel(currentValuation.inputs.peerSample.pb)} · EV/EBITDA {peerSampleLabel(currentValuation.inputs.peerSample.evEbitda)}.</p>
              </>}
              {currentValuation.peerCoverage && <p><strong>Usable peers:</strong> P/E {currentValuation.peerCoverage.pe ? `${currentValuation.peerCoverage.pe.usable} (${currentValuation.peerCoverage.pe.level})` : 'none'} · P/B {currentValuation.peerCoverage.pb ? `${currentValuation.peerCoverage.pb.usable} (${currentValuation.peerCoverage.pb.level})` : 'none'} · EV/EBITDA {currentValuation.peerCoverage.evEbitda ? `${currentValuation.peerCoverage.evEbitda.usable} (${currentValuation.peerCoverage.evEbitda.level})` : 'none'}. Cached peer pool: {currentValuation.peerCoverage.industryCachedPeers} same-industry and {currentValuation.peerCoverage.sectorCachedPeers} same-sector stocks.</p>}
              {currentValuation.assumptions && <p><strong>Rate assumptions (as of {currentValuation.assumptions.asOf ?? 'not stated'}):</strong> risk-free {decimalPercent(currentValuation.assumptions.riskFreeRate)} · equity risk premium {decimalPercent(currentValuation.assumptions.equityRiskPremium)} · terminal growth {decimalPercent(currentValuation.assumptions.terminalGrowth)} · long-term growth {decimalPercent(currentValuation.assumptions.longTermGrowth)} · AAA bond yield {decimalPercent(currentValuation.assumptions.aaaBondYield)} · margin of safety {decimalPercent(currentValuation.assumptions.marginOfSafety)}.</p>}
              {currentValuation.reverseDcf && <p><strong><MetricTip metric="reverseDcf">Reverse DCF</MetricTip>:</strong> {currentValuation.reverseDcf.applicable && currentValuation.reverseDcf.impliedGrowth != null ? `Today's price implies ${decimalPercent(currentValuation.reverseDcf.impliedGrowth)} yearly free cash flow growth. ` : ''}{currentValuation.reverseDcf.note}</p>}
              {currentValuation.summary.weighting.length > 0 && <p><strong>Base weights:</strong> {currentValuation.summary.weighting.map((item) => `${item.name} ${Math.round(item.weightShare * 100)}%`).join(' · ')}.</p>}
            </div>
            {currentValuation.methods.map((method) => <p key={method.key}><strong>{method.name}:</strong> {method.description}{method.note ? ` ${method.note}` : ''}</p>)}
            {currentValuation.guidance.map((item) => <p key={item.stockType}><strong>{item.stockType}:</strong> {item.method}</p>)}
            {currentValuation.notes.map((note) => <p key={note}>{note}</p>)}
          </details>
        </>}
      </>}
    </section>

    <section className="panel fair-value-calculator-panel">
      <PanelToggle title={<>Fair Value Calculator</>} subtitle="Try your own EPS, P/E, book value and P/B · nothing is prefilled and nothing is sent to the server" open={!!sections.calculator} onToggle={() => toggleSection('calculator')} aside={<Calculator size={19}/>}/>
      {sections.calculator && <>
        <div className="fair-value-calculator-grid">
          {calculatorFields.map((field) => <label key={field.key} className="fair-value-calculator-field">
            <span>{field.label}</span>
            <input type="number" inputMode="decimal" step="any" min="0" value={currentCalculatorInputs[field.key]} onChange={(event) => setCalculatorInput(field.key, event.target.value)} placeholder="0.00"/>
            <small>{field.description}</small>
          </label>)}
        </div>
        <div className="fair-value-calculator-actions">
          <button type="button" className="secondary-button" onClick={() => setCalculatorResult({ symbol, result: calculateFairValue(currentCalculatorInputs) })}>Calculate fair value</button>
          <span className="fair-value-calculator-note">Your inputs are kept for each stock on this page. Switching stocks clears the result. Nothing is sent to the server.</span>
        </div>
        {ownFairValueResult && <>
          <p className="fair-value-calculator-label">Your estimate, based on your inputs</p>
          {ownFairValueResult.status === 'not_available'
            ? <div className="advanced-placeholder"><p>No valid method. Enter a positive EPS and fair P/E, or a positive book value per share and fair P/B.</p></div>
            : <div className="fair-value-summary fair-value-calculator-summary">
              <article className="fair-value-card"><small>P/E value</small><strong>{ownFairValueResult.peValue != null ? marketCurrency(ownFairValueResult.peValue) : 'Ignored'}</strong><p>EPS × fair P/E.</p></article>
              <article className="fair-value-card"><small>P/B value</small><strong>{ownFairValueResult.pbValue != null ? marketCurrency(ownFairValueResult.pbValue) : 'Ignored'}</strong><p>Book value per share × fair P/B.</p></article>
              {ownFairValueResult.status === 'ok'
                ? <article className="fair-value-card fair-value-card-median"><small>Fair value</small><strong>{marketCurrency(ownFairValueResult.fair)}</strong><p>{ownFairValueResult.low != null && ownFairValueResult.high != null && ownFairValueResult.low !== ownFairValueResult.high ? `Range ${marketCurrency(ownFairValueResult.low)} – ${marketCurrency(ownFairValueResult.high)}. ` : ''}Average of the valid methods.</p></article>
                : <article className="fair-value-card fair-value-card-median"><small>Range only</small><strong>{marketCurrency(ownFairValueResult.low)} – {marketCurrency(ownFairValueResult.high)}</strong><p>P/E and P/B differ by over 50% of their average, so no single fair value is shown.</p></article>}
            </div>}
          <ul className="fair-value-calculator-reasons">{ownFairValueResult.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </>}
      </>}
    </section>

    {newsError && <div className="sync-status error">{newsError}</div>}
    {newsSentiment ? <NewsSentimentFeed data={newsSentiment}/> : !newsError && <section className="panel"><div className="market-data-loading"><span className="spinner"/>Loading ticker news sentiment…</div></section>}

    <section className="panel stock-strategy-panel">
      <PanelToggle title={<>Strategy Screen Results</>} subtitle="Mechanical matches based on the latest Yahoo Finance scan" open={!!sections.strategy} onToggle={() => toggleSection('strategy')} aside={<div className="stock-strategy-actions">{strategyLoading && <span><i className="spinner"/>Updating this stock…</span>}<Link to="/signals?tab=screens">Explore all screens</Link></div>}/>
      {sections.strategy && <>
      {strategyError && <div className="inline-error">{strategyError}</div>}
      {strategyScreens.length > 0 && <div className="stock-strategy-grid">{strategyScreens.map((screen) => <article key={screen._id}><span className={`strategy-status ${screen.status.toLowerCase()}`}>{screen.status === 'PASS' ? 'Match' : screen.status === 'NEAR' ? 'Near match' : screen.status === 'FAIL' ? 'No match' : 'Insufficient data'}</span><strong><MetricTip metric={strategyGlossaryIds[screen.strategy]}>{strategyNames[screen.strategy]}</MetricTip></strong><small>{screen.score}/100 score · {screen.dataCompleteness}% <MetricTip metric="dataCoverage">data coverage</MetricTip></small></article>)}</div>}
      {strategyLoading && strategyScreens.length === 0 && <div className="market-data-loading"><span className="spinner"/>Running all six strategy screens for {symbol}…</div>}
      {!strategyLoading && !strategyError && strategyScreens.length === 0 && <div className="advanced-placeholder"><p>No strategy data was returned for this stock.</p></div>}
      </>}
    </section>

    <section className="panel stock-quant-panel">
      <PanelToggle title={<>AI &amp; Quant Signals</>} subtitle="Five technical, fundamental, flow, and machine-learning engines" open={!!sections.quant} onToggle={() => toggleSection('quant')} aside={<div className="stock-strategy-actions">{quantLoading && <span><i className="spinner"/>Calculating signals…</span>}<Link to="/signals?tab=quant">Explore AI signals</Link></div>}/>
      {sections.quant && <>
      {quantError && <div className="inline-error">{quantError}</div>}
      {quantLoading && !quantResult && <div className="market-data-loading"><span className="spinner"/>Loading four years of daily data and calculating five engines…</div>}
      {quantResult && <>
        <div className="stock-meta-signal"><span><BrainCircuit size={22}/></span><div><small><MetricTip metric="aiConsensus">AI Consensus</MetricTip> · {quantResult.meta.regime === 'RANGING' ? <MetricTip metric="rangingRegime">{quantResult.meta.regime} regime</MetricTip> : `${quantResult.meta.regime} regime`}</small><strong className={`quant-${quantResult.meta.signal.toLowerCase()}`}>{quantSignalLabels[quantResult.meta.signal]}</strong><p><MetricTip metric="score">{quantResult.meta.score > 0 ? '+' : ''}{quantResult.meta.score.toFixed(2)} score</MetricTip> · <MetricTip metric="confidence">{quantResult.meta.confidence}% confidence</MetricTip> · {quantResult.candleCount} daily candles</p></div></div>
        <div className="stock-quant-grid">{quantResult.engines.map((engine) => <article key={engine.key}><span className={`quant-signal ${engine.signal.toLowerCase()}`}>{quantSignalLabels[engine.signal]}</span><strong><MetricTip metric={quantEngineGlossaryIds[engine.key]}>{engine.name}</MetricTip></strong><small><MetricTip metric="score">{engine.score > 0 ? '+' : ''}{engine.score.toFixed(2)} score</MetricTip> · <MetricTip metric="confidence">{engine.confidence}% confidence</MetricTip></small><div>{engine.metrics.slice(0, 2).map((item) => { const metric = quantMetricGlossaryIds[item.key]; return <p key={item.key}><span>{metric ? <MetricTip metric={metric}>{item.label}</MetricTip> : item.label}</span><b>{item.displayValue}</b></p>; })}</div></article>)}</div>
      </>}
      </>}
    </section>

    <section className="panel advanced-panel">
        <PanelToggle title={<>Advanced &amp; Situational Metrics</>} subtitle="Fetched only when requested to keep normal stock loading light" open={!!sections.advanced} onToggle={() => toggleSection('advanced')} aside={(!advanced || advanced.unavailable) && <button className="secondary-button" onClick={loadAdvanced} disabled={advancedLoading}><RefreshCw size={15} className={advancedLoading ? 'spin' : ''}/>{advancedLoading ? 'Loading…' : 'Load advanced metrics'}</button>}/>
      {sections.advanced && <>
      {advancedError && <div className="inline-error">{advancedError}</div>}
      {advanced?.unavailable && <div className="advanced-placeholder"><p>Yahoo Finance did not return advanced metrics for {symbol}. Its cookie check is blocked right now. Try again later.</p></div>}
      {advanced?.fallback && <div className="advanced-placeholder"><p>Yahoo&apos;s cookie check is blocked right now. EV/EBITDA, dividend yield, payout ratio, and beta are calculated from annual statements and 1-year prices. Institutional ownership uses Screener.in shareholding data, and insider activity uses NSE insider trade filings. A metric stays blank only when both sources fail.</p></div>}
      {advanced && !advanced.unavailable && <div className="quality-grid advanced-grid">
        <QualityCard label={<MetricTip metric="evEbitda">EV / EBITDA</MetricTip>} value={ratio(advanced.enterpriseToEbitda)} description="Debt-aware valuation for cross-company comparisons."/>
        <QualityCard label={<MetricTip metric="beta">Beta</MetricTip>} value={ratio(advanced.beta, '')} description={advanced.betaBasis ? `Calculated from ${advanced.betaBasis}.` : 'Sensitivity to broad market movements.'}/>
        <QualityCard label={<MetricTip metric="institutionalOwnership">Institutional Ownership</MetricTip>} value={decimalPercent(advanced.institutionalOwnership)} description={advanced.institutionalOwnership != null ? (advanced.fallback ? 'FII and DII holding from Screener shareholding pattern.' : `${advanced.institutionCount ?? 0} reported institutional holders.`) : advanced.fallback ? 'Yahoo and Screener shareholding data are not available right now.' : 'No institutional ownership data is available.'}/>
        <QualityCard label={<MetricTip metric="dividendYield">Dividend Yield</MetricTip>} value={decimalPercent(advanced.dividendYield)} description="Income return relative to the current share price."/>
        <QualityCard label={<MetricTip metric="payoutRatio">Payout Ratio</MetricTip>} value={decimalPercent(advanced.payoutRatio)} description="Share of earnings distributed as dividends."/>
        <QualityCard label={<MetricTip metric="insiderActivity">Insider Activity{advanced.insiderActivity ? ` (${advanced.insiderActivity.period})` : ''}</MetricTip>} value={advanced.insiderActivity ? `${advanced.insiderActivity.netShares > 0 ? '+' : ''}${compactNumber(advanced.insiderActivity.netShares)} shares` : dash} description={advanced.insiderActivity ? (advanced.fallback ? 'Buy and sell shares reported to NSE in the last 12 months.' : `${advanced.insiderActivity.buyCount} buys (${compactNumber(advanced.insiderActivity.buyShares)} shares) and ${advanced.insiderActivity.sellCount} sells (${advanced.insiderActivity.sellShares != null ? compactNumber(advanced.insiderActivity.sellShares) : na} shares)${advanced.insiderActivity.netPercentInsiderShares != null ? `; net ${(advanced.insiderActivity.netPercentInsiderShares * 100).toFixed(1)}% of insider shares` : ''}; interpret scheduled sales with care.`) : advanced.fallback ? 'Yahoo and NSE insider filings are not available right now.' : 'No insider activity data is available.'}/>
      </div>}
      {!advanced && !advancedLoading && !advancedError && <div className="advanced-placeholder"><Gauge size={24}/><p>EV/EBITDA, beta, ownership, insider activity, dividend yield, and payout ratio are not fetched until you ask.</p></div>}
      </>}
    </section>

    <div className="section-label"><Activity size={16}/><div><strong>MarketLens Recommendation Analysis</strong><small>The date range below applies to broker recommendations.</small></div></div>
    <DateRangeFilter value={dateRange} onChange={setDateRange}/>
    <div className="detail-stats"><div><small>Consensus</small>{a ? <RecommendationBadge value={a.consensus}/> : dash}</div><div><small>Unique Brokers</small><strong><Users size={18}/>{a?.uniqueBrokerCount || 0}</strong></div><div><small>BUY %</small><strong className="buy-text">{a?.buyPercentage || 0}%</strong></div><div><small>HOLD %</small><strong>{a?.holdPercentage || 0}%</strong></div><div><small>SELL %</small><strong className="sell-text">{a?.sellPercentage || 0}%</strong></div><div><small>Median Target</small><strong><Target size={18}/>{formatCurrency(a?.medianTarget)}</strong></div></div>
    <div className="detail-grid"><section className="panel chart-panel"><PanelToggle title={<>Rating Distribution</>} subtitle={`${a?.totalRecommendations || 0} broker recommendations`} open={!!sections.rating} onToggle={() => toggleSection('rating')}/>{sections.rating && <div className="chart-row"><ResponsiveContainer width="55%" height={220}><PieChart><Pie data={chart} dataKey="value" nameKey="name" innerRadius={62} outerRadius={92} paddingAngle={3}>{chart.map((entry) => <Cell key={entry.name} fill={entry.color}/>)}</Pie><Tooltip/></PieChart></ResponsiveContainer><div className="chart-legend">{chart.map((item) => <div key={item.name}><span style={{ background: item.color }}/><strong>{item.name}</strong><em>{item.value}</em></div>)}</div></div>}</section><section className="panel target-panel"><PanelToggle title={<>MarketLens Target Snapshot</>} subtitle="Based on published broker targets" open={!!sections.target} onToggle={() => toggleSection('target')}/>{sections.target && <div className="target-value"><small>Median price target</small><strong>{formatCurrency(a?.medianTarget)}</strong><p>Average: {formatCurrency(a?.averageTarget)}</p></div>}</section></div>
    <section className="panel"><PanelToggle title={<>Broker Recommendations</>} subtitle={`${recommendations.length} calls from ${a?.uniqueBrokerCount || 0} brokers across ${publisherCount} publishers`} open={!!sections.broker} onToggle={() => toggleSection('broker')}/>{sections.broker && <><RecommendationsTable recommendations={recommendationsExpanded ? recommendations : recommendations.slice(0, 5)} showPrevious/>{recommendations.length > 5 && <button type="button" className="expand-button" onClick={() => setRecommendationsExpanded((value) => !value)}>{recommendationsExpanded ? <><ChevronUp size={14}/>Show less</> : <><ChevronDown size={14}/>Show more ({recommendations.length - 5} more)</>}</button>}</>}</section>
    <div className="market-data-disclaimer"><WalletCards size={14}/>Yahoo Finance metrics are third-party data supplied through an unofficial API and may be delayed or unavailable. Verify material figures before investing.</div>
  </>;
}
