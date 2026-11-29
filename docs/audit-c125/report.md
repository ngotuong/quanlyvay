# C125 — Ma trận audit sau C123–C124

Ngày: 29/11/2026. Source ứng dụng: `2511ee960a745af40734be1f8eb6228164cbb44f`;
HEAD hồ sơ lúc bắt đầu: `aae62b0`. Phạm vi chỉ audit local, kiểm thử dữ liệu giả và tài liệu.
Không đọc dump/khóa/dữ liệu vận hành, gọi remote, push, deploy hoặc sửa runtime trong C125.

## Kết luận

Không xác nhận P0/P1 mới trong phần đã rà soát. Có **3 phát hiện P2 còn mở**: hai lỗi đối chiếu
Google Sheets đã tái hiện bằng VM và một rủi ro nhất quán backup có căn cứ trực tiếp từ code.
Không có bằng chứng rằng backup Production đã hỏng hoặc dữ liệu thật đang sai. Không gán các
khoảng trống nghiệm thu thiết bị/remote thành lỗi sản phẩm đã xác nhận.

Các sửa C113/C114/C122/C123/C124 được đối chiếu lại với code/test hiện tại, không tiếp tục các
đề xuất cũ đã hoàn tất. C100 vẫn thiếu chuỗi số đo iPhone. Advisory moderate dev-only từ C124
được giữ là rủi ro P3 đã biết, không phải kết quả dependency scan mới của C125.

## Phương pháp và mức bằng chứng

- **LOCAL-NEW**: thực thi trong C125 trên máy local, dữ liệu giả.
- **SOURCE**: đọc code hiện tại và đường gọi; chứng minh cơ chế, không chứng minh trạng thái remote.
- **RELEASE**: bằng chứng phát hành C122–C124 đã ghi trong hồ sơ; không kiểm remote lại ở C125.
- **DEVICE-OWNER**: OWNER xác nhận thiết bị/phiên đăng nhập; không diễn giải thành agent đo console.
- **PENDING**: chưa đủ bằng chứng để kết luận trong phạm vi này.

Source tree lúc bắt đầu sạch, branch main ahead origin 1 commit tài liệu. Chỉ thay report/context/
roadmap; kiểm thử sử dụng PostgreSQL local và mock Apps Script, không gửi Push/ghi Sheet thật.

## Phát hiện theo ưu tiên

### C125-01 — P2: bộ backup không giữ một snapshot chung giữa Auth, app và migration

