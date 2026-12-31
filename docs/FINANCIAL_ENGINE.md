# Financial Engine Contract v1

Tài liệu này mô tả contract database authoritative được triển khai ở C4. Frontend không được
tự tính hoặc tự quyết toán tiền; mọi kết quả tiền phải lấy từ các hàm trong schema `public`.

## 1. Hàm đọc và tính lại

### `calculate_loan(p_loan_id, p_as_of_date)`

- Tính kết quả đến hết `p_as_of_date` theo ngày nghiệp vụ `Asia/Ho_Chi_Minh`.
- Không ghi dữ liệu.
- OWNER, EDITOR và VIEWER đang hoạt động đều được gọi.
- Trả JSON gồm trạng thái, dư nợ gốc, số dư lãi và các kỳ/segment.
- Tiền và lãi suất trong JSON được trả bằng chuỗi decimal để không mất chính xác ở JavaScript.

### `recalculate_loan(p_loan_id, p_as_of_date)`

- Tính lại toàn bộ lịch sử hiện hành và thay thế các dòng `interest_periods` của khoản vay.
- Tăng `calculation_version` sau mỗi lần rebuild thành công.
- Đồng bộ trạng thái suy ra `ACTIVE | OVERDUE | BAD_DEBT | SETTLED` vào `loans`.
- Chỉ OWNER hoặc EDITOR được gọi.

## 2. RPC ghi dữ liệu

Client không có quyền `INSERT` trực tiếp vào `transactions`, `loan_lifecycle_events` hoặc
`expenses`. Các mutation tài chính phải đi qua RPC để giữ transaction nguyên tử, phân quyền và
idempotency.

### `record_financial_transaction(...)`

- Nhận `INTEREST_PAYMENT` hoặc `PRINCIPAL_PAYMENT`.
- Tiền phải là số nguyên VND dương.
- Trả gốc không được làm dư nợ âm; trả gốc ngày D giảm dư nợ từ D+1.
- Tự rebuild lịch sử sau khi ghi.

### `record_lifecycle_event_v4(...)`

- Nhận `RATE_CHANGE`, `BAD_DEBT_START` hoặc `INTEREST_RESUME`.
- Đổi lãi suất và resume có hiệu lực đầu ngày D.
- Nợ xấu ngày D vẫn tính lãi và dừng từ D+1.
- Resume chỉ hợp lệ sau một lần tạm dừng.
- Nếu để trống lãi suất khi bật lại, v4 lưu `daily_rate_percent = null`. Với từng ngày
  tính lãi, kể cả ngày quá hạn, hệ thống chọn sự kiện đổi hoặc bật lại lãi gần nhất
  có mức lãi cụ thể và đã có hiệu lực. Nếu chưa có, dùng mức ban đầu. Nhập bổ sung
  sự kiện lùi ngày sẽ được tính lại theo ngày hiệu lực (FIN-01).
- Nhập 0 là đặt lãi suất 0%. Mở kỳ mới vẫn cần lãi suất lớn hơn 0. Phần xem trước
  giảm gốc dùng cùng quy tắc chọn lãi suất.
- Các phiên bản đến v3 vẫn lưu mức lãi tại lúc ghi. C138 không suy diễn hoặc thay
  đổi lãi suất đã lưu. Trong giai đoạn chuyển phiên bản, nếu PostgREST chưa có v4,
  Server Action chỉ dùng v3 cho đầu vào tương thích. Bật lại với lãi suất trống
  sẽ yêu cầu thử lại. Không gửi lại khi mất kết nối hoặc gặp lỗi nghiệp vụ.

### Định nghĩa tính lãi và kiểm thử hồi quy

Migration `20261229045937_c137_consolidate_loan_engine.sql` chứa định nghĩa
`private.calculate_loan_json` bổ sung thông tin chờ trả gốc và truyền ngày dừng lãi vào
`private.calculate_with_pauses`. Phần tính theo ngày tại
`20261229132342_c139_loan_reversals.sql` giữ quy tắc kế thừa lãi suất C138 và bộ lọc
khoản đã chuyển thấu chi. Cả kỳ thường, kỳ quá hạn và lịch nhắc bỏ qua sự kiện đã đảo.
RPC công khai `calculate_loan` giữ nguyên chữ ký.

