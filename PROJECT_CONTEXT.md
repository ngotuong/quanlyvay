---
project: QuanLyVayCaNhan
roadmap_version: 1.0.414
last_updated: 2026-12-01
timezone: Asia/Ho_Chi_Minh
current_checkpoint: C100
current_status: IN_PROGRESS
last_completed_checkpoint: C130
next_checkpoint: C100
---

# Project Context

Đây là trạng thái hiện hành. Quy tắc nằm trong [AGENTS.md](AGENTS.md), phạm vi/acceptance ở
[roadmap](docs/IMPLEMENTATION_PLAN.md), mục lục tài liệu ở [docs](docs/README.md).
[Lịch sử đến C130](docs/history/project-context-through-c130.md) chỉ dùng truy vết.

## Công việc đang chốt

- OWNER yêu cầu hoàn tất C100 và dọn worktree/docs ngày01/12/2026, xác nhận rõ
  **“Đóng C100 và miễn nghiệm thu định lượng iPhone”**. Phần đo iPhone được miễn theo chỉ dẫn
  mới; không có năm số đo cold launch/năm số đo chuyển mục và không ghi chúng là đã PASS.
- Backend/rollout C100 đã đạt: RPC v4 giữ parity tài chính, remote warm median1415,9ms/
  p95mẫu1491,5ms so baseline5319,2/5489,3ms; client median3095ms so5811ms. Chi tiết gate,
  provenance/migration/CI tại [báo cáo C100](docs/dashboard-c100/report.md).
- Đang chốt hồ sơ/kiểm liên kết/quét secret và CI cho source đồng bộ. Không thay mã runtime,
  migration, secret, dữ liệu hoặc tái phát hành. Không còn việc đo iPhone đang chờ trong C100.
- CI `46570459515` tại source `87a3513` lỗi1case C96 vào ngày01/12: kỳ30ngày kế tiếp vẫn trong
  tháng, test task-removal lại mong không còn task của khoản. Shard2 đạt41PASS/15SKIP/1FAIL;
  các job còn lại trước gate đã PASS. Local tái hiện failure; fixture sửa giữ kỳ30ngày, chốt
  ngày mai trong tháng hoặc hôm nay ở cuối tháng để kỳ kế tiếp ngoài window. Targeted6/6 PASS
  (2,9phút), lint/typecheck đạt; không sửa Dashboard/SQL/assertion/timeout/retry/skip. Phương án
  kỳ32ngày bị schema chặn đã bỏ, không tính PASS. Đang đồng bộ/chạy CI mới; C100 chưa COMPLETED.
- C0–C99 và C101–C130 đã hoàn tất; không dùng revision log/báo cáo cũ làm quyền thao tác mới.

## Môi trường hiện hành (nghiệm thu C130 ngày01/12/2026)

| Vai trò | Deployment / URL bất biến | Alias và kiểm chứng |
| --- | --- | --- |
| Production C130 | `dpl_n7vGWRi7sr58A5Ku2dSn8ffWJLJo` / `quan-ly-vay-ca-nhan-n6hl5dngr-ngotuong2105.vercel.app` | `tindung.vercel.app`, `quan-ly-vay-ca-nhan-ngotuong2105.vercel.app`; Production/Ready/Functions `sin1`, Auth/CSP/connectivity/runtime đạt |
| Stable Preview C130 | `dpl_D651h3BbzkkWcfmUwYKg6WNvBcMq` / `quan-ly-vay-ca-nhan-kqt7ujw2a-ngotuong2105.vercel.app` | `tindung-preview.vercel.app`; Preview/Ready/Functions `sin1`, immutable Auth và alias smoke/runtime đạt |
| Production rollback C130 | `dpl_4TCX9zwXjDJXUwEz2hmGhV5Vt3qo` / `quan-ly-vay-ca-nhan-julknbf2k-ngotuong2105.vercel.app` | Credential mới/public/runtime đã kiểm, chưa kích hoạt |
| Preview rollback C124 | `dpl_HRS543VmpULX4yh6KZN88mzgByHx` / `quan-ly-vay-ca-nhan-388q5vt64-ngotuong2105.vercel.app` | Giữ nguyên, không nhận secret Sync cũ |

