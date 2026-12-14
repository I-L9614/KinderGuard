import { historicalIndexSpecs, planHistoricalIndexes } from '../src/ai/historicalIndexPlan.js';

// No connection, credential or standalone execution in this module. The operator
// supplies the explicitly verified KinderGuard Db through a restricted session.
export const inspectHistoricalCatalog = async (db) => {
  if (db.databaseName !== 'kinderguard') throw new Error('Unexpected database');
  return Object.fromEntries(await Promise.all(historicalIndexSpecs.map(async ({ collection }) => {
    try { return [collection, await db.collection(collection).indexes({ maxTimeMS: 5000 })]; }
    catch (err) { if (err.code === 26) return [collection, null]; throw err; }
  })));
};

export const prepareHistoricalMigration = async (db, { apply = false } = {}) => {
  const before = planHistoricalIndexes(await inspectHistoricalCatalog(db));
  const acceptable = ({ collection, state }) => state === 'ready' || (collection === 'miscpayments' && state === 'index_missing') || (collection === 'historicalbatches' && ['index_missing','collection_and_index_missing'].includes(state));
  if (before.some(entry => !acceptable(entry))) return { status: 'blocked', before };
  if (!apply) return { status: 'dry_run', before };
  const changed = [];
  for (const spec of historicalIndexSpecs.filter(x => x.collection !== 'suppliers')) {
    const current = planHistoricalIndexes(await inspectHistoricalCatalog(db));
    if (current.some(entry => !acceptable(entry))) return { status: 'blocked', before, changed, current };
    if (current.find(x => x.collection === spec.collection).state === 'ready') continue;
    try {
      // createIndexes creates the missing historicalbatches collection as needed.
      // It needs no broad database-level createCollection privilege.
      await db.command({ createIndexes: spec.collection, indexes: [{ key: spec.key, name: spec.name, ...spec.options }], writeConcern: { w: 'majority' } });
      changed.push(spec.collection);
    } catch (err) {
      // Error text can include values on duplicate keys. Never log it, never
      // retry blindly and never undo anything already acknowledged.
      return { status: 'stopped', before, changed, attempted: spec.collection, code: err.code ?? null };
    }
  }
  const after = planHistoricalIndexes(await inspectHistoricalCatalog(db));
  return { status: after.every(x => x.state === 'ready') ? 'verified' : 'unverified', before, changed, after };
};
