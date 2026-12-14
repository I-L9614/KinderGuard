const exactKey = (index, keys) => Object.keys(index?.key || {}).join(',') === keys.join(',') && keys.every(key => index.key[key] === 1);
const simpleCollation = (i) => !i.collation || i.collation.locale === 'simple';
const common = (i) => !i.sparse && !i.hidden && simpleCollation(i);
export const matchesCheckIndex = (i) => i.unique === true && common(i) && exactKey(i, ['adminId', 'checkKey']) && Object.keys(i.partialFilterExpression || {}).length === 1 && i.partialFilterExpression?.checkKey?.$type === 'string' && Object.keys(i.partialFilterExpression.checkKey).length === 1;
export const matchesSupplierIndex = (i) => i.unique === true && common(i) && !i.partialFilterExpression && exactKey(i, ['adminId', 'nameKey']);
export const matchesBatchTtl = (i) => i.expireAfterSeconds === 0 && common(i) && !i.unique && !i.partialFilterExpression && exactKey(i, ['expiresAt']);

export const historicalIndexSpecs = [
  { collection: 'miscpayments', name: 'adminId_1_checkKey_1', key: { adminId: 1, checkKey: 1 }, options: { unique: true, partialFilterExpression: { checkKey: { $type: 'string' } } }, matches: matchesCheckIndex },
  { collection: 'suppliers', name: 'adminId_1_nameKey_1', key: { adminId: 1, nameKey: 1 }, options: { unique: true }, matches: matchesSupplierIndex },
  { collection: 'historicalbatches', name: 'expiresAt_1', key: { expiresAt: 1 }, options: { expireAfterSeconds: 0 }, matches: matchesBatchTtl },
];

// Operator metadata is either the raw listIndexes result, null for NamespaceNotFound,
// or missing for an unverified/denied check. This produces no DB actions.
export const planHistoricalIndexes = (catalog) => historicalIndexSpecs.map(({ collection, name, key, matches }) => {
  const indexes = catalog?.[collection];
  let state = 'unverified';
  if (indexes === null) state = collection === 'historicalbatches' ? 'collection_and_index_missing' : 'unexpected_missing_collection';
  else if (Array.isArray(indexes)) {
    if (indexes.some(matches)) state = 'ready';
    else if (indexes.some(i => i?.name === name || exactKey(i, Object.keys(key)))) state = 'conflicting_index';
    else state = 'index_missing';
  }
  return { collection, state };
});
