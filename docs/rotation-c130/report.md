# C130 — Xoay secret đồng bộ và thu hồi bypass liên quan

Trạng thái: `COMPLETED` ngày01/12/2026; nghiệm thu vận hành và gate tài liệu đã đạt.
Checkpoint và phạm vi bổ sung sáu deployment đã được OWNER phê duyệt trực tiếp.
Source nền `eed6fb0`; mã ứng dụng/SQL giữ C124. Ba thay đổi E2E chỉ sửa fixture local, bị
loại khỏi payload deploy. Chi tiết gate lỗi và khắc phục được giữ trong nhật ký bên dưới.

## Kết quả nghiệm thu cuối

- Production và stable Preview đã phát hành C130; rollback Production riêng dùng secret mới
  giữ nguyên, chưa kích hoạt. Auth/content và public/CSP/connectivity/runtime đạt như hồ sơ.
- Secret mới được Production nhận200, secret cũ401. Bypass Vercel thu hồi/readback0, property
  Google đã gỡ; chính sách bảo vệ và secret Preview giữ nguyên. OWNER tự nhập/lưu credential.
- Full13dataset giữ hash/count/header; incremental14tab không đổi. Sau retirement, Sync thật
  vẫn COMPLETED/cursor đúng/mốc tăng; trigger giữ nguyên. Không có mutation nghiệp vụ từ agent.
- Sáu deployment cũ đã xóa theo phê duyệt, từng URL404 và ID không còn trong inventory.
  Inventory cuối9Ready (2Production mới/7Preview), giữ6Preview lịch sử; probe cả9URL bất biến
  đều từ chối secret cũ401. Hai Production nhận secret mới200, Preview giữ credential riêng.
- Hậu kiểm cả3alias public/CSP/connectivity/runtime sạch; Auth Dashboard domain chính vẫn đạt
  sau retirement. Helper credential đã exit0/cổng local đóng, clipboard đã dọn; không có giá trị
  credential trong tệp/Git. Bằng chứng tổng hợp: [evidence.json](evidence.json).

Các phần bên dưới là nhật ký theo giai đoạn; trạng thái “chưa chuyển/chưa duyệt/đang chạy” ở các
mốc cũ không phải việc hiện còn chờ và không cấp quyền lặp thao tác remote.

## Preflight và phạm vi thực tế

- Đúng Vercel project `prj_F9OEZuPZx9mXyUfHi3cU1cYDxq7F`, org hiện hữu, root `apps/web`;
  Production C124 `dpl_DkfXoQXPgfSN91FUeTZK2QgLgKGF`, Preview C124
  `dpl_HRS543VmpULX4yh6KZN88mzgByHx` đều Ready, mọi Function có `sin1`.
- Cả hai alias đạt login200/connectivity204/export không credential401 trước thay đổi.
- Apps Script đúng project/workbook C129, phiên Chrome hiện hữu của chủ sở hữu. Chỉ đọc DOM
  chọn lọc; không snapshot màn hình Settings và không in giá trị credential. Cursor
  `e44d345ab2898e6ddf0272fdb9f41caf`, stateCOMPLETED, mốc gần nhất lúc preflight
  `2026-11-30T07:54:47.686Z`.
- Fingerprint bypass trong Apps Script khớp token duy nhất của project Vercel. Project hiện
  ssoProtectionnull/passwordProtectionkhông cấu hình; giữ nguyên cấu hình này, không dùng thay đổi
  bảo vệ làm cách vượt Auth. Chưa thu hồi token hoặc đổi Apps Script ở preflight.
- Secret Sync đã hiển thị được Production chấp nhận200, Preview từ chối401. Do đó chỉ xoay
  `SYNC_SECRET` Production (type sensitive, ID `yWXkyiYCNiQMS7S8`); Preview có secret riêng và
  giữ nguyên. Không cố giải mã biến sensitive, không tải environment dump.
