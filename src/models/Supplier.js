import mongoose from 'mongoose';

// A permanent supplier (ספק קבוע) for miscellaneous payments. Optional on a
// payment: one-off payments can be recorded with no supplier at all.
const supplierSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true },
  nameKey: { type: String, required: true },
  notes: { type: String, default: '' },
  archived: { type: Boolean, default: false },
  archivedAt: { type: Date, default: null },
}, { timestamps: true });

supplierSchema.index({ adminId: 1, nameKey: 1 }, { unique: true });

export default mongoose.model('Supplier', supplierSchema);
