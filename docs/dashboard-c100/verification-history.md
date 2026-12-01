# C100 — Nhật ký nghiệm thu thiết bị trước ngày01/12/2026

> Lịch sử. OWNER đã miễn phần đo iPhone ngày01/12/2026; không còn yêu cầu đang chờ.
> Xem [báo cáo hiện hành](report.md).

## Việc còn lại

Các ngưỡng remote và rollout đã đạt. C100 còn chờ OWNER đo lại trên cùng iPhone 16 Pro Max,
iOS 26 và cùng mạng, tách cold launch khỏi ít nhất 5 lượt chuyển mục. Sau khi bằng chứng thiết bị
được ghi, cập nhật checkpoint, chạy `git diff --check`, commit tài liệu chốt, push và đợi Required CI
đúng SHA đạt cả 5 job. Loading có nhìn thấy hay không thuộc checkpoint kế tiếp, không dùng làm số đo
tăng tốc C100.

Ngày 16/10/2026, OWNER phản hồi tốc độ vẫn chưa thật sự mượt và tiếp tục tự kiểm. Đây là đánh giá
thiết bị hợp lệ để giữ C100 `IN_PROGRESS`, nhưng chưa có chuỗi ít nhất 5 số đo cold/warm tách biệt
nên chưa thay thế tiêu chí nghiệm thu định lượng. Theo chỉ dẫn mới nhất, C101 UI Khoản vay được làm
trước; C101 không thay RPC, migration hoặc kết quả đo của C100.

Ngày 20/10/2026 trên stable Preview C110, OWNER xác nhận mở app rồi đi Khoản vay → Đối tác →
Thông báo khá tốt, nhưng quay lại Tổng quan chậm hơn lặp lại. Log server cùng phiên ghi
`dashboard.bundle` khoảng 1.469–1.600ms; một lượt `profile.read` tăng tới 1.130,7ms và trang Khoản
vay phát sinh cụm request prefetch chi tiết. Bản khắc phục trong read-path hiện hữu tắt prefetch
suy đoán của link chi tiết/quick action nhưng giữ main-route shell prefetch và dữ liệu Tổng quan
luôn đọc mới. Đây là biện pháp loại contention, không được tính là đã đạt acceptance C100 cho đến
khi OWNER kiểm ít nhất 5 vòng trên iPhone và số đo được ghi lại.

Trên candidate khắc phục C110 ngày 21/10/2026, OWNER thực hiện lại vòng điều hướng đã được yêu cầu
và phản hồi thời gian quay về Tổng quan khoảng 2–3 giây. Hai request Dashboard được runtime ghi đủ
có `dashboard.bundle` 1.566,3ms và 1.470,8ms, `profile.read` 47,4ms và 39,5ms; không còn burst
prefetch các trang chi tiết khoản vay. Đây là bằng chứng cải thiện contention và phù hợp với mức
nền backend khoảng1,5 giây. Vì OWNER trả một khoảng ước lượng chung thay vì năm số đo riêng, C100
vẫn `IN_PROGRESS` và chưa được tuyên bố đạt acceptance định lượng.
