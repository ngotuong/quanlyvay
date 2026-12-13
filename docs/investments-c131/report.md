# C131 — Đầu tư theo dự án

Phương án C được duyệt ngày 13/12/2026. Phạm vi triển khai local, chỉ dành cho chủ tài khoản.

## Cách ghi một dự án

1. Mở **Thêm → Đầu tư** trên điện thoại hoặc **Đầu tư** trên máy tính. Tạo dự án và mở dòng tên dự án.
2. Ghi từng lần góp và thu hồi vốn theo ngày thực tế. Số bên cạnh tên dự án là vốn đã góp trừ vốn đã thu hồi.
3. Nếu dùng vốn vay, ghi riêng **Vay ngân hàng**, **Trả gốc ngân hàng**, **Lãi suất vay** và **Trả lãi ngân hàng**.
   Ví dụ vay 30 triệu để góp cùng 70 triệu tiền riêng thì ghi vay 30 triệu và góp 100 triệu.
   Ghi nhận khoản vay ở đây không tạo khoản trong mục Khoản vay.
4. Nhập lãi suất tiền gửi theo phần trăm mỗi năm và ngày bắt đầu hiệu lực.
   Khi đổi lãi suất, thêm một dòng mới. Lãi suất cũ vẫn áp dụng cho khoảng thời gian trước đó.
5. Sau khi kết thúc kỳ, ghi **Kỳ chia lợi nhuận** với phần của mình. Khi nhận tiền, chọn
   **Nhận lợi nhuận** và kỳ tương ứng. Có thể nhận nhiều lần cho đến khi hết phần được chia.
6. Khi ghi nhầm, chọn **Đảo giao dịch**, chọn dòng gốc và ghi lý do. Đảo các lần nhận trước khi đảo kỳ chia.
   Nhật ký giữ dòng gốc, dòng đảo và người thực hiện. Đảo loại tác động của dòng gốc khỏi toàn bộ lịch sử tính toán.

## Đọc kết quả

- Lợi nhuận ròng thực nhận là tổng đã nhận trừ lãi vay thực trả. Chỉ số này không bao gồm
  thuế, phí, lãi chưa trả hay thay đổi giá trị thị trường. Lãi suất vay lưu để đối chiếu với ngân hàng.
- Dư nợ gộp theo dự án. Tiền vay không tự tăng vốn góp. Trả gốc không làm giảm lợi nhuận.
- So sánh tiền gửi dùng toàn bộ vốn còn đầu tư cuối từng ngày, kể cả vốn đi vay. Chênh lệch
  là phần được chia trước chi phí vay trừ lãi tiền gửi giả định trên cùng số vốn.
  Đây là hai chỉ số khác nhau với lãi ròng thực nhận.
- PostgreSQL cộng các đoạn có vốn và lãi suất không đổi theo công thức
  `vốn × %/năm × số ngày / 36.500`, tính cả ngày đầu và cuối kỳ, làm tròn một lần đến đồng.
  Thiếu lãi suất ở đoạn có vốn sẽ hiện cảnh báo. Các kỳ của một dự án không chồng lấn.
- Ngày theo Việt Nam. Bản đầu ghi nhận số tiền dương, kỳ đã kết thúc và khoản nhận từ ngày cuối kỳ.
  Chưa có định giá dự án, phân bổ nợ theo hợp đồng, kỳ lỗ hoặc tự tính lãi phải trả.

## Kiểm soát và phát hành

Sổ `private.investment_entries` bật RLS, khóa quyền truy cập trực tiếp. RPC kiểm tra OWNER
đã hoàn tất đổi mật khẩu, giới hạn theo người dùng, tuần tự hóa ghi trên hàng hồ sơ và
đối chiếu nội dung khi gửi lại cùng mã. Kiểm số dư vốn và dư nợ cuối từng ngày sau ghi.
Các trường tiền trả về dưới dạng chuỗi nguyên. Trang dùng chung chế độ ẩn thông tin của ứng dụng.

- [Migration](../../supabase/migrations/20261213090000_c131_investments.sql)
- [Kiểm thử PostgreSQL](../../supabase/tests/database/227_c131_investments.test.sql)
- [Kiểm thử trình duyệt](../../apps/web/test/e2e/c131-investments.spec.ts)

[Backup nhất quán](../../scripts/lib/consistent-backup.mjs) đã chọn schema private.
Trước phát hành cần diễn tập phục hồi sổ, kiểm nhật ký, quyền và đối chiếu số dư.
[Danh sách xuất Sheets](../../apps/web/src/lib/export/columns.mjs) chưa có dữ liệu chi tiết đầu tư.
Nhật ký xuất metadata sự kiện. Cần quyết định riêng phạm vi đối chiếu Sheets.
Khi cần quay về giao diện trước, giữ nguyên sổ và lịch sử. Không xóa bảng để rollback.

## Nghiệm thu local ngày 13/12/2026

C131 hoàn tất. Lint, typecheck, 172 unit test và build đạt. pgTAP đạt 681 kiểm tra trong
32 tệp, gồm 17 kiểm tra mới. Ví dụ vốn 150 triệu, hoàn 20 triệu, nhận 8 triệu trên 12 triệu
được chia, trả lãi 500.000 đồng cho kết quả còn vốn 130 triệu, chờ nhận 4 triệu, ròng 7,5 triệu.
Kịch bản đổi vốn và lãi suất giữa kỳ cho lãi tiền gửi 51.000 đồng.

E2E toàn bộ có 108 ca đạt, 18 bỏ qua, 0 lỗi trong 28,2 phút. Chrome kiểm tra menu Thêm,
ghi vốn, chia và nhận lãi, vay, trả gốc, lãi suất, đảo lãi đã trả, chế độ riêng tư và hai yêu cầu
đồng thời cùng rút 70 triệu từ 100 triệu vốn. Chỉ một yêu cầu thành công.
Kiểm tra tràn ngang tại 320, 390 và 1.280 px, chưa thử trên iPhone thật.
Đã xác minh sau teardown C20-test còn 0 tài khoản, khoản vay, giao dịch và dòng đầu tư.
Chưa phát hành, chưa kiểm chứng phục hồi dữ liệu đầu tư từ bản sao lưu.