Kiểm tra định nghĩa với pgTAP 234, hai thứ tự nhập với pgTAP 235 và sáu seed bằng
`node supabase/tests/differential/diff.js` trên C20-test đã áp migration. Bộ vi sai dùng
dữ liệu giả, tính lãi độc lập bằng BigInt và hoàn tác giao dịch sau mỗi seed.

### `preview_principal_restructure(...)` / `restructure_loan_principal(...)`

- Preview authoritative tính dư gốc trước thay đổi, lãi đến D-1, dư gốc mới và kỳ lãi mới từ D.
- Lúc xác nhận, RPC khóa khoản vay và từ chối nếu số gốc/lãi khác preview đã duyệt.
- Ghi nguyên tử tiền gốc thực trả và tiền lãi thực thu/trả; không sinh giải ngân hoặc khoản vay giả.
- Gốc mới có hiệu lực từ đầu ngày D, còn lãi thanh toán ngày D được phân bổ vào kỳ kết thúc D-1.
- Retry cùng idempotency key không tạo dữ liệu trùng; thành phần chỉ được đảo qua
  `reverse_principal_restructure`.

### Hoàn tác trong Lịch sử (C139)

- OWNER hoặc EDITOR chọn **Hoàn tác** trên dòng đổi lãi, chuyển nợ xấu, bật lại
  tính lãi hoặc giảm gốc mở kỳ mới. Nhập lý do, xem số dư đến hôm nay, đối chiếu
  và xác nhận. Hãy kiểm tra các khoản đã thu nếu lãi sau điều chỉnh âm.
- `undo_loan_history` khóa khoản vay và mô phỏng đúng thao tác trong giao dịch con
  được quay lui. Khi xác nhận, SQL kiểm lại người ghi, lý do, mã yêu cầu, ngày,
  phiên bản lịch sử và kết quả tính trước/sau dưới khóa. Sai mã xem trước thì
  toàn bộ thay đổi bị hủy. Gửi lại cùng yêu cầu đã thành công không ghi lần hai.
- `reverse_lifecycle_event` chỉ thêm vào `loan_lifecycle_event_reversals`. Dòng gốc
  và mốc mở kỳ vẫn bất biến. Chỉ mục duy nhất có điều kiện trên bảng khóa dẫn
  xuất `private.loan_history_slots` cho phép nhập lại cùng ngày bằng mã mới.
  Áp dụng tương tự với giảm gốc. Bản xuất Sync dùng sự kiện và mốc còn hiệu lực.
- Hoàn tác tất toán trước. Với nợ xấu và bật lại lãi, xử lý lần gần nhất trước.
  Không tách nợ xấu thuộc khởi tạo số dư. Giữ riêng quy trình chờ trả gốc ở Thiết lập.
  Nếu lịch sử có giảm gốc phụ thuộc, xử lý giảm gốc trước. Khi đảo giảm gốc,
  `reverse_principal_restructure` đảo cả gốc và lãi liên kết vào ngày xác nhận.
- Hệ thống tính lại các kỳ, ngừng nhắc lãi cũ và để lịch tự động đánh giá lại.
  Không thu hồi được Push đã gửi. Kiểm thử pgTAP 236 và E2E C139 dùng sổ giả.
- Nếu quay lui giao diện, giữ migration và các bộ đọc mới. Không khôi phục chỉ mục
  cũ sau khi đã nhập lại cùng ngày. Giao diện cũ không hiển thị trạng thái hoàn tác.

### `reverse_transaction(...)`

- Chỉ thêm một dòng `REVERSAL`; không sửa hoặc xóa giao dịch gốc.
- Mỗi giao dịch chỉ được đảo một lần và phải có lý do.
- Tính lại lịch sử như thể giao dịch gốc chưa từng có hiệu lực.
- Không đảo riêng giao dịch giải ngân hoặc thành phần của một lần tất toán.

