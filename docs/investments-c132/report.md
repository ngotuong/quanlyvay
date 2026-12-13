# C132 — Khôi phục Đầu tư và đối chiếu Sheets

Hoàn tất ngày 13/12/2026 trên C20-test. [Kết quả máy đọc được](evidence.json).

## Diễn tập

Chạy `node scripts/backup-consistency.integration.mjs` sau khi C20-test đã áp C131.
[Chương trình](../../scripts/backup-consistency.integration.mjs) kiểm nhãn Docker, chỉ đọc cấu trúc
từ database thử nghiệm rồi tạo hai database mới. [Dữ liệu giả và kiểm tra](../../scripts/lib/investment-rehearsal.mjs)
dùng RPC ứng dụng. Bản sao chung bốn schema được mã hóa bằng khóa ngẫu nhiên trong RAM,
xác thực trước khi nạp. Cả hai database tạm đã gỡ. Không truy cập tài khoản hoặc dữ liệu thật.

| Đối chiếu | Kết quả |
| --- | --- |
| Ghi đồng thời | Nguồn tăng từ 14 lên 15 dòng trong lúc dump. Manifest và đích giữ đúng 14 dòng tại thời điểm chụp. |
| Toàn vẹn | JSON danh mục, toàn bộ sổ và 14 dòng nhật ký giống hệt nguồn trước khi ghi thêm. Kiểm khóa ngoại cả schema private. |
| Vốn và nợ | Góp 150 triệu, hoàn 20 triệu, còn 130 triệu. Vay 30 triệu, trả gốc 10 triệu, còn nợ 20 triệu. |
| Đảo và lãi | Đảo lần nhận 9 triệu, ghi lại 8 triệu trên kỳ 12 triệu. Còn chờ 4 triệu. Trừ lãi đã trả 500.000 đồng còn ròng 7,5 triệu. |
| Lãi suất | Tiền gửi đổi từ 3,65% sang 7,30%, lãi so sánh 51.000 đồng. Lãi suất vay giữ 8,125%. |
| Quyền | OWNER đọc và ghi được. EDITOR bị từ chối đọc và ghi. Anon không có quyền chạy hai RPC. RLS bật và authenticated không được đọc hoặc sửa bảng trực tiếp. |
| Gửi lại | Cùng mã và nội dung trả ID cũ, sổ và nhật ký không tăng. Đổi số tiền cùng mã bị từ chối. Ghi mới tạo đúng một nhật ký rồi rollback giao dịch thử. |

Unit 172/172 và pgTAP 681/681 trên 32 tệp đạt. Không thay runtime hoặc giao diện.
Thời gian trong evidence chỉ phản ánh mẫu nhỏ local. Chưa diễn tập với backup thật, quyền
hạ tầng Production, Google API hoặc thiết bị thật. Khóa thử không được lưu.

## Google Sheets một chiều

Đã gọi RPC xuất thật trên bản phục hồi bằng vai trò service_role local, chạy hàm kiểm payload
và dựng hàng từ [Core.js](../../apps/google-sync/src/Core.js) với [Config.js](../../apps/google-sync/src/Config.js).
Một giao dịch mới đổi sourceVersion, thêm đúng một dòng audit, giữ nguyên 13 bộ dữ liệu khác.
Dòng lịch sử chứa ID, người thao tác, bảng, ID bản ghi, thao tác, thời điểm và request ID.
Không xuất tên dự án, số tiền, lãi suất hoặc ghi chú đầu tư.

Kiểm tra đầu tiên kỳ vọng 13 bộ xuất và thất bại. [C119](../../supabase/migrations/20261112130000_c119_interest_cycle_reset.sql)
đã thêm interestCycleResets vào snapshot. Kiểm tra cuối xác nhận chính xác 14 bộ xuất,
13 bộ có ánh xạ, riêng interestCycleResets chưa có tab riêng. Tổng quan là tab tổng hợp.
Ghi nhận chênh lệch này để xem xét riêng. Không suy ra mất dữ liệu trong PostgreSQL.

| Phương án | Lợi ích và giới hạn |
| --- | --- |
| Giữ hiện trạng, đề xuất cho lần đầu | Không mở rộng quyền xem dữ liệu đầu tư qua workbook. Chỉ truy vết sự kiện, chưa so được số dư trong Sheets. |
| Thêm tổng hợp theo mã dự án | Đối chiếu vốn, nợ và lãi ròng mà không cần ghi chú. Cần duyệt người được xem và phạm vi cột. |
| Sổ chi tiết riêng | Đối chiếu từng kỳ và dòng đảo bằng ID gốc. Cần workbook giới hạn quyền, xử lý số lớn dạng chuỗi và kiểm trùng. |

Nếu mở rộng, dùng snapshot PostgreSQL, nâng phiên bản đồng bộ đồng thời ở hai đầu hoặc duy trì
tương thích v3. So số lượng, hash và tổng sau lần ghi đầy đủ, kiểm gửi lại và khôi phục khi ghi dở.
[Nhánh unchanged](../../apps/google-sync/src/Code.js) chỉ kiểm cấu trúc và cursor, không phát hiện
mọi sửa tay trong ô. Không ghi ngược từ Sheets.

## Đề xuất phát hành và quay lui

1. C133 nếu duyệt, giữ nguyên phạm vi Sheets. Kiểm tra diff, secret, push và chờ CI đúng SHA.
   Xác minh đích Supabase, ledger và bản sao mới đã xác thực trước migration. Dừng nếu có sai lệch.
2. Nếu Preview dùng chung Supabase với Production, ghi rõ migration sẽ tác động database chung.
   Chỉ áp migration C131 đã duyệt, kiểm quyền và khả năng tương thích ứng dụng cũ.
   Theo [runbook](../VERCEL_PREVIEW_RUNBOOK.md), chạy pnpm deploy:preview từ root.
   Kiểm Auth, quyền, ẩn tiền, trang Đầu tư trên URL bất biến và alias, không tạo giao dịch thật.
3. Dành Production cho checkpoint riêng. Chỉ promote sau smoke và kiểm runtime.
   Nếu lỗi, đưa alias về deployment tốt đã ghi trước khi chuyển. Giữ sổ, lịch sử và migration.
   Nếu lỗi quyền RPC, quay lui giao diện không đủ. Ngừng phát hành và xử lý quyền bằng migration
   đã duyệt. Phục hồi dữ liệu vào đích cô lập và đối soát trước mọi quyết định thay dữ liệu.
