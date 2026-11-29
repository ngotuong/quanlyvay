# C127 — Bảo toàn workbook và chống false-success Sync

Trạng thái: `COMPLETED` local ngày 29/11/2026 theo phê duyệt trực tiếp.
Source nền `e4675da`. Xử lý C125-02 và C125-03; chưa rollout Apps Script/Sheet thật.

## Thay đổi

- `apps/google-sync/src/Code.js`: installer giữ ScriptLock chung, bỏ apply payload rỗng/clear toàn
  bộ dataset. Chỉ sửa header/format/trigger và khởi tạo Tổng quan nếu thiếu; giữ dữ liệu, cursor,
  LAST_SYNC_AT và Tổng quan đã tồn tại. Workbook mới vẫn tạo đủ tab nhưng chờ full sync.
- `hasSpreadsheetContract_` kiểm Tổng quan, đủ13tab dữ liệu và header. Kiểm trước khi sửa/fetch:
  cấu trúc thiếu/sai đặt IN_PROGRESS trước gọi API và bỏ cursor trong request để fetch canonical.
  Lỗi API không tạo tab rỗng, không tiến mốc thành công, snapshots tiếp tục bị chặn.
- Nhánh unchanged chỉ hợp lệ khi có cursor đã gửi, sourceVersion khớp và cấu trúc vẫn đủ sau
  fetch. Drift trong lúc API chạy bị từ chối, để lần kế tiếp fetch full. Không retry loop vô hạn.
- Refresh contract dùng cùng lock và đánh dấu pending trước sửa cấu trúc. Việc tái tạo header/tab
  không tự xác nhận dữ liệu canonical. Snapshot cũng kiểm cấu trúc trước cả nhánh duplicate-week.
- `apps/google-sync/test/google-sync.test.mjs`: mock range đọc đúng toạ độ/ô đã ghi, mock clear
  xóa cả backing data. Bổ sung10test (20→30), mở rộng kiểm lock cho installer/refresh. Đây là chỉnh
  độ trung thực mock để kiểm dữ liệu/header, không giảm assertion của test cũ.
- `docs/GOOGLE_SYNC.md`: trạng thái pending/repair, phạm vi structural check và chưa rollout.

## Bằng chứng trước/sau

Test được thêm trước code sửa: 19PASS/8FAIL. Các failure phủ lock của installer/refresh,
reinstall, missing tab, header drift, repair error/pending, snapshot drift và unchanged không
khớp cursor. Những ca mới thể hiện đúng hai cơ chế đã tái hiện ở C125, không chỉ kiểm tên helper.

Sau sửa,30/30 Sync đạt, gồm:

| Ca | Kết quả mong đợi đã kiểm |
| --- | --- |
| Reinstall workbook đã sync | Hàng giả `synthetic-loan`, cursorv1, LAST_SYNC_AT và Tổng quan giữ nguyên, clear count không tăng |
| Workbook mới | Installer tạo14tab và trigger theo cấu hình; không cần payload rỗng clear dataset |
| Tab Khoản vay bị xóa, nguồn vẫnv1 | Gọi export không cursor, nhận full, khôi phục hàng và stateCOMPLETED |
| Header sai | Full fetch; header/data canonical được tái lập |
| API503 khi cần repair | Giữ cursor/mốc cũ, stateIN_PROGRESS, tab thiếu vẫn thiếu, snapshot bị chặn |
| Retry sau API lỗi | Không cursor; full sync khôi phục dữ liệu rồi mới COMPLETED |
| Installer/refresh đã tái tạo tab | State vẫnIN_PROGRESS đến canonical sync; không snapshot workbook rỗng |
| Xóa tab trong lúc fetch | Từ chối unchanged, giữ LAST_SYNC_AT, request kế tiếp full |
| Unchanged thiếu hoặc sai cursor | Không cập nhật thành công; pending rõ |
| Snapshot | Drift bị phát hiện kể cả tuần đã snapshot; sau full recovery tạo đúng một copy, duplicate-week vẫn hoạt động |
| Lock contention/lỗi installer | Không truy cập workbook khi lock bận; lỗi trigger vẫn nhả lock và giữ dữ liệu/mốc |

## Gate

| Gate | Kết quả |
| --- | --- |
| `pnpm --filter @quan-ly-vay-ca-nhan/google-sync test` | PASS30/30 |
| `pnpm --filter @quan-ly-vay-ca-nhan/google-sync typecheck` | PASS |
| `pnpm --filter @quan-ly-vay-ca-nhan/google-sync build` | PASS, chỉ tạo dist local bị Git ignore |
| `pnpm lint` | PASS |
| `pnpm typecheck` | PASS ba workspace |
| `pnpm test` | PASS165=83web+30Sync+11domain+41scripts |
| `node --check apps/google-sync/src/Code.js`, `git diff --check` | PASS |
| Web build/E2E/Auth/pgTAP | Không chạy lại: không đổi web/database/RPC/Auth; thay đổi Apps Script được mock/typecheck/build kiểm |

## Giới hạn và rủi ro

- Chỉ kiểm local bằng mock; chưa Apps Script execution thật, quota/API latency hoặc Sheet/Drive
  thật. Không gọi clasp, remote API, đổi trigger vận hành, push hoặc deploy trong C127.
- Structural check không phải content hash. Xóa/sửa riêng dữ liệu ô/hàng trong tab còn đủ header
  không được tự phát hiện nếu sourceVersion không đổi; người dùng cần full sync. Không write-back.
- ScriptLock chỉ điều phối các execution của script, không khóa người dùng chỉnh tay workbook.
  Có kiểm lại sau fetch nhưng không cam kết chống mọi chỉnh tay xảy ra đúng giữa check và ghi.
- Apps Script API có thể lỗi trong lúc installer recreate trigger; code nhả lock và giữ data,
  nhưng retry installer có thể vẫn cần để hoàn tất trigger. Không thêm transaction rollback Google
  resource ngoài phạm vi C127.
- Hai lỗi Sync mới xử lý ở source local; vẫn còn rủi ro vận hành cho tới rollout riêng. C126 backup
  candidate cũng chưa nối vào lịch thật, C100 giữ acceptance chuỗi số đo iPhone riêng.

Đề xuất kế tiếp: C128 rollout backup nhất quán theo ưu tiên nguồn dữ liệu chuẩn; C129 rollout
Apps Script C127 sau đó, với preflight đúng project/workbook, bảo toàn đối chiếu và rollback.
C127 dừng ở cổng duyệt; không tự triển khai hai checkpoint vận hành này.