- Export schema3 có14dataset, gồm `interestCycleResets` từ migration C119; contract workbook
  gồm13dataset. Helper đầu tiên kiểm sai số bảng bằng13 đã fail trước mutation; đã sửa kiểm đủ
  các bảng bắt buộc theo `SYNC_SHEETS`, phù hợp validator hiện hành. Không sửa contract/schema.
- Lần update API đầu dùng key trong payload bị Vercel400: sensitive variable không cho đổi key,
  dù tên không đổi. Chưa target nào thay đổi. Đã đối chiếu CLI54.20.0: update qua v10, giữ type/
  target và chỉ thay value, không gửi key. Không thay type sang plaintext để vượt hạn chế.

## Giữ credential và chuyển cấu hình

Helper tạm trong `.cache/c130/` bị ignore giữ credential cũ/mới chỉ trong RAM. New Sync secret
dùng CSPRNG32byte; không đưa vào argv, tệp, Git, HTML, log hoặc tool output. Vercel request body
truyền qua stdin cho CLI hiện hữu, capture output trong RAM và không in response chứa value.
Trang chuyển cục bộ bind127.0.0.1/port ngẫu nhiên, cookieHttpOnly/SameSiteStrict, kiểm Host/Origin,
no-store/CSP và không tải tài nguyên ngoài. Form rollback xóa input trước gửi, không lưu browser
storage. Nút sao chép chỉ được mở sau khi candidate đã đạt verify; OWNER tự thao tác sao chép.
Nút sao chép chưa được mở trong lúc chờ gate. Khi cần sửa credential qua UI, công cụ yêu cầu
OWNER tự nhập/xác nhận/lưu; không tự điền secret mới bằng automation. Chỉ yêu cầu bước đó sau
khi đã chuẩn bị candidate và phương án chuyển cụ thể. Không đổi Apps Script sớm trong lúc root
gate hoặc promote Preview còn chưa xong, để tránh lệch secret với Production đang phục vụ.

Khi nối lại browser sau bước thủ công: không bind/getTab/snapshot trực tiếp trang Settings đang
chứa credential vì API chọn tab có thể tự trả AX state. Mở tab Editor mới, rồi chỉ đọc DOM với
whitelist metadata; nếu cần chuyển khỏi Settings thì chờ đúng heading visible trước mọi quan sát.

Các helper bị dừng trước mutation khi preflight/API validation lỗi; secret candidate chưa dùng
của các lượt đó đã bỏ trong RAM. Không lưu credential qua các lượt khởi động lại.

Đã stage duy nhất secret Production qua v10 PATCH, không gửi key, giữ type sensitive/target/id.
Secret Preview không thay đổi. Chưa promote nên runtime alias Production vẫn dùng secret cũ;
Apps Script chưa đổi property. Phiên helper chứa credential hiện hành phải
được giữ tới khi chuyển xong; không khởi động lại helper sau stage khi chưa có kế hoạch khôi phục.

Đã thu hồi đúng bypass qua API, readback còn0token; sso/password protection giữ nguyên. Trước
thu hồi đã kiểm header bypass giả trên cả hai alias: login200, export401 với lỗi Unauthorized
của ứng dụng, không bị chặn bởi platform. Vì Production công khai không cần bypass, giữ property
cũ tạm thời không mở thêm quyền; OWNER sẽ gỡ property khi cập nhật secret. Không tạo token mới.
Không đưa token đã thu hồi vào các deployment mới qua system env của project.
Heartbeat lịch thật sau thu hồi đã kiểm read-only: LAST_SYNC_AT
`2026-11-30T08:54:48.433Z`, cursor giữ `e44d345ab2898e6ddf0272fdb9f41caf`, stateCOMPLETED.
Vì vậy property bypass cũ không gây gián đoạn lượt sync08:54; vẫn cần gỡ property lỗi thời.

## Khoảng trống thu hồi credential trên deployment cũ

