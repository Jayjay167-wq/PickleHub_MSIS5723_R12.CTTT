// The review key is one court per completed booking (BR05).
const db = require('../core/db');
const { nowSql } = require('../core/time');

const Review = {
  exists: (bookingId, courtId) =>
    !!db
      .prepare('SELECT 1 FROM Review WHERE bookingId = ? AND courtId = ?')
      .get(bookingId, courtId),
  forBooking: (bookingId) => db.prepare('SELECT * FROM Review WHERE bookingId = ?').all(bookingId),
  create: (customerId, courtId, bookingId, rating, comment) =>
    db
      .prepare(
        'INSERT INTO Review (customerId, courtId, bookingId, rating, comment, createdAt) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(customerId, courtId, bookingId, rating, comment, nowSql()),
  latestByCourt: (courtId, limit = 3) =>
    db
      .prepare(
        `SELECT r.*, c.fullName FROM Review r JOIN Customer c ON c.customerId = r.customerId
     WHERE r.courtId = ? ORDER BY r.createdAt DESC LIMIT ?`
      )
      .all(courtId, limit),
};

module.exports = Review;
