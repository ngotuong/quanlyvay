# PWA và thông báo

Audit của Web Push chỉ lưu fingerprint/ngữ cảnh đã sanitize; không lưu raw `endpoint`, `p256dh` hoặc
`auth_secret`. Sau khi rotate VAPID, subscription cũ phải bị vô hiệu hóa và từng thiết bị đăng ký lại.

## Phạm vi

- Manifest và service worker giúp cài ứng dụng ở chế độ `standalone`.
- Ứng dụng không cache dữ liệu tài chính để hoạt động ngoại tuyến. Service worker chỉ xử lý Push và mở deep link khi người dùng chạm thông báo.
- Notification center tại `/notifications` hoạt động độc lập với quyền Push của trình duyệt.
- Mỗi tài khoản đang hoạt động nhận một notification riêng; trạng thái đã đọc được lưu riêng theo user.

## Quy tắc nhắc lịch

- `INTEREST_DUE` bắt đầu từ ngày nhắc vận hành của kỳ 15/30 ngày hoặc kỳ rút ngắn.
  Quá hạn tính từ ngày tiếp theo. Thu/đóng sớm dùng dự tính đến cuối kỳ theo C43.
  Tiêu đề cho vay là **Đến ngày thu lãi**, đi vay là **Đến ngày đóng lãi**.
  Nội dung gồm đối tác, gốc ban đầu, ngày giải ngân và số lãi phải thu hoặc trả.
- `LOAN_OVERDUE`: tạo mỗi ngày khi khoản vay có trạng thái tính toán `OVERDUE`. Nội dung có thêm dòng
  thứ tư ghi chính xác số ngày quá hạn so với ngày đáo hạn.
- Khoản `BAD_DEBT` đang dừng lãi và khoản `SETTLED` không tạo hoặc lặp nhắc đóng lãi.
- Trước C145, khóa luồng lãi chứa ngày chốt kỳ. Hai kỳ chưa thanh toán có thể tạo hai thẻ đang mở.
- Mỗi tài khoản chọn một giờ nguyên từ `00:00` đến `23:00` theo `Asia/Ho_Chi_Minh`; mặc định là
  `07:00`. RPC `update_notification_delivery_hour` chỉ sửa preference của chính tài khoản đang hoạt
  động. Worker chỉ claim delivery của người dùng có giờ khớp lượt chạy hiện tại.

`public.generate_due_notifications(date)` và hàng đợi giao nhận chỉ cấp quyền cho `service_role`. Người dùng chỉ đọc notification của chính mình và quản lý subscription của chính mình qua RPC đã kiểm tra Auth.

<a id="c145"></a>
## C145 — Gộp nhắc lãi

- Mỗi tài khoản có tối đa một thẻ lãi đang mở cho mỗi khoản vay. Nhắc gốc độc lập.
  Thẻ ghi các khoảng ngày còn thiếu, hạn đầu tiên, ngày bắt đầu quá hạn và số ngày quá hạn.
  Đánh dấu đã đọc chỉ tác động đến người đọc. Lần chạy trùng ngày, trùng nội dung giữ trạng thái
  này. Ngày mới hoặc thay đổi nghĩa vụ tạo phiên bản chưa đọc mới.
- PostgreSQL dùng `private.calculate_loan_json` và các kỳ thực của sổ. Từ số dư cuối, loại phần
  phát sinh chưa tới ngày nhắc nhưng giữ các khoản đã trả. Khi nhắc sớm chỉ thay phần phát sinh
  của kỳ hiện tại bằng dự tính cuối kỳ. Phân bổ tiền lãi trả vào kỳ cũ trước để xác định các kỳ
  còn thiếu. Ví dụ hai kỳ mỗi kỳ 150.000 đ còn 120.000 đ của kỳ sau khi đã trả 180.000 đ.
- Migration `20261223090000` giữ thẻ mới nhất và trạng thái chưa đọc nếu còn bất kỳ thẻ chưa đọc.
  Thẻ bị thay thế hoặc đã hết nghĩa vụ có `superseded_at`. Lịch sử và các lượt đã gửi được giữ lại.
  Việc cập nhật diễn ra khi chạy scheduler. Không sửa giao dịch hoặc tính tiền tại trình duyệt.
