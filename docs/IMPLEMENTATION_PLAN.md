# Implementation Plan

Cập nhật01/12/2026. Chỉ tệp này và [Project Context](../PROJECT_CONTEXT.md) mô tả công việc
hiện hành. [Mục lục docs](README.md) dẫn tới tài liệu vận hành và báo cáo.

## Quy tắc

- Đọc `AGENTS.md` và xác nhận phạm vi đã được OWNER duyệt trước khi triển khai.
- Trạng thái: `NOT_STARTED`, `AWAITING_APPROVAL`, `APPROVED`, `IN_PROGRESS`, `BLOCKED`, `COMPLETED`.
- Context/roadmap cập nhật cùng thay đổi; hoàn tất checkpoint thì dừng, không tự mở bước mới.
- Lịch sử, revision log và báo cáo COMPLETED chỉ dùng truy vết, không cấp quyền thao tác.

## Roadmap hiện hành

| ID | Kết quả | Trạng thái |
| --- | --- | --- |
| C0–C99 | Nền tảng, nghiệp vụ, Auth/PWA, UI/UX, vận hành và rollout | `COMPLETED` |
| C100 | Tối ưu lời gọi đọc Tổng quan; chốt theo miễn nghiệm thu iPhone của OWNER | `COMPLETED` |
| C101–C130 | UI/UX, Push, integrity/Auth, backup/Sync và rotation đã nghiệm thu | `COMPLETED` |

Chưa có checkpoint mới chờ duyệt. Chi tiết C0–C130 tại
[lịch sử roadmap](history/implementation-plan-through-c130.md); trạng thái cũ trong archive
không thay thế bảng trên hoặc cho phép chạy lại thao tác remote.

## C100 — Chốt hồ sơ và dọn local

OWNER yêu cầu trực tiếp ngày01/12/2026 hoàn tất C100/dọn worktree và docs; xác nhận rõ:
**“Đóng C100 và miễn nghiệm thu định lượng iPhone”**. Đây là điều chỉnh acceptance, không phải
bằng chứng thiết bị đã đo đạt. [Báo cáo](dashboard-c100/report.md),
[phạm vi gốc và điều chỉnh](dashboard-rpc-performance-proposal.md),
[hồ sơ chốt/dọn local](dashboard-c100/closure-and-cleanup.md).

Acceptance hiện hành:

1. Giữ bằng chứng đã đạt: JSON tài chính v3/v4 parity, RPC Production warm median1415,9ms/
   p95mẫu1491,5ms, client median3095ms; migration/version/rollback và gate tự động/CI/rollout.
2. Miễn chuỗi ít nhất5cold launch và5chuyển mục trên iPhone theo chỉ dẫn trực tiếp. Không tạo
   số đo thay thế hoặc suy từ desktop/loading rằng iPhone đã đạt; ghi rõ giới hạn nghiệm thu.
3. Không thay runtime/DB/secret/dữ liệu hoặc tái rollout. Đồng bộ source hoàn tất tới origin khi
   chốt C100 và ghi Required CI đúng SHA; không đổi timeout/retry/skip hoặc workflow để vượt gate.
4. Lưu lịch sử context/roadmap/bàn giao, thêm mục lục docs, sửa liên kết/bàn giao lỗi thời;
   giữ báo cáo/ảnh/video/evidence. Worktree phụ phải được lưu/kiểm toàn bộ trước loại bỏ,
   giữ3thay đổi tài liệu chưa commit và tệp cấu hình local trong bản lưu ignored quyền600.
5. Kiểm liên kết local, diff-check, Gitleaks phần thay đổi và source sắp push; cập nhật context/
   roadmap cùng kết quả. Commit chốt hồ sơ local, báo giới hạn rồi dừng.

Không có checkpoint kế tiếp đã được duyệt.

Kết quả chốt01/12: source `f31ceeb` đã đồng bộ `origin/main`; Required CI `46575797197`
SUCCESS đủ6job, unit172/pgTAP664/Auth6, E2E106PASS/19SKIP/0FAIL. Fixture C96 đã sửa ngày
để giữ kỳ30ngày hợp lệ và đúng kịch bản task-removal; targeted6/6PASS, không đổi assertion,
runtime, SQL, timeout/retry/skip. Hồ sơ giữ cả failure đầu và phương án32ngày bị schema chặn.
Tài liệu/backup worktree đã kiểm; C100 `COMPLETED` với nghiệm thu iPhone được miễn, không
được ghi là đã đo đạt. Commit kết thúc chỉ thay hồ sơ local; dừng, không mở checkpoint mới.
