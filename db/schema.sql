-- PickleHub relational schema (SQLite runtime), mapped from Entity class diagram (Entities.mfj)
-- and aligned with Chapter 3 Data Dictionary (Tables 3.12 - 3.23).
-- Owner of this file: Khoa (P4). Other members ask Khoa before changing a table.
PRAGMA foreign_keys = ON;

CREATE TABLE Account (
  accountId               INTEGER PRIMARY KEY AUTOINCREMENT,
  username                TEXT    NOT NULL UNIQUE,              -- sign-in name
  passwordHash            TEXT    NOT NULL,
  role                    TEXT    NOT NULL CHECK (role IN ('CUSTOMER','STAFF','OWNER')),
  status                  TEXT    NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','LOCKED')),
  createdAt               TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  passwordResetOtpHash    TEXT,                                 -- UC03: hashed one-time OTP (BR07)
  passwordResetAttempts   INTEGER NOT NULL DEFAULT 0,
  passwordResetExpiresAt  TEXT,                                 -- UC03: OTP expiry, 5 minutes (BR07)
  email                   TEXT    NOT NULL UNIQUE               -- unique across every role (UC01, UC03, UC17)
);

CREATE TABLE Customer (
  customerId  INTEGER PRIMARY KEY AUTOINCREMENT,
  accountId   INTEGER NOT NULL UNIQUE REFERENCES Account(accountId),
  fullName    TEXT    NOT NULL,
  phone       TEXT    NOT NULL UNIQUE                           -- email is stored in Account.email
);

CREATE TABLE Staff (
  staffId    INTEGER PRIMARY KEY AUTOINCREMENT,
  accountId  INTEGER NOT NULL UNIQUE REFERENCES Account(accountId),
  fullName   TEXT    NOT NULL,
  phone      TEXT    UNIQUE,                                    -- optional phone number (Table 3.14, UC17)
  shift      TEXT    NOT NULL
);

CREATE TABLE Court (
  courtId      INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  courtType    TEXT NOT NULL CHECK (courtType IN ('INDOOR','OUTDOOR')),
  status       TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','MAINTENANCE','INACTIVE')),
  description  TEXT,
  imageUrl     TEXT
);

CREATE TABLE TimeSlot (
  slotId     INTEGER PRIMARY KEY AUTOINCREMENT,
  startTime  TEXT NOT NULL UNIQUE CHECK (startTime GLOB '[0-2][0-9]:00' AND startTime BETWEEN '06:00' AND '21:00'),
  endTime    TEXT NOT NULL CHECK (endTime GLOB '[0-2][0-9]:00' AND CAST(substr(endTime, 1, 2) AS INTEGER) = CAST(substr(startTime, 1, 2) AS INTEGER) + 1)
);

CREATE TABLE PriceRule (
  priceRuleId   INTEGER PRIMARY KEY AUTOINCREMENT,
  courtType     TEXT    NOT NULL CHECK (courtType IN ('INDOOR','OUTDOOR')),
  slotId        INTEGER NOT NULL REFERENCES TimeSlot(slotId),
  dayType       TEXT    NOT NULL CHECK (dayType IN ('WEEKDAY','WEEKEND')),
  pricePerSlot  INTEGER NOT NULL CHECK (pricePerSlot > 0),      -- VND
  UNIQUE (courtType, slotId, dayType)
);

CREATE TABLE Promotion (
  promotionId      INTEGER PRIMARY KEY AUTOINCREMENT,
  code             TEXT    NOT NULL UNIQUE,
  discountPercent  INTEGER NOT NULL CHECK (discountPercent BETWEEN 1 AND 100),
  maxDiscount      INTEGER NOT NULL CHECK (maxDiscount > 0),
  startDate        TEXT    NOT NULL,
  endDate          TEXT    NOT NULL,
  usageLimit       INTEGER NOT NULL CHECK (usageLimit >= 1),
  usedCount        INTEGER NOT NULL DEFAULT 0,
  status           TEXT    NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  CHECK (endDate >= startDate),
  CHECK (usedCount BETWEEN 0 AND usageLimit)
);

