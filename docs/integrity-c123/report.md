# Báo cáo C123 — Quyền bảng bất biến và idempotency đồng thời

Ngày triển khai: 28/11/2026

Trạng thái: `COMPLETED` ngày 28/11/2026

## Kết quả local

C123 xử lý hai khoảng trống integrity đã được xác nhận mà không sửa dữ liệu tài chính hoặc thay
đổi phép tính lãi:

1. Thu hồi toàn bộ quyền bảng rồi chỉ cấp lại `SELECT` cho `authenticated` trên ba ledger
   append-only `loan_term_corrections`, `loan_settlement_reversals` và
   `legacy_loan_onboardings`. `anon` không còn quyền; `service_role` giữ nguyên để Server Actions và
   Google Sync tiếp tục chạy. Default privileges của `postgres` không còn tự cấp bảng mới cho
   `anon`/`authenticated`.
2. Thêm advisory transaction lock theo cặp `operation:idempotency_key` trước lần đọc replay đầu
   tiên của năm RPC có race trước row lock: `create_loan`, `correct_loan_terms`,
   `onboard_legacy_loan`, `record_expense` và `reverse_transaction`. Request cùng key được tuần tự
   hóa; request thứ hai đọc lại kết quả đã commit. Request khác key vẫn chạy độc lập và validation
   conflict hiện hữu được giữ nguyên.
3. Helper khóa nằm trong schema `private`, không cấp `EXECUTE` cho `public`, `anon` hoặc
   `authenticated`. Migration fail-closed nếu định nghĩa RPC không còn chứa validation key được
   kỳ vọng.

## Bằng chứng quyền

Catalog local và schema dump read-only của Production trước migration cùng cho thấy đúng ba bảng
phát sinh quyền rộng:

| Bảng | `anon` trước | `authenticated` trước | Sau C123 |
| --- | --- | --- | --- |
| `legacy_loan_onboardings` | `ALL` | `ALL` | `anon`: none; `authenticated`: `SELECT` |
| `loan_settlement_reversals` | `ALL` | `SELECT` | `anon`: none; `authenticated`: `SELECT` |
| `loan_term_corrections` | `ALL` | `ALL` | `anon`: none; `authenticated`: `SELECT` |

RLS và immutable row trigger đã có nhưng không chặn `TRUNCATE`; vì vậy thu hồi capability ở ACL
là lớp bảo vệ bắt buộc. Sau migration local, catalog trả 0 grant `TRUNCATE`, `TRIGGER`,
`REFERENCES`, `MAINTAIN` cho cả hai role và cả năm RPC đều chứa lời gọi khóa.

## Kiểm thử đồng thời và tài chính

`225_c123_privileges_and_idempotency.test.sql` mở hai kết nối PostgreSQL độc lập bằng `dblink`,
giữ advisory lock ở phiên điều phối để bảo đảm hai request thật sự cùng in-flight rồi mới thả.
34 assertion xác nhận:

- hai lần tạo khoản vay trả cùng loan ID và chỉ có một giao dịch giải ngân;
- hai lần sửa điều khoản trả cùng loan ID và chỉ có một correction ledger;
- hai lần onboarding trả cùng ledger ID, chỉ có một onboarding ledger và đúng hai component;
- hai lần ghi chi phí trả cùng transaction ID, chỉ có một transaction và một expense detail;
- hai lần đảo chi phí trả cùng reversal ID và chỉ có một reversal;
- dư gốc authoritative sau onboarding là chính xác, audit chỉ có một insert cho mỗi ledger;
- quyền đọc cần thiết còn nguyên, capability nguy hiểm và quyền gọi helper đều bị từ chối.

Test chạy lặp vẫn đạt; fixture dùng dữ liệu giả cố định và không chạm dữ liệu remote.
Vì hai session cần commit, test xóa đúng graph UUID giả sau `finish()` bằng quyền postgres test
runner; việc này không tạo API xóa trong ứng dụng và không làm yếu immutable trigger Production.

## Gate local

- `git diff --check`: PASS.
- `pnpm lint`: PASS.
- `pnpm typecheck`: PASS.
- `pnpm test`: `145 PASS / 0 FAIL` (79 web, 20 Google Sync, 11 domain, 35 scripts).
- `pnpm build`: PASS, 19 route.
- `pnpm test:auth`: `6 PASS / 0 FAIL`.
- `supabase test db`: `651 PASS / 30 file`.
- `supabase db lint --local --level warning`: sạch.
- `pnpm test:e2e`: `107 PASS / 18 SKIP / 0 FAIL`, 125 case discovery, 27,6 phút.

CI run đầu `46145238076` trên source `bd6dc30` có shard 2, quality/build, policy và secret scan đạt.
Shard 1 lần đầu bị runner chiếm port Mailpit `54324`; rerun qua migration/db lint/pgTAP 651 nhưng
phát hiện fixture C123 đã commit còn một profile trước Auth integration. Test được bổ sung cleanup
phạm vi UUID giả; chuỗi local giống CI `supabase test db` rồi `AUTH_DATABASE_PREPARED=true
pnpm test:auth` đạt `651 + 6`, không thay migration hay runtime code.