Kiểm chứng read-only toàn12deploymentReady:6Production từ C118–C124 nhận secret cũ200,
6Preview trả401. Đây là kiểm tra lịch sử có chủ đích, không phải candidate C130 bị lỗi.
[Bằng chứng từng URL](historical-endpoints.json). Đổi env/promote alias không tự thay env
đã đóng trong các deployment bất biến, nên chỉ kiểm alias401 không đủ kết luận secret cũ đã hết
hiệu lực toàn project.

Cần chuẩn bị rollback dùng credential mới và danh sách endpoint cũ còn chấp nhận secret. Việc
xóa deployment lịch sử hoặc đổi chính sách truy cập của chúng chưa được nêu rõ trong C130; chưa
thực hiện thao tác đó. Nếu không có cơ chế thu hồi không phá hủy trong phạm vi đã duyệt, cần OWNER
duyệt riêng phương án xử lý danh sách cụ thể sau khi candidate/rollback mới đạt nghiệm thu.
Không coi C130 hoàn tất hoặc giấu rủi ro URL cũ khi chưa xử lý được điểm này.
[Đề xuất bổ sung cụ thể](retirement-proposal.md) gồm6ID, tác động và guard; chưa được duyệt.

## Gate và phát hành đang chạy

- `pnpm deploy:preview` từ repository root: đang chạy đầy đủ lint/typecheck/unit/build/E2E trước
  tạo candidate; không gọi `vercel deploy` trực tiếp cho Preview.
- Lint/typecheck/build và172unit lượt đầu đã đạt. FullE2E đầu thất bại ở fixture phụ thuộc ngày
  cuối tháng C117/C96; đã dừng sau khi xác minh nguyên nhân, không tạo candidate. Lượt này chưa
  chạy hết125ca, không có kết quả PASS tổng. Log lỗi giữ ignored tại
  `.cache/c130/preview-create-first-failed.log`. Cập nhật trước đó rằng chưa có test lỗi chỉ dựa
  trên tail tiến trình là chưa đủ; đã đính chính trong hội thoại.
- Gitleaks v8.30.1 image đã pin: quét6commit `origin/main..HEAD`, không có leak.
- Gitleaks quét riêng hồ sơ C130 mới cũng sạch; `git diff --check` đạt.
- Diff web/supabase so với C124 không có thay đổi mới; các checkpoint local đã hoàn tất chỉ thêm
  Google Sync, backup và hồ sơ. Upload exclusions chặn toàn bộ docs/scripts/cache/local secret.
- Chưa chuyển stable alias, chưa promote Production. Production cũ vẫn hoạt động bằng secret cũ
  cho đến bước chuyển phối hợp; không coi env update riêng lẻ là đã thu hồi secret runtime cũ.

## Sửa fixture trong gate bắt buộc

Ngày30/11, khoản giả giải ngân lùi28ngày, kỳ30ngày/offset0 có ngày chốt01/12. Dashboard C117 đúng
contract chỉ hiện lịch tháng11, nên test không tìm thấy task. SQL financial engine tính ngày kết
kỳ bằng start+cycleDays−1; lỗi là ngày fixture, không sửa phép tính authoritative hoặc lịch UI.
C117 case đầu fail còn làm Playwright khởi động worker/beforeAll lại, tạo đối tác trùng tên và
case sau bị strict-locator violation. C96 cũng dùng ngày−28 và lỗi task tương tự ở các ca sau.

- Hai spec C117/C96 đổi duy nhất ngày giải ngân giả thành hôm nay−29, để kỳ30ngày kết thúc đúng
  hôm nay cả ngày cuối tháng. C117 dùng tên có nonce theo worker và query/locator đúng fixture đó,
  không chọn `.first()` để che dữ liệu trùng. Mọi assertion số dư/phân quyền/geometry/idempotency
  và lịch tháng được giữ nguyên; không tăng timeout/retry/skip.
- Thay đổi này thuộc harness nghiệm thu cần thiết cho gate C130, không vào payload Vercel vì
  toàn bộ `apps/web/test/` bị upload exclusion chặn. Không đổi `apps/web/src`, SQL hoặc config.
