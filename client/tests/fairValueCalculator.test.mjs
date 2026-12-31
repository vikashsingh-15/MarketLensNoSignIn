import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateFairValue,
  EMPTY_CALCULATOR_INPUTS,
  parsePositiveInput,
} from '../src/utils/fairValueCalculator.ts';

const inputs = (overrides = {}) => ({
  eps: '10',
  fairPe: '20',
  bookValuePerShare: '100',
  fairPb: '2',
  ...overrides,
});

test('both methods valid: average is the fair value and the range is the low and high value', () => {
  // P/E value = 10 x 20 = 200; P/B value = 100 x 2 = 200.
  const same = calculateFairValue(inputs());
  assert.equal(same.status, 'ok');
  assert.equal(same.peValue, 200);
  assert.equal(same.pbValue, 200);
  assert.equal(same.fair, 200);
  assert.equal(same.low, 200);
  assert.equal(same.high, 200);

  // P/E value = 200; P/B value = 50 x 3 = 150. Average = 175. Difference = 50 / 175 = 28.6%.
  const close = calculateFairValue(inputs({ bookValuePerShare: '50', fairPb: '3' }));
  assert.equal(close.status, 'ok');
  assert.equal(close.peValue, 200);
  assert.equal(close.pbValue, 150);
  assert.equal(close.fair, 175);
  assert.equal(close.low, 150);
  assert.equal(close.high, 200);
});

test('values that differ by over 50% of their average give only the range', () => {
  // P/E value = 10 x 20 = 200; P/B value = 10 x 5 = 50. Average = 125.
  // Difference = 150 / 125 = 120%, over 50%.
  const result = calculateFairValue(inputs({ bookValuePerShare: '10', fairPb: '5' }));
  assert.equal(result.status, 'range_only');
  assert.equal(result.fair, null);
  assert.equal(result.low, 50);
  assert.equal(result.high, 200);
  assert.equal(result.peValue, 200);
  assert.equal(result.pbValue, 50);
  assert.ok(result.reasons.some((reason) => reason.includes('over 50%')));
});

test('values that differ by exactly 50% of their average still give a fair value', () => {
  // P/E value = 10 x 15 = 150; P/B value = 50 x 5 = 250. Average = 200.
  // Difference = 100 / 200 = 50%, not over 50%.
  const result = calculateFairValue(inputs({ fairPe: '15', bookValuePerShare: '50', fairPb: '5' }));
  assert.equal(result.status, 'ok');
  assert.equal(result.fair, 200);
  assert.equal(result.low, 150);
  assert.equal(result.high, 250);
});

test('a method is ignored when one of its inputs is missing, zero or negative', () => {
  // Missing book value: only P/E is valid.
  const missing = calculateFairValue(inputs({ bookValuePerShare: '' }));
  assert.equal(missing.status, 'ok');
  assert.equal(missing.peValue, 200);
  assert.equal(missing.pbValue, null);
  assert.equal(missing.fair, 200);
  assert.equal(missing.low, 200);
  assert.equal(missing.high, 200);

  // Zero fair P/E: P/E is ignored, P/B is valid.
  const zeroPe = calculateFairValue(inputs({ fairPe: '0' }));
  assert.equal(zeroPe.status, 'ok');
  assert.equal(zeroPe.peValue, null);
  assert.equal(zeroPe.pbValue, 200);
  assert.equal(zeroPe.fair, 200);

  // Negative EPS and a non-number fair P/B: no method is valid.
  const invalid = calculateFairValue(inputs({ eps: '-5', fairPb: 'abc' }));
  assert.equal(invalid.status, 'not_available');
  assert.equal(invalid.fair, null);
  assert.equal(invalid.low, null);
  assert.equal(invalid.high, null);
  assert.equal(invalid.peValue, null);
  assert.equal(invalid.pbValue, null);
  assert.ok(invalid.reasons.some((reason) => reason.includes('P/E is ignored')));
  assert.ok(invalid.reasons.some((reason) => reason.includes('P/B is ignored')));
});

test('empty inputs give no result and never zero', () => {
  const result = calculateFairValue(EMPTY_CALCULATOR_INPUTS);
  assert.equal(result.status, 'not_available');
  assert.equal(result.fair, null);
  assert.equal(result.low, null);
  assert.equal(result.high, null);
  assert.equal(result.peValue, null);
  assert.equal(result.pbValue, null);
});

test('parsePositiveInput accepts positive numbers and strings, and rejects the rest', () => {
  assert.equal(parsePositiveInput(' 12.5 '), 12.5);
  assert.equal(parsePositiveInput(7), 7);
  assert.equal(parsePositiveInput(''), null);
  assert.equal(parsePositiveInput('   '), null);
  assert.equal(parsePositiveInput('0'), null);
  assert.equal(parsePositiveInput('-3'), null);
  assert.equal(parsePositiveInput('abc'), null);
  assert.equal(parsePositiveInput(Number.POSITIVE_INFINITY), null);
  assert.equal(parsePositiveInput(null), null);
  assert.equal(parsePositiveInput(undefined), null);
});

test('results are rounded to two decimals', () => {
  // P/E value = 10.005 x 20.1 = 201.1005; P/B value = 100 x 2 = 200.
  const result = calculateFairValue(inputs({ eps: '10.005', fairPe: '20.1' }));
  assert.equal(result.status, 'ok');
  assert.equal(result.peValue, 201.1);
  assert.equal(result.pbValue, 200);
  assert.equal(result.fair, 200.55);
  assert.equal(result.low, 200);
  assert.equal(result.high, 201.1);
});
