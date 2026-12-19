const db = require('../core/db');
const { today, nowSql } = require('../core/time');

const Court = {
  findById: (courtId) => db.prepare('SELECT * FROM Court WHERE courtId = ?').get(courtId),

  // Only available courts are bookable (BR08).
  available: (courtType = '') =>
    db
      .prepare(
        `SELECT * FROM Court WHERE status = 'AVAILABLE' AND (? = '' OR courtType = ?) ORDER BY name`
      )
      .all(courtType, courtType),

  search: ({ keyword = '', name = '', courtType = '', status = '' } = {}) => {
    const kw = String(keyword || name || '').trim();
    return db
      .prepare(
        `SELECT c.*,
              (SELECT ROUND(AVG(rating), 1) FROM Review r WHERE r.courtId = c.courtId) AS avgRating,
              (SELECT COUNT(*) FROM Review r WHERE r.courtId = c.courtId) AS reviewCount
       FROM Court c
       WHERE (c.name LIKE ? OR COALESCE(c.description, '') LIKE ?)
         AND (? = '' OR c.courtType = ?)
         AND (? = '' OR c.status = ?)
       ORDER BY c.name`
      )
      .all(`%${kw}%`, `%${kw}%`, courtType, courtType, status, status);
  },

  existsByName: (name, excludeId = null) =>
    !!db
      .prepare('SELECT 1 FROM Court WHERE lower(name) = lower(?) AND courtId IS NOT ?')
      .get(name, excludeId),

  create: (c) =>
    Number(
      db
        .prepare(
          'INSERT INTO Court (name, courtType, status, description, imageUrl) VALUES (?, ?, ?, ?, ?)'
        )
        .run(c.name, c.courtType, c.status, c.description || '', c.imageUrl || '').lastInsertRowid
    ),

  update: (courtId, c) =>
    db
      .prepare(
        'UPDATE Court SET name = ?, courtType = ?, status = ?, description = ?, imageUrl = ? WHERE courtId = ?'
      )
      .run(c.name, c.courtType, c.status, c.description || '', c.imageUrl || '', courtId),

  setStatus: (courtId, status) =>
    db.prepare('UPDATE Court SET status = ? WHERE courtId = ?').run(status, courtId),

  // Preserve courts with future active bookings (BR09).
  hasFutureBookings: (courtId) =>
    !!db
      .prepare(
        `SELECT 1 FROM BookingDetail d JOIN Booking b ON b.bookingId = d.bookingId
     WHERE d.courtId = ?
       AND b.playDate >= ?
       AND (b.status IN ('CONFIRMED','CHECKED_IN')
            OR (b.status = 'PENDING_PAYMENT' AND b.holdExpiresAt > ?))`
      )
      .get(courtId, today(), nowSql()),

  hasAnyBooking: (courtId) =>
    !!db.prepare('SELECT 1 FROM BookingDetail WHERE courtId = ?').get(courtId),

  remove: (courtId) => db.prepare('DELETE FROM Court WHERE courtId = ?').run(courtId),
};

module.exports = Court;
