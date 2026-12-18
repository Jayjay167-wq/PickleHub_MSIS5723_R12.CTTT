// Entity class Account (see Entity class diagram). Owner: Kiet (P1).
// Every role (CUSTOMER, STAFF, OWNER) has one Account; its email is unique across all roles.
const db = require('../core/db');
const auth = require('../core/auth');
const { nowSql } = require('../core/time');

const norm = (email) => String(email ?? '').trim().toLowerCase();

const Account = {
  findById: (accountId) => db.prepare('SELECT * FROM Account WHERE accountId = ?').get(accountId),

  findByEmail: (email) => db.prepare('SELECT * FROM Account WHERE email = ?').get(norm(email)),

  findByUsername: (username) => db.prepare('SELECT * FROM Account WHERE lower(username) = lower(?)').get(username),

  // UC01 / UC17: the email must not be used by any account, whatever its role
  existsByEmail: (email, excludeAccountId = null) =>
    !!db.prepare('SELECT 1 FROM Account WHERE email = ? AND accountId IS NOT ?').get(norm(email), excludeAccountId),

  existsByUsername: (username, excludeAccountId = null) =>
    !!db.prepare('SELECT 1 FROM Account WHERE lower(username) = lower(?) AND accountId IS NOT ?')
      .get(String(username ?? '').trim(), excludeAccountId),

  // username defaults to email when omitted (UC01); UC17 may pass a dedicated username
  create: (email, passwordHash, role, username = null) => {
    const e = norm(email);
    const u = String(username ?? '').trim() || e;
    const r = db.prepare('INSERT INTO Account (username, passwordHash, role, status, createdAt, email) VALUES (?, ?, ?, ?, ?, ?)')
      .run(u, passwordHash, role, 'ACTIVE', nowSql(), e);
    return Account.findById(Number(r.lastInsertRowid));
  },

  updateEmail: (accountId, email) =>
    db.prepare('UPDATE Account SET email = ? WHERE accountId = ?').run(norm(email), accountId),

  verifyPassword: (account, rawPassword) => auth.verifyPassword(rawPassword, account.passwordHash),

  updatePassword: (accountId, passwordHash) =>
    db.prepare('UPDATE Account SET passwordHash = ? WHERE accountId = ?').run(passwordHash, accountId),

  // ---- UC03 Reset password (BR07): the OTP is stored hashed, expires after 5 minutes and is used once
  setResetOtp: (accountId, otpCode, expiresAt) =>
    db.prepare('UPDATE Account SET passwordResetOtpHash = ?, passwordResetExpiresAt = ?, passwordResetAttempts = 0 WHERE accountId = ?')
      .run(auth.hashPassword(String(otpCode)), expiresAt, accountId),

  hasActiveOtp: (account) => !!account.passwordResetOtpHash && new Date(account.passwordResetExpiresAt) > new Date(),

  isOtpValid: (account, otpCode) =>
    Account.hasActiveOtp(account) && auth.verifyPassword(String(otpCode).trim(), account.passwordResetOtpHash),

  recordWrongOtp: (account, limit) => db.prepare(
    `UPDATE Account SET
       passwordResetAttempts = passwordResetAttempts + 1,
       passwordResetOtpHash = CASE WHEN passwordResetAttempts + 1 >= ? THEN NULL ELSE passwordResetOtpHash END,
       passwordResetExpiresAt = CASE WHEN passwordResetAttempts + 1 >= ? THEN NULL ELSE passwordResetExpiresAt END
     WHERE accountId = ? AND status = 'ACTIVE' AND passwordResetOtpHash = ? AND passwordResetExpiresAt > ?
     RETURNING passwordResetAttempts`
  ).get(limit, limit, account.accountId, account.passwordResetOtpHash, new Date().toISOString()),

  clearResetOtp: (accountId) =>
    db.prepare('UPDATE Account SET passwordResetOtpHash = NULL, passwordResetExpiresAt = NULL, passwordResetAttempts = 0 WHERE accountId = ?').run(accountId),
};

module.exports = Account;
