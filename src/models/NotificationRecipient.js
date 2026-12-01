const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  notificationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Notification', required: true },
  guest: { type: mongoose.Schema.Types.ObjectId, ref: 'GuestUser', required: true },
  isRead: { type: Boolean, default: false },
  readAt: { type: Date, default: null },
  isDeleted: { type: Boolean, default: false },
}, { timestamps: true });
schema.index({ guest: 1, notificationId: 1 }, { unique: true });
schema.index({ guest: 1, isDeleted: 1, createdAt: -1, _id: -1 });
schema.index({ guest: 1, isDeleted: 1, isRead: 1 });
module.exports = mongoose.model('NotificationRecipient', schema);