### `settle_loan(...)`

- Tính số gốc và lãi còn lại đến hết ngày tất toán.
- Ghi nguyên tử lifecycle `SETTLEMENT`, giao dịch gốc/lãi còn thiếu; bỏ qua thành phần đã bằng 0.
- Cho phép đánh dấu tất toán khi gốc và lãi đã được thanh toán trước đó mà không tạo transaction 0 VND.
- Retry cùng idempotency key không tạo dữ liệu trùng.
- Nếu đang có số dư lãi trả trước âm, phải xử lý khoản trả trước trước khi tất toán vì schema chưa
  có loại giao dịch hoàn tiền riêng.

### `reverse_settlement(...)`

- Khóa dòng khoản vay, tìm settlement còn hiệu lực và đúng batch qua idempotency prefix.
- Thêm `REVERSAL` cho từng component gốc/lãi của batch và một dòng append-only trong
  `loan_settlement_reversals`; không sửa hoặc xóa lịch sử cũ.
- Engine bỏ qua settlement đã có ledger reversal, rebuild lại trạng thái và cho phép retry cùng key.
- `reverse_transaction` vẫn đảo được payment độc lập cùng ngày nhưng từ chối component settlement.

## 3. Quy tắc tính

```text
raw_interest = principal × daily_rate_percent / 100 × calendar_days
period_interest = round_half_up(sum(raw_interest), 1 VND)
closing_interest = opening_interest + accrued_interest - interest_payments
```

- Kỳ chuẩn 15 hoặc 30 ngày. Khoản không đáo hạn tiếp tục mở kỳ mới đến khi tất toán; kỳ cuối chỉ rút ngắn tại tất toán.
- `interest_reminder_offset_days` dịch ngày nhắc/notification sớm hơn ngày cuối kỳ nhưng engine vẫn
  tính tới ngày cuối kỳ. Dashboard dự báo tiền lãi tại ngày kết thúc kỳ, không cắt lãi ở ngày nhắc.
- `legacy_loan_onboardings` lưu snapshot bất biến cho khoản cũ. RPC onboarding tạo tối đa một khoản
  trả gốc tổng hợp, một khoản trả lãi tổng hợp và một sự kiện nợ xấu; không được đảo riêng các thành phần.
- Lãi mở đầu vẫn tham gia số lãi đã thu trọn đời và phép tính số dư, nhưng bị loại khỏi biểu đồ dòng
  tiền tháng chốt vì đó là tổng lịch sử chứ không phải tiền vừa thu trong tháng.
- `get_management_dashboard(period_start, period_end)` lấy số dư tại cuối kỳ, tính dòng tiền/lãi
  trong kỳ, tách dư gốc `BAD_DEBT` khỏi dư nợ hoạt động nhưng vẫn giữ trong tổng vốn chưa thu hồi.
- Ngày đáo hạn là tùy chọn. Chỉ khoản có đáo hạn mới rút ngắn kỳ tại đáo hạn và có thể chuyển `OVERDUE`.
- Sau đáo hạn tạo một kỳ `OVERDUE` mở, giữ nguyên lãi suất và không có lãi phạt.
- Segment mới bắt đầu khi dư nợ, lãi suất hoặc trạng thái tính lãi thay đổi.
- Ngày không tính lãi không xuất hiện trong `segments` nhưng vẫn thuộc khoảng ngày của kỳ.
- Reversal loại giao dịch gốc khỏi mọi lần tính hiện hành, kể cả các kỳ lịch sử đã lưu trước đó.

## 4. Idempotency

- Mỗi RPC mutation yêu cầu key không rỗng.
- Retry cùng key và cùng input trả lại kết quả hiện có.
- Dùng lại key với input khác trả lỗi conflict.
- `settle_loan` tạo các key con `:event`, `:principal` và `:interest` trong cùng transaction.
- `reverse_settlement` tạo key con theo loại component và một key ledger riêng trong cùng transaction.

## 5. Kiểm thử chuẩn

