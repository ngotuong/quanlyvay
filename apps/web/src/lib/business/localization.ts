import { formatDate, formatDateTime } from "./format";

const auditTableLabels: Record<string, string> = {
  profiles: "Tài khoản",
  counterparties: "Đối tác",
  loans: "Khoản vay",
  loan_principal_restructures: "Giảm gốc mở kỳ mới",
  loan_principal_restructure_reversals: "Hoàn tác giảm gốc",
  loan_lifecycle_event_reversals: "Hoàn tác trạng thái và lãi suất",
  loan_lifecycle_events: "Trạng thái khoản vay",
  loan_interest_cycle_resets: "Mốc chu kỳ lãi mới",
  transactions: "Giao dịch",
  expenses: "Chi phí",
  interest_periods: "Kỳ lãi",
  notifications: "Thông báo",
  push_subscriptions: "Thiết bị nhận thông báo",
  push_deliveries: "Lần gửi thông báo",
  loan_term_corrections: "Điều chỉnh khoản vay",
  loan_settlement_reversals: "Hoàn tác tất toán",
  legacy_loan_onboardings: "Khởi tạo khoản vay cũ",
};

const auditFieldLabels: Record<string, string> = {
  id: "Mã",
  user_id: "Người dùng",
  actor_user_id: "Người thực hiện",
  username: "Tên đăng nhập",
  display_name: "Tên hiển thị",
  role: "Vai trò",
  must_change_password: "Phải đổi mật khẩu",
  is_active: "Đang hoạt động",
  counterparty_id: "Đối tác",
  loan_id: "Khoản vay",
  transaction_id: "Giao dịch",
  notification_id: "Thông báo",
  subscription_id: "Thiết bị nhận thông báo",
  event_id: "Sự kiện được hoàn tác",
  restructure_id: "Lần giảm gốc được hoàn tác",
  settlement_event_id: "Sự kiện tất toán",
  reversal_of_id: "Giao dịch bị đảo",
  name: "Tên",
  notes: "Ghi chú",
  note: "Ghi chú",
  reason: "Lý do",
  direction: "Hướng",
  status: "Trạng thái",
  type: "Loại",
  event_type: "Loại sự kiện",
  kind: "Loại kỳ",
  original_principal_vnd: "Tiền gốc ban đầu",
  principal_outstanding_vnd: "Dư nợ gốc",
  opening_principal_vnd: "Gốc đầu kỳ",
  closing_principal_vnd: "Gốc cuối kỳ",
  opening_interest_balance_vnd: "Lãi chuyển sang",
  accrued_interest_vnd: "Lãi phát sinh",
  interest_payments_vnd: "Lãi đã thanh toán",
  closing_interest_balance_vnd: "Lãi còn lại",
  interest_collected_vnd: "Lãi đã thu",
  amount_vnd: "Số tiền",
  disbursement_date: "Ngày giải ngân",
  transaction_date: "Ngày giao dịch",
  effective_date: "Ngày hiệu lực",
  start_date: "Ngày bắt đầu",
  end_date: "Ngày kết thúc",
  maturity_date: "Ngày đáo hạn",
  settled_on: "Ngày tất toán",
  reversal_date: "Ngày hoàn tác",
  as_of_date: "Ngày chốt số liệu",
  bad_debt_since: "Ngày bắt đầu nợ xấu",
  notification_date: "Ngày thông báo",
  read_at: "Thời điểm đã đọc",
  term_days: "Số ngày vay",
  interest_cycle_days: "Chu kỳ lãi",
  interest_reminder_offset_days: "Số ngày nhắc sớm",
  day_count: "Số ngày",
  initial_daily_rate_percent: "Lãi suất ngày ban đầu",
  initial_period_rate_percent: "Lãi suất kỳ ban đầu",
  daily_rate_percent: "Lãi suất ngày",
  segments: "Các chặng tính lãi",
  from: "Từ ngày",
  to: "Đến ngày",
  principal_vnd: "Tiền gốc",
  rate_percent: "Lãi suất",
  interest_vnd: "Tiền lãi",
  calculation_version: "Phiên bản tính toán",
  calculated_at: "Thời điểm tính toán",
  category: "Nhóm chi phí",
  title: "Tiêu đề",
  body: "Nội dung",
  endpoint_fingerprint: "Dấu vân tay đăng ký thiết bị",
  attempt_count: "Số lần thử",
  last_attempt_at: "Lần thử gần nhất",
  lease_until: "Giữ xử lý đến",
  sent_at: "Thời điểm đã gửi",
  last_error: "Lỗi gần nhất",
  idempotency_key: "Khóa chống ghi trùng",
  request_id: "Mã yêu cầu",
  created_by: "Người tạo",
  updated_by: "Người cập nhật",
  created_at: "Thời điểm tạo",
  updated_at: "Thời điểm cập nhật",
  changed_at: "Thời điểm thay đổi",
};

const auditSecretFields = new Set(["endpoint", "p256dh", "auth_secret"]);

const auditValueLabels: Record<string, string> = {
  OWNER: "Chủ tài khoản",
  EDITOR: "Biên tập",
  VIEWER: "Chỉ xem",
  LENDING: "Cho vay",
  BORROWING: "Đi vay",
  ACTIVE: "Đang hoạt động",
  OVERDUE: "Quá hạn",
  BAD_DEBT: "Nợ xấu",
  SETTLED: "Đã tất toán",
  DISBURSEMENT: "Giải ngân",
  INTEREST_PAYMENT: "Thanh toán lãi",
  PRINCIPAL_PAYMENT: "Thanh toán gốc",
  EXPENSE: "Chi phí",
  REVERSAL: "Đảo giao dịch",
  RATE_CHANGE: "Đổi lãi suất",
  BAD_DEBT_START: "Chuyển nợ xấu",
  INTEREST_RESUME: "Tính lãi trở lại",
  SETTLEMENT: "Tất toán",
  SCHEDULED: "Định kỳ",
  INTEREST_DUE: "Đến hạn lãi",
  LOAN_OVERDUE: "Khoản vay quá hạn",
  PRINCIPAL_REMINDER: "Nhắc gốc",
  OVERDRAFT_INTEREST: "Lãi thấu chi",
  PENDING: "Đang chờ",
  PROCESSING: "Đang xử lý",
  SENT: "Đã gửi",
  FAILED: "Gửi thất bại",
};

export function getAuditTableLabel(tableName: string) {
  return auditTableLabels[tableName] ?? "Dữ liệu hệ thống";
}

export function localizeAuditData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(localizeAuditData);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !auditSecretFields.has(key))
        .map(([key, item], index) => [auditFieldLabels[key] ?? `Thông tin khác ${index + 1}`, localizeAuditData(item)]),
    );
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return formatDateTime(value);
    return auditValueLabels[value] ?? value;
  }
  if (typeof value === "boolean") return value ? "Có" : "Không";
  return value;
}
