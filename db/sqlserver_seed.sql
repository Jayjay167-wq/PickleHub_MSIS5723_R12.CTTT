-- ============================================================================
-- PickleHub - SQL Server Seed Script (T-SQL)
-- Task T4.6 | Sample data covering OWNER, STAFF, CUSTOMER roles & UC01-UC18
-- Owner: Khoa (P4_Admin)
-- ============================================================================
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @Today DATE = CAST(SYSDATETIME() AS DATE);
DECLARE @Now   DATETIME2(0) = SYSDATETIME();

-- 1. Accounts (OWNER, STAFF active + locked, CUSTOMER)
-- Password hashes below are placeholder SHA/scrypt-format hashes for demo documentation
INSERT INTO dbo.Account (username, passwordHash, role, status, email) VALUES
  (N'owner@picklehub.vn',  N'$demo$Owner@123',    'OWNER',    'ACTIVE', N'owner@picklehub.vn'),
  (N'staff@picklehub.vn',  N'$demo$Staff@123',    'STAFF',    'ACTIVE', N'staff@picklehub.vn'),
  (N'staff2@picklehub.vn', N'$demo$Staff@123',    'STAFF',    'LOCKED', N'staff2@picklehub.vn'),
  (N'staff_night',         N'$demo$Staff@123',    'STAFF',    'ACTIVE', N'staff3@picklehub.vn'),
  (N'an.nguyen@gmail.com', N'$demo$Customer@123', 'CUSTOMER', 'ACTIVE', N'an.nguyen@gmail.com'),
  (N'hoa.pham@gmail.com',  N'$demo$Customer@123', 'CUSTOMER', 'ACTIVE', N'hoa.pham@gmail.com'),
  (N'minh.le@gmail.com',   N'$demo$Customer@123', 'CUSTOMER', 'ACTIVE', N'minh.le@gmail.com');

DECLARE @StaffAcc1 INT = (SELECT accountId FROM dbo.Account WHERE email = N'staff@picklehub.vn');
DECLARE @StaffAcc2 INT = (SELECT accountId FROM dbo.Account WHERE email = N'staff2@picklehub.vn');
DECLARE @StaffAcc3 INT = (SELECT accountId FROM dbo.Account WHERE email = N'staff3@picklehub.vn');
DECLARE @CustAcc1  INT = (SELECT accountId FROM dbo.Account WHERE email = N'an.nguyen@gmail.com');
DECLARE @CustAcc2  INT = (SELECT accountId FROM dbo.Account WHERE email = N'hoa.pham@gmail.com');
DECLARE @CustAcc3  INT = (SELECT accountId FROM dbo.Account WHERE email = N'minh.le@gmail.com');

INSERT INTO dbo.Staff (accountId, fullName, phone, shift) VALUES
  (@StaffAcc1, N'Trần Thị Bình',  '0912000001', N'Morning'),
  (@StaffAcc2, N'Lê Văn Cường',   '0912000002', N'Evening'),
  (@StaffAcc3, N'Nguyễn Minh Đức', NULL,        N'Full day');

INSERT INTO dbo.Customer (accountId, fullName, phone) VALUES
  (@CustAcc1, N'Nguyễn Văn An',  '0901234567'),
  (@CustAcc2, N'Phạm Thị Hoa',   '0907654321'),
  (@CustAcc3, N'Lê Hoàng Minh',  '0908889999');

-- 2. Courts (AVAILABLE, MAINTENANCE, INACTIVE)
INSERT INTO dbo.Court (name, courtType, status, description, imageUrl) VALUES
  (N'Court A1', 'INDOOR',  'AVAILABLE',   N'Sân trong nhà, máy lạnh, đèn LED chuẩn thi đấu', N'https://example.com/courts/a1.jpg'),
  (N'Court A2', 'INDOOR',  'AVAILABLE',   N'Sân trong nhà, mặt sân Acrylic',                 N'https://example.com/courts/a2.jpg'),
  (N'Court B1', 'OUTDOOR', 'AVAILABLE',   N'Sân ngoài trời có mái che',                      N'https://example.com/courts/b1.jpg'),
  (N'Court B2', 'OUTDOOR', 'MAINTENANCE', N'Sân ngoài trời đang bảo trì mặt sân',           N'https://example.com/courts/b2.jpg'),
  (N'Court B3', 'OUTDOOR', 'AVAILABLE',   N'Sân tập ngoài trời (chưa có lịch đặt)',          N'https://example.com/courts/b3.jpg'),
  (N'Court C0', 'INDOOR',  'INACTIVE',    N'Sân cũ đã ngừng hoạt động',                      N'https://example.com/courts/c0.jpg');

