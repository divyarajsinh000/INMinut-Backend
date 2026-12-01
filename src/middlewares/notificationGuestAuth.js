const GuestUser = require('../models/GuestUser');
// Existing mobile installation UUID is a high-entropy capability, not a login.
// Never accept guest IDs via URL/query or return device identifiers in history.
module.exports = async (req, res, next) => {
  const match = /^Bearer ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(req.get('Authorization') || '');
  if (!match) return res.status(401).json({ success: false, message: 'Installation credential required' });
  try {
    const guests = await GuestUser.find({ 'devices.deviceId': match[1] }).select('_id').limit(2).lean();
    if (guests.length !== 1) return res.status(401).json({ success: false, message: 'Register this installation first' });
    req.notificationGuest = guests[0]._id;
    res.set('Cache-Control', 'private, no-store');
    next();
  } catch (error) { next(error); }
};
