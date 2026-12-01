# C100 — Chốt checkpoint và dọn local ngày01/12/2026

Trạng thái: `IN_PROGRESS`, đã hoàn tất phần dọn local, đang đồng bộ source/CI trước chốt.

## Chỉ dẫn và nghiệm thu

OWNER yêu cầu “Hãy hoàn tất C100 và dọn dẹp gọn gàng worktree, các file docs có trong dự án”,
sau đó xác nhận rõ **“Đóng C100 và miễn nghiệm thu định lượng iPhone”**. Tiêu chí5cold launch/
5chuyển mục iPhone được miễn; không có chuỗi đo này, không tính là PASS. Backend/client parity,
gate tự động, migration và rollout đã đạt theo [báo cáo C100](report.md).

Không thay app/SQL/financial engine/secret/dữ liệu hoặc tái phát hành trong lượt chốt này.
Phần local đã làm và gate phù hợp được ghi dưới đây; source/Required CI đang chờ kết quả.

## Dọn tài liệu

- Context hiện hành rút về deployment/rollback, công việc thực sự đang chốt và điểm vào phiên mới.
- Roadmap hiện hành chỉ giữ bảng trạng thái và acceptance C100 đã điều chỉnh. Toàn bộ bản trước
  tại [archive roadmap](../history/implementation-plan-through-c130.md), ghi rõ commit nguồn.
- Lưu cả [context cũ](../history/project-context-through-c130.md) và
  [bàn giao cũ](../history/handoff-through-c116.md); cập nhật README/bàn giao tránh báo C115
  đang chờ hoặc GitHub private khi trạng thái đó đã cũ.
- Chuyển10audit/blocker/remediation Markdown đời đầu vào `docs/history/legacy/`, cập nhật liên
  kết tương đối; không di chuyển hoặc xóa ảnh/video/JSON/evidence checkpoint.
- Thêm [mục lục docs](../README.md) và [mục lục archive](../history/README.md). C100 ghi kết quả
  hiện hành ở report, đưa nhật ký “chờ số đo” cũ vào [verification history](verification-history.md).
- Tách readiness C59 vào archive, cập nhật trang readiness thành bản đồ bằng chứng hiện hành;
  sửa nhãn C99/C107 còn báo “chờ duyệt/chưa triển khai” dù đã hoàn tất.
- Sửa2liên kết local có sẵn ở nhật ký C99. Kiểm liên kết toàn bộ Markdown và gate diff/secret
  trước đồng bộ source; không viết test runtime mới cho chỉnh tài liệu.

## Worktree phụ đã lưu rồi dọn

Checkout phụ `8dc1/QuanLyVayCaNhan` tại HEAD `ca88440e776ebf37a54600a05ba3f73a96b5cef5` (ancestor của main) có3tệp tài
liệu chưa commit: PROJECT_CONTEXT, IMPLEMENTATION_PLAN và báo cáo C122. Không áp lại tiến độ
C122 cũ vào trạng thái hiện hành. Không có attachment worktree đang quản lý trong chat này,
không có tiến trình cwd trong checkout tại bước gỡ.

Trước khi gỡ đã lưu **toàn bộ** checkout, gồm tệp ignored/cấu hình/backup/dependencies và3tệp
đang sửa. Không đọc nội dung credential ra log; archive local bị Git ignore, quyền file600,
folder700, không upload hoặc commit archive.

- Bản lưu: `.backups/worktrees/worktree-8dc1-20261201.tar.gz` (tính từ repository root).
- Dung lượng nén: 360,735,605byte; 29,047tệp thường,
  33,607entries cả thư mục/symlink.
- SHA-256 archive: `7f928a362fc97de68deea1e7b9bbf20d09df993db35a57e8af14888401e2089e`.
- Đã giải đọc archive và kiểm hash từng tệp/đích symlink/mode, kiểm toàn bộ nguồn không đổi
  trong lúc lưu và kiểm lại trước gỡ. Tất cả PASS; không bỏ tệp ignored hoặc secret local.
- Chỉ sau đó `git worktree remove --force` đúng checkout phụ để gỡ bản đang dirty. `--force`
  được dùng sau bảo toàn/verify theo yêu cầu dọn, không dùng `git clean/reset` trên repository.
- Git admin pointer `.git` bị loại khỏi archive để tránh khôi phục con trỏ checkout hỏng;
  HEAD đã ghi ở trên. Có thể giải nén thành snapshot local riêng để lấy lại mọi tệp, hoặc
  tạo checkout ở HEAD đó rồi phục hồi các tệp cần thiết. Không ghi đè worktree chính để restore.

Repository chuẩn giữ nguyên và không xóa `.backups`, secret, migration hay bằng chứng test.
Bản lưu giữ khả năng khôi phục nên không coi toàn bộ dung lượng checkout là đã được giải phóng.

## Gate và đồng bộ

Đang ghi kết quả cuối ở [evidence](closure-evidence.json). Thay tài liệu và một fixture synthetic C96 cần thiết để gate đúng kịch bản lịch tháng. Không
đổi app/SQL; targeted C96 và lint/typecheck local đang chạy, sau đó CI hiện hữu chạy đủ gate.
Không sửa workflow, test timeout/retry/skip hoặc dependency để vượt CI. Sau Required CI đạt,
chốt context/roadmap bằng commit hồ sơ local rồi dừng; không mở checkpoint mới.

## Khắc phục fixture trong gate chốt

CI đầu `46570459515` trên `87a3513` có4job PASS, shard2 là41PASS/15SKIP/1FAIL, gate tổng
thất bại. Ca C96 thu dư mong task của khoản biến mất nhưng ngày01/12, kỳ30ngày kế tiếp
còn nằm trong tháng12; SQL C117 đúng contract quét cả tháng. Local trước sửa tái hiện đúng
assertion Expected0/Received1. Không coi failure này là flaky/transient hoặc rerun mù.

Phương án kỳ32ngày đã bị schema `loans_interest_cycle_supported` chặn tại beforeAll (chỉ15/30
được hỗ trợ):1FAIL/5NOT_RUN, không tính nghiệm thu và không đổi schema để chấp nhận. Đã sửa
lại fixture đúng miền: giữ kỳ30ngày/rate/tiền, ngày chốt là ngày mai nếu vẫn trong tháng, hoặc
hôm nay ở cuối tháng. Do đó task hiện tại nằm trong window, còn kỳ kế tiếp ngoài tháng, đúng
kịch bản task-removal/focus fallback. Không giảm assertion/tăng timeout/retry/skip.

Kiểm điều kiện lịch cho1.826ngày từ2026–2030 (có năm nhuận) đạt: ngày giải ngân không ở tương
lai, ngày chốt trong tháng, ngày chốt kế tiếp ngoài tháng. Đây là kiểm điều kiện fixture, không
thay thế E2E hoặc đo iPhone. Targeted6/6 PASS,0FAIL/0SKIP, exit0 trong2,9phút với fixture kỳ30ngày đã sửa. Lint/typecheck
local đạt; đang đồng bộ source mới để chạy lại CI đầy đủ. C117 vẫn
bao phủ lịch cả tháng; không thay Dashboard/SQL/financial engine hoặc hợp thức hóa kỳ32ngày.
