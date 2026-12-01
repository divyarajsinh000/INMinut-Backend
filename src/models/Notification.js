const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  title: { type: String, required: true },
  body: { type: String, default: '' },
  image: { type: String, default: '' },
  type: { type: String, default: 'news' },
  newsId: { type: mongoose.Schema.Types.ObjectId, ref: 'News', required: true },
  categoryId: { type: String, default: '' },
  cityIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'City' }],
  isBreaking: { type: Boolean, default: false },
  sentCount: { type: Number, default: 0 },
  failedCount: { type: Number, default: 0 },
  deliveryStatus: { type: String, enum: ['pending', 'processed', 'partial', 'failed', 'skipped'], default: 'pending' },
}, { timestamps: true });
module.exports = mongoose.model('Notification', schema);
