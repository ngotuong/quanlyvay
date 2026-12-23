# Giám sát vận hành C136

## Dữ liệu và quyền

Migration `20261223081212_c136_ops_health.sql` chỉ thêm đối tượng. Bảng
`public.ops_heartbeats` có RLS, không cấp quyền trực tiếp cho API. OWNER đang hoạt động
và đã đổi mật khẩu đọc `get_ops_health()`. Chỉ service_role gọi được
`record_ops_heartbeat` và `generate_ops_alerts`. Mã lỗi lấy từ danh sách cố định.

| Tiến trình | Quá hạn sau | Điều kiện thành công |
| --- | ---: | --- |
| Sao lưu | 26 giờ | Bản chính qua xác thực và hai tệp ở thư mục đồng bộ khớp checksum |
| Google Sheets | 3 giờ | Đồng bộ hoàn tất hoặc xác nhận không đổi, trạng thái COMPLETED |
| Lịch thông báo | 2 giờ | Runner xác thực đúng và hoàn tất với HTTP 200 |

Lỗi rõ ràng hoặc chưa có lần thành công cũng làm hiện thẻ trên Tổng quan.
Trước khi ghi thành công mới, runner kiểm tra cả lần chạy trước và tạo tối đa một
OPS_ALERT mỗi ngày Việt Nam cho từng OWNER. Push dùng hàng đợi, giờ nhận và quy tắc
chống trùng sẵn có. Khi runner dừng hẳn, thẻ vẫn hiện nhưng Push phải chờ runner hoạt động lại.
Cảnh báo đã tạo nằm trong lịch sử, có thể mở để đánh dấu đã đọc và đi tới Tổng quan.

## Cấu hình

- Vercel dùng biến server `OPS_MONITORING_ENABLED=true` và `OPS_HEARTBEAT_SECRET`
  riêng cho từng môi trường. Preview không ghi tín hiệu thay Production. Endpoint
  `POST /api/ops/heartbeat` chỉ nhận backup và google_sync, giới hạn 512 byte.
- Production dùng khóa ngẫu nhiên 32 byte biểu diễn bằng 64 ký tự hex. Lưu trong
  Keychain dịch vụ `com.ngotuong.quanlyvay.ops` và Script Properties
  `OPS_HEARTBEAT_SECRET`. Giữ riêng khóa giải mã sao lưu. Không lưu khóa trong
  nguồn, tệp cấu hình, log, workbook hoặc Google Drive.
- Chỉ cấu hình thư mục trên tài khoản cá nhân đã được xác nhận. Tạo thư mục riêng
  `Tin Dung - Encrypted Backups` ở gốc Drive của tôi. Đặt dấu nhận diện ngẫu nhiên
  64 ký tự hex trong `qlv-mirror.txt`. Cấu hình local `.backups/.c136-drive.json`
  gồm mount là tên thư mục GoogleDrive của tài khoản trong Library/CloudStorage,
  drive là tên Drive của tôi trên máy, folder là tên thư mục riêng và marker là dấu
  nhận diện trên. Không chứa khóa hoặc cookie. Giới hạn quyền tệp cho chủ máy.
- Dùng bản build `apps/google-sync/dist` khi cập nhật Apps Script. Kiểm lại mã remote
  trước push và sau push. Không thay đổi lịch trigger hoặc cột dữ liệu Sheets.

## Backup và nghiệm thu

`node scripts/production-backup.mjs check` chỉ kiểm bản chính, không gửi heartbeat.
`run` tạo ngay, `ensure` dùng ngưỡng 20 giờ hiện có. Sau khi xác thực GCM, cấu trúc
SQL, metadata và checksum, chỉ sao chép ciphertext và manifest, công bố manifest sau cùng.
Đọc lại hai tệp và kiểm SHA-256. Lần sau có thể bổ sung tệp thiếu. Nếu trùng tên khác
nội dung, dừng với MIRROR_FAILED, không ghi đè. Chỉ tính thành công một lần cho mỗi
bản mới hoặc khi khắc phục được lỗi đã ghi. Lỗi giám sát không làm mất bản chính.
Giữ kế hoạch 7 ngày, 4 tuần, 12 tháng ở dạng dry-run, chỉ xem xét xóa sau khi OWNER duyệt.

Đọc lại từ thư mục đồng bộ trên Mac chưa chứng minh Drive đã nhận dữ liệu.
Đối chiếu trên Drive đúng tài khoản, kiểm quyền riêng tư, tải lại bản từ xa,
đặt hai tệp trong `.backups/.c136-download/<backupId>/` tách biệt với bản chính.
Chạy `node scripts/rehearse-production-backup.mjs <backupId> --mirror-download`
trong vòng 24 giờ. Công cụ so manifest với bản chính, kiểm SHA-256 và GCM của bản
tải lại, phục hồi trong Docker cô lập theo [runbook](BACKUP_RESTORE.md) rồi đối chiếu
số dòng kể cả private.investment_entries và các khóa ngoại của schema private.
Tham số này dùng cho nghiệm thu khi còn bản chính. Nếu mất bản chính, dùng quy trình
khôi phục độc lập trong runbook. Không ghi số liệu tài chính vào báo cáo.
Kiểm cả ba lần chạy thành công trong 24 giờ đầu trước nghiệm thu.

## Quay lui

Đặt OPS_MONITORING_ENABLED=false rồi triển khai lại để tắt thẻ và tạo cảnh báo mới.
Giữ bảng và lịch sử. Nếu cần, quay về deployment tốt trước đó, giữ nguyên lịch sao lưu
và bản chính. Có thể khôi phục bản Apps Script trước đó mà không sửa workbook.
Không xóa backup, dữ liệu thật hoặc khóa giải mã trong quá trình quay lui.
