import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Recommendation } from '../../models/Recommendation.js';
import { Stock } from '../../models/Stock.js';
import { getRecommendationDateRange, type RecommendationDateRange } from '../../utils/recommendationDate.js';

export type StockAnalytics = {
  stock: { _id: unknown; symbol: string; companyName: string; exchange: string };
  uniqueBrokerCount: number; buyCount: number; holdCount: number; sellCount: number; totalRecommendations: number;
  buyPercentage: number; holdPercentage: number; sellPercentage: number; averageTarget: number | null; medianTarget: number | null; consensus: 'BUY' | 'HOLD' | 'SELL';
  latestCallDate: Date | null;
  hotScore: number;
};

export async function getRecommendationMarketMood(hours = 24) {
  const since = new Date(Date.now() - Math.max(1, Math.min(hours, 24)) * 3_600_000);
  const records = await Recommendation.find({ recommendationDate: { $gte: since } }).select('recommendation recommendationDate confidence').lean();
  const counts = { BULLISH: 0, NEUTRAL: 0, BEARISH: 0 };
  let score = 0; let totalWeight = 0;
  for (const record of records) {
    const label = record.recommendation === 'BUY' ? 'BULLISH' : record.recommendation === 'SELL' ? 'BEARISH' : 'NEUTRAL';
    counts[label]++;
    const ageHours = Math.max(0, (Date.now() - new Date(record.recommendationDate).getTime()) / 3_600_000);
    const weight = Math.exp(-ageHours / 24) * Math.max(0.2, record.confidence || 0.5);
    score += (label === 'BULLISH' ? 1 : label === 'BEARISH' ? -1 : 0) * weight;
    totalWeight += weight;
  }
  const normalized = totalWeight ? Math.max(-1, Math.min(1, score / totalWeight)) : 0;
  return { score: Number(normalized.toFixed(3)), index: Math.round((normalized + 1) * 50), label: normalized > 0.15 ? 'BULLISH' : normalized < -0.15 ? 'BEARISH' : 'NEUTRAL', counts, articleCount: records.length, rawArticleCount: records.length, windowHours: hours, asOf: new Date().toISOString() };
}

const percentage = (value: number, total: number) => total ? Math.round(value / total * 1000) / 10 : 0;
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

export const DAY_MS = 86_400_000;
export const HOT_STOCK_WINDOW_DAYS = 30;
export const HOT_SCORE_DECAY_DAYS = 14;

export type AnalyticsStock = StockAnalytics['stock'];
export type AnalyticsRecord = {
  stock: Types.ObjectId;
  broker: Types.ObjectId;
  recommendation: 'BUY' | 'HOLD' | 'SELL';
  targetPrice?: number;
  recommendationDate: Date;
  createdAt?: Date;
  _id?: unknown;
};

function isNewerCall(candidate: AnalyticsRecord, current: AnalyticsRecord) {
  const byDate = new Date(candidate.recommendationDate).getTime() - new Date(current.recommendationDate).getTime();
  if (byDate !== 0) return byDate > 0;
  const byCreated = new Date(candidate.createdAt || 0).getTime() - new Date(current.createdAt || 0).getTime();
  if (byCreated !== 0) return byCreated > 0;
  return String(candidate._id ?? '') > String(current._id ?? '');
}

// Keep only the newest call for each broker and stock pair.
export function latestCallsPerBroker(records: AnalyticsRecord[]) {
  const latest = new Map<string, AnalyticsRecord>();
  for (const record of records) {
    const key = `${String(record.stock)}:${String(record.broker)}`;
    const existing = latest.get(key);
    if (!existing || isNewerCall(record, existing)) latest.set(key, record);
  }
  return [...latest.values()];
}

export function calculateHotScore(calls: Pick<AnalyticsRecord, 'recommendationDate'>[], now = new Date()) {
  const score = calls.reduce((sum, call) => {
    const ageDays = Math.max(0, (now.getTime() - new Date(call.recommendationDate).getTime()) / DAY_MS);
    return sum + Math.exp(-ageDays / HOT_SCORE_DECAY_DAYS);
  }, 0);
  return Number(score.toFixed(6));
}

