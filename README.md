# PickleHub – Website đặt sân Pickleball (đồ án IS201)

> **Phiên bản 2.0 (27/11/2026)** – cập nhật theo bản phân công 22/11 (xem mục 4 "Thay đổi so với bản 1").

Ứng dụng web đầy đủ 18 use case của báo cáo, viết bằng **Node.js thuần + SQLite có sẵn trong Node**.
Không cần `npm install`, không cần cài MySQL / SQL Server.

## 1. Chạy ứng dụng

1. Cài **Node.js 22 LTS hoặc 24 LTS** (https://nodejs.org). Kiểm tra: `node -v` phải từ **v22.13** trở lên.
2. Mở terminal trong thư mục `picklehub`, chạy:

   ```
   npm start
   ```

3. Mở trình duyệt: http://localhost:3000

Lần chạy đầu tự tạo `data/picklehub.db` với dữ liệu mẫu: 4 sân, 16 khung giờ 06:00–22:00, bảng giá, 2 mã khuyến mãi
và khoảng 20 booking mẫu (ngày tính theo ngày tạo database).
Muốn làm lại dữ liệu từ đầu (nên làm trước buổi demo): tắt server (Ctrl+C), chạy `npm run reset-db`, rồi `npm start`.

### Tài khoản mẫu

| Vai trò | Email | Mật khẩu |
|---|---|---|
| Customer | an.nguyen@gmail.com | Customer@123 |
| Customer | hoa.pham@gmail.com | Customer@123 |
| Staff | staff@picklehub.vn | Staff@123 |
| Staff (bị khóa) | staff2@picklehub.vn | Staff@123 |
| Owner | owner@picklehub.vn | Owner@123 |

Mã khuyến mãi: `PICKLE10` (giảm 10%, tối đa 50.000 ₫). `OPENING20` đã hết hạn (để demo lỗi).

## 2. Chức năng theo use case

| UC | Chức năng | Đường dẫn | Vai trò |
|---|---|---|---|
| UC01 | Đăng ký | /register | Guest |
| UC02 | Đăng nhập (email, SĐT hoặc username), chuyển trang theo role | /sign-in | Tất cả |
| UC03 | Quên mật khẩu bằng OTP (không cần đăng nhập) | /forgot-password | Customer, Staff, Owner |
| UC04 | Hồ sơ, đổi mật khẩu | /profile | Customer |
| UC05 | Tìm sân theo ngày, khung giờ, loại sân | /courts | Guest |
| UC06 | Lưới lịch trống sân × khung giờ, giá theo ngày thường/cuối tuần | /availability | Guest |
| UC07 | Chọn nhiều slot → xác nhận, nhập mã khuyến mãi | /availability → /book | Customer |
| UC08 | Thanh toán qua cổng **giả lập** VNPay/MoMo (bấm thành công/thất bại) | /pay/:id | Customer |
| UC09 | Hủy toàn bộ booking, tính tiền hoàn (BR03) | /my-bookings → Cancel · /front-desk → Cancel (walk-in) | Customer (ONLINE), Staff (WALK_IN) |
| UC10 | Lịch sử đặt sân, lọc theo trạng thái | /my-bookings | Customer |
| UC11 | Đánh giá sân sau khi chơi | /my-bookings → Review | Customer |
| UC12 | Quầy lễ tân: tìm booking, check-in | /front-desk | Staff |
| UC13 | Đặt sân tại quầy, thu tiền mặt | /front-desk/walk-in | Staff |
| UC14 | Thêm / sửa / xóa sân | /admin/courts | Owner |
| UC15 | Khung giờ và bảng giá | /admin/prices | Owner |
| UC16 | Mã khuyến mãi | /admin/promotions | Owner |
| UC17 | Tài khoản nhân viên, khóa/mở | /admin/staff | Owner |
| UC18 | Báo cáo doanh thu, tỉ lệ lấp đầy, xuất Excel (.xlsx) hoặc CSV | /admin/reports | Owner |

Business rule BR01–BR10 nằm trong `core/config.js` và được áp dụng ở các model / module tương ứng
(giữ chỗ 10 phút theo holdExpiresAt, chống đặt trùng trong transaction có khóa, hoàn tiền 100% / 50% / không hủy, check-in, đánh giá mỗi sân một lần, khuyến mãi, mật khẩu & OTP dạng hash dùng một lần, sân bảo trì, không xóa sân/khung giờ đang có booking, callback thanh toán idempotent và hoàn tiền khi thanh toán đến muộn).

### Chế độ demo

`core/config.js` có `DEMO_MODE: true` để tiện demo với giảng viên:

- Mã OTP hiện luôn trên màn hình (không gửi email thật; email chỉ in ra terminal).
- Nhân viên check-in được bất kỳ lúc nào trong ngày chơi (không bắt đúng khung 15 phút của BR04).

Đặt `PICKLEHUB_DEMO_MODE=false` để áp dụng đúng cửa sổ check-in. Reset mật khẩu chỉ dùng trong chế độ demo cho tới khi có dịch vụ gửi email thật.

### Gợi ý kịch bản demo (khoảng 5 phút)

1. Customer `an.nguyen@gmail.com`: Book a court → chọn 2 ô ngày mai → Continue → nhập `PICKLE10` → Confirm & pay → chọn MoMo → bấm "Cancel / fail payment" (thất bại) → Pay now lại → "Confirm payment" → My bookings thấy CONFIRMED.
2. Ở My bookings: hủy booking ngày kia (hoàn 100%), đánh giá một booking COMPLETED.
3. Staff `staff@picklehub.vn`: Front desk → Check in booking hôm nay → tạo Walk-in booking.
4. Owner `owner@picklehub.vn`: thêm sân, sửa giá, thêm mã khuyến mãi, khóa nhân viên, xem Reports và xuất Excel.

## 3. Cấu trúc (theo mô hình Boundary – Control – Entity của báo cáo)

```
server.js            khởi động server, nạp 4 module
core/web.js          router mini (app.get / app.post), session, đọc form
core/db.js           kết nối SQLite: db.prepare(sql).get/all/run, db.transaction(fn)
core/auth.js         băm mật khẩu (scrypt), requireLogin, requireRole('OWNER')
core/config.js       hằng số business rule + DEMO_MODE
core/time.js         xử lý ngày giờ
core/view.js         layout chung, esc(), vnd(), field(), select(), badge()
core/emailService.js boundary EmailService (in ra terminal)
models/              lớp Entity: Account, Customer, Staff, Court, Pricing (TimeSlot + PriceRule),
                     Booking (+ BookingDetail, chuyển trạng thái tự động), Payment, Promotion, Review
modules/p1_account.js  UC01–UC04   (…UI = boundary, …Controller = control)
modules/p2_browse.js   UC05, UC06, UC10, UC11
modules/p3_booking.js  UC07, UC08, UC09, UC12, UC13
modules/p4_admin.js    UC14–UC18
db/schema.sql        mô hình quan hệ (mục 3.6 của báo cáo)
db/seed.js           dữ liệu mẫu
public/style.css     giao diện
```

Tên bảng, tên cột trùng đúng với Entity class diagram (Account, Customer, Court, Booking, …) theo bản phân công 22/11.
Trạng thái Booking chuyển theo state diagram: PENDING_PAYMENT → CONFIRMED → CHECKED_IN → COMPLETED,
nhánh phụ EXPIRED (quá 10 phút chưa thanh toán), CANCELLED, NO_SHOW (xử lý trong `models/Booking.js → refreshStatuses`).

## 4. Kiểm thử tự động

```
npm test
```

Bộ test chạy server thật trên SQLite tạm, dùng HTTP để kiểm tra UC01–UC18, BR01–BR10 và phân quyền.
Database demo trong `data/` không bị ảnh hưởng. Số ca và kết quả thực tế được in khi chạy `npm test`.

### Database

Ứng dụng dùng `db/schema.sql` và `db/seed.js` cho SQLite. Khi mở database SQLite cũ của PickleHub 2.0,
ứng dụng giữ lại bản ghi hiện có và cập nhật bảng Staff để hỗ trợ số điện thoại tùy chọn.
`npm run reset-db` xóa dữ liệu demo và chỉ dành cho trường hợp muốn làm mới dữ liệu.

Để kiểm tra thiết kế trên SQL Server, chạy `db/sqlserver_schema.sql` rồi `db/sqlserver_seed.sql` trong
một database kiểm thử riêng. Script schema tạo lại các bảng PickleHub. Ứng dụng web dùng SQLite khi chạy.

## 5. Thay đổi so với bản 1 (theo bản phân công 22/11)

| Phần | Bản 1 | Bản 2 |
|---|---|---|
| Account | `otpCode`, `otpExpiredAt` lưu OTP thô; email = username | `passwordResetOtpHash`, `passwordResetExpiresAt` (OTP lưu hash, dùng một lần); thêm `email` duy nhất cho mọi role |
| Customer | có `email` | bỏ `email` (lấy từ Account) |
| Booking | — | thêm `playDate`, `holdExpiresAt`; `promotionId` nullable |
| BookingDetail | có `playDate` | bỏ `playDate` (ngày ở Booking) |
| Payment | hoàn tiền = dòng âm REFUNDED | `refundAmount` trên chính Payment; trạng thái `PARTIALLY_REFUNDED` / `REFUNDED` |
| Review | 1 review / booking | 1 review / (bookingId, courtId) |
| UC03 | chỉ Customer | Customer, Staff, Owner; chỉ khi chưa đăng nhập |
| UC09 | chỉ Customer | Customer hủy ONLINE; Staff hủy WALK_IN tại quầy, hoàn tiền mặt |
| BR02 | kiểm tra trong transaction thường | `BEGIN IMMEDIATE` (khóa ghi) – hai giao dịch đồng thời không chiếm cùng slot |
| BR10 | — | callback idempotent theo `transactionCode`; thanh toán thành công sau khi EXPIRED → hoàn toàn bộ, booking vẫn EXPIRED |
| UC18 | doanh thu = tổng các dòng Payment | doanh thu ròng = `amount − refundAmount`; số liệu sân theo `Booking.playDate` |

Database bản 1 không dùng được với bản 2: lần đầu chạy bản 2 sẽ tự tạo `data/picklehub.db` mới.
