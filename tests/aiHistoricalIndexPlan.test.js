import { expect, it } from 'vitest';
import { historicalIndexSpecs, planHistoricalIndexes } from '../src/ai/historicalIndexPlan.js';

const fixture = () => Object.fromEntries(historicalIndexSpecs.map(s => [s.collection, [{ name: s.name, key: s.key, ...s.options }]]));
const states = (catalog) => planHistoricalIndexes(catalog).map(x => x.state);
it('distinguishes ready, absent, denied and conflict without proposing any repair', () => {
  expect(states(fixture())).toEqual(['ready', 'ready', 'ready']);
  expect(states({miscpayments: [], suppliers: null, historicalbatches: null})).toEqual(['index_missing', 'unexpected_missing_collection', 'collection_and_index_missing']);
  expect(states({miscpayments: [], suppliers: [], historicalbatches: undefined})).toEqual(['index_missing', 'index_missing', 'unverified']);
  const conflicting = fixture();
  conflicting.miscpayments[0].partialFilterExpression = {checkKey: {$exists: true}};
  conflicting.suppliers[0].collation = {locale: 'en', strength: 2};
  conflicting.historicalbatches[0].expireAfterSeconds = 30;
  expect(states(conflicting)).toEqual(['conflicting_index', 'conflicting_index', 'conflicting_index']);
});
it('recognizes equivalent custom names, but rejects reversed or hidden keys as evidence', () => {
  const catalog = fixture();
  catalog.miscpayments[0].name = 'custom equivalent';
  catalog.suppliers[0].hidden = true;
  catalog.historicalbatches[0].hidden = true;
  expect(states(catalog)).toEqual(['ready', 'conflicting_index', 'conflicting_index']);
  catalog.miscpayments[0].key = {checkKey:1, adminId:1};
  expect(states(catalog)[0]).toBe('index_missing');
});
