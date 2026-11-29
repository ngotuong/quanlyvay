# C128 — Phát hành backup snapshot nhất quán

Trạng thái: `COMPLETED` ngày 29/11/2026 theo phê duyệt trực tiếp của OWNER.
Source nền `868b415`; không push, Vercel deploy/migration hoặc thao tác Google trong checkpoint.

## Kết quả vận hành

- Entrypoint `scripts/production-backup.mjs` hiện dùng engine một snapshot C126 qua v2. Giữ nguyên
  wrapper, LaunchAgent đã cài, interval3600giây và ngưỡng20giờ. Không đổi secret/IAM/schema/dữ liệu
  Production. Read-only pg_dump là thao tác database remote của rollout.
- Backup mới `qlv-prod-20261129T150311Z`, migration `20261128170000`, layout `SINGLE_PG_DUMP_V1`,
  một ciphertext. GCM/SQL-shape/checksum/metadata, RPO và retention dry-run đạt. Không xóa backup cũ;
  kết quả retention chỉ ghi số lượng candidate, không thực hiện deletion.
- Restore từ chính ciphertext mới trong container offline/tmpfs đạt row counts toàn bộ bảng dump,
  migration, FK Auth/public, reset gate profile, RLS/ACL, transaction invariant và calculate_loan
  smoke toàn bộ khoản. Lượt cuối restore233ms, tổng4906ms; không nêu dữ liệu tài chính thật.
- Sau chuyển entrypoint cuối, `check` đạt, `ensure` trả `not-due` đúng bản mới. Kickstart LaunchAgent
  thực tế: runs4→5, job kết thúc exit0, log structured đúng layout mới/not-due; không còn lock.
- Bản rollback `production-backup-legacy.mjs` có SHA256
  `93cd8dafb61e133f330e247a284ca103576fce617916740f00929563644a2582`, trùng implementation cũ.
  Wrapper/plist/secret không đổi. Không phải rollback sau lần chuyển cuối.

## Adapter và bảo vệ credential

`scripts/lib/production-backup-adapter.mjs` kiểm linked ref và năm PG exports từ dry-run CLI trong
RAM. Không eval hoặc chạy generated shell. Từ chối expansion `$()/backtick`, export lạ/thiếu/trùng,
nhầm host/project/database hoặc transaction pooler port6543. Tái sử dụng token/key Keychain hiện
hữu, truyền credential qua environment theo tên biến, không đưa giá trị vào argv/log/Git.

Transport dùng image Postgres17 đã cache/pin digest, không tự pull; `--role=postgres` giống script
CLI, sử dụng quyền đã cấp sẵn của login role tạm, không tạo grant/IAM mới. TLS verify-full cùng CA
Supabase2021 public, fingerprint
`CE:0E:FC:EA:51:5B:10:4C:22:2E:F0:F1:06:1D:73:32:39:6D:BD:78:05:64:27:CD:70:77:9B:FD:31:03:A9:6C`.
CA lấy từ cache CLI hiện hữu, kiểm fingerprint và đã xác minh kết nối/hostname thật. Đây là public
certificate, không phải secret/private key. Cơ chế dùng CA riêng theo
[hướng dẫn Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement).

Reader `verifyBackup` phân biệt một-dump mới và legacy multi-file, xác minh GCM/SQL cho cả hai;
layout mới so metadata trong dump với manifest, không query live để quyết định recovery version.
Lock chặn hai invocation cùng chạy; lock sau crash yêu cầu kiểm PID trước cleanup thủ công.
Subprocess stderr chứa kết nối/SQL được giữ kín; báo lỗi chỉ dùng stage/class/SQLSTATE.

## Các lượt chưa đạt và cách xử lý

1. Thử TLS với CA bundle hệ thống chưa verify được; tái sử dụng CA Supabase đã có. Giữ verify-full,
   không chuyển sang require/disable verification và không đổi cấu hình SSL server.
2. Lượt tạo candidate đầu thiếu `--role=postgres` mà CLI vốn dùng với login tạm nên dump thất bại.
   Chưa publish backup; engine dọn partial. Entrypoint được trả về legacy ngay. Bổ sung role contract
   fail-closed/regression rồi tạo qua candidate thành công. Không cấp thêm quyền để vượt lỗi.