CREATE TABLE Booking (
  bookingId       INTEGER PRIMARY KEY AUTOINCREMENT,
  customerId      INTEGER REFERENCES Customer(customerId),       -- NULL for walk-in (UC13)
  staffId         INTEGER REFERENCES Staff(staffId),
  playDate        TEXT    NOT NULL,                              -- 'YYYY-MM-DD'
  promotionId     INTEGER REFERENCES Promotion(promotionId),     -- nullable, at most 1 promotion per booking (BR06)
  channel         TEXT    NOT NULL CHECK (channel IN ('ONLINE','WALK_IN')),
  totalAmount     INTEGER NOT NULL DEFAULT 0 CHECK (totalAmount >= 0),
  discountAmount  INTEGER NOT NULL DEFAULT 0,
  status          TEXT    NOT NULL CHECK (status IN ('PENDING_PAYMENT','CONFIRMED','CHECKED_IN','COMPLETED','EXPIRED','CANCELLED','NO_SHOW')),
  createdAt       TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  holdExpiresAt   TEXT,                                          -- PENDING_PAYMENT holds its slots until this time (BR01)
  guestName       TEXT,
  guestPhone      TEXT,
  CHECK (discountAmount BETWEEN 0 AND totalAmount),
  CHECK ((channel = 'ONLINE' AND customerId IS NOT NULL) OR (channel = 'WALK_IN' AND customerId IS NULL))
);
CREATE INDEX idx_booking_date ON Booking (playDate, status);

CREATE TABLE BookingDetail (
  detailId   INTEGER PRIMARY KEY AUTOINCREMENT,
  bookingId  INTEGER NOT NULL REFERENCES Booking(bookingId),
  courtId    INTEGER NOT NULL REFERENCES Court(courtId),
  slotId     INTEGER NOT NULL REFERENCES TimeSlot(slotId),
  price      INTEGER NOT NULL CHECK (price >= 0),
  UNIQUE (bookingId, courtId, slotId)
);
-- BR02 cannot be a simple UNIQUE key here because playDate is stored in Booking and only some statuses hold a slot.
-- The conflict check (court + playDate + slot) runs inside a BEGIN IMMEDIATE transaction (see core/db.js).
CREATE INDEX idx_detail_slot ON BookingDetail (courtId, slotId);

CREATE TABLE Payment (
  paymentId        INTEGER PRIMARY KEY AUTOINCREMENT,
  bookingId        INTEGER NOT NULL REFERENCES Booking(bookingId),
  method           TEXT    NOT NULL CHECK (method IN ('VNPAY','MOMO','CASH')),
  amount           INTEGER NOT NULL CHECK (amount >= 0),         -- money actually collected, after discount
  refundAmount     INTEGER NOT NULL DEFAULT 0,                   -- total refunded so far (BR03, BR10)
  status           TEXT    NOT NULL CHECK (status IN ('PENDING','SUCCESS','FAILED','PARTIALLY_REFUNDED','REFUNDED')),
  transactionCode  TEXT,
  paidAt           TEXT,
  CHECK (refundAmount BETWEEN 0 AND amount)
);

CREATE TABLE IF NOT EXISTS PaymentCallback (
  transactionCode TEXT PRIMARY KEY NOT NULL,
  paymentId INTEGER NOT NULL REFERENCES Payment(paymentId)
);

CREATE TABLE Review (
  reviewId    INTEGER PRIMARY KEY AUTOINCREMENT,
  customerId  INTEGER NOT NULL REFERENCES Customer(customerId),
  courtId     INTEGER NOT NULL REFERENCES Court(courtId),
  bookingId   INTEGER NOT NULL REFERENCES Booking(bookingId),
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT,
  createdAt   TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (bookingId, courtId)                                    -- BR05: at most 1 review per court in a booking
);