`supabase/tests/database/030_financial_engine.test.sql` đối chiếu chính xác 10 fixture C2.
`040_financial_rpc.test.sql` kiểm tra mutation, idempotency, rebuild, settlement, reversal và quyền
VIEWER. Chạy bằng:

```bash
supabase db reset
supabase db lint --level warning
supabase test db
```

## 6. Sổ thấu chi C147

Mỗi hạn mức có một mã riêng, gắn với đối tác ngân hàng và sản phẩm `SHOPCASH` hoặc
`MYCASH`. Không tạo khoản giải ngân trong `loans`. Một hạn mức chưa dùng có dư nợ và
lãi bằng 0. Sổ này chưa tự thay thế khoản vay đã nhập trước đây. Ghi thêm phần đã rút
khi khoản cũ còn được tính sẽ làm dư nợ tăng hai lần.

### Ghi sổ

`public.record_overdraft` nhận mã yêu cầu UUID `p_id`, loại `p_kind`, ngày nghiệp vụ
`p_day` theo giờ Việt Nam và các tham số trong bảng. Mã mở cũng là mã hạn mức
`p_facility` cho các lần ghi sau. Truyền số tiền VND và phần trăm năm dưới dạng chuỗi
thập phân qua API để tránh mất độ chính xác. Gửi lại phải giữ mã, người ghi và nội dung.

| Loại | Tham số bổ sung | Quy tắc |
| --- | --- | --- |
| OPEN | `p_counterparty_id`, `p_product`, `p_amount_vnd`, `p_annual_percent`, `p_day_basis`, `p_grace_days` | Số tiền là hạn mức. Nhập rõ cơ sở ngày cố định 360, 365 hoặc 366 và số ngày miễn lãi từ 0 đến 366. |
| DRAW | `p_amount_vnd` | Tăng dư gốc trong hạn mức. |
| REPAY | `p_amount_vnd` | Giảm dư gốc, có thể về 0 rồi rút lại. |
| RATE | `p_annual_percent` | Có hiệu lực từ đầu ngày. Mỗi ngày chỉ có một mức, kể cả mức ban đầu. |
| CLOSE | Không cần thêm | Dư gốc bằng 0 và không có sự kiện còn hiệu lực sau mốc đóng. Khả dụng về 0. |
| REVERSE | `p_reversal_of`, `p_note` | Ngày phải trùng ngày sự kiện gốc. Ghi lý do sửa sai. Có thể đảo rút, trả, thay lãi suất hoặc đóng. |

OWNER và EDITOR đang hoạt động được ghi, VIEWER chỉ được đọc. Phải hoàn thành đổi mật
khẩu bắt buộc. Bảng riêng chỉ ghi thêm, có nhật ký. RPC khóa theo mã yêu cầu và hàng
mở hạn mức trong transaction ở mức cô lập mặc định READ COMMITTED. Khi ghi hồi tố hoặc
đảo, kiểm tra lại dư sau từng giao dịch theo ngày rồi theo thứ tự ghi. Nếu có thời điểm
vượt hạn mức hoặc âm dư, toàn bộ thao tác bị hủy. Muốn sửa sổ đã đóng phải đảo lần đóng trước.

### Đọc và đối chiếu

`public.read_overdrafts(p_start,p_end)` trả về các hạn mức và tổng gốc đã sử dụng tại
cuối ngày kết thúc. Khoảng ước tính lãi bao gồm cả hai đầu ngày. Dư đầu kỳ, mức lãi và
ưu đãi trước khoảng đọc vẫn được dùng. PostgreSQL gộp các ngày liên tiếp cùng dư cuối
ngày và lãi suất để tính chính xác bằng `numeric`.

- Ngày miễn đầu tiên là ngày rút hợp lệ đầu tiên, kể cả rút và trả hết trong ngày.
  Miễn N ngày lịch liên tiếp. Trả hết rồi rút lại không làm mới ưu đãi. Đảo lần rút
  sai sẽ xác định lại lần sử dụng hợp lệ đầu tiên.
