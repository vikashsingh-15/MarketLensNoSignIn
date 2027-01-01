import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFairValueChain,
  buildOtherChecks,
  isUsableFairValueResult,
  LEVEL2_LABEL,
  LEVEL2_NOT_CROSS_CHECKED_LABEL,
  LEVEL3_LABEL,
} from './fairValue.chain.js';
import type { FairValueLevelResult } from './fairValue.types.js';

const result = (
  level: string,
  status: FairValueLevelResult['status'],
  fair: number | null,
  low: number | null,
  high: number | null,
  confidence: FairValueLevelResult['confidence'] = 'medium',
): FairValueLevelResult => ({
  status,
  fair,
  low,
  high,
  level,
  confidence,
  reasons: status === 'not_available' ? [`${level} failed because inputs are missing.`] : [`${level} used its inputs.`],
});

const l2Ok = result('LEVEL_2', 'ok', 200, 180, 220);
const l2Range = result('LEVEL_2', 'range_only', null, 150, 250, 'low');
const l2Fail = result('LEVEL_2', 'not_available', null, null, null, null);
const l3Ok = result('LEVEL_3', 'ok', 300, 270, 330);
const l3Range = result('LEVEL_3', 'range_only', null, 120, 260, 'low');
const l3Fail = result('LEVEL_3', 'not_available', null, null, null, null);

test('usable means a positive fair value or a valid range', () => {
  assert.equal(isUsableFairValueResult(l2Ok), true);
  assert.equal(isUsableFairValueResult(l2Range), true);
  assert.equal(isUsableFairValueResult(l2Fail), false);
  assert.equal(isUsableFairValueResult(result('LEVEL_2', 'ok', 0, 0, 0)), false);
  assert.equal(isUsableFairValueResult(result('LEVEL_2', 'range_only', null, 200, 100)), false);
});

test('path 1: Level 2 ok is the headline and shows upside', () => {
  const chain = buildFairValueChain({ level2: l2Ok, level3: l3Ok, currentPrice: 100 });
  assert.equal(chain.headline.status, 'ok');
  assert.equal(chain.headline.level, 'LEVEL_2');
  assert.equal(chain.headline.fair, 200);
  assert.equal(chain.headline.low, 180);
  assert.equal(chain.headline.high, 220);
  assert.equal(chain.headline.confidence, 'medium');
  assert.equal(chain.headline.confidenceLabel, null);
  assert.equal(chain.headline.label, LEVEL2_LABEL);
  assert.equal(chain.headline.upsidePercent, 100);
  assert.equal(chain.headline.notEnoughData, false);
  assert.deepEqual(chain.headline.skippedLevels, []);
  assert.equal(chain.level2.usedForHeadline, true);
  assert.equal(chain.level3.usedForHeadline, false);
  assert.equal(chain.headline.confidenceLabel !== LEVEL2_NOT_CROSS_CHECKED_LABEL, true);
});

test('path 2: Level 2 ok without usable Level 3 is Low and labelled Not cross-checked', () => {
  // Fair value 200 vs price 150 is a 33.3% gap, under 50%: the value stays.
  const chain = buildFairValueChain({ level2: l2Ok, level3: l3Fail, currentPrice: 150 });
  assert.equal(chain.headline.level, 'LEVEL_2');
  assert.equal(chain.headline.status, 'ok');
  assert.equal(chain.headline.fair, 200);
  assert.equal(chain.headline.confidence, 'low');
  assert.equal(chain.headline.confidenceLabel, LEVEL2_NOT_CROSS_CHECKED_LABEL);
  assert.equal(chain.level2.confidence, 'low');
  assert.ok(chain.level2.reasons.some((reason) => reason.includes(LEVEL2_NOT_CROSS_CHECKED_LABEL)));
  assert.equal(chain.headline.upsidePercent, 33.33);
});

test('path 2b: Level 2 not cross-checked and over 50% from price shows only the range, no upside', () => {
  // Fair value 200 vs price 100 is a 100% gap, over 50%: range only.
  const chain = buildFairValueChain({ level2: l2Ok, level3: l3Fail, currentPrice: 100 });
  assert.equal(chain.headline.level, 'LEVEL_2');
  assert.equal(chain.headline.status, 'range_only');
  assert.equal(chain.headline.fair, null);
  assert.equal(chain.headline.low, 180);
  assert.equal(chain.headline.high, 220);
  assert.equal(chain.headline.upsidePercent, null);
  assert.equal(chain.headline.confidence, 'low');
  assert.equal(chain.headline.confidenceLabel, LEVEL2_NOT_CROSS_CHECKED_LABEL);
  assert.equal(chain.level2.status, 'range_only');
  assert.equal(chain.level2.fair, null);
  assert.ok(chain.headline.reasons.some((reason) => reason.includes('over 50%')));

  // Exactly 50% (200 vs 100? no: 150 vs 100 is 50%) is not over 50%: the value stays.
  const atLimit = buildFairValueChain({ level2: result('LEVEL_2', 'ok', 150, 140, 160), level3: l3Fail, currentPrice: 100 });
  assert.equal(atLimit.headline.status, 'ok');
  assert.equal(atLimit.headline.fair, 150);

  // A cross-checked Level 2 keeps its value even when far from the price.
  const crossChecked = buildFairValueChain({ level2: l2Ok, level3: l3Ok, currentPrice: 100 });
  assert.equal(crossChecked.headline.status, 'ok');
  assert.equal(crossChecked.headline.fair, 200);
});