-- 3. TimeSlots (06:00 - 22:00, 16 slots) & PriceRules (64 rules)
DECLARE @Hour INT = 6;
WHILE @Hour < 22
BEGIN
  DECLARE @Start TIME(0) = TIMEFROMPARTS(@Hour, 0, 0, 0, 0);
  DECLARE @End   TIME(0) = DATEADD(HOUR, 1, @Start);
  INSERT INTO dbo.TimeSlot (startTime, endTime) VALUES (@Start, @End);
  DECLARE @SlotId INT = SCOPE_IDENTITY();
  DECLARE @Peak DECIMAL(12,2) = CASE WHEN @Hour >= 17 AND @Hour < 21 THEN 50000.00 ELSE 0.00 END;

  INSERT INTO dbo.PriceRule (courtType, slotId, dayType, pricePerSlot) VALUES
    ('INDOOR',  @SlotId, 'WEEKDAY', 150000.00 + @Peak),
    ('INDOOR',  @SlotId, 'WEEKEND', 180000.00 + @Peak),
    ('OUTDOOR', @SlotId, 'WEEKDAY', 100000.00 + @Peak),
    ('OUTDOOR', @SlotId, 'WEEKEND', 130000.00 + @Peak);

  SET @Hour += 1;
END;

-- 4. Promotions (used, expired, unused)
INSERT INTO dbo.Promotion (code, discountPercent, maxDiscount, startDate, endDate, usageLimit, usedCount, status) VALUES
  ('PICKLE10',  10, 50000.00, DATEADD(DAY, -30, @Today), DATEADD(DAY, 60, @Today),  100, 2, 'ACTIVE'),
  ('OPENING20', 20, 80000.00, DATEADD(DAY, -60, @Today), DATEADD(DAY, -31, @Today),  50, 0, 'ACTIVE'),
  ('WELCOME15', 15, 60000.00, DATEADD(DAY, -5, @Today),  DATEADD(DAY, 45, @Today),   50, 0, 'ACTIVE');

-- 5. Bookings, BookingDetails, Payments & Reviews
DECLARE @C1 INT = (SELECT customerId FROM dbo.Customer WHERE phone = '0901234567');
DECLARE @C2 INT = (SELECT customerId FROM dbo.Customer WHERE phone = '0907654321');
DECLARE @C3 INT = (SELECT customerId FROM dbo.Customer WHERE phone = '0908889999');
DECLARE @S1 INT = (SELECT staffId FROM dbo.Staff WHERE phone = '0912000001');
DECLARE @P1 INT = (SELECT promotionId FROM dbo.Promotion WHERE code = 'PICKLE10');

DECLARE @CourtA1 INT = (SELECT courtId FROM dbo.Court WHERE name = N'Court A1');
DECLARE @CourtA2 INT = (SELECT courtId FROM dbo.Court WHERE name = N'Court A2');
DECLARE @CourtB1 INT = (SELECT courtId FROM dbo.Court WHERE name = N'Court B1');

DECLARE @Slot08 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '08:00:00');
DECLARE @Slot09 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '09:00:00');
DECLARE @Slot11 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '11:00:00');
DECLARE @Slot12 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '12:00:00');
DECLARE @Slot18 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '18:00:00');
DECLARE @Slot19 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '19:00:00');
DECLARE @Slot20 INT = (SELECT slotId FROM dbo.TimeSlot WHERE startTime = '20:00:00');

-- B1: COMPLETED ONLINE booking with Review (BR05)
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt)
VALUES (@C1, DATEADD(DAY, -7, @Today), 'ONLINE', 400000.00, 0.00, 'COMPLETED', DATEADD(DAY, -8, @Now));
DECLARE @B1 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B1, @CourtA1, @Slot18, 200000.00),
  (@B1, @CourtA1, @Slot19, 200000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B1, 'VNPAY', 400000.00, 0.00, 'SUCCESS', 'TX100001', DATEADD(DAY, -8, @Now));
INSERT INTO dbo.Review (customerId, courtId, bookingId, rating, comment) VALUES
  (@C1, @CourtA1, @B1, 5, N'Sân sạch đẹp, ánh sáng tốt.');

-- B2: CANCELLED ONLINE booking with 50% refund -> PARTIALLY_REFUNDED
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt)
VALUES (@C1, DATEADD(DAY, -5, @Today), 'ONLINE', 200000.00, 0.00, 'CANCELLED', DATEADD(DAY, -6, @Now));
DECLARE @B2 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B2, @CourtB1, @Slot08, 100000.00),
  (@B2, @CourtB1, @Slot09, 100000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B2, 'MOMO', 200000.00, 100000.00, 'PARTIALLY_REFUNDED', 'TX100002', DATEADD(DAY, -6, @Now));