- Lãi ước tính bằng tổng tích của dư cuối ngày và phần trăm lãi năm trên các ngày
  phải tính lãi, chia cho 100 lần cơ sở ngày. Lãi suất chấp nhận 0–100%, tối đa 10
  chữ số thập phân. Làm tròn đến đồng một lần trên cả khoảng cho từng hạn mức,
  từ nửa đồng làm tròn lên. Không cộng các khoảng đã làm tròn để lập sao kê.
- Tổng quan, số so sánh và đối tác chỉ cộng dư gốc đã dùng. Lãi ước tính chưa ghi
  vào lãi đã trả, lãi phát sinh của khoản vay thông thường hay lịch nhắc. C148 xử lý
  chốt và trả lãi. C149 dành cho giao diện và xem trước chuyển đổi.
- Các lựa chọn cơ sở ngày, ưu đãi và cách làm tròn ở đây là quy tắc mô hình.
  Cần đối chiếu hợp đồng và sao kê trước khi dùng số liệu thật.

Kiểm thử bằng dữ liệu giả trong [pgTAP C147](../supabase/tests/database/230_c147_overdraft_ledger.test.sql)
và [kiểm thử đồng thời qua API và Chrome](../apps/web/test/e2e/zz-overdraft-c147.spec.ts).

## 7. Chốt lãi và thanh toán thấu chi C148

Mỗi kỳ thuộc một hạn mức. Nhập khoảng tính lãi theo chứng từ, gồm cả ngày đầu và
ngày cuối. Khoảng này có thể qua hai tháng. Không suy ra khoảng tính lãi, ngày đến hạn
hay ngày nghỉ từ thời điểm hạch toán. Sổ chỉ ghi lại giao dịch đã xảy ra, không kết nối
ngân hàng hoặc khởi tạo trích tiền.

### Ghi và điều chỉnh

`public.record_overdraft_statement` nhận `p_id` UUID chống gửi lặp, `p_facility`,
`p_kind`, `p_day` và thông tin bên dưới. Ngày nghiệp vụ theo giờ Việt Nam. Từ sau khi
mở kỳ, truyền mã kỳ trong `p_statement`. Với lệnh gửi lại, giữ nguyên người ghi, mã
yêu cầu và toàn bộ tham số. OWNER và EDITOR có thể ghi, VIEWER chỉ đọc.

| Loại | Ngày nghiệp vụ và thông tin cần nhập |
| --- | --- |
| CONFIG | Ngày hiệu lực và ngày thông báo hằng tháng `p_notice_day` từ 1 đến 31 cho riêng hạn mức. |
| STATEMENT | Ngày đầu kỳ, ngày cuối kỳ `p_through`, ngày đầu tháng dự kiến nhận thông báo `p_notice_month`. Mã mở là mã kỳ. Các kỳ trên một hạn mức không chồng ngày. |
| SCHEDULE | Ngày hiệu lực của bản điều chỉnh và bộ thông tin mới đầy đủ về ngày thông báo thực tế, hạn, lịch nhắc và số tiền ngân hàng thông báo. |
| MONTH_END | Ngày hạch toán và số lãi chốt cuối tháng. |
| REMAINDER | Ngày hạch toán và số lãi chốt phần còn lại. |
| PAYMENT | Ngày thanh toán lãi thực tế và số đã trả. |
| AUTO_PAYMENT | Ngày và số tiền ngân hàng đã trích trả lãi. |
| REVERSE | Mã dòng gốc `p_reversal_of`, đúng hạn mức, kỳ, ngày gốc và lý do `p_reason`. Đảo các dòng phụ thuộc trước. |

Khi mở hoặc điều chỉnh kỳ, các trường `p_actual_notice`, `p_due`, `p_reminder` và
`p_bank_total` có thể để trống. Bản điều chỉnh thay toàn bộ bốn trường. Nếu cần giữ giá trị
cũ, phải gửi lại giá trị đó. Ngày dự kiến được chụp khi mở kỳ và lùi về cuối tháng khi
thiếu ngày. Ngày thực tế do người nhập cung cấp. Thay đổi lịch chung không sửa kỳ cũ.
Không có ngày nhắc thì tắt nhắc. Ngày nhắc phải có hạn trả và không được sau hạn trả.

