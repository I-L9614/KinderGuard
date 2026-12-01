import mongoose from 'mongoose';

// Audit trail for miscellaneous payments: edits, reverts and cancellations.
// The original values always survive here, same spirit as RentAudit.
const miscAuditSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  action: { type: String, enum: ['edit_payment', 'revert_payment', 'cancel_payment'], required: true, index: true },
  paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'MiscPayment', required: true },
  supplierName: { type: String, default: '' },
  reason: { type: String, default: '' },
  before: { type: Object },
  after: { type: Object },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

export default mongoose.model('MiscAudit', miscAuditSchema);
