import mongoose from 'mongoose';

// A miscellaneous payment (תשלום שונה): a cheque or bank transfer to a
// supplier, or with no supplier at all. Same status spirit as rent payments:
// Pending (still owed) -> Handed (cheque given, not yet cleared) -> Cleared
// (done). Transfers go Pending -> Cleared directly. Cancelled rows are kept
// for the record, never hard-deleted.
const miscPaymentSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  supplierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
  supplierName: { type: String, default: '' },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
  branchName: { type: String, default: '' },
  method: { type: String, enum: ['cheque', 'transfer'], required: true },
  amount: { type: Number, required: true, min: 0 },
  dueDate: { type: Date, required: true },
  description: { type: String, default: '' },
  checkNumber: { type: String },
  checkAccount: { type: String },
  checkKey: { type: String },
  historicalImport: { type: mongoose.Schema.Types.Mixed },
  status: { type: String, enum: ['Pending', 'Handed', 'Cleared', 'Cancelled'], default: 'Pending', index: true },
  paidAt: { type: Date, default: null },
  clearedAt: { type: Date, default: null },
  lastEditedAt: { type: Date, default: null },
}, { timestamps: true });

// The historical check-key index is installed only by a separately approved migration.

export default mongoose.model('MiscPayment', miscPaymentSchema);
