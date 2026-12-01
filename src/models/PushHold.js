import mongoose from 'mongoose';

// One row per push held back because it would have fired on Shabbat or Yom
// Tov. Nothing pushes on those days: the dispatcher flushes these rows
// (send, then delete) on its first run after the holiday ends. `key` matches the PushDispatch dedupe
// key of the originating event so the same event is never both held and sent.
const pushHoldSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  userIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }],
  payload: { type: Object, required: true },
  createdAt: { type: Date, default: Date.now },
});

export default mongoose.model('PushHold', pushHoldSchema);
