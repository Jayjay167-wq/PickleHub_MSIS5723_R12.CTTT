// Entity classes TimeSlot and PriceRule.
const db = require('../core/db');
const { dayType, today } = require('../core/time');

const Pricing = {
  slots: () => db.prepare('SELECT * FROM TimeSlot ORDER BY startTime').all(),
  slotById: (slotId) => db.prepare('SELECT * FROM TimeSlot WHERE slotId = ?').get(slotId),

  // a new slot must not overlap an existing one
  overlaps: (start, end) => !!db.prepare('SELECT 1 FROM TimeSlot WHERE startTime < ? AND endTime > ?').get(end, start),

  addSlot(start, end, defaultPrices) {
    return db.transaction(() => {
      const slotId = Number(db.prepare('INSERT INTO TimeSlot (startTime, endTime) VALUES (?, ?)').run(start, end).lastInsertRowid);
      for (const [type, day, price] of defaultPrices) Pricing.setPrice(type, slotId, day, price);
      return slotId;
    });
  },

  // BR09: a slot used by a future active booking cannot be deleted
  slotHasFutureBookings: (slotId) => !!db.prepare(
    `SELECT 1 FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
     WHERE d.slotId = ? AND b.playDate >= ? AND b.status IN ('PENDING_PAYMENT','CONFIRMED','CHECKED_IN')`).get(slotId, today()),

  // a slot that appears in any booking is kept for history
  slotInUse: (slotId) => !!db.prepare('SELECT 1 FROM BookingDetail WHERE slotId = ?').get(slotId),

  deleteSlot: (slotId) => db.transaction(() => {
    db.prepare('DELETE FROM PriceRule WHERE slotId = ?').run(slotId);
    db.prepare('DELETE FROM TimeSlot WHERE slotId = ?').run(slotId);
  }),

  price: (courtType, slotId, date) => {
    const r = db.prepare('SELECT pricePerSlot FROM PriceRule WHERE courtType = ? AND slotId = ? AND dayType = ?')
      .get(courtType, slotId, dayType(date));
    return r ? r.pricePerSlot : null;
  },

  // { 'INDOOR|WEEKDAY|slotId': price }
  matrix: () => Object.fromEntries(db.prepare('SELECT * FROM PriceRule').all()
    .map((r) => [`${r.courtType}|${r.dayType}|${r.slotId}`, r.pricePerSlot])),

  setPrice: (courtType, slotId, day, price) => db.prepare(
    `INSERT INTO PriceRule (courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?)
     ON CONFLICT (courtType, slotId, dayType) DO UPDATE SET pricePerSlot = excluded.pricePerSlot`).run(courtType, slotId, day, price),
};

module.exports = Pricing;
