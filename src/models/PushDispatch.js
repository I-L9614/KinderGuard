import mongoose from 'mongoose';

// One row per pushed alert: the dedupe record so each alert is pushed once to
// its audience. Keys: 'license:<notificationId>' and 'rent:<reminderId>' cover
// the whole admin scope; 'task:<syntheticAlertId>:<userId>' is per user
// because tasks are personal.
const pushDispatchSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  kind: { type: String, required: true },
  sentAt: { type: Date, default: Date.now },
});

export default mongoose.model('PushDispatch', pushDispatchSchema);