Với mỗi dòng chốt hoặc thanh toán, nhập số VND nguyên dương `p_amount_vnd` dưới dạng
chuỗi thập phân và mã tham chiếu ổn định `p_bank_ref` của dòng sao kê. Mã được bỏ khoảng
trắng ở hai đầu và chuyển thành chữ hoa, dùng chung giữa các loại giao dịch trong một
hạn mức. Khi cùng một giao dịch được nhập bằng hai mã khác nhau, hệ thống không thể
tự nhận dạng chỉ bằng ngày và số tiền. Cần kiểm tra chứng từ trước khi ghi.
Số đã trả không được vượt tổng chốt tại cuối bất kỳ ngày nào, kể cả sau khi đảo.

### Đọc và đối chiếu

`public.read_overdraft_statements(p_facility,p_as_of)` trả các kỳ, dòng lịch sử và dư lãi
theo ngày. Đảo giao dịch sửa hồi tố số liệu ngày gốc. Dòng gốc và dòng đảo vẫn có trong
lịch sử, cùng thời điểm ghi thực tế.

- Lãi tạm tính dùng các khoảng dư cuối ngày của C147 đến ngày đọc hoặc cuối kỳ nếu sớm hơn.
- Số đã chốt bằng tổng các dòng MONTH_END và REMAINDER. Mỗi dòng ghi nhận lãi phát sinh
  vào ngày hạch toán. Số ngân hàng thông báo chỉ dùng đối chiếu.
- `postedMinusEstimateVnd` bằng số đã chốt trừ tạm tính. `postedMinusBankVnd` bằng số
  đã chốt trừ tổng ngân hàng thông báo. Chưa có thông báo thì chênh lệch thứ hai là
  `null`. `bankComparison` lần lượt dùng UNKNOWN, MATCH, MISMATCH cho chưa rõ, khớp và lệch.
- Dư lãi bằng số đã chốt trừ tổng PAYMENT và AUTO_PAYMENT. Chỉ hai loại trả lãi này làm
  tăng lãi đã trả, giảm lãi ròng thực thu và tạo dòng tiền ra. Gốc giữ nguyên.
- Dư lãi trên sổ bằng 0 chỉ chứng minh đã trả hết các dòng đã ghi. Nếu tổng ngân hàng
  bị thiếu hoặc lệch, cần kiểm tra lại chứng từ. Không tự sinh bút toán bù chênh lệch.

[Kiểm thử sổ C148](../supabase/tests/database/231_c148_overdraft_statements.test.sql)
và [kiểm thử ghi đồng thời qua API và Chrome](../apps/web/test/e2e/zz-overdraft-statements-c148.spec.ts)
chỉ dùng dữ liệu giả. Giao diện nhập liệu và xem trước chuyển đổi thuộc C149.

## 8. Lãi thấu chi theo ngày và đối chiếu C157

`public.read_overdraft_accrual(p_start date, p_end date, p_as_of date)` chỉ đọc.
OWNER, EDITOR, VIEWER hoạt động được gọi. Từng hạn mức có một `id` riêng, kể cả
cùng ngân hàng, sản phẩm, hạn mức hoặc lãi suất. Không dùng tên hay lãi suất làm
khóa. Không tạo bút toán, thu tiền, lên lịch hoặc thay đổi các RPC báo cáo cũ.

### Ngày báo cáo và ngày đối chiếu

- Chọn khoảng từ `p_start` đến hết `p_end`. Mốc đối chiếu `p_as_of` từ ngày
  cuối khoảng đến hôm nay theo giờ Việt Nam. Mốc này quyết định dùng các bút
  toán có ngày nghiệp vụ đến ngày nào. Giao dịch đảo sửa lại ngày gốc theo C147
  và C148. Đây là lịch sử đã điều chỉnh, không phục dựng sổ theo thời điểm nhập.
