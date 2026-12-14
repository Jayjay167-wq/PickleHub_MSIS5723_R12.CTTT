// Entity class Account (see Entity class diagram). Owner: Kiet (P1).
// Every role (CUSTOMER, STAFF, OWNER) has one Account; its email is unique across all roles.
const db = require('../core/db');
const auth = require('../core/auth');
const { nowSql } = require('../core/time');

const norm = (email) => String(email ?? '').trim().toLowerCase();

const Account = {
  findById: (accountId) => db.prepare('SELECT * FROM Account WHERE accountId = ?').get(accountId),

  findByEmail: (email) => db.prepare('SELECT * FROM Account WHERE email = ?').get(norm(email)),

  // UC01 / UC17: the email must not be used by any account, whatever its role
  existsByEmail: (email) => !!Account.findByEmail(email),

  // username is the sign-in name; it is set to the email when the account is created
  create: (email, passwordHash, role) => {
    const e = norm(email);
    const r = db.prepare('INSERT INTO Account (username, passwordHash, role, status, createdAt, email) VALUES (?, ?, ?, ?, ?, ?)')
      .run(e, passwordHash, role, 'ACTIVE', nowSql(), e);
    return Account.findById(Number(r.lastInsertRowid));
  },

  verifyPassword: (account, rawPassword) => auth.verifyPassword(rawPassword, account.passwordHash),

  updatePassword: (accountId, passwordHash) =>
    db.prepare('UPDATE Account SET passwordHash = ? WHERE accountId = ?').run(passwordHash, accountId),

  // ---- UC03 Reset password (BR07): the OTP is stored hashed, expires after 5 minutes and is used once
  setResetOtp: (accountId, otpCode, expiresAt) =>
    db.prepare('UPDATE Account SET passwordResetOtpHash = ?, passwordResetExpiresAt = ? WHERE accountId = ?')
      .run(auth.hashPassword(String(otpCode)), expiresAt, accountId),

  hasActiveOtp: (account) => !!account.passwordResetOtpHash && new Date(account.passwordResetExpiresAt) > new Date(),

  isOtpValid: (account, otpCode) =>
    Account.hasActiveOtp(account) && auth.verifyPassword(String(otpCode).trim(), account.passwordResetOtpHash),

  clearResetOtp: (accountId) =>
    db.prepare('UPDATE Account SET passwordResetOtpHash = NULL, passwordResetExpiresAt = NULL WHERE accountId = ?').run(accountId),
};

module.exports = Account;
