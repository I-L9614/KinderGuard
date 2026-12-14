import mongoose from 'mongoose';
import HistoricalBatch from '../models/HistoricalBatch.js';
import MiscPayment from '../models/MiscPayment.js';
import Supplier from '../models/Supplier.js';
import { planHistoricalIndexes } from './historicalIndexPlan.js';

export const HISTORICAL_READ_ONLY_MESSAGE = 'אפשר להשוות את הדוח לרישומים. שמירה של שינויים מדוחות היסטוריים עדיין לא זמינה.';
export const historicalReadOnly = (res) => res.status(503).json({ code: 'historical_read_only', message: HISTORICAL_READ_ONLY_MESSAGE });
// Missing namespaces, unreadable metadata and unsupported topology are all a
// read-only state. Metadata reads never create collections or indexes.
export const historicalWritesReady = async () => {
  const enabled = () => process.env.KINDERGUARD_HISTORICAL_WRITES === 'true';
  if (!enabled() || mongoose.connection.readyState !== 1) return false;
  try {
    const options = { maxTimeMS: 2000 };
    const [checks, suppliers, batches, hello] = await Promise.all([
      MiscPayment.collection.indexes(options), Supplier.collection.indexes(options), HistoricalBatch.collection.indexes(options),
      mongoose.connection.db.admin().command({ hello: 1 }, options),
    ]);
    const replica = typeof hello.setName === 'string' && hello.hosts?.length >= 2 && hello.isWritablePrimary === true && hello.maxWireVersion >= 7;
    const sharded = hello.msg === 'isdbgrid' && hello.maxWireVersion >= 8;
    return enabled() && (replica || sharded) && hello.logicalSessionTimeoutMinutes > 0 && planHistoricalIndexes({ miscpayments: checks, suppliers, historicalbatches: batches }).every(x => x.state === 'ready');
  } catch { return false; }
};