- Tạo nhắc và đóng thẻ chạy chung một giao dịch. Chỉ mục duy nhất bảo vệ cặp khoản vay và người nhận.
  Lượt gửi dùng khóa theo phiên bản. `tag` hiển thị cho lãi giữ nguyên theo khoản và người nhận.
  Push rút gọn danh sách kỳ dài, ứng dụng vẫn hiện đầy đủ. Trước khi gửi, worker gọi
  `current_push_unread_count` bằng service role. Kết quả rỗng bỏ qua lượt hết hiệu lực,
  lỗi đọc thì không gửi và đi theo cơ chế thử lại. Không thể thu hồi Push đã chuyển cho nhà cung cấp.
- Khi phát hành ở C150, áp migration trước worker mới. Giữ RPC dọn cũ để tương thích trong
  lúc chuyển phiên bản. Nếu hạ phiên bản worker, giữ schema và lịch sử. Muốn khôi phục khóa cũ
  cần migration riêng, không tự mở lại thẻ hay gửi lại lượt cũ.

<a id="c146"></a>
## C146 — Nhắc trả gốc khi dừng lãi

- Sau C145, áp dụng lần lượt `20261223103647_c146_principal_wait.sql` và
  `20261223103706_c146_principal_reminders.sql`. Cần commit transaction thứ nhất trước
  khi dùng giá trị enum mới trong transaction thứ hai.
- `PRINCIPAL_REMINDER` dùng mã sự kiện, ngày và người nhận để chống gửi lặp. Scheduler
  chỉ tạo thẻ vào ngày đã chọn nếu còn dư gốc. Không phát bù các tháng trước khi cấu hình.
  Nhắc một lần không lặp lại hằng ngày. Lịch tháng dùng ngày cuối tháng khi thiếu ngày.
- Thẻ nhắc riêng không thay đổi kỳ hạn. Thẻ quá hạn theo hợp đồng vẫn độc lập.
  Lãi đã trả đủ thì đóng thẻ lãi. Nếu còn lãi cũ, scheduler C145 tiếp tục đối chiếu.
  Thu một phần gốc cập nhật số tiền trên thẻ. Đổi lịch, tắt nhắc, bật lại lãi hoặc hết dư
  gốc thì đóng thẻ cũ và vô hiệu hóa lượt gửi đang chờ. Không thu hồi được Push đã gửi.
- Kiểm chứng bằng `229_c146_principal_wait.test.sql` với đăng ký Push giả, không gọi nhà
  cung cấp. Kết quả này không thay thế nghiệm thu badge trên thiết bị thật của C135.

<a id="c148"></a>
## C148 — Nhắc lãi thấu chi

- Áp dụng `20261223121845_c148_overdraft_notice_type.sql` trước
  `20261223121900_c148_overdraft_statements.sql`. Lịch thông báo nợ dự kiến của ngân hàng
  tách riêng ngày nhắc trong ứng dụng. Chỉ tạo nhắc khi có số đã chốt còn thiếu, có hạn
  thanh toán và đã tới ngày nhắc do người dùng chọn.
- `OVERDRAFT_INTEREST` có một thẻ cho mỗi hạn mức, kỳ và người nhận. Thẻ hiện sản phẩm,
  khoảng tính lãi, số còn thiếu và hạn. Lịch chạy lại giữ trạng thái đã đọc nếu nội dung
  không đổi. Khi chuyển từ nhắc sớm sang đến hạn, quá hạn hoặc đổi số tiền, thẻ được
  cập nhật và có thể nhận Push mới. Không tạo bản sao mỗi giờ hay mỗi ngày quá hạn.
- Khi trả đủ hoặc tắt lịch, thẻ đóng và lượt gửi cũ mất hiệu lực. Khi đảo thanh toán,
  scheduler có thể mở lại thẻ bằng phiên bản mới. Không thu hồi được Push đã gửi.