- Targeted Chromium hai spec đạt8/8 trong2,9phút trên đúng ngày cuối tháng30/11; dữ liệu giả,
  assertion tài chính/quyền/idempotency giữ nguyên. Lượt khởi động bị port3101 cũ chặn và lượt
  dùng sai cách forward bộ lọc CLI đã được dừng/không tính PASS; chỉ8/8 ở log
  `.cache/c130/fixture-targeted-v2.log` là nghiệm thu targeted. Đã xác minh và dừng đúng testserver
  mồ côi trong repo, không sửa reuseExistingServer. Đang chạy lại toàn bộ root gate.

Lượt root đầy đủ thứ hai kết thúc `104 PASS / 18 SKIP / 3 FAIL` trong31,3phút. C117/C96 đạt;
ba failure còn lại cùng ở C97 drawer/motion/pending, chờ `.attention-card` không tồn tại. Kiểm
source toàn bộ E2E tìm thêm đúng một chỗ `getUTCDate()-28` trong fixture C97, cũng có kỳ30ngày/
offset0. Đã đổi thành−29 cùng nguyên tắc; giữ mọi assertion về CLS/geometry/drag/draft/transaction
count. Đang kiểm riêng5ca C97, sau đó chạy lại root gate; không dùng kết quả104PASS làm giấy phép
deploy. Log đầy đủ thứ hai giữ tại `.cache/c130/preview-create-second-failed.log`.

C97 targeted đã đạt5/5 trong5,9phút, không retry/skip; log `.cache/c130/c97-targeted.log`.
Tổng targeted liên quan13/13, gồm8ca C117/C96 và5ca C97. Đang chạy root gate thứ ba với cả ba
fixture đã sửa; chưa có candidate hoặc alias nào chuyển.

Root gate thứ ba đã đạt lint/typecheck/172unit/build và fullE2E
`107 PASS / 18 SKIP / 0 FAIL` trong27,6phút, retries0. Upload metadata guard256file đạt;
root đang tạo immutable Preview, chưa gán stable alias. Gate failed trước đó vẫn giữ trong hồ sơ,
không bị thay thế bằng kết luận rằng các lượt cũ đã đạt.

## Các bản mới đã chuẩn bị, chưa chuyển alias

| Vai trò | Deployment ID | Immutable URL | Target |
| --- | --- | --- | --- |
| Preview candidate | `dpl_D651h3BbzkkWcfmUwYKg6WNvBcMq` | `quan-ly-vay-ca-nhan-kqt7ujw2a-ngotuong2105.vercel.app` | Preview |
| Production candidate | `dpl_n7vGWRi7sr58A5Ku2dSn8ffWJLJo` | `quan-ly-vay-ca-nhan-n6hl5dngr-ngotuong2105.vercel.app` | Production |
| Production rollback dùng secret mới | `dpl_4TCX9zwXjDJXUwEz2hmGhV5Vt3qo` | `quan-ly-vay-ca-nhan-julknbf2k-ngotuong2105.vercel.app` | Production |

Preview được tạo bằng root `pnpm deploy:preview`; hai Production tạo từ root với
`--prod --skip-domain`, upload guard256file. Cả ba đã inspect đúng project/org/root/target,
Ready, mọi Function có `sin1`; login/manifest200, connectivity204/marker/no-store/no-cookie,
export/scheduler không credential401, CSP nonce xoay/không script unsafe-inline và runtime
error/fatal/HTTP500 bằng0. Bypass count0, chính sách bảo vệ giữ nguyên.

Hai bản Production đều được kiểm bằng header trong RAM: secret mới200, secret cũ401,
sourceVersion khớp baseline; không log response tài chính. Bản rollback mới đã kiểm public/
config/runtime, **chưa được kích hoạt** và chưa có Auth smoke riêng; cùng source runtime C124.
Preview dùng secret Preview riêng, không xoay ngoài phạm vi đã xác định.

