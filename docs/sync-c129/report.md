# C129 — Rollout Google Sync C127

Trạng thái: `COMPLETED` ngày 30/11/2026 theo phê duyệt trực tiếp.
Source nền local `7376a15`, gồm bản sửa C127 tại `868b415`. Đã rollout và nghiệm thu Apps Script.

## Đã kiểm chứng

- Git ban đầu sạch, `main` ahead origin/main 5 commit. Source runtime local không đổi trong C129.
- clasp 3.3.0 đọc được đúng project `QuanLyVayCaNhanSync`, script ID khớp liên kết local bị ignore.
  Bound workbook ID `1Q12dJCgCvDIjEQyRpeFVtbepGzTl6AsJ_KimAnEvjA8` khớp metadata project.
  Drive metadata xác nhận workbook là spreadsheet, ownedByMe, có quyền canCopy/canEdit trong
  phiên clasp. Đã xuất XLSX chỉ trong RAM để đối chiếu, chỉ lưu digest/count/contract trong cache
  bị ignore; không lưu workbook thật hoặc hàng dữ liệu vào tệp/log/Git.
- Revision mới nhất v6: `C55 readable Google Sync reconciliation tabs`; remote có bốn file
  appsscript/Code/Config/Core, có hàm `getGoogleSyncStatus`. Chưa tạo version/deployment mới.
- SHA-256 source hiện hành trước mọi push:

| File | SHA-256 |
| --- | --- |
| appsscript | `ed83f59eb02404448253db444b4ecf2778ecd0b54c23d55d2d0473554ed8a474` |
| Code | `b6e28ccfeb0ee58445fcbd49b2a01ce46d0dd582f056c196a4b042719766ff4a` |
| Config | `d3082ca953a87547231e0c936a96a21e20866eef394990195068613997876ffa` |
| Core | `f15081219cd53db77c2b8fa2d88683a0333ff398fe2feda7064e8606aa44cc26` |

## Đính chính preflight và phương thức thực thi

Hai hồ sơ credential hiện hữu (`default`, `quanlyvay-google`) đều thiếu bốn scope manifest:
`spreadsheets`, `drive`, `script.external_request`, `script.scriptapp`. Có quyền quản lý source
không đồng nghĩa có quyền thực thi nghiệp vụ. `getGoogleSyncStatus` qua clasp và gọi trực tiếp
devMode đều trả HTTP403/PERMISSION_DENIED. Sheets metadata trả403 vì `accessNotConfigured`:
Sheets API chưa bật trên OAuth project của clasp; không kết luận403 này do scope. Không bật API
hoặc cấp thêm quyền. Drive API hiện hữu vẫn đủ quyền export/copy đúng workbook.