- Push mở Trung tâm thông báo. Nhấn thẻ đánh dấu đã đọc cho đúng người dùng.
  C148 không mở biểu mẫu trả lãi của khoản vay thường. Xem [quy tắc đối chiếu](FINANCIAL_ENGINE.md#7-chốt-lãi-và-thanh-toán-thấu-chi-c148).

## Web Push và retry

`GET|POST /api/notifications/run` yêu cầu header `Authorization: Bearer <CRON_SECRET>`. `GET` dùng
cho Vercel Cron, còn `POST` giữ cho kiểm thử thủ công. Endpoint tạo lịch ngày hiện tại theo
`Asia/Ho_Chi_Minh`, sau đó drain tối đa 200 batch, mỗi batch 5 delivery gửi song song, timeout mỗi gửi 5 giây.
Ngân sách nhận batch là 40 giây (gồm tạo lịch), dưới maxDuration 60 giây. Nếu vẫn còn queue, endpoint trả `500` với
`queueRemaining=true` để hệ thống giám sát chạy lại thay vì báo thành công thiếu.

Mỗi phiên bản thẻ có tối đa một lượt gửi cho từng subscription. Worker giữ quyền gửi trong
5 phút và thử tối đa 5 lần. Lượt `SENT` không được nhận lại. Khi thử lại cùng phiên bản,
payload dùng lại `tag` để thiết bị có thể thay thế thông báo trùng.

Nhiều khoản cùng đến lịch trong một ngày vẫn có notification, delivery và `tag` riêng; worker gửi
đủ từng item. Hệ điều hành có thể tự nhóm nhiều notification trên màn hình khóa nhưng không làm mất
item trong Notification Center của ứng dụng.

Nếu Notification Center có mục mới nhưng thiết bị không hiện banner, kiểm tra quyền thông báo của
trình duyệt/PWA, chế độ Tập trung/Không làm phiền, cài đặt tóm tắt thông báo và việc PWA còn được cài
trên thiết bị. Trạng thái delivery `SENT` có nghĩa dịch vụ Push đã chấp nhận payload, không bảo đảm
hệ điều hành sẽ hiện banner ngay. Notification Center trong ứng dụng là nguồn đối chiếu chuẩn.

Subscription chỉ nhận các notification chưa đọc được tạo từ thời điểm subscription tồn tại; bật
Push trên thiết bị mới không phát lại toàn bộ lịch sử. Nút bật/tắt trên giao diện lấy trạng thái từ
subscription thật của trình duyệt hiện tại, không suy ra từ subscription của tài khoản trên thiết bị
khác.

Subscription trả về HTTP 404/410 sẽ bị xóa. Secret và khóa riêng không được lưu trong Git.

## Chính sách egress Web Push

Endpoint subscription là dữ liệu không tin cậy. Trước khi lưu qua Server Action và trước từng lần
gửi, ứng dụng yêu cầu HTTPS, port mặc định hoặc `443`, không có userinfo và hostname thuộc policy
provider. Policy mặc định gồm `fcm.googleapis.com`, `push.services.mozilla.com`,
`updates.push.services.mozilla.com` và subdomain của `push.apple.com`. Provider riêng chỉ được thêm
có chủ đích bằng danh sách hostname phân cách bởi dấu phẩy trong `WEB_PUSH_ALLOWED_HOSTS`; không
dùng URL, IP literal hoặc wildcard nằm giữa hostname.

Worker resolve toàn bộ A/AAAA một lần. Nếu không có kết quả, có kết quả malformed, hoặc bất kỳ kết
quả nào thuộc loopback, private, shared, link-local, documentation, benchmarking, multicast,
reserved IPv4/IPv6 thì lượt gửi bị từ chối. HTTPS Agent của chính request được gắn lookup đã ghim
đúng một địa chỉ public vừa kiểm; TLS SNI và hostname verification vẫn dùng hostname provider. Cách
này loại khoảng TOCTOU/DNS rebinding giữa validation và socket connect. Agent không reuse sau lượt
gửi. `web-push` coi mọi status ngoài 2xx là lỗi và không theo redirect, nên provider không thể đổi
đích egress qua 3xx. Cả bước DNS lẫn socket gửi đều bị chặn theo timeout 5 giây của delivery; lease,
retry, idempotency và redaction hiện hữu không đổi.

## Badge trên biểu tượng ứng dụng

### C140 — Vòng đời thiết bị và quyền riêng tư

- Vào **Thông báo → Thông báo trên thiết bị → Thông báo kín đáo**. Mặc định bật
  cho cả tài khoản mới và hiện có, kể cả khi đang hiện tiền trong ứng dụng. Nút
  ẩn tiền chỉ điều khiển màn hình hiện tại. Lựa chọn kín đáo áp dụng cho mọi
  thiết bị thuộc tài khoản. Khi bật, lời nhắc chỉ hiện “Có khoản đến hạn cần xử lý”
  và mở trung tâm thông báo. Số chưa đọc trên biểu tượng vẫn hoạt động.
- Khi đăng xuất chủ động, trình duyệt hủy đăng ký cục bộ và xóa badge.
  Server Action gọi `remove_push_subscription` trước khi kết thúc phiên. Thiết bị
  khác vẫn giữ đăng ký. Khi mật khẩu thay đổi, tài khoản bị khóa hoặc phải đổi
  mật khẩu, trigger gỡ toàn bộ đăng ký, kể cả các lượt chờ gắn với thiết bị.
  Cần chủ động bật lại sau đó. Không thể thu hồi thông báo đã tới nhà cung cấp.
  Lỗi mạng hoặc API nền bị treo có thể làm việc dọn đăng ký chưa hoàn tất.
- Khi mở ứng dụng hoặc có mạng lại, đối chiếu thiết bị hiện có. Sự kiện
  `pushsubscriptionchange` gửi khóa mới qua POST cùng origin, có phiên hợp lệ.
  Chỉ nối lại hàng có sẵn của chính tài khoản đó. Không tự xin quyền và không
  tạo lại hàng đã thu hồi. Kiểm tra lại khóa, đăng ký, quyền, phiên bản thông báo
  và tùy chọn kín đáo ngay trước khi gửi. Chỉ service role được đọc trạng thái gửi.
- `get_badge_state()` đọc số chưa đọc và `badge_revision` trong cùng ảnh chụp
  dữ liệu. Mỗi câu lệnh thay đổi tập thông báo chưa đọc còn hiệu lực tăng phiên
  bản của từng tài khoản bị ảnh hưởng. Truyền bigint dưới dạng chuỗi. Trang và
  worker so sánh phiên bản theo tài khoản bằng IndexedDB và Web Locks nếu có.
  Khi bộ nhớ trình duyệt bị chặn, chỉ so sánh trong bộ nhớ của từng ngữ cảnh.
  Lỗi đọc và phiên hết hạn giữ nguyên badge hiện có. Xóa khi số hợp lệ bằng 0
  hoặc khi chủ động đăng xuất.
- Layout cung cấp trạng thái đầu tiên. Khi trở lại từ bộ nhớ đệm trang, hiện
  lại ứng dụng hoặc kết nối lại mạng, đọc `/api/notifications/badge` tối đa một
  lần mỗi 30 giây trên trang. Không lưu cache phản hồi API. Trình duyệt có thể
  tự xử lý thông báo khai báo khi worker không chạy. Khi đó ứng dụng không thể
  kiểm soát thứ tự đặt badge của hệ điều hành.
- Nghiệm thu trên iPhone đã cài PWA trong 72 giờ. Kiểm tra khi đóng ứng dụng,
  mất mạng, có mạng trở lại và đọc từ máy khác rồi mở lại iPhone (mục 17).
  Kiểm tra riêng thông báo kín đáo và đăng xuất. Test dùng API giả không xác
  nhận iOS đã hiển thị thông báo hay giữ đúng số.
- Khi quay lui, giữ migration mở rộng và các trigger thu hồi. Trình gửi cũ
  không biết tùy chọn kín đáo. Cần ngừng gửi thông tin chi tiết trước khi quay
  lại mã cũ nếu có tài khoản đã bật chế độ này.

### C122 và C140 — Chẩn đoán nhận Push

Payload giữ title/body/url/tag/badgeCount cũ và thêm `web_push:8030`, notification/navigate/
app_badge theo WebKit. C140 dùng `mutable:true` khi có phiên bản badge để worker
kiểm tra thứ tự. Giữ dự phòng khai báo cho iOS. Lượt kiểm tra trên thiết bị
đòi hỏi worker phiên bản 140. WebKit có thể truyền
`event.notification` với `event.data=null`; SW để hệ điều hành hiển thị đề xuất thay vì thay bằng
nội dung mặc định. `DEFERRED` là giao việc hiển thị cho hệ điều hành, không phải chứng nhận hiển thị.
Không có receipt trong nhánh declarative trực tiếp là điều dự kiến, không kích hoạt gửi lại.

`push_receipts` chỉ lưu ID mục tiêu/lần thử/revision, hash token, mốc thời gian và kết quả enum.
Token ngẫu nhiên 256 bit, hạn 48 giờ, gửi trong body mã hóa Push/body POST, không ở URL hoặc log;
không chứa CRON_SECRET/service-role/endpoint/khóa thiết bị. Receipt chỉ ghi được đúng target còn
tồn tại/active và đúng revision. Mỗi giai đoạn chỉ nhận kết quả lần đầu; replay không ghi đè.
Endpoint POST không dùng cookie/Auth session, nhận JSON tối đa 512 byte và đọc body tối đa 3 giây;
token hết hạn/sai/đã dùng cùng trả 204 để không tiết lộ sự tồn tại. RPC chỉ cấp service_role.
Received/completed độc lập, lỗi/timeout chẩn đoán không chặn showNotification hoặc Badging API.
Kết quả chỉ là lời báo từ handler, không phải bằng chứng mật mã OS đã hiển thị hay người dùng đã đọc.

Metadata chẩn đoán được xóa sau 30 ngày, tối đa 1000 hàng/lượt maintenance hourly hoặc chuẩn bị
Push. Không xóa notifications, giao dịch hay lịch sử push_deliveries. Bản cũ không đọc bảng mới nên
có thể rollback source C121 và giữ migration mở rộng. Không đổi secret hoặc scheduler.

Nút `Kiểm tra thông báo nền` gửi một Push có nhãn riêng sau 20 giây chỉ tới subscription của
người dùng hiện tại trên browser đang dùng; không tạo notification tài chính hoặc thay trạng thái
đã đọc. Tối đa một probe/phút/subscription, sử dụng cùng số chưa đọc authoritative (0 vẫn là 0).
OWNER phải về Home Screen/khóa máy trước lượt gửi. Nút xem kết quả không tự chứng nhận banner.
App origin của subscription được ghi qua RPC có quyền chính chủ lúc đăng ký/lượt kiểm tra;
subscription cũ chưa rõ origin dùng Production canonical `https://tindung.vercel.app`. Phải đối
chiếu origin thực tế trên iPhone, không suy origin từ provider Apple. Không tự bật/tắt Push.

Badge trong navigation là trạng thái giao diện của webapp. Badge ngoài biểu tượng PWA là khả năng
riêng của hệ điều hành/trình duyệt và chỉ được đồng bộ khi nền tảng có Badging API. Khi app đang mở,
layout đặt badge bằng tổng notification chưa đọc; khi nhận Push trong nền, payload mang cùng
`unread_count` để service worker cập nhật badge. Đánh dấu đã đọc rồi mở lại/điều hướng trong app sẽ
đồng bộ số mới hoặc xóa badge khi về 0.

Trên iOS/iPadOS, chức năng này chỉ áp dụng cho webapp đã thêm vào Home Screen và được người dùng cấp
quyền thông báo; Badge cũng có thể bị tắt riêng trong Settings. Một số nền tảng chỉ hiện dấu chấm
thay vì con số, hoặc không hỗ trợ API. Vì vậy notification center trong app vẫn là nguồn trạng thái
đọc/chưa đọc chuẩn, không suy ra từ hình thức badge của launcher.

Migration `20260914150000_c35_repeat_interest_notifications.sql` bổ sung nhắc lãi lặp hằng ngày;
migration `20260913165000_c30_notification_copy.sql` làm mới nội dung các `INTEREST_DUE` và
`LOAN_OVERDUE` chưa đọc hiện hữu theo copy nhiều dòng. Notification hệ điều hành đã giao trước đó
không thể sửa ngược; hệ điều hành cũng có thể tự ngắt dòng hoặc rút gọn nội dung tùy kích thước màn
hình, nhưng Notification Center trong ứng dụng luôn giữ nguyên cấu trúc dòng.

Ở local và Vercel Preview, trang `/notifications` có nút `Gửi thông báo thử`. Nút này gọi trực tiếp
service worker trên thiết bị để hiển thị payload mẫu, không tạo bản ghi Supabase, không tăng badge và
không gửi sang thiết bị khác. Nút bị ẩn trong Production và sẽ được bỏ sau khi người dùng duyệt copy.

## Cấu hình local

Sinh cặp VAPID:

```bash
pnpm --filter @quan-ly-vay-ca-nhan/web push:keys
```

Sao chép giá trị vào `apps/web/.env.local` theo `apps/web/.env.example`:

```text
NEXT_PUBLIC_WEB_PUSH_PUBLIC_KEY=...
WEB_PUSH_PRIVATE_KEY=...
WEB_PUSH_SUBJECT=mailto:dia-chi-quan-tri@example.com
# Chỉ thêm khi vận hành có provider Web Push khác đã được review.
WEB_PUSH_ALLOWED_HOSTS=
CRON_SECRET=...
```

Sau khi chạy web local, người dùng mở `/notifications` và chủ động bấm **Bật thông báo**. Trình duyệt chỉ hiển thị hộp xin quyền tại thời điểm đó. Việc cấu hình cron remote và remote secret thuộc C10/C12, không thực hiện ở C8.

## Scheduler theo giờ

`apps/web/vercel.json` vẫn đăng ký cron dự phòng mỗi ngày lúc `00:00 UTC` (khoảng 07:00 Việt Nam).
Vercel Hobby chỉ cho mỗi cron chạy một lần/ngày và có thể lệch trong giờ, nên cron này không đủ để
thực thi preference riêng theo giờ. Production phải bật Supabase Cron gọi endpoint mỗi giờ; khóa
gọi được lưu trong Vault, không ghi vào migration hoặc repository.

Sau khi migration đã áp và trước khi deploy web phụ thuộc preference, vận hành remote theo thứ tự:

1. Bật module `pg_cron` và `pg_net` trong Supabase Dashboard.
2. Tạo hai Vault secret: `qlv_notification_runner_url` là URL Production kết thúc bằng
   `/api/notifications/run`; `qlv_notification_runner_secret` là cùng `CRON_SECRET` đang dùng ở
   Vercel.
3. Tạo một job tên `qlv-notification-runner-hourly`, lịch `0 * * * *`, chạy một `net.http_post` với
   header `Authorization: Bearer <secret từ Vault>`.
4. Gọi thử endpoint ở giờ đã chọn, xác nhận response có `deliveryHour`, `claimed = sent + failed +
   stateUpdateFailed`, `queueRemaining=false`, rồi xem `cron.job_run_details` và Vercel runtime log.

SQL mẫu vận hành (không thay placeholder bằng secret trong file):

```sql
select cron.schedule(
  'qlv-notification-runner-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'qlv_notification_runner_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'qlv_notification_runner_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
```

Job/Vault là thay đổi remote và luôn cần xác nhận riêng. Idempotency, unique delivery và lease bảo vệ
trường hợp cron dự phòng Vercel trùng với Supabase Cron lúc 07:00.

## Kiểm thử

- Ngày thu/đóng lãi vận hành là ngày chốt kỳ trừ số ngày nhắc sớm, không trước ngày đầu kỳ. Từ
  ngày này, nghĩa vụ chưa thanh toán được nhắc lại mỗi ngày; dòng `Quá hạn : N ngày` đếm từ ngày
  thu/đóng vận hành. Ngày chốt kỳ quyết định số lãi dự tính. Trạng thái nhắc quá hạn
  không tự đổi trạng thái tài chính của khoản vay.
- pgTAP kiểm tra đúng ngày đến hạn, nhắc lãi/quá hạn hằng ngày, dừng sau khi thanh toán hoặc dừng lãi,
  mọi active user, preference giờ, idempotency,
  subscription upsert, không phát lịch sử cho subscription mới, đánh dấu đã đọc và delivery không
  được claim lại sau khi `SENT`.
- Playwright kiểm tra manifest, service worker, notification center, đồng bộ app badge và không tràn
  ngang trên mobile.
