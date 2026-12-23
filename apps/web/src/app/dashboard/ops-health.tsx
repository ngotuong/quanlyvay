import { createClient } from "@/lib/supabase/server";
import { Card } from "@/components/ui";

const labels = { backup: "Sao lưu", google_sync: "Đồng bộ Google Sheets", notification_runner: "Lịch gửi thông báo" };
type Health = { kind: keyof typeof labels; age_seconds: number | null; overdue: boolean; error_code: string | null };

export async function OpsHealth() {
  if (process.env.OPS_MONITORING_ENABLED !== "true") return null;
  let issues: Health[] = [];
  try {
    const { data, error } = await (await createClient()).rpc("get_ops_health").abortSignal(AbortSignal.timeout(2500));
    if (error || !Array.isArray(data)) {
      console.warn("ops.health.unavailable");
      return null;
    }
    issues = data.filter(row => row.overdue && Object.hasOwn(labels,row.kind));
  } catch {
    console.warn("ops.health.unavailable");
    return null;
  }
  if (!issues.length) return null;
  return <Card className="viewer-notice" role="status">
    <h2><strong>Sức khỏe hệ thống</strong></h2>
    <ul>{issues.map(row => <li key={row.kind}>
      {labels[row.kind]} · {row.error_code === "MIRROR_FAILED" ? "Chưa xác minh bản sao thứ hai" :
        row.error_code ? "Lần chạy gần nhất gặp lỗi" : "Quá hạn"}
      {row.age_seconds === null ? " · Chưa ghi nhận thành công" :
        " · Lần thành công gần nhất cách đây " + Math.max(0,Math.floor(row.age_seconds / 3600)) + " giờ"}
    </li>)}</ul>
  </Card>;
}
