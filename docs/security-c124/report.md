# Báo cáo C124 — Hardening Auth, session và Server Actions quản trị

Ngày bắt đầu: 29/11/2026

Trạng thái: `IN_PROGRESS`; implementation và toàn bộ gate local đã đạt, rollout remote đang chờ
Required CI/backup theo đúng thứ tự phát hành.

## Kết quả local

C124 bổ sung defense-in-depth cho tài khoản nội bộ mà không thay đổi credential hoặc dữ liệu thật:

1. Mật khẩu mới/tạm/đổi phải dài 12–128 ký tự, chấp nhận passphrase, Unicode và ký hiệu; chỉ chặn
   ký tự điều khiển ASCII. Không áp quy tắc thành phần dễ làm người dùng chọn mật khẩu yếu.
2. Đổi mật khẩu trong ứng dụng bắt buộc nhập lại mật khẩu hiện tại. Server Action tự xác thực lại
   đúng tài khoản trước khi gọi Admin API; lỗi tài khoản/mật khẩu dùng thông báo chung, không log
   password, token hoặc cookie.
3. Tài khoản có `must_change_password=true` hoặc profile bị vô hiệu hóa mất quyền ứng dụng ngay tại
   lớp database, kể cả session đã phát hành trước đó. Profile của chính tài khoản vẫn đọc được để
   middleware/UI điều hướng tới luồng đổi mật khẩu.
4. Server Actions giữ kiểm tra same-origin mặc định của Next.js và giới hạn body 64 KiB. Không mở
   `allowedOrigins`; validation, quyền OWNER, cache invalidation và audit redaction hiện hữu được giữ.
5. Auth local bật minimum password length 12 và secure password change. Public signup/anonymous
   vẫn tắt, refresh-token rotation/reuse và rate limit đăng nhập giữ nguyên.

Không phát hiện P0/P1 Auth mới. Migration chỉ thay định nghĩa helper quyền `private.current_app_role()`;
không sửa dữ liệu, phép tính lãi, số dư, scheduler, Google Sheets hoặc Web Push.

## Ma trận cấu hình Auth

Inventory read-only dùng project Production `hmfxnstrqfqpvsgfmjmd` đang `ACTIVE_HEALTHY`:

| Hạng mục | Remote trước C124 | Source C124 | Quyết định |
| --- | --- | --- | --- |
| Public signup | Tắt | Tắt | Giữ nguyên |
| Anonymous signup | Tắt | Tắt | Giữ nguyên |
| Refresh rotation/reuse | Bật / 10 giây | Bật / 10 giây | Giữ nguyên |
| Login rate limit | 30 / 5 phút / IP | 30 / 5 phút / IP | Giữ nguyên |
| Minimum password | 6 | 12 | Thay đổi có chủ đích |
| Secure password change | Tắt | Bật | Thay đổi có chủ đích |

Remote còn drift ngoài phạm vi ở SMS confirmation, database pool và Storage analytics/image
transformation. C124 không được push toàn bộ `supabase/config.toml`; rollout chỉ được phép cập nhật
đúng hai khóa Auth đã nêu bằng cấu hình tối thiểu cô lập và phải diff lại trước/sau.

URL redirect/allowlist và provider hiện hữu không được mở rộng. C124 không bật CAPTCHA: ứng dụng
nội bộ, public signup đã tắt, login đã có giới hạn theo IP và chưa có bằng chứng abuse đủ để chấp
nhận rủi ro vận hành/lockout của CAPTCHA. Cũng không thêm session timebox/inactivity vì sẽ làm gián
đoạn người dùng mà không giải quyết khoảng trống đã xác nhận; quyền dữ liệu nay được kiểm lại ở DB
trên mọi request.

## Kiểm chứng session và đổi mật khẩu

- Unit test phủ biên 12/128, passphrase/Unicode/ký hiệu, control character và thông báo 429 chung.
- Auth integration chứng minh session đã phát hành bị mất quyền đọc dữ liệu ngay sau khi profile
  chuyển sang `must_change_password=true`, đồng thời profile của chính user vẫn đọc được.
- E2E C114 chứng minh mật khẩu hiện tại sai bị từ chối trước khi mật khẩu đúng hoàn tất đổi mật khẩu;
  recovery generation/marker và mật khẩu cũ bị vô hiệu vẫn hoạt động.
- pgTAP C124 phủ ba trạng thái active-ready, active-pending-reset và inactive; role ứng dụng chỉ
  được cấp cho active-ready.
- Fixture pgTAP cũ nay khai báo rõ `must_change_password=false`, tránh vô tình dựa vào default.

## Gate local

- `git diff --check`: PASS.
- `pnpm lint`: PASS.
- `pnpm typecheck`: PASS.
- `pnpm test`: `149 PASS / 0 FAIL` (83 web, 20 Google Sync, 11 domain, 35 scripts).
- `pnpm build`: PASS, 19 route.
- `pnpm test:auth`: `6 PASS / 0 FAIL`.
- `supabase db lint --local --level warning --schema public --schema private`: sạch.
- `supabase test db`: `664 PASS / 31 file` sau `supabase db reset` local sạch. Lượt đầu thất bại do
  fixture OWNER còn từ phiên local trước, không phải lỗi migration; reset rồi chạy lại đạt.
- Targeted C114 E2E: `2 PASS / 0 FAIL`.
- `pnpm test:e2e`: `107 PASS / 18 SKIP / 0 FAIL`, 125 case discovery, retries 0.
- `pnpm ci:validate`: PASS.
- `pnpm audit --prod`: 0 advisory. Full audit còn 1 moderate `minimatch` trong ESLint dev tooling,
  0 high/critical; đây là residual đã biết từ C121, không nằm trong runtime Production.
- Gitleaks trên source web, test, Supabase và các tài liệu thay đổi C124: sạch. Scan toàn thư mục
  `docs` chỉ báo false positive lịch sử tại `docs/design-c92/reference-manifest.json`, tệp không đổi
  trong C124 và nội dung là chuỗi manifest thiết kế, không phải credential.

## Rollout và rollback

Thứ tự bắt buộc: commit/push source → Required CI đúng SHA → backup Production mã hóa → kiểm
migration parity → áp duy nhất migration C124 → diff/push đúng hai khóa Auth → hậu kiểm database và
Auth config → root Preview pipeline → Auth smoke immutable → chuyển stable Preview → Production
candidate/Auth smoke → promote/hậu kiểm alias.

Migration rollback phải khôi phục định nghĩa `private.current_app_role()` trước C124; không cần sửa
dữ liệu. Nếu web/Auth config có sự cố, trả alias về C123 trước, giữ database gate fail-closed và chỉ
hạ minimum password/secure-change bằng một thay đổi cấu hình đã diff riêng. Không dùng `db reset`
hoặc sửa Production trực tiếp.

## Chưa kiểm chứng

- Required CI trên commit C124, backup mới, migration/config Production và parity hậu kiểm.
- Auth smoke trên immutable Preview, stable Preview, Production candidate và alias Production.
- Runtime error/HTTP 500 sau mỗi lần chuyển alias.
- Không cố tình reset/vô hiệu hóa tài khoản thật; hành vi này được chứng minh bằng Supabase local với
  dữ liệu giả. Không có MFA/SSO, tạo tài khoản, đổi credential thật hoặc thay identity architecture
  trong phạm vi C124.
