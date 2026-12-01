const Recipient = require('../models/NotificationRecipient');
const base = (req) => ({ guest: req.notificationGuest, isDeleted: false });
const unread = (req) => ({ ...base(req), isRead: false });
const format = (row) => ({
  _id: row.notificationId._id, title: row.notificationId.title, body: row.notificationId.body,
  image: row.notificationId.image, type: row.notificationId.type, newsId: row.notificationId.newsId,
  isBreaking: row.notificationId.isBreaking, cityIds: row.notificationId.cityIds,
  isRead: row.isRead, readAt: row.readAt, createdAt: row.notificationId.createdAt,
});
exports.list = async (req, res) => {
  const int = (v, fallback, max) => /^\d+$/.test(String(v)) ? Math.max(1, Math.min(max, Number(v))) : fallback;
  const page = int(req.query.page, 1, 10000), limit = int(req.query.limit, 20, 100);
  const filter = req.query.unread === 'true' ? unread(req) : base(req);
  const [rows, total, unreadCount] = await Promise.all([
    Recipient.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('notificationId').lean(),
    Recipient.countDocuments(filter), Recipient.countDocuments(unread(req)),
  ]);
  res.json({ success: true, total, unreadCount, page, limit, notifications: rows.filter(r => r.notificationId).map(format) });
};
exports.unreadCount = async (req, res) => res.json({ success: true, unreadCount: await Recipient.countDocuments(unread(req)) });
exports.read = async (req, res) => {
  const row = await Recipient.findOneAndUpdate({ ...base(req), notificationId: req.params.id, isRead: false }, { $set: { isRead: true, readAt: new Date() } });
  if (!row && !(await Recipient.exists({ ...base(req), notificationId: req.params.id }))) return res.status(404).json({ success: false, message: 'Notification not found' });
  res.json({ success: true });
};
exports.readAll = async (req, res) => {
  const result = await Recipient.updateMany(unread(req), { $set: { isRead: true, readAt: new Date() } });
  res.json({ success: true, updated: result.modifiedCount });
};
exports.remove = async (req, res) => {
  const result = await Recipient.updateOne({ ...base(req), notificationId: req.params.id }, { $set: { isDeleted: true } });
  if (!result.matchedCount) return res.status(404).json({ success: false, message: 'Notification not found' });
  res.json({ success: true });
};
