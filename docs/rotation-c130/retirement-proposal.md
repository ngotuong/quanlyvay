# C130 — Đề xuất bổ sung thu hồi deployment chứa secret cũ

Trạng thái: `COMPLETED` ngày01/12/2026; phê duyệt đã nhận ngày30/11/2026.
OWNER trả lời trực tiếp “Đã đăng nhập cả hai. Tôi phê duyệt”
sau yêu cầu duyệt đúng sáu deployment trong tài liệu này. Chỉ thực hiện sau toàn bộ guard/cutover/
hậu kiểm bên dưới. Full/incremental và Production/Auth/runtime đã đạt; đã xóa6/6ID với guard
project/alias và `--safe`, từng URL404/ID không còn trong inventory. Không đổi chính sách truy cập.
Inventory cuối9Ready, giữ6Preview lịch sử và Production/rollback mới; cả9URL từ chối secret cũ401.
Auth/runtime/Google Sync sau retirement đạt. Chi tiết nằm trong report/evidence; không còn thao
tác đang chờ của phạm vi bổ sung này.

## Bằng chứng và tác động

Inventory toàn project trước cutover có12deploymentReady, không còn trang kế tiếp. Kiểm bằng
header, không ghi response tài chính: cả6Production chấp nhận secret cũ200; cả6Preview trả401.
Đổi project env chỉ áp dụng vào deployment mới. Sau khi promote, URL bất biến của những bản cũ
vẫn có thể dùng secret cũ để gọi export. [Bằng chứng kiểm từng URL](historical-endpoints.json).
[Vercel xác nhận env cũ được giữ ở deployment cũ](https://vercel.com/docs/environment-variables/rotating-secrets).

Đề xuất xóa đúng6deploymentProduction dưới đây **sau khi** bản phục vụ và rollback mới dùng
secret mới đã đạt nghiệm thu. Thao tác này loại bỏ build/Functions cùng URL bất biến cũ; không
xóa Git/source, project, domain, tài khoản, Google Sheet hoặc dữ liệu Supabase. Không thể khôi phục
nguyên URL deployment bằng luồng rebuild thông thường; source lịch sử vẫn có thể build lại thành
deployment mới. Vì xóa cả các bản rollback lịch sử, đã nhận OWNER duyệt bổ sung theo AGENTS mục4.

| Mốc | Deployment ID | Secret cũ |
| --- | --- | --- |
| C124, đang phục vụ trước cutover | `dpl_DkfXoQXPgfSN91FUeTZK2QgLgKGF` | 200 |
| C123, rollback trước cutover | `dpl_3d4kHuDVC6brikFPe2mV6pUewYqs` | 200 |
| C122 | `dpl_5YNAdxrxHVuNkgHMuxF8deBFKmxW` | 200 |
| C121 | `dpl_DHfobW9VBsc4BacejizJ1MkDkE8z` | 200 |
| C119 | `dpl_9max1ga7TvFsS36kSd9sTrWtx6TW` | 200 |
| C118 | `dpl_9stGwkm8nA4bhiKcDXZySmrukhtr` | 200 |

Giữ nguyên6deploymentPreview vì không chấp nhận secret đã hiển thị. Không tự tăng retention,
bật/tắt Deployment Protection, thêm firewall rule hoặc xóa deployment ngoài danh sách để xử lý.

## Điều kiện bắt buộc trước xóa

1. Đúng project, source payload không đổi web/Supabase so với C124; gate local và immutable smoke
   đạt. Có candidate và một deployment rollback riêng dùng secret mới, Ready/Production/sin1.
2. OWNER đã nhập secret mới vào Apps Script khi công cụ yêu cầu takeover; promote phối hợp và
   hậu kiểm alias/Auth/runtime/export/full/incremental đúng. Secret mới200, secret cũ401 trên
   các bản mới và domain đang phục vụ; cursor/state/dữ liệu đúng.
3. Re-inspect cả6ID và alias ngay trước thao tác. Mỗi deployment thuộc đúng project và không còn
   domain đang phục vụ, không là candidate/rollback mới. Sai một guard thì không xóa ID đó.
4. Chỉ gọi API xóa6ID đã được duyệt. Sau mỗi lần, xác minh deployment đã bị loại bỏ và URL cũ
   không còn xuất dữ liệu;401/404/410 đều chặn credential,200 là thất bại phải dừng.
5. Inventory lại project, đủ bản phục vụ/rollback mới và Preview giữ nguyên; smoke lại domain/
   runtime/Google Sync. Không tuyên bố secret cũ hết hiệu lực toàn project nếu còn URL nhận200.

Nếu không được duyệt, giữ nguyên các deployment cũ, báo rõ rủi ro và không đánh dấu C130 hoàn tất
toàn bộ việc thu hồi credential. Không thay thế phê duyệt bằng suy luận từ các checkpoint lịch sử.
