import mongoose from 'mongoose';

// One row per installed device/browser subscribed to web push. Scoped to the
// account (adminId) AND the signed-in user, so a branch user's phone only
// gets his own task reminders while the admin's devices get every alert.
const pushSubscriptionSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  endpoint: { type: String, required: true, unique: true },
  keys: {
    p256dh: { type: String, required: true },
    auth: { type: String, required: true },
  },
  userAgent: { type: String, default: '', maxlength: 300 },
}, { timestamps: true });

export default mongoose.model('PushSubscription', pushSubscriptionSchema);
