const db = require('../core/db');
const { today } = require('../core/time');

const Promotion = {
  all: () => db.prepare('SELECT * FROM Promotion ORDER BY endDate DESC, code').all(),

  search: ({ keyword = '', status = '' } = {}) => {
    const kw = String(keyword || '').trim();
    return db
      .prepare(
        `SELECT * FROM Promotion
       WHERE code LIKE ? AND (? = '' OR status = ?)
       ORDER BY endDate DESC, code`
      )
      .all(`%${kw}%`, status, status);
  },

  findById: (id) => db.prepare('SELECT * FROM Promotion WHERE promotionId = ?').get(id),

  existsByCode: (code, excludeId = null) =>
    !!db
      .prepare('SELECT 1 FROM Promotion WHERE upper(code) = upper(?) AND promotionId IS NOT ?')
      .get(code, excludeId),

  findValidByCode(code, date = today()) {
    const p = db
      .prepare('SELECT * FROM Promotion WHERE upper(code) = upper(?)')
      .get(String(code).trim());
    if (!p) return { error: 'Promotion code does not exist.' };
    if (p.status !== 'ACTIVE') return { error: 'This promotion code is no longer active.' };
    if (date < p.startDate || date > p.endDate)
      return { error: 'This promotion code is not valid on this date.' };
    if (p.usageLimit != null && p.usedCount >= p.usageLimit)
      return { error: 'This promotion code has been fully used.' };
    return { promotion: p };
  },

  discountFor: (p, total) =>
    Math.min(Math.round((total * p.discountPercent) / 100), p.maxDiscount ?? Infinity),

  incrementUsage: (id) =>
    db.prepare('UPDATE Promotion SET usedCount = usedCount + 1 WHERE promotionId = ?').run(id),

  create: (p) =>
    db
      .prepare(
        `INSERT INTO Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, usedCount, status)
     VALUES (upper(?), ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        p.code,
        p.discountPercent,
        p.maxDiscount,
        p.startDate,
        p.endDate,
        p.usageLimit,
        p.status
      ),

  update: (id, p) =>
    db
      .prepare(
        `UPDATE Promotion SET code = upper(?), discountPercent = ?, maxDiscount = ?, startDate = ?,
       endDate = ?, usageLimit = ?, status = ? WHERE promotionId = ?`
      )
      .run(
        p.code,
        p.discountPercent,
        p.maxDiscount,
        p.startDate,
        p.endDate,
        p.usageLimit,
        p.status,
        id
      ),

  remove: (id) => db.prepare('DELETE FROM Promotion WHERE promotionId = ?').run(id),
};

module.exports = Promotion;