export function summarizeStockRecords(stock: AnalyticsStock, records: AnalyticsRecord[], now = new Date()): StockAnalytics {
  const recommendations = latestCallsPerBroker(records);
  const buyCount = recommendations.filter((r) => r.recommendation === 'BUY').length;
  const holdCount = recommendations.filter((r) => r.recommendation === 'HOLD').length;
  const sellCount = recommendations.filter((r) => r.recommendation === 'SELL').length;
  const total = recommendations.length;
  const buyPercentage = percentage(buyCount, total);
  const sellPercentage = percentage(sellCount, total);
  const targets = recommendations.map((r) => r.targetPrice).filter((v): v is number => typeof v === 'number');
  const latestCallDate = recommendations.reduce<Date | null>((latest, recommendation) => {
    const date = new Date(recommendation.recommendationDate);
    return !latest || date > latest ? date : latest;
  }, null);
  return {
    stock: { _id: stock._id, symbol: stock.symbol, companyName: stock.companyName, exchange: stock.exchange },
    uniqueBrokerCount: new Set(recommendations.map((recommendation) => String(recommendation.broker))).size,
    buyCount, holdCount, sellCount, totalRecommendations: total, buyPercentage,
    holdPercentage: percentage(holdCount, total), sellPercentage,
    averageTarget: targets.length ? Math.round(targets.reduce((a, b) => a + b, 0) / targets.length) : null,
    medianTarget: median(targets),
    consensus: buyPercentage >= 60 ? 'BUY' : sellPercentage >= 60 ? 'SELL' : 'HOLD',
    latestCallDate,
    hotScore: calculateHotScore(recommendations, now),
  };
}

async function loadRecommendationRecords(requestedStocks: AnalyticsStock[] | null, dateRange?: RecommendationDateRange) {
  return Recommendation.find({
    ...(requestedStocks ? { stock: { $in: requestedStocks.map((stock) => stock._id) } } : {}),
    ...(dateRange ? { recommendationDate: dateRange } : {}),
  })
    .select('stock broker recommendation targetPrice recommendationDate createdAt')
    .lean() as unknown as AnalyticsRecord[];
}

async function getAnalyticsSnapshot(symbols?: string | string[], dateRange?: RecommendationDateRange, now = new Date()) {
  const requestedSymbols = symbols
    ? (Array.isArray(symbols) ? symbols : [symbols]).map((symbol) => symbol.toUpperCase())
    : null;
  if (requestedSymbols?.length === 0) return { analytics: [] as StockAnalytics[], records: [] as AnalyticsRecord[] };

  const requestedStocks = requestedSymbols
    ? await Stock.find({ symbol: { $in: requestedSymbols } }).select('_id symbol companyName exchange').lean() as unknown as AnalyticsStock[]
    : null;
  if (requestedStocks?.length === 0) return { analytics: [] as StockAnalytics[], records: [] as AnalyticsRecord[] };

  const records = await loadRecommendationRecords(requestedStocks, dateRange);
  if (!records.length) return { analytics: [] as StockAnalytics[], records };

  const stocks = requestedStocks || await Stock.find({
    _id: { $in: [...new Set(records.map((record) => String(record.stock)))] },
  }).select('_id symbol companyName exchange').lean() as unknown as AnalyticsStock[];
  const stockById = new Map(stocks.map((stock) => [String(stock._id), stock]));
  const groups = new Map<string, { stock: AnalyticsStock; records: AnalyticsRecord[] }>();

  for (const item of records) {
    const stock = stockById.get(String(item.stock));
    if (!stock) continue;
    const group = groups.get(stock.symbol) || { stock, records: [] };
    group.records.push(item);
    groups.set(stock.symbol, group);
  }
  const analytics = [...groups.values()].map(({ stock, records: stockRecords }) => summarizeStockRecords(stock, stockRecords, now));
  return { analytics, records };
}

export async function getStockAnalytics(symbols?: string | string[], dateRange?: RecommendationDateRange, now = new Date()): Promise<StockAnalytics[]> {
  const { analytics } = await getAnalyticsSnapshot(symbols, dateRange, now);
  return analytics;
}

const latestCallTime = (value: StockAnalytics['latestCallDate']) => value ? new Date(value).getTime() : 0;

export function rankHotStocks<T extends StockAnalytics>(stocks: T[]): T[] {
  return [...stocks].sort((a, b) =>
    b.hotScore - a.hotScore
    || b.uniqueBrokerCount - a.uniqueBrokerCount
    || b.buyPercentage - a.buyPercentage
    || latestCallTime(b.latestCallDate) - latestCallTime(a.latestCallDate)
    || a.stock.symbol.localeCompare(b.stock.symbol));
}

// No range means the last 30 days. An explicit from/to range overrides it. range=all means all calls.
export function getHotStockDateRange(query: Record<string, unknown>, now = new Date()): RecommendationDateRange | undefined {
  if (String(query.range || '').toLowerCase() === 'all') return undefined;
  const explicit = getRecommendationDateRange(query as Request['query']);
  if (explicit) return explicit;
  return { $gte: new Date(now.getTime() - HOT_STOCK_WINDOW_DAYS * DAY_MS), $lte: now };
}

export async function getHotStockAnalytics(query: Record<string, unknown>, now = new Date()) {
  const analytics = await getStockAnalytics(undefined, getHotStockDateRange(query, now), now);
  return rankHotStocks(analytics);
}
