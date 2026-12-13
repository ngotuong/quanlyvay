---
project: QuanLyVayCaNhan
roadmap_version: 1.0.420
last_updated: 2026-12-13
timezone: Asia/Ho_Chi_Minh
current_checkpoint: C134
current_status: AWAITING_APPROVAL
last_completed_checkpoint: C133
next_checkpoint: C134
---

# Project Context

Đây là trạng thái hiện hành. Quy tắc nằm trong [AGENTS.md](AGENTS.md), phạm vi/acceptance ở
[roadmap](docs/IMPLEMENTATION_PLAN.md), mục lục tài liệu ở [docs](docs/README.md).
[Lịch sử đến C130](docs/history/project-context-through-c130.md) chỉ dùng truy vết.

## Trạng thái ngày 13/12/2026

- C131 `COMPLETED` local theo phương án C. OWNER có thể quản lý vốn, chia lợi nhuận,
  so sánh tiền gửi, ghi dư nợ và chi phí vay tại `/investments`. [Hướng dẫn và kết quả](docs/investments-c131/report.md).
- Lint, typecheck, 172 unit test, build, pgTAP 681/32 tệp và E2E 108 đạt, 18 bỏ qua,
  0 lỗi trong 28,2 phút. C20-test sau dọn có 0 tài khoản, khoản vay, giao dịch và dòng đầu tư.
- Không có blocker local. Đã kiểm thử migration `20261213090000` trên C20-test trước C133.
- C132 hoàn tất local. [Diễn tập](docs/investments-c132/report.md) khớp 14 dòng sổ và 14 dòng
  nhật ký, số dư, lãi suất, đảo, quyền và gửi lặp. Unit 172/172, pgTAP 681/681 đạt.
  Đã dọn hai database tạm. Không thay runtime, Sheets hoặc môi trường remote.
- Snapshot xuất 14 bộ, Apps Script ánh xạ 13 bộ. interestCycleResets chưa có tab riêng.
  Sheets chỉ nhận metadata nhật ký đầu tư. Chưa có blocker local.
