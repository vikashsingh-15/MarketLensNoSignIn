import assert from 'node:assert/strict';
import test from 'node:test';
import type { Types } from 'mongoose';
import { DAY_MS, getHotStockDateRange, rankHotStocks, summarizeStockRecords, type AnalyticsRecord, type StockAnalytics } from './analytics.service.js';

const stock = { _id: 'stock-1', symbol: 'INFY', companyName: 'Infosys Limited', exchange: 'NSE' };

const record = (broker: string, recommendation: 'BUY' | 'HOLD' | 'SELL', date: string, targetPrice?: number): AnalyticsRecord => ({
  stock: 'stock-1' as unknown as Types.ObjectId,
  broker: broker as unknown as Types.ObjectId,
  recommendation,
  recommendationDate: new Date(date),
  targetPrice,
}) as AnalyticsRecord;

const analytics = (symbol: string, overrides: Partial<StockAnalytics>): StockAnalytics => ({
  stock: { _id: symbol, symbol, companyName: `${symbol} Limited`, exchange: 'NSE' },
  uniqueBrokerCount: 1, buyCount: 1, holdCount: 0, sellCount: 0, totalRecommendations: 1,
  buyPercentage: 100, holdPercentage: 0, sellPercentage: 0, averageTarget: null, medianTarget: null,
  consensus: 'BUY', latestCallDate: new Date('2026-01-10T00:00:00.000Z'), hotScore: 1,
  ...overrides,
});

test('summarizeStockRecords keeps only the latest call per broker', () => {
  const records = [
    record('broker-a', 'BUY', '2026-01-01T00:00:00.000Z', 200),
    record('broker-a', 'SELL', '2026-01-10T00:00:00.000Z', 80),
    record('broker-b', 'BUY', '2026-01-05T00:00:00.000Z', 120),
  ];
  const result = summarizeStockRecords(stock, records, new Date('2026-01-20T00:00:00.000Z'));
  assert.equal(result.totalRecommendations, 2);
  assert.equal(result.uniqueBrokerCount, 2);
  assert.equal(result.buyCount, 1);
  assert.equal(result.sellCount, 1);
  assert.equal(result.holdCount, 0);
  assert.equal(result.buyPercentage, 50);
  assert.equal(result.sellPercentage, 50);
  assert.equal(result.consensus, 'HOLD');
  assert.equal(result.averageTarget, 100);
  assert.equal(result.medianTarget, 100);
  assert.equal(result.latestCallDate?.toISOString(), '2026-01-10T00:00:00.000Z');
});

test('ranking breaks ties by brokers, buy percentage, latest call date, then symbol', () => {
  const sameScore = 2;
  const sameCounts = { uniqueBrokerCount: 3, buyPercentage: 90, latestCallDate: new Date('2026-01-08T00:00:00.000Z') };
  const candidates = [
    analytics('GGG', { hotScore: sameScore, uniqueBrokerCount: 2, buyPercentage: 100, latestCallDate: new Date('2026-01-10T00:00:00.000Z') }),
    analytics('EEE', { hotScore: sameScore, ...sameCounts }),
    analytics('FFF', { hotScore: sameScore, uniqueBrokerCount: 3, buyPercentage: 70, latestCallDate: new Date('2026-01-10T00:00:00.000Z') }),
    analytics('BBB', { hotScore: sameScore, uniqueBrokerCount: 5, buyPercentage: 80, latestCallDate: new Date('2026-01-05T00:00:00.000Z') }),
    analytics('DDD', { hotScore: sameScore, ...sameCounts }),
    analytics('CCC', { hotScore: sameScore, uniqueBrokerCount: 3, buyPercentage: 90, latestCallDate: new Date('2026-01-09T00:00:00.000Z') }),
    analytics('AAA', { hotScore: 3 }),
  ];
  const ranked = rankHotStocks(candidates);
  assert.deepEqual(ranked.map((item) => item.stock.symbol), ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG']);
});

test('hot stock date window defaults to 30 days and supports explicit ranges and all', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  const defaultRange = getHotStockDateRange({}, now);
  assert.equal(defaultRange?.$gte?.getTime(), now.getTime() - 30 * DAY_MS);
  assert.equal(defaultRange?.$lte?.getTime(), now.getTime());

  const explicitRange = getHotStockDateRange({ from: '2026-01-01', to: '2026-01-31' }, now);
  assert.equal(explicitRange?.$gte?.toISOString(), new Date('2026-01-01T00:00:00.000+05:30').toISOString());
  assert.equal(explicitRange?.$lte?.toISOString(), new Date('2026-01-31T23:59:59.999+05:30').toISOString());

  assert.equal(getHotStockDateRange({ range: 'all' }, now), undefined);
  assert.equal(getHotStockDateRange({ range: 'all', from: '2026-01-01', to: '2026-01-31' }, now), undefined);
});
