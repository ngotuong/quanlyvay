# Báo cáo C124 — Hardening Auth, session và Server Actions quản trị

Ngày bắt đầu: 29/11/2026

Trạng thái: `COMPLETED` ngày 29/11/2026; implementation, gate local/CI, backup, database/Auth
remote, stable Preview và Production đạt. OWNER xác nhận Auth trên immutable và alias chính.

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

### Bằng chứng rollout hiện tại

- Source `2511ee960a745af40734be1f8eb6228164cbb44f` đã push. Required CI `46222500053` đạt đủ
  quality/build, workflow policy, dependency/full-history secret scan, hai shard tích hợp và gate
  tổng hợp.
- Backup `qlv-prod-20261129T042140Z`: 6 tệp mã hóa, checksum và SQL-shape đạt; migration snapshot
  `20261128130000`. Retention chỉ dry-run, không xóa backup.
- Dry-run remote chỉ liệt kê `20261128170000_c124_auth_hardening.sql`. Migration đã áp; history
  remote khớp, db lint `public/private` sạch và schema dump độc lập có đủ `p.is_active` cùng
  `not p.must_change_password`. Cảnh báo cache pg-delta thiếu CA xuất hiện sau commit; ba hậu kiểm
  độc lập xác nhận transaction đã hoàn tất.
- Config tối thiểu trước push chỉ có 2 `update` được khai báo và 9 `remote_only`. Push cập nhật đúng
  `auth.minimum_password_length=12` và `auth.email.secure_password_change=true`; hậu kiểm có
  `update=0`, 9 thuộc tính ngoài phạm vi giữ nguyên. Token chỉ được truyền trong biến môi trường của
  tiến trình; không in hoặc ghi vào repository.
- Root Preview gate đạt `107 PASS / 18 SKIP / 0 FAIL` trong 27,4 phút; upload guard 256 tệp.
  Candidate `dpl_HRS543VmpULX4yh6KZN88mzgByHx`, immutable
  `https://quan-ly-vay-ca-nhan-388q5vt64-ngotuong2105.vercel.app`, đúng project/Preview/Ready/
  Functions `sin1`. Root/login/manifest/SW trả 200; Google Sync/notification runner trả 401;
  connectivity 204/no-store; CSP có trên route động. Runtime pre-Auth không có level-error hoặc
  HTTP 500. OWNER xác nhận Auth smoke trên immutable Preview; runtime hậu Auth sạch. Root resume
  đạt `107 PASS / 18 SKIP / 0 FAIL` trong 27,6 phút và chuyển stable Preview sang đúng candidate.
  Hậu kiểm alias đạt root/login/manifest/SW 200, hai API bảo vệ 401, connectivity 204/no-store,
  CSP nonce xoay và runtime level-error/HTTP 500 bằng 0.
- Production candidate `dpl_DkfXoQXPgfSN91FUeTZK2QgLgKGF`, immutable
  `https://quan-ly-vay-ca-nhan-e2mre2ggh-ngotuong2105.vercel.app`, được tạo từ repository root
  bằng `--prod --skip-domain`; upload guard 256 tệp. Candidate đúng project/Production/Ready/
  Functions `sin1`; root/login/manifest/SW 200, hai API bảo vệ 401, connectivity 204/no-store,
  CSP nonce xoay và không có `script-src 'unsafe-inline'`. Runtime pre-Auth không có level-error
  hoặc HTTP 500. Hai alias Production vẫn trỏ rollback C123
  `dpl_3d4kHuDVC6brikFPe2mV6pUewYqs`.
- OWNER xác nhận Auth smoke immutable Production ngày 29/11/2026. Runtime hậu Auth không có
  level-error/HTTP 500; Required CI được đọc lại và vẫn success trên đúng SHA `2511ee9`.
  Candidate và rollback C123 đều được re-inspect Production/Ready/Functions `sin1`; project ID và
  Root Directory khớp trước khi `vercel promote` exit 0.
- Sau promote, `tindung.vercel.app` và `quan-ly-vay-ca-nhan-ngotuong2105.vercel.app` cùng trỏ
  `dpl_DkfXoQXPgfSN91FUeTZK2QgLgKGF`. Trên từng alias: root/login/manifest/SW 200, hai API
  bảo vệ 401, connectivity 204/marker/no-store/no-cookie, CSP nonce xoay/no script unsafe-inline.
  Runtime hậu promote không có level-error/HTTP 500. Chưa cần rollback; C123 giữ nguyên.
  Công cụ browser trả `Local browser access is unavailable for this chat`; OWNER đã kiểm trực tiếp
  và xác nhận Auth alias chính ngày 29/11/2026. Log hậu Auth level-error/HTTP 500 bằng 0; hai alias
  được re-inspect và vẫn đúng C124/Production/Ready. Không ghi dữ liệu QA vào tài khoản vận hành.
  Hồ sơ hoàn tất chỉ đổi tài liệu; diff-check đạt. C125 ở trạng thái chờ duyệt, chưa triển khai.

## Giới hạn kiểm chứng và rủi ro còn lại

- Auth immutable và alias chính dựa trên xác nhận trực tiếp của OWNER; công cụ browser không khả
  dụng nên không tuyên bố agent đã tự kiểm console. Alias mặc định đạt public/provenance/CSP/runtime,
  chưa có Auth smoke riêng tại origin này; cùng deployment đã đạt Auth immutable và alias chính.
- Không cố tình reset/vô hiệu hóa tài khoản thật; hành vi này được chứng minh bằng Supabase local với
  dữ liệu giả. Không có MFA/SSO, tạo tài khoản, đổi credential thật hoặc thay identity architecture
  trong phạm vi C124.