Browser Chrome mở Preview mới tới form đăng nhập, chưa có session/password autofill; chưa có
bằng chứng Auth trên candidate này. Cần OWNER đăng nhập Preview và Production candidate; agent
sau đó kiểm route/runtime thực tế. Không dùng flag verified-authenticated-smoke từ public smoke.
Nút sao chép secret mới vẫn khóa; OWNER chưa thay Apps Script. Sau Auth đạt mới resume Preview
qua root gate, rồi phối hợp owner nhập secret Google và promote Production, hạn chế cửa sổ lệch.

Re-inspect trước handoff: hai alias Production vẫn trỏ C124, stable Preview vẫn trỏ C124;
Ready/đúng target/Functions `sin1`. `git diff --check` và Gitleaks v8.30.1 quét diff cùng toàn bộ
hồ sơ C130 untracked đạt sau khi thêm metadata ba deployment. Chưa commit/push; checkpoint giữ
IN_PROGRESS. Chưa bàn giao bước đổi Google credential trong lượt đăng nhập candidate này.

Xóa6deployment cũ vẫn là đề xuất bổ sung chưa duyệt. Việc đã có rollback mới không tự cấp quyền
xóa bản cũ; còn phải đạt Auth/cutover/full/incremental và guard alias trước thao tác đó.

### Cập nhật sau xác nhận của OWNER

OWNER xác nhận “Đã đăng nhập cả hai. Tôi phê duyệt”: đã duyệt bổ sung đúng sáu deployment cũ
trong retirement-proposal, chỉ xóa sau cutover/hậu kiểm/guard, chưa xóa bản nào. Trạng thái trước
đó trong báo cáo phản ánh thời điểm chưa duyệt, không phải yêu cầu xin lại cùng phạm vi.

Session mới nằm trong IAB, Chrome cũ vẫn ở login; agent tìm đúng hai tab/origin đã xác thực,
không yêu cầu OWNER đăng nhập lặp. Đã mở thật Tổng quan/Khoản vay/Cài đặt/Nhật ký trên cả hai
candidate; đợi heading nội dung thay vì heading boot, không lỗi ứng dụng/cảnh báo offline,
console error/warning0. Hai giả định selector ban đầu (Khoản vay thay vì Các khoản vay, h1 ẩn)
đã sửa thao tác kiểm tra, không sửa app. Settings có input username của cài đặt tài khoản nên
không dùng sự hiện diện input này làm kết luận login thất bại; route/heading/Auth đã đúng.
Runtime hậu Auth trên cả hai deployment không có error/fatal/HTTP500. Đã đủ bằng chứng để chạy
root resume với verified-authenticated-smoke; wrapper đang chạy lại toàn bộ gate trước alias.

Read-only Google trước cutover: LAST_SYNC_AT `2026-11-30T12:54:47.974Z`, cursor giữ nguyên,
stateCOMPLETED, URL vẫn Production chính; bypass property cũ còn và chờ OWNER gỡ. Hai trigger
HEAD cùng owner vẫn hiện0% lỗi. Workbook14tab/header đúng,13/13dataset khớp cả digest/dataDigest/
count với baseline C129; chỉ xuất XLSX trong RAM để lấy metadata, không ghi dữ liệu thật xuống tệp.

Remote inventory cả ba deployment qua Vercel Files API: mỗi bản254tệp nguồn thực tế, toàn bộ
UID source khớp SHA-1 của byte local,0tệp forbidden. 11directory placeholder không chứa tệp được
API trả về (gồm thư mục excluded); không tính chúng là payload bí mật. Prediction local256file
là kiểm trước upload, inventory remote254file là kết quả sau upload; không gộp hai số này.

### Stable Preview và baseline trước chuyển credential