- Ví dụ, chọn tháng trước với mốc đối chiếu hôm nay để dùng số ngân hàng mới
  chốt cho tháng trước. Chọn mốc cuối tháng trước để xem số khi chưa có các
  bút toán ngày sau. Khi chia báo cáo thành nhiều khoảng, dùng chung mốc
  đối chiếu để tổng tiền cộng lại khớp từng đồng.
- Mỗi kỳ sao kê có biên ngày riêng. Các khoảng trống trước, giữa và sau kỳ
  vẫn tính lãi. Không tự đặt ngày báo nợ hay ngày đến hạn từ ngày ngân hàng
  hạch toán. Không tính trước ngày rút đầu, trong ưu đãi, vào ngày có dư cuối
  ngày bằng 0 hoặc sau mốc đối chiếu.

### Quy tắc tính và thay thế ước tính

Mỗi ngày tính lãi có trọng số bằng dư gốc cuối ngày nhân với phần trăm lãi năm
đang áp dụng. Dùng các khoảng cùng dư và lãi suất của C147, tính một lần cho
mỗi hạn mức. Ước tính cả kỳ bằng tổng trọng số chia cho 100 lần cơ sở ngày.
Làm tròn đến đồng, từ nửa đồng làm tròn lên. Từng kỳ và từng khoảng trống có
mốc làm tròn riêng. Có thể lệch một vài đồng với C147 khi C147 làm tròn một
lần cho toàn khoảng người dùng chọn.

| Trạng thái trong `parts` | Cách xác định chi phí |
| --- | --- |
| `ESTIMATED` | Chưa có dòng chốt, tạm dùng lãi theo ngày. |
| `PARTIAL` | Đã chốt một phần hoặc kỳ chưa kết thúc. Lấy số lớn hơn giữa tạm tính đến mốc đối chiếu và tổng đã chốt, tránh cộng hai lần. |
| `MATCHED` | Đã hết kỳ và tổng thông báo khớp các dòng chốt, kể cả tổng 0. Dùng đúng tổng đã chốt. |
| `REMAINDER` | Đã hết kỳ, có dòng chốt phần còn lại và chưa có tổng thông báo. Tạm coi đã chốt đủ, dùng tổng các dòng chốt. Cần kiểm tra đủ các dòng trước khi kết luận khớp ngân hàng. |
| `MISMATCH` | Đã hết kỳ và tổng thông báo khác số đã chốt. Giữ quy tắc tạm tính như `PARTIAL` và yêu cầu đối chiếu. Không tự ghi số chênh. |
| `NO_WEIGHT` | Có dòng chốt nhưng không có trọng số dương. Giữ chi phí ở ngày hạch toán và yêu cầu kiểm tra lại chứng từ. |

Nếu chi phí khác ước tính và có trọng số, phân bổ tổng chi phí theo tỷ trọng
từng ngày. Tính phần lũy kế tới hết khoảng trừ phần lũy kế trước khoảng, làm
tròn từng mốc bằng `numeric`. Cách này cũng áp dụng cho ước tính theo ngày.
Ví dụ kỳ có hai phần trọng số bằng nhau và chốt 393 đồng thì phần đầu 197 đồng,
phần sau 196 đồng. Thanh toán kỳ này vào tháng sau chỉ tác động dòng tiền tháng sau.

### Kết quả trả về

Các số tiền là chuỗi VND nguyên. Chi phí và tiền chi mang dấu dương, phần điều
chỉnh có thể mang dấu âm. Tổng toàn sổ và từng phần tử `facilities` có cùng quy ước.

| Trường | Ý nghĩa |
| --- | --- |
| `estimatedVnd` | Ước tính theo ngày thuộc khoảng đã chọn. |
| `accruedVnd` | Chi phí đã đối chiếu hoặc tạm tính thuộc khoảng đã chọn. |
| `adjustmentVnd` | `accruedVnd` trừ `estimatedVnd`, đã nằm trong chi phí. |
| `postedVnd` | Các dòng chốt có ngày hạch toán trong khoảng, kể cả cho kỳ trước. |
| `paidVnd` | Tiền thực trả trong khoảng, gồm cả trích nợ tự động. |
| `unpostedAsOfVnd` | Phần chi phí chưa chốt trên toàn bộ lịch sử đến mốc đối chiếu. |
| `postedUnpaidAsOfVnd` | Tổng đã chốt còn phải trả đến mốc đối chiếu. |