3. Rehearsal đầu gặp lỗi khởi tạo/restore trong container mới; readiness gate được sửa nhận đúng
   process wrapper của image và đợi server sẵn sàng. Không bỏ qua lỗi SQL hoặc sửa dump/constraint.
   Lượt tiếp theo197ms/tổng4992ms và lượt cuối233ms/tổng4906ms đều đạt toàn bộ gate. Một lượt readiness
   chưa đúng tên process bị timeout; container vẫn được cleanup trong finally.
4. Chỉ sau regression/synthetic rehearsal lại đạt và restore bản thật đạt mới chuyển entrypoint
   cuối. LaunchAgent sau chuyển đạt. Các lần chưa đạt không được tính là PASS.

## Cô lập và kiểm chứng restore thật

`scripts/rehearse-production-backup.mjs` chỉ nhận backup ID explicit, đúng project/layout. Xác minh
checksum/GCM trước nạp, dữ liệu chỉ ở RAM/pipe và PGDATA tmpfs. Container mới có nhãnC128, network
none, log-drivernone, không volume/host-disk mount; inspect guard từ chối cấu hình khác. SQLSTATE
chỉ để phân loại lỗi, không in row data. Không in loan/user IDs, số tiền hoặc password/hash thật.

Prerequisites `pgcrypto/citext/uuid-ossp` và roles image có sẵn; restore vào database mới bằng
supabase_admin, giữ ownership/ACL. Không tắt trigger/FK hoặc chỉnh Production. Kiểm reset gate
chạy một transaction local đặt pending, chứng minh role authenticated không đọc khoản vay rồi
rollback; không thay bản backup hoặc dữ liệu Production. Mọi FK được kiểm anti-join, không chỉ
nhìn cờ convalidated. calculate_loan smoke kiểm không gốc âm, chạy trên dữ liệu phục hồi.

Các container rehearsal đã bị xóa đúng nhãn/tên vừa tạo cùng tmpfs; không còn container nhãnC128.
Ciphertext và manifest nằm `.backups` bị Git ignore, không plaintext/data artifact vận hành trong
source control. Bằng chứng chỉ lưu trạng thái tổng hợp: [evidence](evidence.json).

## Gate cuối

| Gate | Kết quả |
| --- | --- |
| `pnpm lint`, `pnpm typecheck` | PASS |
| `pnpm test` | PASS172=83web+30Sync+11domain+48scripts; 7test mới C128 |
| Synthetic snapshot mutation + restore | PASS; source cuối restore857ms/tổng2145ms |
| Backup cũ qua reader mới | PASS sáu-file snapshot C123, chưa xóa/chuyển đổi |
| Backup mới + hai lượt restore đạt | PASS migrationC124, cùng recovery point |
| Entrypoint check/ensure + LaunchAgent thật | PASS, exit0/not-due/layout mới |
| Syntax mới và `git diff --check` | PASS |
| Web build/E2E/pgTAP/Auth suite | Không chạy lại; không đổi web/schema/RPC/Auth; C128 kiểm restore/RLS/calculation thực |

## Giới hạn và bước kế tiếp

- Verification SQL còn budget256MiB RAM; thiếu image/CA/Keychain hoặc CLI export contract đổi thì
  fail rõ. CA hết hạn2031; cần review khi provider rotate. Lịch phụ thuộc máy macOS/Keychain/Docker;
  không bổ sung PITR hoặc off-machine storage trong C128.
- RTO đo gồm local container/fixture hiện tại; không bảo đảm mọi sự cố tương lai dưới4giờ. Không
  kiểm GoTrue login qua HTTP trên database phục hồi; Auth data/count/FK/reset-gate/RLS đã kiểm.
- Không suy bản backup sáu-file lịch sử có chung snapshot. C125-01 đã khắc phục cho lượt backup mới
  và lịch mới, không chứng nhận lại mọi recovery point cũ.
- C129 rollout Google Sync C127 được đặt AWAITING_APPROVAL; C125-02/03 vẫn chỉ sửa local tới lúc đó.
  C100 giữ chuỗi số đo iPhone riêng. Không tự chuyển C129 hoặc push source từ C128.
