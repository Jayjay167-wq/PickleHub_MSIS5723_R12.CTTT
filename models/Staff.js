const db = require('../core/db');

const Staff = {
  all: () =>
    db
      .prepare(
        `SELECT s.*, a.username, a.email, a.status
     FROM Staff s JOIN Account a ON a.accountId = s.accountId
     ORDER BY s.fullName`
      )
      .all(),

  search: ({ keyword = '', status = '' } = {}) => {
    const kw = `%${String(keyword || '').trim()}%`;
    return db
      .prepare(
        `SELECT s.*, a.username, a.email, a.status
       FROM Staff s JOIN Account a ON a.accountId = s.accountId
       WHERE (s.fullName LIKE ? OR a.username LIKE ? OR a.email LIKE ?)
         AND (? = '' OR a.status = ?)
       ORDER BY s.fullName`
      )
      .all(kw, kw, kw, status, status);
  },

  findById: (staffId) =>
    db
      .prepare(
        `SELECT s.*, a.username, a.email, a.status
     FROM Staff s JOIN Account a ON a.accountId = s.accountId
     WHERE s.staffId = ?`
      )
      .get(staffId),

  findByAccountId: (accountId) =>
    db.prepare('SELECT * FROM Staff WHERE accountId = ?').get(accountId),

  phoneUsed: (phone, excludeStaffId = null) => {
    if (!phone) return false;
    return !!db
      .prepare(
        'SELECT 1 FROM Staff WHERE phone = ? AND staffId IS NOT ? UNION SELECT 1 FROM Customer WHERE phone = ?'
      )
      .get(phone, excludeStaffId, phone);
  },

  hasPhone: (phone) => !!db.prepare('SELECT 1 FROM Staff WHERE phone = ?').get(phone),

  create: (accountId, fullName, phone, shift) =>
    db
      .prepare('INSERT INTO Staff (accountId, fullName, phone, shift) VALUES (?, ?, ?, ?)')
      .run(accountId, fullName, phone || null, shift),

  update: (staffId, fullName, phone, shift) =>
    db
      .prepare('UPDATE Staff SET fullName = ?, phone = ?, shift = ? WHERE staffId = ?')
      .run(fullName, phone || null, shift, staffId),

  setAccountStatus(accountId, status) {
    if (status === 'LOCKED')
      return db
        .prepare(
          "UPDATE Account SET status = 'LOCKED', passwordResetOtpHash = NULL, passwordResetExpiresAt = NULL, passwordResetAttempts = 0 WHERE accountId = ?"
        )
        .run(accountId);
    return db.prepare('UPDATE Account SET status = ? WHERE accountId = ?').run(status, accountId);
  },
};

module.exports = Staff;
