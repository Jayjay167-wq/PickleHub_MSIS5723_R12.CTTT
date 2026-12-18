-- ============================================================================
-- PickleHub - SQL Server Schema (T-SQL)
-- Task T4.6 | Aligned with Chapter 3, Section 3.4 & 3.6 (Tables 3.11 - 3.25)
-- Owner: Khoa (P4_Admin)
-- ============================================================================
SET NOCOUNT ON;
GO

-- Clean drop in reverse FK order for re-runnable setup
IF OBJECT_ID('dbo.Review', 'U') IS NOT NULL DROP TABLE dbo.Review;
IF OBJECT_ID('dbo.PaymentCallback', 'U') IS NOT NULL DROP TABLE dbo.PaymentCallback;
IF OBJECT_ID('dbo.Payment', 'U') IS NOT NULL DROP TABLE dbo.Payment;
IF OBJECT_ID('dbo.BookingDetail', 'U') IS NOT NULL DROP TABLE dbo.BookingDetail;
IF OBJECT_ID('dbo.Booking', 'U') IS NOT NULL DROP TABLE dbo.Booking;
IF OBJECT_ID('dbo.Promotion', 'U') IS NOT NULL DROP TABLE dbo.Promotion;
IF OBJECT_ID('dbo.PriceRule', 'U') IS NOT NULL DROP TABLE dbo.PriceRule;
IF OBJECT_ID('dbo.TimeSlot', 'U') IS NOT NULL DROP TABLE dbo.TimeSlot;
IF OBJECT_ID('dbo.Court', 'U') IS NOT NULL DROP TABLE dbo.Court;
IF OBJECT_ID('dbo.Staff', 'U') IS NOT NULL DROP TABLE dbo.Staff;
IF OBJECT_ID('dbo.Customer', 'U') IS NOT NULL DROP TABLE dbo.Customer;
IF OBJECT_ID('dbo.Account', 'U') IS NOT NULL DROP TABLE dbo.Account;
GO

-- Table 3.12 - Account
CREATE TABLE dbo.Account (
  accountId               INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  username                NVARCHAR(50)      NOT NULL UNIQUE,
  passwordHash            NVARCHAR(255)     NOT NULL,
  role                    VARCHAR(10)       NOT NULL CHECK (role IN ('CUSTOMER','STAFF','OWNER')),
  status                  VARCHAR(10)       NOT NULL CONSTRAINT DF_Account_Status DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','LOCKED')),
  passwordResetOtpHash    NVARCHAR(255)     NULL,
  passwordResetExpiresAt  DATETIME2(0)      NULL,
  passwordResetAttempts   INT               NOT NULL DEFAULT 0,
  createdAt               DATETIME2(0)      NOT NULL CONSTRAINT DF_Account_CreatedAt DEFAULT SYSDATETIME(),
  email                   NVARCHAR(100)     NOT NULL UNIQUE
);

-- Table 3.13 - Customer (1 Account : 0..1 Customer)
CREATE TABLE dbo.Customer (
  customerId  INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  accountId   INT               NOT NULL UNIQUE REFERENCES dbo.Account(accountId),
  fullName    NVARCHAR(100)     NOT NULL,
  phone       VARCHAR(20)       NOT NULL UNIQUE
);

-- Table 3.14 - Staff (1 Account : 0..1 Staff)
CREATE TABLE dbo.Staff (
  staffId     INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  accountId   INT               NOT NULL UNIQUE REFERENCES dbo.Account(accountId),
  fullName    NVARCHAR(100)     NOT NULL,
  phone       VARCHAR(20)       NULL,
  shift       NVARCHAR(30)      NOT NULL
);

-- Table 3.15 - Court
CREATE TABLE dbo.Court (
  courtId      INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  name         NVARCHAR(100)     NOT NULL UNIQUE,
  courtType    VARCHAR(10)       NOT NULL CHECK (courtType IN ('INDOOR','OUTDOOR')),
  status       VARCHAR(12)       NOT NULL CONSTRAINT DF_Court_Status DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','MAINTENANCE','INACTIVE')),
  description  NVARCHAR(500)     NULL,
  imageUrl     NVARCHAR(500)     NULL
);

-- Table 3.16 - TimeSlot (fixed 1-hour slots within 06:00-22:00)
CREATE TABLE dbo.TimeSlot (
  slotId     INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  startTime  TIME(0)           NOT NULL UNIQUE CHECK (
               startTime BETWEEN CAST('06:00:00' AS TIME(0)) AND CAST('21:00:00' AS TIME(0))
               AND DATEPART(MINUTE, startTime) = 0
               AND DATEPART(SECOND, startTime) = 0
             ),
  endTime    TIME(0)           NOT NULL,
  CONSTRAINT CK_TimeSlot_EndTime CHECK (endTime = DATEADD(HOUR, 1, startTime))
);

-- Table 3.17 - PriceRule
CREATE TABLE dbo.PriceRule (
  priceRuleId   INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  courtType     VARCHAR(10)       NOT NULL CHECK (courtType IN ('INDOOR','OUTDOOR')),
  slotId        INT               NOT NULL REFERENCES dbo.TimeSlot(slotId),
  dayType       VARCHAR(10)       NOT NULL CHECK (dayType IN ('WEEKDAY','WEEKEND')),
  pricePerSlot  DECIMAL(12,2)     NOT NULL CHECK (pricePerSlot > 0),
  CONSTRAINT UQ_PriceRule_TypeSlotDay UNIQUE (courtType, slotId, dayType)
);

