import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  adminId: { type: mongoose.Schema.Types.ObjectId, required: true },
  entries: { type: [mongoose.Schema.Types.Mixed], required: true },
  status: { type: String, enum: ['pending', 'running', 'done'], default: 'pending' },
  result: { type: [mongoose.Schema.Types.Mixed], default: [] },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
}, { timestamps: true, autoCreate: false, autoIndex: false });
export default mongoose.models.HistoricalBatch || mongoose.model('HistoricalBatch', schema);