Root resume hoàn tất lint/typecheck/build và172unit (11domain+30Sync+83web+48script), fullE2E
`107 PASS / 18 SKIP / 0 FAIL` trong27,5phút, retries0. Script root đã chuyển stable Preview
sang `dpl_D651h3BbzkkWcfmUwYKg6WNvBcMq`. Hậu kiểm alias đúng Preview/Ready/Functions `sin1`,
login/manifest200, connectivity204/marker/no-store/no-cookie, API bảo vệ401, CSP nonce xoay,
runtime error/fatal/HTTP500 bằng0. C124 Preview vẫn làm rollback; không kích hoạt.

Đã kiểm thêm cả hai candidate bằng container nội dung thực: loan-list/account-settings-card/
timeline-list/dashboard-primary-metrics hiển thị, route skeleton biến mất, console sạch.
Không lấy nội dung tài chính ra log hoặc dựa duy nhất vào heading layout/boot.

Trong thời gian chờ, dữ liệu nguồn sống đổi phiên bản: candidate trả
`7b066218dd148bb73b3a00280b5526ad`, audit metadata ghi tạo giao dịch lúc20:46 ngày30/11,
trước root resume. Sheet lịch thật đã cùng sourceVersion mới, đủ14tab/header đúng. Số dòng tăng
đúng1 ở Giao dịch/Kỳ lãi/Lịch sử; các con số này là metadata, không log số tiền/định danh khoản.
Không có mutation nghiệp vụ từ agent C130. Giữ baseline C129/đầu C130 để truy vết và lấy
`workbook-before-cutover-current.json` làm baseline hiện hành, tránh coi hoạt động sống là lỗi
rotation hoặc phục hồi bản Sheet cũ. Read-only preflight được refresh để đối chiếu alias đang
phục vụ với candidate hiện hành; không stage/revoke lặp.

Một lần smoke alias Production được gọi sớm với kỳ vọng ID candidate trước promote; identity
guard đã chặn đúng, không có mutation. Probe secret tại Production lúc này mới401/cũ200 là
baseline đang phục vụ C124, không phải bằng chứng candidate mới bị lỗi. Hai alias Production
chưa chuyển. Chưa đổi Apps Script hoặc xóa deployment; chờ bước nhập credential của OWNER.

Candidate, rollback và Production hiện hành đã đối chiếu cùng sourceVersion mới qua header
trong RAM; candidate/rollback mới200/cũ401, Production đang phục vụ cũ200. Helper copy được mở
sau mọi gate để OWNER tự sao chép và nhập/lưu duy nhất SYNC_API_SECRET, đồng thời gỡ property
bypass đã thu hồi. Giữ SYNC_API_URL/cursor/trigger. Công cụ UI bắt buộc bàn giao trước nhập
credential mới; không điền hộ hoặc đưa giá trị vào chat. C130 giữ IN_PROGRESS, chưa promote
Production, chưa đổi Google property, chưa xóa deployment, chưa Git commit/push.

## Cutover Production và nghiệm thu ngày01/12

OWNER xác nhận đã lưu secret. Read-only Google xác nhận SYNC_API_SECRET hiện hữu, bypass property
đã gỡ, URL/folder/cursor giữ nguyên; không đọc hoặc nhập lại giá trị credential. Hai alias
Production promote sang `dpl_n7vGWRi7sr58A5Ku2dSn8ffWJLJo` lúc10:12:51 GMT+7. Hậu kiểm
cả hai đúng project/Production/Ready/Functions `sin1`, public/CSP/connectivity/protected API đạt,
runtime error/fatal/HTTP500 bằng0. Main domain mới200/cũ401; rollback mới cũng mới200/cũ401.
Auth trên domain chính thực tế đạt Tổng quan/Khoản vay/Cài đặt/Nhật ký, nội dung hiện đủ và
skeleton hết; console error/warning0. Alias mặc định không có Auth browser smoke riêng, cùng
deployment đã đạt Auth immutable và domain chính; public/runtime của alias mặc định đã kiểm.

