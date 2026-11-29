# C126 — Backup nhất quán và restore rehearsal local

Trạng thái: `COMPLETED` local ngày 29/11/2026, theo phê duyệt trực tiếp của OWNER.
Source nền: `1f1a30d`; database schema ứng dụng đến migration `20261128170000`.

## Kết quả

Đã có engine candidate tạo một full plain dump cho Auth/app/migrations, mã hóa stream và publish
manifest sau gate. Rehearsal trên schema thực hiện hành với dữ liệu hoàn toàn giả chứng minh dump
và metadata giữ snapshot cũ dù password/profile reset generation cùng migration history thay đổi
trong lúc `pg_dump` còn giữ `backend_xmin`.

**Chưa rollout vận hành.** LaunchAgent gọi file script trực tiếp trong checkout. Để tuân thủ phạm vi
local và giữ lịch thật nguyên vẹn, C126 dựng engine riêng thay vì đổi entrypoint đang được gọi tự
động. `scripts/production-backup.mjs`, wrapper và plist không thay đổi. C125-01 đã xử lý ở candidate
local, vẫn còn rủi ro trong lịch backup thật đến khi được duyệt triển khai vận hành riêng.

## Thiết kế và file

- `scripts/lib/consistent-backup.mjs`: một invocation `pg_dump` full, schema filter bốn schema,
  quote identifiers, giữ OWNER/ACL (không `--no-owner`/`--no-privileges`). Engine chỉ nhận transport
  từ caller; không tự đọc Keychain, linked config hoặc gọi remote.
- `migrationVersion` và row counts lấy từ COPY records trong dump đã hoàn tất/GCM hợp lệ, không
  dùng `migration list` đọc sau snapshot. `createdAt` là thời điểm bắt đầu, bảo thủ cho RPO.
- Ciphertext dùng QLVBAK01/AES-256-GCM cũ. Manifest V1 có một file, thêm `dumpLayout` để phân biệt
  layout mới. Publication bằng rename từ partial sau GCM/SQL-shape/checksum/project checks; không
  ghi đè backup hoàn chỉnh. Mọi failure dừng subprocess rồi chỉ dọn partial của invocation đó.
- Stderr subprocess không được đưa ra log để tránh lộ connection/secret. Timeout mặc định120s;
  verification tối đa256MiB trong RAM. Không có plaintext trên đĩa; dump SQL và kết quả decrypt có
  thể ở bộ nhớ tiến trình trong verification/rehearsal.
- `scripts/consistent-backup.test.mjs`: sáu regression về metadata, schema/trailer/COPY/error
  contamination, encrypt/publish, preservation, timeout/missing executable, GCM tamper và stderr.
- `scripts/backup-consistency.integration.mjs`: opt-in local, kiểm project label trước tạo DB;
  không dùng URL/linked credentials. Source schema lấy từ project test C20; toàn bộ hàng được tạo
  trong hai DB mới, không copy data từ DB hiện hữu.
- `docs/BACKUP_RESTORE.md`: phân biệt layout mới/cũ, prerequisites và trạng thái chưa rollout.

## Thực nghiệm có kiểm soát

1. Docker Desktop local ban đầu chưa chạy; đã khởi động bằng CLI. Không đổi cấu hình Docker hoặc
   cấu hình tài khoản. Container test C20 được kiểm label `QuanLyVayCaNhan-C20-test`.
2. Tạo hai database tên nonce trong container đó; đọc schema-only gồm Auth/public/private/migrations
   hiện hành. Cài prerequisites extension tại DB mới, không thay grant/role của cluster.
3. Seed một owner giả (bcrypt password v1, reset generation1/ready), một đối tác/khoản vay giả,
   giải ngân, principal payment và reversal qua các RPC thực của ứng dụng. Padding khoảng8MiB giữ
   dump đủ lâu để thực hiện mutation đồng thời. Migration rows là metadata synthetic từ tên file.