Source chốt `7e594c62057bbcdce66f2f979f7fd4812c73a513` đã push fast-forward. Required CI mới
`46150729582` đạt đủ secret/dependency scan, workflow policy, quality/build, hai shard integration
và required gate. Shard 1 xác nhận pgTAP 651 và Auth integration chạy nối tiếp đều đạt.

## Backup, rollout và rollback

Backup Production `qlv-prod-20261128T123003Z` đã đạt 6 tệp mã hóa, checksum, GCM và SQL-shape;
migration snapshot `20261124100000`. Retention chỉ dry-run, không xóa bản sao lưu.

Trước rollout, remote migration history khớp local đến `20261124100000`; C123 là migration duy
nhất chưa áp. Schema dump Production read-only khớp permission matrix trên. Migration
`20261128130000` sau đó đã áp thành công; cảnh báo cache pg-delta thiếu CA file xuất hiện sau commit
như các release trước, nhưng history remote, db lint public/private và schema dump độc lập đều đạt.
Ba bảng chỉ còn `authenticated:SELECT`, không có grant `anon`; cả năm RPC chứa khóa và helper không
có public grant.

Root Preview create gate đạt lại `107 PASS / 18 SKIP / 0 FAIL` trên 125 ca trong 27,3 phút; upload
guard 255 tệp đạt. Candidate `dpl_99FJVZ1RExU2cBkgQ5EzAH7ErMqk`, immutable
`https://quan-ly-vay-ca-nhan-8x8fm9vwe-ngotuong2105.vercel.app`, đúng project/Preview/Ready/
Functions `sin1`. Root/login/manifest/SW trả 200; Google Sync/notification runner bảo vệ trả 401;
connectivity trả 204/no-store và runtime error log trống. Browser chat không khả dụng; OWNER đã
đăng nhập và xác nhận Auth smoke trên immutable origin. Root resume đạt lại `107 PASS / 18 SKIP /
0 FAIL` trong 27,6 phút, chuyển `tindung-preview.vercel.app` sang đúng candidate; public/CSP/
connectivity hậu kiểm đạt và runtime error/HTTP 500 bằng 0.

Production upload metadata guard đạt 255 tệp. Candidate tạo từ repository root bằng
`--prod --skip-domain`: `dpl_3d4kHuDVC6brikFPe2mV6pUewYqs`, immutable
`https://quan-ly-vay-ca-nhan-44op6pq0t-ngotuong2105.vercel.app`, đúng Production/Ready/Functions
`sin1`. Root/login/manifest/SW trả 200, hai API bảo vệ trả 401, connectivity 204/no-store, CSP nonce
theo request; runtime level-error và HTTP 500 bằng 0. Hai alias Production vẫn trỏ rollback C122
`dpl_5YNAdxrxHVuNkgHMuxF8deBFKmxW` cho đến khi OWNER xác nhận Auth smoke trên immutable URL.
Candidate và rollback sau đó được re-inspect đúng project/target/Ready; runtime error/HTTP 500 vẫn
bằng 0. `vercel promote` thành công. `tindung.vercel.app` và alias mặc định cùng trỏ
`dpl_3d4kHuDVC6brikFPe2mV6pUewYqs`; trên cả hai origin root/login/manifest/SW đạt 200, hai API bảo
vệ đạt 401, connectivity 204/no-store, CSP nonce xoay và không có script unsafe-inline. Runtime
error/HTTP 500 bằng 0 sau promote. OWNER xác nhận Auth smoke trên `tindung.vercel.app`: Tổng quan
tải dữ liệu bình thường, không có cảnh báo kết nối hoặc loading treo. Log hậu Auth tiếp tục không
có level-error/HTTP 500.
C123 hoàn tất; C122 giữ làm rollback và chưa kích hoạt. Checkpoint C124 Auth hardening được đặt
`AWAITING_APPROVAL`, chưa triển khai.

Rollback database không tự động thu hồi các mutation đã commit (C123 không tạo mutation nghiệp vụ).
Nếu cần quay lui ACL/RPC, trước hết rollback web alias về deployment tốt trước đó, sau đó dùng
migration khôi phục định nghĩa năm RPC và grant đã được kiểm duyệt; không dùng `db reset` hay sửa
schema Production trực tiếp. Việc cấp lại capability rộng cho client cần checkpoint phá hủy riêng.

## Rủi ro còn lại

- Advisory lock dùng hash 64-bit; collision lý thuyết chỉ làm hai request khác key chờ nhau trong
  một transaction, không làm sai dữ liệu.
- Test đồng thời dùng PostgreSQL local hai session thật; hành vi network retry của client vẫn phụ
  thuộc timeout bên ngoài nhưng replay database đã được chứng minh.
- Migration không thay đổi lãi, số dư, scheduler, Google Sheets payload hoặc Web Push.

