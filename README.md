# LootFast Landing Page

Landing page tiếng Việt, HTML/CSS/JavaScript tĩnh, không cần cài dependency hoặc build. Trang chủ không gọi API. Chỉ trang `/delete-account` gọi API LootFast để gửi yêu cầu xóa tài khoản.

## Xem tại máy

Link nội bộ dùng URL không đuôi (`/privacy`, `/terms`, `/delete-account`) theo `cleanUrls` của Vercel. `python3 -m http.server` không hiểu kiểu URL này, nên dùng một server có hỗ trợ:

```sh
npx serve .
```

Hoặc vẫn dùng `python3 -m http.server 4173` và mở trực tiếp `/privacy.html`, `/terms.html`, `/delete-account.html`.

## Deploy Vercel

Import repo `PEXE-LOOTFAST/LootFast-LandingPage`. Chọn framework `Other`, root directory `.`; không đặt build command; output directory `.`. Deploy.

## Trang cho Google Play

| URL | File | Dùng cho |
| --- | --- | --- |
| `/privacy` | `privacy.html` | Chính sách bảo mật (Play Console, liên kết trong app) |
| `/terms` | `terms.html` | Điều khoản sử dụng |
| `/delete-account` | `delete-account.html` | Yêu cầu xóa tài khoản (Play Console, liên kết trong app) |

- Nội dung chính sách đồng bộ với bản tóm tắt trong app (`LootFast-mobile-FE/src/features/support/constants/privacy-policy.ts`). Sửa ý chính ở một bên thì sửa cả bên kia, đổi ngày hiệu lực và `PRIVACY_POLICY_VERSION`.
- Bảng dữ liệu bị xóa/giữ ẩn danh ở `/delete-account` khớp `AccountAnonymizer` ở backend.
- Địa chỉ API nằm duy nhất ở `API_BASE_URL` đầu `app.js`. Backend phải cho phép origin của trang (ví dụ `https://lootfast.id.vn`) trong `CORS_ALLOWED_ORIGINS`, nếu không form sẽ báo lỗi kết nối.
- Form xóa: gửi email → `POST /public/account-deletion/otp` (luôn 202, không lộ email có tài khoản hay không) → nhập mã → `POST /public/account-deletion/requests`. Máy chủ Render có thể mất khoảng 2 phút để khởi động: trang hiện "Đang kết nối máy chủ…", chờ tối đa 150 giây rồi cho thử lại.

## Mua gói nâng cấp (`/upgrade`)

`upgrade.html` + `upgrade.js`: đăng nhập bằng email/mật khẩu → chọn gói đang mở bán → đồng ý điều khoản → thanh toán VNPAY. Gói Premium và gói Người bán Cao cấp chỉ bán ở đây; ứng dụng Android không bán và **không được** liên kết hay nhắc tới trang này (chính sách thanh toán của Google Play). Vì vậy trang không có trong menu hay footer của các trang khác.

Luồng: `POST /auth/signin` → `GET /premium/plans?audience=` và `GET /premium/me/benefits?audience=` → `POST /premium/orders` (header `Idempotency-Key`) → `POST /premium/orders/{id}/payment-attempts` → chuyển sang `paymentUrl` của VNPAY → VNPAY về `GET /payments/vnpay/return` ở backend → backend chuyển về `/upgrade?orderId=…` → trang đọc `GET /premium/orders/{id}` cho tới khi IPN xác nhận. Trang không tự ghi nhận thanh toán; token chỉ lưu trong `sessionStorage` của tab.

Cấu hình cần có ở backend:

- `CORS_ALLOWED_ORIGINS` có `https://lootfast.id.vn`.
- `VNPAY_ENABLED=true` cùng `VNPAY_TMN_CODE`, `VNPAY_HASH_SECRET`, `VNPAY_PAYMENT_URL` của môi trường thật.
- `VNPAY_RETURN_URL=https://<backend>/api/v1/payments/vnpay/return`; URL IPN `https://<backend>/api/v1/payments/vnpay/ipn` khai báo trong cổng merchant VNPAY.
- `VNPAY_FE_RESULT_URL=https://lootfast.id.vn/upgrade` (URL cố định, không query).
- Admin công bố gói (`/admin/premium/plans`) gắn với phiên bản Điều khoản đang hiệu lực; chưa có gói thì trang báo "chưa mở bán".

Chưa hỗ trợ đăng nhập Google trên trang này; người chỉ dùng Google phải đặt mật khẩu trước.

## Trước khi công bố

- Cập nhật link tải app thật và trạng thái phát hành tại `#download`, CTA và FAQ trong `index.html`.
- Khi có domain chính thức, thêm canonical, og:url và đổi og:image thành URL tuyệt đối tại domain đó.
- Chủ dự án duyệt nội dung chính sách, điều khoản và trang xóa tài khoản trước khi khai báo trên Play Console.
- Chỉ dùng số liệu, đánh giá và ảnh giao diện đã xác minh. Hình món ăn hiện là minh họa.

## Cấu trúc

- `index.html`: nội dung và SEO
- `privacy.html`, `terms.html`, `delete-account.html`: trang pháp lý và yêu cầu xóa tài khoản
- `upgrade.html`, `upgrade.js`: mua gói nâng cấp qua VNPAY (dùng `API_BASE_URL` của `app.js`)
- `style.css`: giao diện responsive, trạng thái focus, reduced motion
- `app.js`: menu di động, hiệu ứng xuất hiện, đánh dấu mục đang đọc, năm bản quyền, form xóa tài khoản
- `404.html`: trang lỗi
- `assets/`: ảnh (`food.jpg` gốc cho og:image, `food-800.webp`/`food-1400.webp` cho hero) và favicon
- `vercel.json`: cấu hình web tĩnh

Ảnh minh họa: https://images.unsplash.com/photo-1547592180-85f173990554. Font Be Vietnam Pro tải từ Google Fonts. Biểu tượng thương hiệu trên web là wordmark và dấu mũi tên tạm dựng, cần đối chiếu bộ nhận diện chính thức. Các thẻ "Suất ăn cuối ngày" / "Đã đặt giữ" ở hero là giao diện minh họa, nên thay bằng ảnh chụp ứng dụng thật khi có.