- [C133](docs/IMPLEMENTATION_PLAN.md#c133) hoàn tất Preview. Không có blocker C133.
  CI đầu 49110208675 lỗi audit cross-spawn của ESLint. Chỉ cập nhật lockfile 7.0.6 → 7.1.2
  trong dải cho phép. Còn 2 cảnh báo moderate minimatch, audit prod sạch.
  [CI 49110360651](https://github.com/ngotuong/quanlyvay/actions/runs/49110360651) đạt 6/6 trên `ae2455d` đã push.
- Backup mới `qlv-prod-20261213T130736Z` xác thực thành công trước khi áp duy nhất C131
  trên Supabase chung. CLI báo thiếu chứng chỉ khi lưu cache pg-delta. Kiểm trực tiếp khớp
  45/45 migration, lint sạch, RLS, ACL, trigger audit, RPC Dashboard và Sync đạt.
- Candidate Preview `dpl_SaMpPKF5aCoLbtia41rrTF4FnSTr`, [URL bất biến](https://quan-ly-vay-ca-nhan-4dw4tz16m-ngotuong2105.vercel.app),
  Ready, Functions sin1. Root wrapper đạt diff/lint/typecheck/unit 172/build/E2E 108 đạt, 18 bỏ qua,
  0 lỗi (27,4 phút). Login và manifest 200, connectivity 204, Sync và scheduler không xác thực 401,
  CSP đạt, log ban đầu error/fatal/500 đều 0. Auth OWNER trên URL bất biến đạt qua Tổng quan → Thêm → Đầu tư.
  Đã kiểm biểu mẫu, bật lại ẩn tiền, không ghi thử, console sạch và log sau Auth không lỗi.
- Resume từ root đạt lại diff, lint, typecheck, unit 172, build và E2E 108 đạt, 18 bỏ qua,
  0 lỗi (27,7 phút). Alias Preview đã chuyển. Hậu kiểm alias Preview và tindung.vercel.app
  cùng đạt login/manifest 200, connectivity 204, Sync/scheduler 401 khi thiếu xác thực, CSP đạt,
  log 30 phút không có error, fatal hoặc HTTP 500. Auth kiểm trên URL bất biến.
- [C134](docs/IMPLEMENTATION_PLAN.md#c134) chờ phê duyệt phát hành giao diện Production.
  Giữ nguyên Sheets. Không lặp migration C131.

## Kết quả C100

- OWNER yêu cầu hoàn tất C100 và dọn worktree/docs ngày01/12/2026, xác nhận rõ
  **“Đóng C100 và miễn nghiệm thu định lượng iPhone”**. Phần đo iPhone được miễn theo chỉ dẫn
  mới; không có năm số đo cold launch/năm số đo chuyển mục và không ghi chúng là đã PASS.
- Backend/rollout C100 đã đạt: RPC v4 giữ parity tài chính, remote warm median1415,9ms/
  p95mẫu1491,5ms so baseline5319,2/5489,3ms; client median3095ms so5811ms. Chi tiết gate,
  provenance/migration/CI tại [báo cáo C100](docs/dashboard-c100/report.md).
- C100 đã `COMPLETED` ngày01/12/2026 theo acceptance điều chỉnh. Source `f31ceeb` đã đồng bộ
  `origin/main`; Required CI `46575797197` SUCCESS đủ6job: lint/typecheck/build, unit172,
  pgTAP664/31file, Auth6 và E2E106PASS/19SKIP/0FAIL, workflow/dependency/secret scan/gate tổng.
  [CI đúng SHA](https://github.com/ngotuong/quanlyvay/actions/runs/46575797197).
- CI đầu lỗi fixture C96 vào ngày01/12 vì kỳ30ngày kế tiếp vẫn trong tháng. Đã tái hiện local,
  sửa riêng ngày fixture giả với kỳ30ngày hợp lệ; targeted6/6PASS và CI mới đạt. Không sửa
  Dashboard/SQL/assertion/timeout/retry/skip. Các lần thử lỗi được giữ trong hồ sơ, không tính PASS.
- Đã dọn worktree/docs, kiểm liên kết local và secret. Không đổi runtime/migration/secret/dữ liệu
  hoặc tái phát hành. Chi tiết và giới hạn ở [hồ sơ chốt](docs/dashboard-c100/closure-and-cleanup.md).
- C0–C130 đã hoàn tất. Revision log và báo cáo cũ không cấp quyền thao tác mới.

## Môi trường hiện hành sau C133 ngày 13/12/2026

| Vai trò | Deployment / URL bất biến | Alias và kiểm chứng |
| --- | --- | --- |
| Production C130 | `dpl_n7vGWRi7sr58A5Ku2dSn8ffWJLJo` / `quan-ly-vay-ca-nhan-n6hl5dngr-ngotuong2105.vercel.app` | `tindung.vercel.app`, `quan-ly-vay-ca-nhan-ngotuong2105.vercel.app`; Production/Ready/Functions `sin1`, Auth/CSP/connectivity/runtime đạt |
| Stable Preview C133 | `dpl_SaMpPKF5aCoLbtia41rrTF4FnSTr` / `quan-ly-vay-ca-nhan-4dw4tz16m-ngotuong2105.vercel.app` | `tindung-preview.vercel.app`, Preview/Ready/Functions `sin1`, Auth bất biến và hậu kiểm alias đạt |
| Preview rollback C130 | `dpl_D651h3BbzkkWcfmUwYKg6WNvBcMq` / `quan-ly-vay-ca-nhan-kqt7ujw2a-ngotuong2105.vercel.app` | Đích trước khi chuyển alias, chưa kích hoạt |
| Production rollback C130 | `dpl_4TCX9zwXjDJXUwEz2hmGhV5Vt3qo` / `quan-ly-vay-ca-nhan-julknbf2k-ngotuong2105.vercel.app` | Credential mới/public/runtime đã kiểm, chưa kích hoạt |

- Vercel project `prj_F9OEZuPZx9mXyUfHi3cU1cYDxq7F`, root `apps/web`; Preview theo
  [runbook](docs/VERCEL_PREVIEW_RUNBOOK.md). Preview dùng source `ae2455d`. Giao diện Production
  vẫn ở deployment C130, dùng chung Supabase đã áp C131.
- Supabase `Tín Dụng`, ref `hmfxnstrqfqpvsgfmjmd`, Singapore; migration hiện hành
  `20261213090000`. PostgreSQL authoritative; Google Sheets chỉ đối chiếu một chiều.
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

- Repository chuẩn `/Users/ngotuong/AppsScript/QuanLyVayCaNhan`, branch `main`.
  Source `ae2455d` đã push và CI đạt. Hồ sơ kết thúc C133 lưu local.
- Tài liệu lịch sử đã tách vào `docs/history`; báo cáo/ảnh/video/evidence checkpoint giữ nguyên.
  `README.md`/bàn giao chỉ trỏ trạng thái tại đây, không nhân bản danh sách deployment lỗi thời.
- Worktree phụ `8dc1` có3tệp tài liệu chưa commit. Đã lưu toàn bộ checkout (gồm tệp ignored)
  vào bản lưu local quyền600 trong `.backups/worktrees/`, kiểm từng hash/symlink trước dọn.
  Metadata và hướng phục hồi nằm ở [hồ sơ dọn local](docs/dashboard-c100/closure-and-cleanup.md).
- Giữ bản lưu và bằng chứng C100. Thao tác remote ngoài phạm vi cần chỉ dẫn mới.

## Điểm vào phiên mới

1. Đọc toàn bộ `AGENTS.md`, tệp này và checkpoint liên quan trong roadmap; chạy Git status.
2. Chỉ phần trạng thái hiện hành mô tả việc đang chờ; archive/report COMPLETED không cấp quyền.
3. Giữ VND integer/lãi decimal/ngày Asia/Ho_Chi_Minh, mutate qua Server Actions/RPC validate,
   reversal/audit thay xóa giao dịch. Không cache số dư giữa request/người dùng.
4. Không đăng nhập/rotate/deploy/push/migrate hoặc thử notification/Sync/backup lặp từ lịch sử.
