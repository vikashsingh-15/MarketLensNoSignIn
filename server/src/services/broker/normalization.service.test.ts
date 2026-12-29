import assert from 'node:assert/strict';
import test from 'node:test';
import { brokerNamesMatch, normalizeBrokerName } from './normalization.service.js';

test('broker names match when only suffix variants differ', () => {
  assert.equal(brokerNamesMatch('ICICI Securities', 'ICICI Securities Institutional Equities'), true);
  assert.equal(brokerNamesMatch('Motilal Oswal Financial Services', 'Motilal Oswal'), true);
  assert.equal(brokerNamesMatch('HDFC Securities Ltd', 'HDFC Securities Limited'), true);
  assert.equal(brokerNamesMatch('Kotak Institutional Equities', 'Kotak Securities'), true);
  assert.equal(brokerNamesMatch('Axis Capital Limited', 'Axis Capital Ltd.'), true);
  assert.equal(normalizeBrokerName('Motilal Oswal Financial Services Ltd.'), 'motilaloswal');
});

test('different brokers and empty suffixes do not match', () => {
  assert.equal(brokerNamesMatch('Axis Securities', 'ICICI Securities'), false);
  assert.equal(brokerNamesMatch('Securities Ltd', 'Financial Services'), false);
});
