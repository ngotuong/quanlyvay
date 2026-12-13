# Implementation Plan

Cập nhật 13/12/2026. Chỉ tệp này và [Project Context](../PROJECT_CONTEXT.md) mô tả công việc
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
| C131 | Module Đầu tư theo dự án, triển khai và kiểm thử local | `COMPLETED` |
| C132 | Diễn tập khôi phục và đánh giá đối chiếu Đầu tư với Sheets trên local | `COMPLETED` |
| C133 | CI, migration C131 và Preview Đầu tư, giữ nguyên Sheets | `COMPLETED` |
| C134 | Phát hành giao diện Đầu tư lên Production | `COMPLETED` |

Chi tiết C0–C130 tại
[lịch sử roadmap](history/implementation-plan-through-c130.md); trạng thái cũ trong archive
không thay thế bảng trên hoặc cho phép chạy lại thao tác remote.

<a id="c131"></a>

## C131 — Đầu tư theo dự án

OWNER duyệt phương án C ngày 13/12/2026. Bản đầu chỉ dành cho OWNER. Mục Đầu tư nằm trong
menu Thêm trên điện thoại và thanh điều hướng trên máy tính. Số liệu tách khỏi khoản vay.

1. Tạo dự án, ghi nhiều đợt góp và hoàn vốn theo ngày, số tiền VND và ghi chú. Hiển thị
   tổng đã góp, đã thu hồi, vốn còn trong dự án và lợi nhuận thực nhận theo dự án và toàn danh mục.
   Vốn còn lại bằng tổng góp trừ hoàn vốn. Chặn hoàn vượt vốn kể cả khi nhập lùi ngày hoặc đảo.
2. Mỗi kỳ chia có ngày bắt đầu, kết thúc và phần lợi nhuận được chia cho chủ tài khoản.
   Ghi từng lần nhận theo ngày, tính còn chờ nhận. Chỉ cộng tiền thực nhận vào tổng đã nhận.
   Ví dụ góp 100 triệu rồi 50 triệu, hoàn 20 triệu, chia 12 triệu và nhận 8 triệu thì tổng góp
   là 150 triệu, còn vốn 130 triệu, đã nhận lãi 8 triệu, chờ nhận 4 triệu.
3. Đề xuất dùng lãi suất tiền gửi nhập tay theo %/năm và ngày hiệu lực từng dự án. So sánh
   phần được chia của kỳ với lãi đơn giả định trên vốn cuối từng ngày trong kỳ, tính cả hai
   ngày đầu và ngày cuối theo lịch Việt Nam, chia 365, làm tròn một lần đến đồng ở cuối kỳ. Thiếu lãi suất
   cho ngày có vốn thì báo thiếu dữ liệu. Không ghi lãi giả định vào dòng tiền thực.
   Ghi vay, trả gốc, lãi suất vay theo ngày hiệu lực và lãi thực trả riêng từng dự án.
   Dư nợ bằng tiền vay trừ gốc đã trả. Lợi nhuận ròng thực nhận bằng tiền đã nhận trừ lãi đã trả.
   Không tự cộng tiền vay vào vốn góp hoặc tự trừ lãi ước tính.
4. Migration và RPC PostgreSQL local, RLS và Server Actions kiểm quyền, chống gửi lặp và
   ghi đồng thời, đảo có nhật ký. Kiểm tra giao diện ẩn tiền, tải, lỗi, offline và nhập liệu.
5. Nghiệm thu bằng dữ liệu giả trên mobile và desktop. Kiểm ví dụ trên, biến động vốn và
   lãi suất giữa kỳ, nhận nhiều lần, phân quyền, gửi trùng, đảo và hồi quy khoản vay.
   Chạy lint, typecheck, unit, build, pgTAP, E2E và kiểm diff. Chưa push, chạy migration
   remote hoặc deploy. Đánh giá backup, phục hồi và Sheets trước khi phát hành riêng.

Đã hoàn tất local ngày 13/12/2026. [Báo cáo nghiệm thu](investments-c131/report.md).

<a id="c132"></a>

## C132 — Kiểm tra trước phát hành, đã duyệt ngày 13/12/2026

Dùng dữ liệu giả trong môi trường cô lập để diễn tập backup và restore, đối chiếu số dư,
lịch sử đảo, lãi suất, phân quyền và khóa chống ghi lặp sau restore. Đánh giá các phương án
đối chiếu Sheets một chiều và đề xuất kế hoạch rollout, rollback. Không thao tác remote.

Hoàn tất local ngày 13/12/2026. [Kết quả và kế hoạch quay lui](investments-c132/report.md).

<a id="c133"></a>

## C133 — Phát hành Preview, đã duyệt

Đẩy các commit local đã kiểm lên origin/main, chờ CI đúng SHA. Xác minh môi trường, tạo và
xác thực backup mới, chỉ áp migration C131 nếu ledger phù hợp. Nếu dùng chung Supabase,
thay đổi schema cũng áp dụng cho cơ sở dữ liệu Production. Kiểm quyền, tương thích và lint DB.
Thực hiện đủ gate Preview theo AGENTS.md, kiểm trang Đầu tư qua Auth và hậu kiểm alias.
Giữ nguyên Sheets, không ghi thử dữ liệu thật hoặc phát hành ứng dụng Production.
Dừng nếu có sai lệch và thực hiện kế hoạch quay lui trong báo cáo C132 khi cần.

Ngày 13/12/2026 hoàn tất C133. [CI](https://github.com/ngotuong/quanlyvay/actions/runs/49110360651)
đạt trên `ae2455d`. Backup, migration, Auth và chuyển alias Preview đã đạt.
[Bằng chứng và đích quay lui](../PROJECT_CONTEXT.md).

<a id="c134"></a>

## C134 — Phát hành Production, đã duyệt

Xác minh lại source, CI, migration và đích quay lui C130. Tạo candidate Production
từ mã đã kiểm tra, chưa đổi domain. Kiểm tra đúng project, vùng sin1, URL bất biến,
Auth OWNER, ẩn tiền, các trang Đầu tư và Tổng quan, console và runtime trước promote.
Sau khi đạt mới chuyển domain Production, kiểm tra lại cả hai alias và log. Nếu hậu kiểm
lỗi thì trả domain về bản tốt trước đó và kiểm tra lại. Không chạy lại migration,
ghi thử dữ liệu tài chính, thay đổi Sheets hoặc xóa deployment.

Hoàn tất ngày 13/12/2026. Đã kiểm OWNER trên URL riêng, chuyển cả hai tên miền và
xác nhận log, CSP, chức năng công khai. [Bản đang chạy và đích quay lui](../PROJECT_CONTEXT.md).
Chưa có checkpoint kế tiếp.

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