-- B3: CANCELLED ONLINE booking with 100% refund -> REFUNDED (nets to 0 in UC18)
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt)
VALUES (@C2, DATEADD(DAY, -4, @Today), 'ONLINE', 200000.00, 0.00, 'CANCELLED', DATEADD(DAY, -5, @Now));
DECLARE @B3 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B3, @CourtA2, @Slot20, 200000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B3, 'VNPAY', 200000.00, 200000.00, 'REFUNDED', 'TX100003', DATEADD(DAY, -5, @Now));

-- B4: Multi-court COMPLETED booking (Court A1 + Court B1) to verify UC18 C4 split + lowest courtId remainder
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, promotionId, status, createdAt)
VALUES (@C3, DATEADD(DAY, -2, @Today), 'ONLINE', 250000.00, 25000.00, @P1, 'COMPLETED', DATEADD(DAY, -3, @Now));
DECLARE @B4 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B4, @CourtA1, @Slot12, 150000.00),
  (@B4, @CourtB1, @Slot12, 100000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B4, 'VNPAY', 225000.00, 1.00, 'PARTIALLY_REFUNDED', 'TX100004', DATEADD(DAY, -3, @Now));

-- B5: WALK_IN CONFIRMED/COMPLETED booking handled by Staff (CASH)
INSERT INTO dbo.Booking (customerId, staffId, playDate, channel, totalAmount, discountAmount, status, createdAt, guestName, guestPhone)
VALUES (NULL, @S1, DATEADD(DAY, -1, @Today), 'WALK_IN', 150000.00, 0.00, 'COMPLETED', DATEADD(DAY, -1, @Now), N'Khách vãng lai', '0988000100');
DECLARE @B5 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B5, @CourtA2, @Slot09, 150000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B5, 'CASH', 150000.00, 0.00, 'SUCCESS', NULL, DATEADD(DAY, -1, @Now));

-- B6: CHECKED_IN booking today (Staff front-desk demo + UC18 C5 occupancy)
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, promotionId, status, createdAt)
VALUES (@C2, @Today, 'ONLINE', 130000.00, 13000.00, @P1, 'CHECKED_IN', DATEADD(DAY, -1, @Now));
DECLARE @B6 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B6, @CourtB1, @Slot18, 130000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B6, 'MOMO', 117000.00, 0.00, 'SUCCESS', 'TX100006', DATEADD(DAY, -1, @Now));

-- B7: Future CONFIRMED booking on Court A2 (blocks Court A2 soft delete under BR09)
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt)
VALUES (@C1, DATEADD(DAY, 2, @Today), 'ONLINE', 400000.00, 0.00, 'CONFIRMED', @Now);
DECLARE @B7 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B7, @CourtA2, @Slot19, 200000.00),
  (@B7, @CourtA2, @Slot20, 200000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B7, 'VNPAY', 400000.00, 0.00, 'SUCCESS', 'TX100007', @Now);

-- B8: EXPIRED + FAILED payment and NO_SHOW booking (excluded from UC18 revenue/occupancy)
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt, holdExpiresAt)
VALUES (@C3, DATEADD(DAY, -3, @Today), 'ONLINE', 150000.00, 0.00, 'EXPIRED', DATEADD(DAY, -4, @Now), NULL);
DECLARE @B8 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B8, @CourtA1, @Slot11, 150000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B8, 'VNPAY', 150000.00, 0.00, 'FAILED', 'TX100008', NULL);

-- B9: PENDING_PAYMENT booking holding slot for 10 minutes (BR01)
INSERT INTO dbo.Booking (customerId, playDate, channel, totalAmount, discountAmount, status, createdAt, holdExpiresAt)
VALUES (@C3, DATEADD(DAY, 3, @Today), 'ONLINE', 150000.00, 0.00, 'PENDING_PAYMENT', @Now, DATEADD(MINUTE, 10, @Now));
DECLARE @B9 INT = SCOPE_IDENTITY();
INSERT INTO dbo.BookingDetail (bookingId, courtId, slotId, price) VALUES
  (@B9, @CourtA1, @Slot11, 150000.00);
INSERT INTO dbo.Payment (bookingId, method, amount, refundAmount, status, transactionCode, paidAt) VALUES
  (@B9, 'MOMO', 150000.00, 0.00, 'PENDING', NULL, NULL);

COMMIT TRANSACTION;
GO