Full sync10:14:15–10:15:05 thành công. LAST_SYNC_AT `2026-12-01T03:15:05.289Z`, stateCOMPLETED,
cursor `7b066218dd148bb73b3a00280b5526ad`. Đối chiếu13dataset với baseline hiện hành trước
cutover: digest/dataDigest/count/header giữ nguyên; đủ14tab, sourceVersion đúng. Incremental
10:16:39–10:16:42 đạt, mốc `2026-12-01T03:16:41.783Z`,14/14tab có digest/count/header không đổi.
Hai trigger HEAD cùng owner giữ nguyên,0% lỗi; không installer/snapshot/retention. Clipboard
chuyển credential đã dọn. Việc full thành công chứng minh runtime Apps Script dùng credential
được domain mới chấp nhận, không dựa riêng vào xác nhận đã lưu.

Đã đủ guard trước retirement; đang xóa đúng6ID được duyệt với re-inspect project/alias trước
từng ID và `vercel remove ID --safe --yes`, không xóa bằng project name. Sau mỗi ID phải có
inventory không còn ID và URL export404/410. Không thay chính sách bảo vệ hoặc xóa Preview.

## Đối chiếu acceptance và giới hạn

| Acceptance | Kết quả |
| --- | --- |
| Đúng project/nguồn/target, baseline và rollback | PASS; metadata guard, remote source UID và rollback mới cùng credential |
| Xoay Sync/thu hồi bypass, không lộ credential | PASS; sensitive env/owner Google entry, bypass0/property đã gỡ, helper đóng |
| Root gate/immutable Auth trước alias, Production candidate trước promote | PASS;172unit, hai full E2E107/18/0, immutable/content/console/runtime |
| Secret mới/cũ và Google full/incremental/parity | PASS; domain mới200/cũ401,13dataset full/14tab incremental giữ nguyên |
| Thu hồi endpoint cũ và giữ vận hành | PASS;6deleted404,9existing old401, alias/Auth/runtime/Sync hậu kiểm đạt |
| Tài liệu/secret scan/context/roadmap | PASS; Gitleaks diff/hồ sơ sạch, diff-check sạch, context/roadmap đã chốt |

Sync sau retirement chạy10:20:39–10:20:43 ngày01/12; LAST_SYNC_AT
`2026-12-01T03:20:43.620Z`, stateCOMPLETED/cursor `7b066218dd148bb73b3a00280b5526ad`.
Cổng helper127.0.0.1:59777 đã đóng sau exit0; helper không còn giữ credential trong tiến trình
và không ghi chúng vào tệp/Git. Secret mới đã lưu ở Vercel/Apps Script, clipboard đã dọn.
Giữ rollback mới, không còn dùng sáu URL Production đã xóa.

- Chưa chờ quan sát lượt hourly kế tiếp sau rotation; đã chạy full/incremental thật, kiểm hai
  trigger HEAD không đổi và0% lỗi. Không tạo trigger hoặc chạy snapshot có retention để thử.
- Alias Production mặc định đạt public/runtime; chưa có Auth browser riêng tại alias này.
  Cùng deployment đã đạt Auth immutable và domain chính. Rollback mới đạt config/public/runtime/
  credential, chưa được promote để diễn tập, tránh thêm lần đổi alias không cần thiết.
- Không chạy lại pgTAP/Auth DB suites vì C130 không đổi SQL/Auth. Không Git push/CI mới cho
  rotation; mã web/SQL vẫn là C124 đã qua CI. Gate local chạy trên đúng source cuối đã nêu.
- Không đổi Supabase Auth/key/schema/dữ liệu, Google resource/sharing/IAM/trigger/retention.
  C100 chờ số đo iPhone độc lập; không lấy C130 làm bằng chứng hoàn tất C100.

Tham chiếu vận hành: [Vercel env rotation](https://vercel.com/docs/environment-variables/rotating-secrets),
[cập nhật biến môi trường](https://vercel.com/docs/rest-api/projects/edit-an-environment-variable),
[automation bypass](https://vercel.com/docs/rest-api/projects/update-protection-bypass-for-automation).