4. Sau khi dump xuất chunk đầu, xác minh session `qlv-c126-dump` đang có `backend_xmin`; trong
   transaction khác đổi bcrypt password v2, profile generation2/pending và thêm migration giả2099.
   Không đổi schema giữa dump; concurrent DDL chưa thử trong checkpoint này.
5. Dump hoàn tất, metadata vẫn migration C124. Xác minh GCM trước restore, stream full dump vào
   database mới với ON_ERROR_STOP. Không bỏ qua lỗi schema, không tắt trigger/FK và không sửa SQL.
6. So JSON đầy đủ `calculate_loan` trước/sau restore bằng RPC thực: khớp hoàn toàn; gốc giả10triệu,
   lãi/kỳ/segment và reversal khớp. Ba transaction (disbursement/payment/reversal) giữ nguyên.
7. Database phục hồi có password v1/generation1/ready; live source đã v2/generation2/pending.
   Xác minh bcrypt bằng pgcrypto; RLS authenticated đọc được khoản phục hồi nhưng không đọc được
   source pending; authenticated không có TRUNCATE ledger. Migration restore không có2099.
8. Kiểm mọi FK của schema Auth/public bằng anti-join trên từng tập cột thật: không orphan.
   Xóa đúng hai DB vừa tạo bằng tên nonce; không xóa backup hay database local hiện hữu.

Lượt đầu dùng role `postgres` gặp lỗi restore owner `supabase_admin`; harness được sửa dùng đúng
role quản trị local theo runbook, không nới quyền. Hai lượt sau đều đạt:

| Lượt | Restore | Tổng rehearsal | Snapshot/Auth/RLS/ACL/FK/financial/reversal |
| --- | --- | --- | --- |
| 1 | 802ms | 2089ms | PASS |
| 2 (source cuối engine) | 889ms | 2295ms | PASS |

Đây là số đo local cho fixture nhỏ, không chứng nhận RTO4giờ của Production. Khóa synthetic chỉ ở
RAM; `.cache/c126-rehearsal-*` giữ ciphertext/manifest/evidence nhưng không có khóa để restore lại.
Không có secret/dump vận hành trong artifact Git. Bằng chứng tóm tắt: [evidence](evidence.json).

## Gate

| Gate | Kết quả |
| --- | --- |
| `pnpm lint` | PASS |
| `pnpm typecheck` | PASS, ba workspace |
| `pnpm test` | PASS155 =83web+20sync+11domain+41scripts (6 mới) |
| `node scripts/backup-consistency.integration.mjs` | PASS, gồm concurrent mutation và restore thực |
| `supabase test db` | PASS664/31tệp sau rehearsal |
| `git diff --check` / syntax new scripts | PASS trước commit chốt |
| Build/full E2E/Auth integration | Không chạy lại; không thay web, schema/RPC hoặc Auth runtime |

## Rủi ro còn lại và handoff

- Chưa đọc/restore backup thật, không chứng minh lịch daily/PITR/RPO hiện thời hoặc dữ liệu vận hành.
- Engine cần adapter transport/secret phù hợp khi rollout; C126 không kết nối candidate với scheduler.
  Phải nghiệm thu full backup mới, manifest layout, restore reader, rollback entrypoint và không xóa
  sáu-file backup cũ trong checkpoint vận hành riêng. Việc checkout/pull source trong môi trường có
  LaunchAgent là một thay đổi vận hành cần tính vào checkpoint đó.
- Prerequisites/roles platform là điều kiện restore. Rehearsal dùng PostgreSQL17.6.1.140 của C20,
  không tạo Supabase project hoặc GoTrue server mới; password/RLS được kiểm tại PostgreSQL, không
  tuyên bố đã đăng nhập GoTrue vào DB phục hồi. C124 Auth integration vẫn là bằng chứng riêng.
- Không thay nghiệp vụ tài chính hoặc kiến trúc dữ liệu. C125-02/03 vẫn mở cho C127. C100 vẫn chờ
  chuỗi số đo iPhone riêng.

Checkpoint tiếp theo C127 `AWAITING_APPROVAL` để sửa local Sync. Không tự triển khai C127 hoặc
rollout backup từ trạng thái hoàn tất local của C126.