test('path 3: Level 2 range_only is the headline with no single value or upside', () => {
  const chain = buildFairValueChain({ level2: l2Range, level3: l3Fail, currentPrice: 150 });
  assert.equal(chain.headline.level, 'LEVEL_2');
  assert.equal(chain.headline.status, 'range_only');
  assert.equal(chain.headline.fair, null);
  assert.equal(chain.headline.low, 150);
  assert.equal(chain.headline.high, 250);
  assert.equal(chain.headline.upsidePercent, null);
  assert.equal(chain.headline.confidence, 'low');
  assert.equal(chain.headline.confidenceLabel, LEVEL2_NOT_CROSS_CHECKED_LABEL);
  assert.equal(chain.headline.label, LEVEL2_LABEL);
});

test('path 4: when Level 2 fails, a usable Level 3 ok becomes the headline', () => {
  const chain = buildFairValueChain({ level2: l2Fail, level3: l3Ok, currentPrice: 100 });
  assert.equal(chain.headline.level, 'LEVEL_3');
  assert.equal(chain.headline.status, 'ok');
  assert.equal(chain.headline.fair, 300);
  assert.equal(chain.headline.label, LEVEL3_LABEL);
  assert.equal(chain.headline.upsidePercent, 200);
  assert.equal(chain.headline.confidence, 'medium');
  assert.equal(chain.headline.confidenceLabel, null);
  assert.equal(chain.headline.skippedLevels.length, 1);
  assert.equal(chain.headline.skippedLevels[0]!.level, 'LEVEL_2');
  assert.ok(chain.headline.skippedLevels[0]!.reason.includes('LEVEL_2 failed'));
  assert.equal(chain.level2.skipped, true);
  assert.equal(chain.level3.usedForHeadline, true);
});

test('path 5: when Level 2 fails, a usable Level 3 range_only becomes the headline without upside', () => {
  const chain = buildFairValueChain({ level2: l2Fail, level3: l3Range, currentPrice: 100 });
  assert.equal(chain.headline.level, 'LEVEL_3');
  assert.equal(chain.headline.status, 'range_only');
  assert.equal(chain.headline.fair, null);
  assert.equal(chain.headline.low, 120);
  assert.equal(chain.headline.high, 260);
  assert.equal(chain.headline.upsidePercent, null);
  assert.equal(chain.headline.confidence, 'low');
  assert.equal(chain.headline.skippedLevels.length, 1);
});

test('path 6: when both levels fail, the headline is Not enough data with a calculator prompt', () => {
  const chain = buildFairValueChain({ level2: l2Fail, level3: l3Fail, currentPrice: 100 });
  assert.equal(chain.headline.status, 'not_available');
  assert.equal(chain.headline.level, null);
  assert.equal(chain.headline.fair, null);
  assert.equal(chain.headline.low, null);
  assert.equal(chain.headline.high, null);
  assert.equal(chain.headline.confidence, null);
  assert.equal(chain.headline.upsidePercent, null);
  assert.equal(chain.headline.label, 'Not enough data');
  assert.equal(chain.headline.notEnoughData, true);
  assert.ok(chain.headline.calculatorPrompt?.includes('Fair Value Calculator'));
  assert.deepEqual(chain.headline.skippedLevels.map((item) => item.level), ['LEVEL_2', 'LEVEL_3']);
  assert.equal(chain.level2.skipped, true);
  assert.equal(chain.level3.skipped, true);
});

test('Level 4 stays in Other checks with DCF and Graham and never in the headline', () => {
  const chain = buildFairValueChain({ level2: l2Ok, level3: l3Ok, currentPrice: 100 });
  assert.equal(chain.headline.level === 'LEVEL_2', true);

  const level4 = result('LEVEL_4', 'ok', 90, 80, 100, 'low');
  const checks = buildOtherChecks(level4, [
    { key: 'DCF', name: 'Discounted Cash Flow (DCF)', fairValue: 210, bearValue: 180, bullValue: 240, description: 'DCF description', note: null },
    { key: 'PEER_PE', name: 'Peer P/E', fairValue: 999, bearValue: null, bullValue: null, description: 'Old weighted method', note: null },
    { key: 'GRAHAM_NUMBER', name: 'Graham Number (reference only)', fairValue: 150, bearValue: null, bullValue: null, description: 'Graham number description', note: null },
    { key: 'GRAHAM_GROWTH', name: 'Graham Growth Formula (reference only)', fairValue: null, bearValue: null, bullValue: null, description: 'Graham growth description', note: 'Needs positive EPS.' },
  ]);
  assert.deepEqual(checks.map((item) => item.key), ['LEVEL_4', 'DCF', 'GRAHAM_NUMBER', 'GRAHAM_GROWTH']);
  const level4Check = checks.find((item) => item.key === 'LEVEL_4')!;
  assert.equal(level4Check.fair, 90);
  assert.equal(level4Check.confidence, 'low');
  assert.equal(checks.find((item) => item.key === 'DCF')!.fair, 210);
  assert.equal(checks.find((item) => item.key === 'GRAHAM_GROWTH')!.status, 'not_available');
  // Old weighted peer methods are not listed.
  assert.equal(checks.some((item) => (item.key as string) === 'PEER_PE'), false);

  // Even when the old methods are absent (for example a financial stock), DCF
  // and Graham still appear under Other checks as not available.
  const placeholders = buildOtherChecks(level4, []);
  assert.deepEqual(placeholders.map((item) => item.key), ['LEVEL_4', 'DCF', 'GRAHAM_NUMBER', 'GRAHAM_GROWTH']);
  assert.ok(placeholders.slice(1).every((item) => item.status === 'not_available' && item.fair === null));
  assert.equal(placeholders[0]!.fair, 90);
});
