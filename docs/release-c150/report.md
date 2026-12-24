# C150 — Kiểm chứng trước phát hành

Ngày 23/12/2026, giờ Việt Nam. OWNER đã duyệt C150. Trạng thái hiện hành ở
[Project Context](../../PROJECT_CONTEXT.md) và [roadmap](../IMPLEMENTATION_PLAN.md#c150).

## Cơ sở dữ liệu dùng chung và điều kiện phát hành

- Kiểm tra chỉ đọc trên Supabase đã liên kết đúng project. 45 migration khớp đến
  `20261213090000`. Bảy tệp C145–C149 đang chờ, từ `20261223090000` đến `20261223131806`.
- Lịch sao lưu trên Mac chạy mỗi giờ, mã thoát gần nhất bằng 0. Kiểm tra bản chính lúc
  00:45 đạt. Tạo bản chính mới `qlv-prod-20261223T073804Z` lúc 14:38, chạy lại
  `production-backup.mjs check` đạt. Không xóa bản cũ, không chuyển bản sao ra ngoài máy.
- Truy vấn metadata lúc 14:37 xác nhận chưa có bảng `ops_heartbeats` và RPC
  `record_ops_heartbeat`, `get_ops_health`. Lịch sao lưu trên Mac chưa chứng minh được
  cả ba tiến trình backup, Google Sync và scheduler đều được giám sát theo C136.
  Chưa có bằng chứng đối chiếu checksum và phục hồi từ vị trí thứ hai.
- Lúc 14:41, kiểm tra Vercel xác nhận alias Preview và hai alias Production vẫn trỏ tới
  đúng các deployment C135 READY đã ghi trong Project Context. Chưa chạy quy trình
  tạo candidate hoặc thay đổi alias.

## Diễn tập trên bản sao chính

Kiểm tra checksum, GCM, hình dạng SQL, metadata và phiên bản migration trước khi phục hồi.
Dùng quy trình [phục hồi cách ly](../../scripts/rehearse-production-backup.mjs) với
Docker tắt mạng, tắt logging, dữ liệu trên tmpfs. Chỉ giữ kết quả tổng hợp.
Đối chiếu số dòng theo manifest, khóa ngoại cả ba schema có dữ liệu ứng dụng,
quyền RLS, trạng thái buộc đổi mật khẩu và tính lại các khoản vay đạt.

Thử áp bảy tệp theo thứ tự trong bản phục hồi tạm. Lần đầu, đối tượng mới do
`supabase_admin` sở hữu khiến RPC tính khoản vay bị từ chối. Lần hai, chuyển vai trò sang
`postgres` nhưng database vẫn do `supabase_admin` sở hữu nên C145 bị từ chối.
Sau khi xác minh metadata trên hệ thống dùng chung, tạo lại database tạm với chủ sở hữu
`postgres`, phục hồi bằng `supabase_admin`, chạy migration bằng `postgres`. Không cấp thêm quyền.

Lần cuối cả bảy tệp đều chạy thành công. So trước và sau theo cùng ngày nghiệp vụ cho kết quả sau.

- Các hàng trong loans, transactions, loan_lifecycle_events và investment_entries giữ nguyên.
- Kết quả tính từng khoản vay và Tổng quan tháng hiện tại khớp hoàn toàn.
- Dư nợ thấu chi khởi tạo bằng 0. Không còn cặp khoản vay và người nhận có hai thẻ lãi hiệu lực.
- Ba bảng mới bật RLS, authenticated không thể ghi thẳng. Bảy RPC nghiệp vụ cho phép
  authenticated gọi và chặn anon. Quyền theo vai trò được kiểm riêng trên dữ liệu giả.
- Các bộ dữ liệu xuất Sync khớp khi loại notifications và auditLogs khỏi phép so.
  C145 có thể gộp thẻ cũ, ảnh hưởng cả lịch sử và số chưa đọc. Không gửi Push thử.

Đã dọn các container tạm. Thử nghiệm chạy SQL trực tiếp trên bản sao cách ly.
Lịch sử migration và quyền trên môi trường dùng chung vẫn phải kiểm lại sau khi phát hành.
Không có kết quả phục hồi từ vị trí thứ hai trong phép thử này.

## Kiểm thử với dữ liệu giả

Kiểm tra diff, lint, typecheck, 185 unit và build đạt. pgTAP đạt 1.015 kiểm tra trong
37 tệp. DB lint và advisors local không báo vấn đề từ mức cảnh báo. E2E Chrome chạy
31 phút, 116 đạt, 18 bỏ qua, 0 lỗi. Sau dọn, C20-test khớp 52/52 migration, không còn
tài khoản, khoản vay, giao dịch, dòng đầu tư, sự kiện dừng lãi, dòng thấu chi, sao kê,
thông báo, đăng ký hoặc lượt gửi Push. Không còn database diễn tập hoặc container phục hồi.

Chạy `node scripts/backup-consistency.integration.mjs` trên C20-test với 52 migration.
[Kiểm tra thấu chi](../../scripts/lib/overdraft-rehearsal.mjs) dùng RPC để tạo một sự kiện
dừng lãi, ba dòng hạn mức và sáu dòng sao kê, gồm cả thanh toán bị đảo và trích nợ thay thế.
Dữ liệu trước và sau phục hồi khớp, kể cả 10 nhật ký và trường hợp gửi lại cùng yêu cầu.
Chỉ số sau phục hồi trên dữ liệu giả như sau.

| Chỉ số | Kết quả |
| --- | ---: |
| Gốc cho vay đang chờ | 10.000.000 đ |
| Dư nợ thấu chi | 3.500.000 đ |
| Lãi ước tính và đã chốt trong kỳ | 31.500 đ |
| Đã trả sau đảo | 15.000 đ |
| Lãi còn phải trả | 16.500 đ |

Bản sao nhất quán giữ 14 dòng đầu tư dù có ghi thêm ở nguồn trong lúc sao lưu.
Đã dọn hai database tạm. Chạy hàm dựng hàng của Apps Script với snapshot thật từ RPC
trên dữ liệu giả. ID nhật ký trong Sync là chuỗi, đã chuẩn hóa ID của mẫu thử về chuỗi để so.
Có 14 bộ xuất và 13 bộ ánh xạ, interestCycleResets vẫn chưa có tab.
Các sổ mới có dữ liệu truy vết trong auditLogs, chưa có bảng riêng để đối chiếu trực tiếp
dư nợ và từng dòng thấu chi trên Sheets. Không ghi vào Google Sheets hoặc đổi Apps Script.

## Kiểm tra lại ngày 24/12 sau C136

- Đối chiếu ba tín hiệu sao lưu, Google Sync và lịch thông báo trên Production.
  Lúc 15:02 cả ba trong hạn và không có mã lỗi. Supabase liệt kê đúng bảy
  migration đang chờ trên nền `20261223081212`.
- Chạy lại lint, typecheck, build và 192 kiểm thử đơn vị. DB lint sạch.
  pgTAP đạt 1.039/1.039 trên 38 tệp, gồm kiểm thử giám sát C136.
  Diễn tập bằng dữ liệu giả đạt đối chiếu sổ, Tổng quan, quyền và gửi lại.
  Khớp một sự kiện dừng lãi, ba dòng thấu chi, sáu dòng sao kê và mười dòng audit.
- Thử bảy migration trong Docker cách ly, dùng bản sao sau C136. Sổ cũ, tính lãi,
  Tổng quan, các bảng xuất ngoài thông báo và audit, cùng ba trạng thái giám sát
  giữ nguyên. Đối chiếu quyền RLS và RPC đạt. Thử thứ tự gọi tạo và dọn thẻ của
  worker C136 trong transaction rồi quay lui thành công. Không gửi Push thật.
- Auth đạt 6/6. Policy CI và actionlint đạt. Quét Gitleaks trên phần thay đổi
  dự kiến phát hành không phát hiện bí mật. Kiểm tra phụ thuộc không có cảnh báo
  High hoặc Critical. Còn bốn cảnh báo Moderate liên quan đến minimatch và semver.
  Riêng nhóm production có hai kết quả semver cùng mã GHSA-rfgr-cjwv-66j6.
  Đề xuất rà soát riêng các phụ thuộc bắc cầu, chưa đổi phiên bản trong C150.
- Lúc 15:06, alias Preview và hai alias Production trỏ về đúng hai deployment
  C136, trạng thái READY, tất cả Functions có vùng sin1. Vẫn giữ hai bản này
  làm đích quay lui. Xác minh 46/46 phiên bản cũ trên Supabase, không có
  lượt gửi Push đang giữ khóa khi kiểm tra.
- E2E kết thúc lúc 15:36 trong 32,2 phút. 117 đạt, 18 ca tùy chọn bỏ qua,
  0 lỗi. Các ca C136, C145–C149 đều chạy, gồm hai lượt nhắc đồng thời, dừng
  lãi và nhắc gốc, kiểm hạn mức, trả lãi sao kê, giao dịch đảo và xem trước
  chuyển đổi trên mobile và desktop. Sau dọn, C20-test có 53/53 phiên bản.
  Không còn tài khoản, khoản vay, giao dịch, đầu tư, sự kiện dừng lãi, dòng
  thấu chi, sao kê, thông báo, đăng ký Push, lượt gửi hoặc tín hiệu thử.
- Lúc 15:37, kiểm tra bản chính `qlv-prod-20261224T051642Z` đạt. Drive báo
  đã tải lên, không chia sẻ. SHA-256 manifest và tệp dữ liệu mã hóa khớp bản chính.
  Đây là bản diễn tập. Cần tạo và xác minh lại bản mới sát thời điểm áp migration.

## Trình tự phát hành và quay lui

1. Xác minh lại CI đúng SHA, lịch sử migration, quyền và backup mới ở hai vị trí.
   Áp migration trước worker theo [thứ tự C145](../PWA_NOTIFICATIONS.md#c145).
2. Phát hành Preview theo [runbook](../VERCEL_PREVIEW_RUNBOOK.md). Kiểm tra có đăng nhập
   trên URL bất biến, kiểm log, alias và đích quay lui. Phát hành Production candidate
   chưa gán domain, kiểm lại rồi mới promote và kiểm hai alias.
3. Nếu cần quay lui ứng dụng, giữ schema mở rộng và lịch sử. Không tự mở lại thẻ đã gộp,
   gửi lại Push hay chuyển đổi sổ thật. C151 cần đối chiếu và phê duyệt riêng.