- Vercel project `prj_F9OEZuPZx9mXyUfHi3cU1cYDxq7F`, root `apps/web`; Preview theo
  [runbook](docs/VERCEL_PREVIEW_RUNBOOK.md). Mã web/SQL vẫn nền C124 `2511ee9`, CI
  `46222500053` đạt sáu job; C130 chỉ xoay cấu hình và sửa fixture E2E local.
- Supabase `Tín Dụng`, ref `hmfxnstrqfqpvsgfmjmd`, Singapore; migration hiện hành
  `20261128170000`. PostgreSQL authoritative; Google Sheets chỉ đối chiếu một chiều.
- C130: secret Sync Production đã xoay đồng bộ; bypass thu hồi/property gỡ. Sáu deployment
  Production chứa secret cũ đã xóa theo phê duyệt, URL404;9deployment còn lại đều từ chối
  secret cũ401. Không dùng URL rollback Production cũ trong các báo cáo lịch sử.
- Google Sync full/incremental và hậu kiểm sau retirement đạt:13dataset giữ hash/count/header,
  14tab incremental không đổi, LAST_SYNC_AT `2026-12-01T03:20:43.620Z`, stateCOMPLETED,
  cursor `7b066218dd148bb73b3a00280b5526ad`. Hai trigger HEAD giữ nguyên; helper RAM/clipboard
  đã dọn. Chưa quan sát lượt hourly kế tiếp sau rotation. [Hồ sơ C130](docs/rotation-c130/report.md).
- Backup snapshot nhất quán C126/C128 và Apps Script bảo toàn workbook C127/C129 đã rollout;
  [backup](docs/backup-c128/report.md), [Sync](docs/sync-c129/report.md). Không lặp lại restore,
  installer, retention hoặc migration từ lịch sử.

## Source và workspace

- Repository chuẩn `/Users/ngotuong/AppsScript/QuanLyVayCaNhan`, branch `main`; C130 đã chốt
  local commit `3901e3d`. Chốt C100/docs đang thực hiện theo yêu cầu trực tiếp.
- Tài liệu lịch sử đã tách vào `docs/history`; báo cáo/ảnh/video/evidence checkpoint giữ nguyên.
  `README.md`/bàn giao chỉ trỏ trạng thái tại đây, không nhân bản danh sách deployment lỗi thời.
- Worktree phụ `8dc1` có3tệp tài liệu chưa commit. Đã lưu toàn bộ checkout (gồm tệp ignored)
  vào bản lưu local quyền600 trong `.backups/worktrees/`, kiểm từng hash/symlink trước dọn.
  Metadata và hướng phục hồi nằm ở [hồ sơ dọn local](docs/dashboard-c100/closure-and-cleanup.md).
- Không xóa backup/secret/evidence hoặc đổi app/DB để dọn tài liệu. Dừng sau C100; checkpoint
  mới hoặc thao tác remote ngoài phạm vi phải có chỉ dẫn mới.

## Điểm vào phiên mới

1. Đọc toàn bộ `AGENTS.md`, tệp này và checkpoint liên quan trong roadmap; chạy Git status.
2. Chỉ phần trạng thái hiện hành mô tả việc đang chờ; archive/report COMPLETED không cấp quyền.
3. Giữ VND integer/lãi decimal/ngày Asia/Ho_Chi_Minh, mutate qua Server Actions/RPC validate,
   reversal/audit thay xóa giao dịch. Không cache số dư giữa request/người dùng.
4. Không đăng nhập/rotate/deploy/push/migrate hoặc thử notification/Sync/backup lặp từ lịch sử.