-- Table 3.21 - Promotion
CREATE TABLE dbo.Promotion (
  promotionId      INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  code             VARCHAR(30)       NOT NULL UNIQUE,
  discountPercent  INT               NOT NULL CHECK (discountPercent BETWEEN 1 AND 100),
  maxDiscount      DECIMAL(12,2)     NOT NULL CHECK (maxDiscount > 0),
  startDate        DATE              NOT NULL,
  endDate          DATE              NOT NULL,
  usageLimit       INT               NOT NULL CHECK (usageLimit >= 1),
  usedCount        INT               NOT NULL CONSTRAINT DF_Promotion_UsedCount DEFAULT 0,
  status           VARCHAR(10)       NOT NULL CONSTRAINT DF_Promotion_Status DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  CONSTRAINT CK_Promotion_Dates CHECK (endDate >= startDate),
  CONSTRAINT CK_Promotion_Usage CHECK (usedCount BETWEEN 0 AND usageLimit)
);

-- Table 3.18 - Booking
CREATE TABLE dbo.Booking (
  bookingId       INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  customerId      INT               NULL REFERENCES dbo.Customer(customerId),
  staffId         INT               NULL REFERENCES dbo.Staff(staffId),
  playDate        DATE              NOT NULL,
  channel         VARCHAR(10)       NOT NULL CHECK (channel IN ('ONLINE','WALK_IN')),
  totalAmount     DECIMAL(12,2)     NOT NULL CHECK (totalAmount >= 0),
  discountAmount  DECIMAL(12,2)     NOT NULL CONSTRAINT DF_Booking_DiscountAmount DEFAULT 0,
  promotionId     INT               NULL REFERENCES dbo.Promotion(promotionId),
  status          VARCHAR(16)       NOT NULL CHECK (status IN ('PENDING_PAYMENT','CONFIRMED','CHECKED_IN','COMPLETED','EXPIRED','CANCELLED','NO_SHOW')),
  createdAt       DATETIME2(0)      NOT NULL CONSTRAINT DF_Booking_CreatedAt DEFAULT SYSDATETIME(),
  holdExpiresAt   DATETIME2(0)      NULL,
  guestName       NVARCHAR(100)     NULL,
  guestPhone      VARCHAR(20)       NULL,
  CONSTRAINT CK_Booking_Discount CHECK (discountAmount BETWEEN 0 AND totalAmount),
  CONSTRAINT CK_Booking_ChannelCustomer CHECK (
    (channel = 'ONLINE' AND customerId IS NOT NULL)
    OR (channel = 'WALK_IN' AND customerId IS NULL)
  )
);

-- Table 3.19 - BookingDetail
CREATE TABLE dbo.BookingDetail (
  detailId   INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  bookingId  INT               NOT NULL REFERENCES dbo.Booking(bookingId),
  courtId    INT               NOT NULL REFERENCES dbo.Court(courtId),
  slotId     INT               NOT NULL REFERENCES dbo.TimeSlot(slotId),
  price      DECIMAL(12,2)     NOT NULL CHECK (price >= 0),
  CONSTRAINT UQ_BookingDetail_Slot UNIQUE (bookingId, courtId, slotId)
);

-- Table 3.20 - Payment
CREATE TABLE dbo.Payment (
  paymentId        INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  bookingId        INT               NOT NULL REFERENCES dbo.Booking(bookingId),
  method           VARCHAR(10)       NOT NULL CHECK (method IN ('VNPAY','MOMO','CASH')),
  amount           DECIMAL(12,2)     NOT NULL CHECK (amount >= 0),
  refundAmount     DECIMAL(12,2)     NOT NULL CONSTRAINT DF_Payment_RefundAmount DEFAULT 0,
  status           VARCHAR(20)       NOT NULL CHECK (status IN ('PENDING','SUCCESS','FAILED','PARTIALLY_REFUNDED','REFUNDED')),
  transactionCode  VARCHAR(100)      NULL,
  paidAt           DATETIME2(0)      NULL,
  CONSTRAINT CK_Payment_Refund CHECK (refundAmount BETWEEN 0 AND amount)
);

-- Runtime ledger for idempotent gateway callbacks (BR10)
CREATE TABLE dbo.PaymentCallback (
  transactionCode VARCHAR(100) NOT NULL PRIMARY KEY,
  paymentId INT NOT NULL REFERENCES dbo.Payment(paymentId)
);

-- Table 3.22 - Review
CREATE TABLE dbo.Review (
  reviewId    INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
  customerId  INT               NOT NULL REFERENCES dbo.Customer(customerId),
  courtId     INT               NOT NULL REFERENCES dbo.Court(courtId),
  bookingId   INT               NOT NULL REFERENCES dbo.Booking(bookingId),
  rating      TINYINT           NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     NVARCHAR(1000)    NULL,
  createdAt   DATETIME2(0)      NOT NULL CONSTRAINT DF_Review_CreatedAt DEFAULT SYSDATETIME(),
  CONSTRAINT UQ_Review_BookingCourt UNIQUE (bookingId, courtId)
);

-- Section 3.6.4 - Supporting indexes for BR02 double-booking lock & UC18 reporting
CREATE INDEX IX_BookingDetail_CourtSlot ON dbo.BookingDetail (courtId, slotId) INCLUDE (bookingId);
CREATE INDEX IX_Booking_PlayDateStatus  ON dbo.Booking (playDate, status);
GO
