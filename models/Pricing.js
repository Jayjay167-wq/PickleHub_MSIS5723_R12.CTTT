// Time slots and court pricing.
const db = require('../core/db');
const { dayType, today, nowSql } = require('../core/time');

const Pricing = {
  slots: () => db.prepare('SELECT * FROM TimeSlot ORDER BY startTime').all(),
  slotById: (slotId) => db.prepare('SELECT * FROM TimeSlot WHERE slotId = ?').get(slotId),
  slotExistsByStart: (startTime, excludeSlotId = null) =>
    !!db
      .prepare('SELECT 1 FROM TimeSlot WHERE startTime = ? AND slotId IS NOT ?')
      .get(startTime, excludeSlotId),

  overlaps: (start, end, excludeSlotId = null) =>
    !!db
      .prepare('SELECT 1 FROM TimeSlot WHERE startTime < ? AND endTime > ? AND slotId IS NOT ?')
      .get(end, start, excludeSlotId),

  addSlot(start, end, defaultPrices = []) {
    return db.transaction(() => {
      const slotId = Number(
        db.prepare('INSERT INTO TimeSlot (startTime, endTime) VALUES (?, ?)').run(start, end)
          .lastInsertRowid
      );
      for (const [type, day, price] of defaultPrices) Pricing.setPrice(type, slotId, day, price);
      return slotId;
    });
  },

  updateSlot: (slotId, start, end) =>
    db
      .prepare('UPDATE TimeSlot SET startTime = ?, endTime = ? WHERE slotId = ?')
      .run(start, end, slotId),

  // Future active bookings hold the slot (BR09).
  slotHasFutureBookings: (slotId) =>
    !!db
      .prepare(
        `SELECT 1 FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
     WHERE d.slotId = ?
       AND b.playDate >= ?
       AND (b.status IN ('CONFIRMED','CHECKED_IN')
            OR (b.status = 'PENDING_PAYMENT' AND b.holdExpiresAt > ?))`
      )
      .get(slotId, today(), nowSql()),

  slotInUse: (slotId) => !!db.prepare('SELECT 1 FROM BookingDetail WHERE slotId = ?').get(slotId),

  deleteSlot: (slotId) =>
    db.transaction(() => {
      db.prepare('DELETE FROM PriceRule WHERE slotId = ?').run(slotId);
      db.prepare('DELETE FROM TimeSlot WHERE slotId = ?').run(slotId);
    }),

  price: (courtType, slotId, date) => {
    const r = db
      .prepare(
        'SELECT pricePerSlot FROM PriceRule WHERE courtType = ? AND slotId = ? AND dayType = ?'
      )
      .get(courtType, slotId, dayType(date));
    return r ? r.pricePerSlot : null;
  },

  // { 'INDOOR|WEEKDAY|slotId': price }
  matrix: () =>
    Object.fromEntries(
      db
        .prepare('SELECT * FROM PriceRule')
        .all()
        .map((r) => [`${r.courtType}|${r.dayType}|${r.slotId}`, r.pricePerSlot])
    ),

  setPrice: (courtType, slotId, day, price) =>
    db
      .prepare(
        `INSERT INTO PriceRule (courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?)
     ON CONFLICT (courtType, slotId, dayType) DO UPDATE SET pricePerSlot = excluded.pricePerSlot`
      )
      .run(courtType, slotId, day, price),

  searchRules: ({ courtType = '', dayType: dt = '', slotId = '' } = {}) =>
    db
      .prepare(
        `SELECT r.*, t.startTime, t.endTime
     FROM PriceRule r
     JOIN TimeSlot t ON t.slotId = r.slotId
     WHERE (? = '' OR r.courtType = ?)
       AND (? = '' OR r.dayType = ?)
       AND (? = '' OR CAST(r.slotId AS TEXT) = ?)
     ORDER BY t.startTime, r.courtType, r.dayType`
      )
      .all(courtType, courtType, dt, dt, String(slotId), String(slotId)),

  ruleById: (priceRuleId) =>
    db
      .prepare(
        'SELECT r.*, t.startTime, t.endTime FROM PriceRule r JOIN TimeSlot t ON t.slotId = r.slotId WHERE r.priceRuleId = ?'
      )
      .get(priceRuleId),

  ruleExists: (courtType, slotId, day, excludeId = null) =>
    !!db
      .prepare(
        'SELECT 1 FROM PriceRule WHERE courtType = ? AND slotId = ? AND dayType = ? AND priceRuleId IS NOT ?'
      )
      .get(courtType, slotId, day, excludeId),

  createRule: (r) =>
    Number(
      db
        .prepare(
          'INSERT INTO PriceRule (courtType, slotId, dayType, pricePerSlot) VALUES (?, ?, ?, ?)'
        )
        .run(r.courtType, r.slotId, r.dayType, r.pricePerSlot).lastInsertRowid
    ),

  updateRule: (priceRuleId, r) =>
    db
      .prepare(
        'UPDATE PriceRule SET courtType = ?, slotId = ?, dayType = ?, pricePerSlot = ? WHERE priceRuleId = ?'
      )
      .run(r.courtType, r.slotId, r.dayType, r.pricePerSlot, priceRuleId),

  // Existing bookings retain the price they paid.
  deleteRule: (priceRuleId) =>
    db.prepare('DELETE FROM PriceRule WHERE priceRuleId = ?').run(priceRuleId),
};

module.exports = Pricing;