Hai trường `AsOfVnd` là số dư, không cộng qua các tháng. `parts` liệt kê các
kỳ giao với khoảng, kỳ có chốt hoặc trả trong khoảng và các kỳ còn dư tại mốc
đối chiếu. `statementId` trống chỉ khoảng chưa mở kỳ. `through` của kỳ đang mở
có thể sau mốc đọc. Các trường `segment*Vnd` và `bankTotalVnd` áp dụng cho cả
kỳ tính đến mốc đọc. Tổng ngân hàng chưa biết trả về null.

Trên Tổng quan C158, chi phí thấu chi trong lãi phát sinh dùng
`accruedVnd` thay cho phần chốt C148 đã tính. Lãi thực thu giữ nguyên phần
`paidVnd` đã có. Không trừ thêm lần nữa. Nếu ngừng sử dụng, có thể quay về
cách đọc C148, giữ nguyên hai sổ và các hàm đã bổ sung.

[Migration C157](../supabase/migrations/20261231090657_c157_overdraft_accrual.sql)
và [kiểm thử pgTAP](../supabase/tests/database/238_c157_overdraft_accrual.test.sql).

## 9. Đối chiếu hai chỉ số lãi ròng C158

[Migration C158](../supabase/migrations/20261231094715_c158_overdraft_reporting.sql)
và [kiểm thử](../supabase/tests/database/239_c158_overdraft_reporting.test.sql)
chỉ áp dụng local trước C159. RPC đọc `get_management_dashboard_bundle_c158`
kết hợp v5 và `private.od_accrual_parts` của C157 trong cùng snapshot. Cả hai
khoảng báo cáo dùng thông tin đến hôm nay theo giờ Việt Nam. Ngày tương lai
chưa phát sinh chi phí thấu chi. Chỉ trả chi tiết theo hạn mức cho kỳ được chọn.

- Lãi đi vay phát sinh bằng số v5 trừ phần thấu chi đã chốt trong khoảng rồi
  cộng phần thấu chi phân bổ vào khoảng đó. Biểu đồ dùng cùng số đã thay thế.
- Chênh lệch bằng lãi ròng phát sinh trừ lãi ròng thực thu. Ba thành phần lần
  lượt là lãi cho vay phát sinh trừ đã thu, lãi vay thông thường đã trả trừ
  phát sinh và lãi thấu chi đã trả trừ phát sinh. Chi phí khác triệt tiêu.
- Số dư chưa chốt và đã chốt chưa trả lấy tại ngày đối chiếu. Dòng chốt
  cuối kỳ thiếu tổng ngân hàng có chỉ dẫn riêng. Kỳ lệch hoặc thiếu trọng
  số hiển thị cảnh báo trên hạn mức. Số dư và cảnh báo bao gồm các kỳ cũ.

`open_overdraft_c158` ghi biệt danh và xác nhận trong `private.od_opening_names`
cùng giao dịch mở sổ. Không đổi ghi chú hay mã UUID. Mở thêm cùng cặp ngân
hàng và sản phẩm cần xác nhận và biệt danh riêng kể cả khi tài khoản trước
đã đóng. Số thứ tự theo thứ tự mở sổ giúp phân biệt cả các bản ghi cũ.
Bản ghi tên bất biến, có audit và không cấp quyền đọc trực tiếp. C149 và
C147 giữ hợp đồng cũ. Web chỉ mở qua RPC mới. Nếu thiếu RPC đọc (PGRST202),
web có thể đọc phiên bản trước và ẩn thao tác mở mới khi thiếu sổ C158.
Khi quay về giao diện cũ cần tạm ngừng nhập nếu có nhiều tài khoản cùng
loại vì phiên bản cũ không hiển thị biệt danh. Giữ lại migration và sổ.