**Vị trí:** [production-backup.mjs:87](../../scripts/production-backup.mjs#L87),
[production-backup.mjs:95](../../scripts/production-backup.mjs#L95),
[production-backup.mjs:106](../../scripts/production-backup.mjs#L106).

**Bằng chứng SOURCE:** script gọi sáu lệnh dump tuần tự, mỗi lần tạo tiến trình `supabase db dump`
riêng ở dòng 41. Không truyền snapshot chung hoặc giữ transaction export snapshot; migrationVersion
được đọc sau tất cả dump. Checksum, GCM và SQL-shape chỉ xác nhận từng tệp, không xác nhận các tệp
đại diện cùng một thời điểm. Runbook đã nêu giải pháp một dump chung tại
[BACKUP_RESTORE.md:100](../BACKUP_RESTORE.md#L100), nhưng script chưa thực hiện.

**Tác động:** mutation trong khoảng giữa các dump có thể làm Auth/profile hoặc schema/migration
không cùng phiên bản khi phục hồi. Ví dụ profile app được dump trước một lần reset mật khẩu,
nhưng Auth password mới được dump sau reset: cặp trạng thái phục hồi không còn đúng generation/
must-change tại cùng thời điểm. Migration chạy giữa schema dump và migration-data cũng có thể
làm manifest công bố phiên bản không tương ứng schema. Đây là phân tích tình huống từ cơ chế;
chưa tái hiện restore lỗi và chưa quan sát sự cố Production. P2 do ảnh hưởng khả năng phục hồi,
không xếp P1 khi chưa chứng minh hỏng recovery point thực tế.

**Đề xuất C126:** tạo một logical dump nhất quán cho toàn bộ schema cần thiết hoặc các dump dùng
cùng exported snapshot; metadata migration/row counts cũng lấy tại snapshot đó. Kiểm thử concurrent
mutation bằng dữ liệu giả và restore vào DB cô lập, kiểm FK/Auth/RLS/lãi/số dư. Backup cũ vẫn giữ;
không xóa hoặc thay lịch/secret remote trong bước sửa local. Nếu cần áp dụng vận hành hoặc đọc
backup thật, mở phạm vi/phê duyệt riêng rõ đích.

### C125-02 — P2: cài lại hạ tầng Sync xóa dữ liệu đối chiếu nhưng giữ cursor thành công

**Vị trí:** [Code.js:51](../../apps/google-sync/src/Code.js#L51),
[Code.js:59](../../apps/google-sync/src/Code.js#L59),
[Code.js:150](../../apps/google-sync/src/Code.js#L150).

**Bằng chứng LOCAL-NEW:** `installGoogleSyncInfrastructure()` gọi apply với `tables:{}`,
`sourceVersion:not-synced`; apply gọi `sheet.clear()` trên mọi tab dữ liệu. Với một tab Khoản vay
có hàng giả, cursor `v1` và state `COMPLETED`, chạy installer xong hàng biến mất, cursor vẫn `v1`,
state vẫn `COMPLETED`. Trigger đồng bộ được tạo lại bình thường. API export so sánh đúng cursor tại
[route.ts:20](../../apps/web/src/app/api/google-sync/export/route.ts#L20), vì vậy lượt kế tiếp có thể
trả unchanged và không phục hồi nội dung bị xóa cho tới full sync hoặc sourceVersion đổi.

**Tác động:** thao tác được mô tả “idempotent setup” và được hướng dẫn chạy lại sau cấu hình có thể
làm mất bản đối chiếu hiện hành và khiến snapshot tiếp theo sao chép workbook rỗng. Supabase không
bị thay đổi; full canonical sync là đường phục hồi. Test hiện hữu chỉ kiểm số tab/trigger/folder
khi reinstall, không kiểm bảo toàn hàng/cursor:
[google-sync.test.mjs:307](../../apps/google-sync/test/google-sync.test.mjs#L307).

**Đề xuất C127:** installer chỉ sửa header/format/trigger khi workbook đã tồn tại, giữ dữ liệu;
dùng chung ScriptLock với sync/snapshot/restore. Nếu buộc tái tạo nội dung thì đánh dấu IN_PROGRESS
và vô hiệu cursor trước thao tác, không công bố thành công/snapshot trước canonical sync. Test
reinstall trên workbook đã đồng bộ có dữ liệu và test tranh chấp lock.

### C125-03 — P2: nhánh unchanged che giấu tab đã bị xóa

**Vị trí:** [Code.js:112](../../apps/google-sync/src/Code.js#L112),
[Code.js:115](../../apps/google-sync/src/Code.js#L115),
[Code.js:131](../../apps/google-sync/src/Code.js#L131).

**Bằng chứng LOCAL-NEW:** xóa tab Khoản vay khỏi mock workbook có cursor `v1`; mock API trả
`{schemaVersion:3,sourceVersion:'v1',unchanged:true}`. `ensureSpreadsheetContract_` tự tạo lại tab
chỉ có header; `runGoogleSheetSync()` trả unchanged và tăng LAST_SYNC_AT. Không fetch full dù dữ
liệu tab chưa được tái lập. Đây là ca structural drift, không phải payload thiếu bảng mà C113 đã sửa.

**Tác động:** workbook không đủ dữ liệu nhưng trạng thái đồng bộ báo mới/thành công, dẫn đến đối
chiếu sai hoặc snapshot thiếu. Người dùng có thể gây ra qua xóa tab; không khẳng định đã xảy ra
trên Sheet thật. Việc chỉnh/xóa riêng các ô cũng chưa có hash để tự phát hiện; tách thành giới hạn
thiết kế, không coi probe xóa tab đã chứng minh phát hiện mọi loại drift.

**Đề xuất C127:** kiểm structural integrity trước chấp nhận unchanged; thiếu tab/contract sai phải
bỏ cursor và lấy full snapshot ngay hoặc fail rõ, giữ LAST_SYNC_AT cũ. Chỉ cho snapshot khi bản
đối chiếu canonical đã khôi phục. Cân nhắc checksum/row-count ở checkpoint sau nếu cần phát hiện
drift nội dung; không biến Sheets thành nguồn ghi ngược.

### Rủi ro P3 đã biết và giới hạn chưa xếp lỗi

- C124 ghi 1 moderate `minimatch` trong dev tooling, production audit sạch. Lockfile có các bản
  ở [pnpm-lock.yaml:1671](../../pnpm-lock.yaml#L1671). C125 không query advisory registry mới,
  không kết luận tất cả dependency hôm nay sạch. Nâng bản vá tương thích trong checkpoint maintenance
  sau; không tự nâng major hoặc thay override khi chưa phân tích chain.
- Backup phụ thuộc máy macOS/Keychain ([plist:9](../../scripts/com.ngotuong.quanlyvay.backup.plist#L9),
  [BACKUP_RESTORE.md:103](../BACKUP_RESTORE.md#L103)); máy tắt/offline lâu có thể vượt RPO. Đây là
  rủi ro vận hành đã biết, không phải bằng chứng lịch hiện tại lỗi. Chưa xác minh PITR/off-machine
  copy/LaunchAgent hiện tại trong C125; không nâng giả định thành P1/P2 mới.

## Ma trận yêu cầu → bằng chứng → giới hạn

| Hạng mục | Đối chiếu hiện hành | Kết luận và giới hạn |
| --- | --- | --- |
| Login, session, reset/vô hiệu hóa | `actions/auth.ts:13,64`, `auth/session.ts:41`; migration C124:3; unit password/error; Auth integration; pgTAP 226 | LOCAL-NEW unit/DB; C124 RELEASE/OWNER Auth. Không reset hoặc vô hiệu tài khoản thật. Không khẳng định JWT cũ biến mất tức thời; quyền dữ liệu DB bị chặn theo profile |
| Phân quyền OWNER/EDITOR/VIEWER | `auth/session.ts:55,65`, `actions/user-admin.ts`; DB `require_writer` và RLS; test 020/050/226 | LOCAL-NEW DB đạt; không dùng ẩn nút UI thay kiểm quyền |
| Origin/CSRF, input quản trị | `next.config.ts`, `auth/validation.ts`, `business/validation.ts:24`; C124 unit config | Same-origin native, body 64 KiB; SOURCE/unit. Không penetration test remote hoặc CAPTCHA abuse test thật |
| Nhập VND/ngày/lãi | `business/validation.ts:14,24,39`; VndInput + quick-vnd; bigint/decimal SQL | LOCAL-NEW unit và financial fixture. Float presentation không quyết toán; ngày HCM, audit UTC |
| Pending/error/retry/draft | `use-business-action.ts:12` giữ key khi lỗi; drawer/form-parts; E2E C63/C72/C96/C97 | SOURCE + C124 E2E RELEASE. Không chạy lại full E2E trong C125 vì runtime không đổi |
| Offline | `network-status.tsx:21`, `public/sw.js:17`; E2E C120/C99 | Unit/source + C124 full E2E; không cache HTML/RSC tài chính, chỉ offline page công khai. Không hỗ trợ quyết toán offline |
| Mobile/desktop/a11y | E2E C67/C78/C94: focus, privacy accessible names, 320–1440/reflow; C97 reduced motion | Bằng chứng suite/release, không nghiệm thu VoiceOver/iOS mới trong C125; không tuyên bố chứng nhận WCAG toàn app |
| Hiệu năng | RPC v4/C100, test 221; read retry/diagnostics; C100 report | LOCAL-NEW parity DB; số đo Production lịch sử không thay 5 cold + 5 vòng iPhone còn thiếu |
| Push/badge iPhone | `public/sw.js:54,78`, payload/receipt unit; pgTAP 224; C122 report | LOCAL-NEW unit/DB; DEVICE-OWNER C122 xác nhận banner/badge khi đóng app/khóa màn hình. Không cam kết luôn đúng giờ hoặc receipt chứng minh đã nhìn thấy |
| RLS/ACL/RPC | C123 revoke/default grant/lock; C124 current_app_role; pgTAP 020/225/226 | LOCAL-NEW 664 test; RELEASE remote parity C123/C124. C125 không đọc catalog Production lại |
| Lãi/số dư/tất toán/đảo | Engine numeric; test 030/040/090/100/180/200/210/223; xem trace dưới | LOCAL-NEW fixture đạt. Không đối chiếu từng khoản thật, không suy test hữu hạn là chứng minh mọi lịch sử |
| Đồng thời/gửi lặp | Loan row locks + C123 advisory lock trước replay; dblink test225 | LOCAL-NEW hai session thật cho năm RPC C123; khác key/cùng loan được DB lock. Không load test Production |
| Scheduler/Push queue | `api/notifications/run/route.ts:40,55`; worker budget; claim C41 `SKIP LOCKED`, service_role-only | SOURCE + LOCAL-NEW worker/DB; scheduler Production đã có bằng chứng C122. Không kích runner thật hoặc kiểm lịch remote hôm nay |
| Google Sheets sync | Export RPC snapshot/secret/no-store; Core validate đủ13 bảng; ScriptLock/cursor/formula escape | LOCAL-NEW 20 test hiện có đạt nhưng hai probe mới lộ C125-02/03. Chưa biết Apps Script remote khớp local tại thời điểm C125 |
| Migration/backup/rollback | migrations C123/C124 transaction/fail-closed; backup manifest/GCM/SQL gate, Preview provenance guard | LOCAL-NEW script unit + DB; RELEASE rollout C124/rollback C123 đã inspect. C125-01 còn mở; không chạy rollback/restore thật |

Các đường dẫn ngắn trong bảng nằm dưới `apps/web/src/` hoặc `apps/web/test/e2e/`;
database tests nằm trong `supabase/tests/database/`. Mức bằng chứng tách riêng để không biến hồ sơ
release thành tuyên bố kiểm remote hiện thời.

## Lần theo luồng tài chính từ UI đến database

| Luồng | UI → Server Action → DB → đọc lại | Kiểm chứng |
| --- | --- | --- |
| Tạo khoản vay | `loan-form.tsx` gửi key → `actions/business.ts:78` validate/create_loan_v3 → v3 gọi core create_loan, C123 khóa key trước replay → disbursement/rebuild → revalidate loans/dashboard | Test060/225: một loan/một giải ngân khi hai request cùng key; test validation tiền exact |
| Thu/trả gốc hoặc lãi | `loan-payment-form.tsx:38` hidden key, VndInput string → `business.ts:193` writer/schema → `record_financial_transaction` bigint → loan lock C16 trước replay/insert/rebuild | `financial_engine.sql:739` cộng patch C16:178; test030/040/100 kiểm gốc D giảm từ D+1, lãi và reversal |
| Đổi lãi/mốc kỳ | Loan actions → `business.ts:240` → `record_lifecycle_event_v3` C119:50/66 row lock → append event/rebuild, không sinh dòng tiền | Test223 + E2E C119 trong release: mốc đầu D, đoạn miễn lãi và lịch nhắc giữ đúng |
| Giảm gốc mở kỳ | `principal-restructure-form.tsx` preview → `business.ts:288` → C51 wrapper khóa khoản rồi core C47:337 kiểm expected values → component gốc/lãi + ledger trong transaction | Test200/210: D-1 chốt kỳ cũ, D dùng gốc mới; stale preview và đảo component riêng bị chặn |
| Tất toán | `settlement-form.tsx:25` GET preview có abort → hidden expected strings/confirmation:39 → `business.ts:264` → `settle_loan_confirmed` C20:48 khóa loan và so lại snapshot → settle batch | Test160 + financial RPC: PT409 khi số thay đổi; retry cùng key không double; không transaction 0 |
| Đảo giao dịch/tất toán | reversal form → `business.ts:316/338` writer/schema → reverse_transaction/reverse_settlement append reversal/ledger → rebuild và revalidate | Test040/090/100/225: không xóa dòng gốc, một reversal, component settlement không đảo riêng, expense replay cùng ID |
| Chi phí chung | `general-expense-form.tsx` → `business.ts:216` → record_expense C123 khóa key → transaction + expenses → /expenses,/dashboard | Test225 dblink chứng minh một transaction + một detail, reverse expense một lần |

RPC financial dùng `security definer set search_path=''` nhưng vẫn gọi helper kiểm quyền. Frontend
không được quyết toán từ suggested amount/preview cũ; SQL kiểm lại và giữ bigint/numeric. Test030
so JSON kỳ/segment với fixture chuẩn; test225 có hai session commit thực, không chỉ mock Promise.

## Đối chiếu các phát hiện cũ

- C113-01 thiếu dataset full snapshot: Core.js kiểm đủ mảng/row trước apply; test reject-before-clear
  đạt. Không đóng C125-03 bằng test này vì unchanged không có dataset để validate.
- C113-02 biểu đồ zero và C113-03 ghi đè evidence: unit percentage/chart-privacy đạt; C75 capture
  vẫn opt-in. Không mở lại lỗi từ ảnh lịch sử.
- C113-05/06/07: C114 đã có DNS/IP/provider pinning, recovery generation và CSP nonce; C124 bổ sung
  reauth/profile gate. Unit push-endpoint, password recovery, CSP và pgTAP220/226 đạt.
- C122: receipt/fallback/badge đã có nghiệm thu thiết bị được OWNER xác nhận. Test local mới không
  thay nghiệm thu đó; không biến provider accepted thành “đã nhìn thấy”.
- C123: ACL nguy hiểm và race lookup đã sửa; test225 hôm nay đạt đủ 34 assertion.

## Verification C125

| Kiểm tra | Kết quả |
| --- | --- |
| `pnpm test` | PASS 149 = 83 web + 20 Sync + 11 domain + 35 scripts |
| `supabase test db` | PASS 664 / 31 tệp, khoảng 7 giây; gồm dblink C123 |
| `supabase db lint --local --schema public --schema private --level warning` | Không schema error |
| Hai probe VM Sync, dùng source và mock từ suite có sẵn | Đều tái hiện lỗi như C125-02/03; không sửa test hoặc source |
| `AUTH_DATABASE_PREPARED=true pnpm test:auth` | PASS 6/6, khoảng 35 giây; harness tự reset DB local giữa ca theo thiết kế |
| lint/typecheck/build/full E2E | Không chạy lại trong C125; source runtime không đổi, C124 đã đạt đầy đủ gate, full E2E 107 PASS / 18 SKIP / 0 FAIL |
| Remote/device/advisory registry | Không gọi trong C125; dùng bằng chứng release đã chỉ rõ thời điểm |
| `git diff --check` | PASS sau cập nhật tài liệu cuối |

Probe VM nạp nguyên `Config.js`, `Core.js`, `Code.js` và tái sử dụng lớp MockSpreadsheet/MockSheet từ
đầu `google-sync.test.mjs`, không rewrite logic ứng dụng. Kết quả:

```json
{"probe":"missing-tab-with-unchanged","result":{"unchanged":true,"sourceVersion":"v1"},"tabCreatedEmpty":true,"lastSuccessAdvanced":true}
{"probe":"reinstall-existing-workbook","cleared":1,"cursorUnchanged":"v1","state":"COMPLETED","syncTriggerInstalled":true}
```

## Phần còn cần xác minh và thứ tự checkpoint

1. **C126, P2 — Backup nhất quán + rehearsal synthetic:** sửa local script, test concurrent writes,
   restore DB cô lập và invariant/Auth/RLS, đồng bộ runbook; chưa đọc backup thật hoặc chạy remote.
   Ưu tiên trước vì ảnh hưởng khôi phục nguồn dữ liệu chuẩn dù lỗi chưa xảy ra trong vận hành.
2. **C127, P2 — Bảo toàn workbook và chống false-success Sync:** sửa local installer/structural drift,
   lock và regression hai probe; full/unit gates phù hợp. Rollout Apps Script thật cần phạm vi riêng.
3. **C100 đang mở:** cần đúng 5 cold launch + 5 vòng chuyển mục iPhone theo acceptance hiện hành;
   không tự mở checkpoint thay thế hoặc đóng bằng xác nhận chung.
4. **Sau đó P3/verification:** refresh dependency audit/dev advisory; cập nhật trạng thái scheduler,
   Sync deployed revision/trigger/LAST_SYNC_AT và backup RPO/PITR/off-machine/rehearsal mới bằng
   một checkpoint read-only riêng nếu OWNER muốn kiểm trạng thái vận hành hiện thời.

Restore C52 lịch sử đã đạt (roadmap phần C52: 13 bảng, FK, calculation 40/40 và RLS, dưới RTO4h).
Không được ghi “chưa từng restore”. Tuy nhiên chưa có rehearsal C124 trong C125, không dùng kết quả
C52 để chứng nhận backup mới hoặc phủ nhận rủi ro C125-01. Tương tự rollback alias đã được chuẩn bị/
inspect trong C124 nhưng chưa kích hoạt; chưa diễn tập rollback database C124 với dữ liệu vận hành.

C125 chỉ bàn giao báo cáo; dừng ở cổng duyệt C126, không tự sửa ba phát hiện.