[Tài liệu Google Execution API](https://developers.google.com/apps-script/api/how-tos/execute)
yêu cầu token bao phủ scope của script và OAuth client cùng standard Cloud project. Settings UI
cho thấy script đang dùng GCP Mặc định, chưa đáp ứng điều kiện standard project cho Execution
API; scope thiếu là bằng chứng độc lập đã kiểm chứng. Không tự tạo
OAuth client, cấp thêm scope hoặc đổi IAM để vượt blocker.

Sau phản hồi của OWNER, đã kiểm tra trang Tổng quan thay vì suy từ email clasp: Chrome hiện hữu
là Chủ sở hữu/Tôi của đúng Apps Script và bound workbook. Trang trigger xác nhận cả hai trigger
do Tôi sở hữu, chạy HEAD, 0% lỗi. Bảy ngày gần nhất152 execution,0% lỗi. Yêu cầu đăng nhập lại
trước đó là quá sớm; đã gỡ blocker và tiếp tục qua editor hiện hữu. Không đăng nhập/đăng xuất.

Đọc chọn lọc metadata Script Properties bằng DOM, không lấy secret: folder
`1loMcJEzDvy5r38K2nz7nCqQHg9KFfz_P`, URL Production, cursor
`e44d345ab2898e6ddf0272fdb9f41caf`, LAST_SYNC_AT `2026-11-30T06:54:47.036Z`, stateCOMPLETED.
Folder đúng `QuanLyVayCaNhan_Backups`, không trashed, ownedByMe/canAddChildren; đối chiếu cả UI.
Workbook UI xác nhận Việt Nam/(GMT+07:00) Hà Nội; manifest script Asia/Ho_Chi_Minh.

## Rollout và rollback đã giữ

- Source rollback giữ trong `.cache/c129/source-rollback/` và payload rollback ignored, quyền file
  0600; hash như trên. Không đổi source rollback hoặc version v6.
- Bản sao `QLV_C129_PreRollout_2026-11-30`, ID `1TwFhoLjbsFYNyxJo-Ipf7zwCxTGBHKMD0-TiFoPctrs`,
  tạo trong đúng folder cấu hình trước push/full sync. So sánh toàn bộ ô xuất XLSX bằng digest
  khớp14/14tab. Không purge/xóa snapshot.
- Workbook trước rollout đủ14tab/13dataset, header khớp contract13/13; không có formula trong
  các hàng dữ liệu. Counts theo thứ tự contract:18/40/417/27/10/0/1/0/0/583/0/73/873.
- Gate local chạy lại đạt trước push. `clasp push` từ apps/google-sync đúng liên kết hiện hữu,
  đẩy4file lúc14:07:06. Đọc lại API so sánh byte khớp4/4 dist. Code mới SHA-256
  `8dfd079aa0d2c6a94c216651769d5344c1ff14c711ac355ffd1ee2763b29e5af`, Core mới
  `fc7a9df833453e3f17bf4bd0626f71fc514e1675ff262b4af2afca2b1b8d082f`; Config/manifest giữ nguyên.
- Chọn và chạy `runGoogleSheetFullSync` bằng editor của chủ sở hữu, bắt đầu14:07:49.
  Không chạy installer vì folder/trigger/contract đã đúng; không chạy weekly snapshot vì retention.

## Nghiệm thu remote

| Kiểm tra | Kết quả |
| --- | --- |
| Full canonical sync | Editor báo hoàn tất14:08:38, không báo lỗi |
| Mốc thành công sau full | `2026-11-30T07:08:37.163Z` UTC; stateCOMPLETED |
| Cursor/overview sourceVersion | Cùng `e44d345ab2898e6ddf0272fdb9f41caf` trước/sau |
| Tab/header | Đủ14tab/13dataset, header đúng13/13 |
| Dữ liệu canonical | Cell digest13/13dataset khớp trước full và bản sao rollback; count giữ nguyên |
| Tổng quan | Chỉ mốc export thay đổi; sourceVersion/count giữ nguyên |
| Incremental nguồn không đổi | `runGoogleSheetSync`14:11:53–14:11:58 thành công |
| Mốc sau incremental | `2026-11-30T07:11:57.982Z` UTC; cursor giữ nguyên, stateCOMPLETED |
| Không ghi lại workbook khi unchanged | So sánh digest toàn bộ14tab sau full/sau incremental khớp14/14 |
| Trigger | Vẫn đúng2trigger, chủ sở hữuTôi, HEAD,0% lỗi; không tạo/sửa/xóa trigger |
| Lịch trigger | Sync1giờ/lần; snapshotChủ nhật02:00–03:00GMT+7; chỉ đọc rồi Hủy dialog |
| Snapshot eligibility | Có mốc/cursor/stateCOMPLETED/contract đúng/folder hợp lệ; LAST_SNAPSHOT_WEEK giữ2026-W49 |

Bằng chứng tổng hợp không chứa hàng dữ liệu: [evidence.json](evidence.json). XLSX được tải/xử lý
trong RAM, không ghi bản workbook xuống đĩa. Digest dựa trên địa chỉ ô/giá trị/formula trong các
hàng có nội dung; so sánh bảo toàn giá trị, không khẳng định mọi style/độ rộng hoặc tài nguyên
Google khác đều được giữ nguyên.

Không gọi `runWeeklySnapshot` sau rollout vì nhánh đó có retention; đủ điều kiện cấu trúc được
đối chiếu từ metadata/source, còn lần trigger tuần kế tiếp chưa quan sát. Không thử xóa tab,
đổi header hoặc chèn dữ liệu giả trên workbook vận hành. Các lỗi/recovery/concurrency chỉ được
thử bằng30test mock local; quota thực, sự cố Drive và chỉnh tay đồng thời chưa được fault-inject.

## Sự cố hiển thị Script Properties

Trong một lần chuyển từ Settings về Editor, `getAXState` chạy trước khi navigation hoàn tất và
trả màn hình Settings cũ có hai giá trị secret (`SYNC_API_SECRET`,
`VERCEL_PROTECTION_BYPASS_SECRET`) vào lịch sử công cụ của hội thoại. Không chép giá trị đó vào
tệp/Git/báo cáo; không có bằng chứng công khai hoặc sử dụng trái phép. Đã chuyển sang kiểm DOM
chọn lọc và chờ heading editor visible trước đọc trạng thái. Đây là lỗi thao tác của agent.
Đề xuất C130 xoay secret đồng bộ và đánh giá thu hồi/xoay bypass đã hiển thị; không
tự đổi secret trong C129 vì acceptance mục5 cấm thao tác này.

## Gate local ngày 30/11/2026

| Gate | Kết quả |
| --- | --- |
| Sync unit tests | PASS 30/30, dữ liệu giả trong VM/mock |
| Sync typecheck | PASS |
| Sync build | PASS; dist local bị ignore |
| `pnpm lint` | PASS |
| `git diff --check` | PASS |

Không đổi web/database; E2E, Auth và pgTAP không chạy lại trong rollout Apps Script.
Local gate không thay thế nghiệm thu Apps Script/Sheets/Drive thật.

## Kết thúc và ranh giới

Acceptance C129 đạt; không cần rollback. Source rollback ignored và workbook backup vẫn còn
nguyên. Nếu cần khôi phục phải xác minh lại đích/revision, dùng payload source đã giữ hoặc gói
source rollback; không tự restore workbook đè lên dữ liệu mới hoặc ghi ngược Supabase.

Không sửa trigger/secret/IAM, tạo version/deployment, Vercel deploy, Supabase mutation/migration
hoặc Git push. Không còn blocker rollout C129; sự cố secret được đề xuất xử lý ở C130 riêng.
C100 vẫn chờ chuỗi số đo iPhone, không tiếp tục trong C129.

C130 `AWAITING_APPROVAL`; dừng sau khi cập nhật hồ sơ, không tự đổi credential.
