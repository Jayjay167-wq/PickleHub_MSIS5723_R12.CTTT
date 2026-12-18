// Entity classes Booking and BookingDetail, plus the automatic status changes of the Booking state diagram.
// A Booking has one playDate; every BookingDetail (court + slot) of the booking is on that date.
const db = require('../core/db');
const cfg = require('../core/config');
const { at, fromSql, today, nowSql } = require('../core/time');

// BR02 – a slot (court, playDate, slot) is held by a booking that is CONFIRMED, CHECKED_IN,
// or PENDING_PAYMENT whose holdExpiresAt has not passed. EXPIRED, CANCELLED, COMPLETED and NO_SHOW hold nothing.
const HOLDS = "(b.status IN ('CONFIRMED','CHECKED_IN') OR (b.status = 'PENDING_PAYMENT' AND b.holdExpiresAt > ?))";

const Booking = {
  findById: (id) => db.prepare(
    `SELECT b.*, c.fullName AS customerName, c.phone AS customerPhone, p.code AS promoCode
     FROM Booking b LEFT JOIN Customer c ON c.customerId = b.customerId LEFT JOIN Promotion p ON p.promotionId = b.promotionId
     WHERE b.bookingId = ?`).get(id),

  // details carry the booking's playDate so pages can show it next to each line
  details: (bookingId) => db.prepare(
    `SELECT d.*, b.playDate, ct.name AS courtName, ct.courtType, t.startTime, t.endTime
     FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
     JOIN Court ct ON ct.courtId = d.courtId JOIN TimeSlot t ON t.slotId = d.slotId
     WHERE d.bookingId = ? ORDER BY t.startTime, ct.name`).all(bookingId),

  // earliest start and last end of a booking (check-in / NO_SHOW use the earliest start, COMPLETED the last end)
  timeRange(bookingId) {
    const d = Booking.details(bookingId);
    if (!d.length) return null;
    const date = d[0].playDate;
    return { date, start: at(date, d.map((x) => x.startTime).sort()[0]), end: at(date, d.map((x) => x.endTime).sort().at(-1)) };
  },

  hoursBeforePlay(bookingId, now = new Date()) {
    const range = Booking.timeRange(bookingId);
    return range ? (range.start - now) / 3600000 : -1;
  },

  canCancel(b, hours) {
    return b.status === 'PENDING_PAYMENT' ||
      (b.status === 'CONFIRMED' && (hours ?? Booking.hoursBeforePlay(b.bookingId)) >= cfg.REFUND_HALF_HOURS);
  },

  holdExpiresAt: (b) => (b.holdExpiresAt ? fromSql(b.holdExpiresAt) : null),

  // Set of 'courtId:slotId' already held on a date (BR02)
  takenOn: (date) => new Set(db.prepare(
    `SELECT d.courtId || ':' || d.slotId AS k FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
     WHERE b.playDate = ? AND ${HOLDS}`).all(date, nowSql()).map((r) => r.k)),

  isTaken: (courtId, slotId, date) => !!db.prepare(
    `SELECT 1 FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
     WHERE d.courtId = ? AND d.slotId = ? AND b.playDate = ? AND ${HOLDS}`).get(courtId, slotId, date, nowSql()),

  // b = { customerId, staffId, promotionId, channel, status, discountAmount, guestName, guestPhone },
  // playDate = 'YYYY-MM-DD', details = [{ courtId, slotId, price }].
  // Call inside db.transaction() right after checking isTaken() for every line (BR02).
  create(b, playDate, details) {
    const total = details.reduce((s, d) => s + d.price, 0);            // totalAmount = before discount
    const created = new Date();
    const hold = b.status === 'PENDING_PAYMENT' ? nowSql(new Date(created.getTime() + cfg.HOLD_MINUTES * 60000)) : null; // BR01
    const id = Number(db.prepare(
      `INSERT INTO Booking (customerId, staffId, playDate, promotionId, channel, totalAmount, discountAmount, status, createdAt, holdExpiresAt, guestName, guestPhone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(b.customerId ?? null, b.staffId ?? null, playDate, b.promotionId ?? null, b.channel,
      total, b.discountAmount || 0, b.status, nowSql(created), hold, b.guestName ?? null, b.guestPhone ?? null).lastInsertRowid);
    const add = db.prepare('INSERT INTO BookingDetail (bookingId, courtId, slotId, price) VALUES (?, ?, ?, ?)');
    for (const d of details) add.run(id, d.courtId, d.slotId, d.price);
    return id;
  },

  setStatus: (id, status) => db.prepare('UPDATE Booking SET status = ?, holdExpiresAt = NULL WHERE bookingId = ?').run(status, id),

  payable: (b) => b.totalAmount - b.discountAmount,

  listByCustomer: (customerId, status = '') => db.prepare(
    `SELECT b.* FROM Booking b WHERE b.customerId = ? AND (? = '' OR b.status = ?)
     ORDER BY b.playDate DESC, b.bookingId DESC`).all(customerId, status, status),

  // front desk: bookings on a date, optional search by booking id / phone / name
  listForDate: (date, q = '') => db.prepare(
    `SELECT b.*, c.fullName AS customerName, c.phone AS customerPhone FROM Booking b
     LEFT JOIN Customer c ON c.customerId = b.customerId
     WHERE b.playDate = ? AND b.status NOT IN ('EXPIRED')
       AND (? = '' OR CAST(b.bookingId AS TEXT) = ? OR c.phone LIKE ? OR b.guestPhone LIKE ? OR c.fullName LIKE ? OR b.guestName LIKE ?)
     ORDER BY b.bookingId`).all(date, q, q.replace(/^#/, ''), `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`),

  // Automatic transitions (Booking state diagram):
  //  PENDING_PAYMENT --[now >= holdExpiresAt, BR01]--> EXPIRED (slots released)
  //  CONFIRMED --[> 15 min after the earliest slot, BR04]--> NO_SHOW      (demo mode: only after the play date)
  //  CHECKED_IN --[last slot ended]--> COMPLETED
  refreshStatuses() {
    const now = new Date();
    db.prepare("UPDATE Booking SET status = 'EXPIRED', holdExpiresAt = NULL WHERE status = 'PENDING_PAYMENT' AND holdExpiresAt <= ?")
      .run(nowSql(now));
    db.prepare("UPDATE Payment SET status = 'FAILED' WHERE status = 'PENDING' AND bookingId IN (SELECT bookingId FROM Booking WHERE status = 'EXPIRED')").run();
    for (const b of db.prepare("SELECT bookingId, status FROM Booking WHERE status IN ('CONFIRMED','CHECKED_IN')").all()) {
      const r = Booking.timeRange(b.bookingId);
      if (!r) continue;
      if (b.status === 'CHECKED_IN' && now >= r.end) Booking.setStatus(b.bookingId, 'COMPLETED');
      if (b.status === 'CONFIRMED') {
        const late = cfg.DEMO_MODE ? r.date < today() : now > new Date(r.start.getTime() + cfg.CHECKIN_LATE_MIN * 60000);
        if (late) Booking.setStatus(b.bookingId, 'NO_SHOW');
      }
    }
  },
};

module.exports = Booking;
