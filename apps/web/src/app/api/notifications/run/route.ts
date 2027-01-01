import { createHash } from "node:crypto";
import { pushStateSchema } from "@/lib/notifications/state";
import webpush from "web-push";
import { drainPushQueue } from "@/lib/notifications/worker.mjs";
import { createPinnedPushAgent } from "@/lib/notifications/push-endpoint.mjs";
import { NextResponse, type NextRequest } from "next/server";
import { todayInVietnam } from "@/lib/business/format";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildPushPayload, deliveryPath, reminderPresentation } from "@/lib/notifications/payload.mjs";

type ClaimedDelivery = {
  delivery_id: string;
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth_secret: string;
  title: string;
  body: string;
  loan_id: string | null;
  idempotency_key: string;
  notification_type: "INTEREST_DUE" | "LOAN_OVERDUE" | "OPS_ALERT" | "PRINCIPAL_REMINDER" | "OVERDRAFT_INTEREST";
};

export const maxDuration = 60;

function currentHourInVietnam() {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(new Date());
  return Number(hour);
}

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Thiếu biến môi trường ${name}.`);
  return value;
}

async function runNotifications(request: NextRequest) {
  const cronSecret = required("CRON_SECRET");
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();
  const monitor = process.env.OPS_MONITORING_ENABLED === "true" && process.env.VERCEL_ENV !== "preview";
  let success = false;
  try {
    if (monitor) {
      try {
        const { error } = await admin.rpc("generate_ops_alerts").abortSignal(AbortSignal.timeout(2500));
        if (error) console.warn("ops.alert.unavailable");
      } catch { console.warn("ops.alert.unavailable"); }
    }
    const response = await deliver(request, admin);
    success = response.ok;
    return response;
  } finally {
    if (monitor) {
      try {
        const { error } = await admin.rpc("record_ops_heartbeat", {
          p_kind: "notification_runner", p_ok: success, p_error_code: success ? null : "RUNNER_FAILED",
        }).abortSignal(AbortSignal.timeout(2500));
        if (error) console.warn("ops.runner.unavailable");
      } catch { console.warn("ops.runner.unavailable"); }
    }
  }
}

async function deliver(request: NextRequest, supabase: ReturnType<typeof createAdminClient>) {
  const publicKey = required("NEXT_PUBLIC_WEB_PUSH_PUBLIC_KEY");
  const privateKey = required("WEB_PUSH_PRIVATE_KEY");
  webpush.setVapidDetails(process.env.WEB_PUSH_SUBJECT?.trim() || "mailto:admin@example.invalid", publicKey, privateKey);

  const startedAt = Date.now();
  try { await supabase.rpc("prune_push_receipts").abortSignal(AbortSignal.timeout(1000)); } catch { /* Diagnostic maintenance cannot block reminders. */ }
  const date = todayInVietnam();
  const deliveryHour = currentHourInVietnam();
  // Daily scan plus same-day changes. Always drain the queue, even on a no-op.
  const args = { p_notification_date: date };
  const daily = await supabase.rpc("generate_due_notifications_v2", args);
  const { data: generated, error: generationError } = daily.error?.code === "PGRST202"
    ? await supabase.rpc("generate_due_notifications", args)
    : daily;
  if (generationError) return NextResponse.json({ error: "Không thể tạo thông báo" }, { status: 500 });

  try {
    const result = await drainPushQueue({
      startedAt,
      claim: async (limit: number) => {
        const { data, error } = await supabase.rpc("claim_push_deliveries", { p_limit: limit, p_delivery_hour: deliveryHour });
        if (error) throw new Error("claim failed");
        return (data ?? []) as ClaimedDelivery[];
      },
      send: async (delivery: ClaimedDelivery, options: { timeout: number }) => {
        let receiptData: { id: string; token: string; origin?: string } | undefined;
        try {
          const receipt = await supabase.rpc("prepare_push_receipt", { p_delivery_id: delivery.delivery_id }).abortSignal(AbortSignal.timeout(1000));
          if (!receipt.error) receiptData = receipt.data;
        } catch { /* Send the reminder even if optional diagnostics are unavailable. */ }
        const providerResult = async (result: string) => {
          try {
            if (receiptData?.id) await supabase.rpc("complete_push_receipt_provider", { p_receipt_id: receiptData.id, p_result: result }).abortSignal(AbortSignal.timeout(1000));
          } catch { /* A diagnostic write must not turn an accepted Push into a retry. */ }
        };
        let agent: Awaited<ReturnType<typeof createPinnedPushAgent>>["agent"] | undefined;
        try {
          ({ agent } = await createPinnedPushAgent(delivery.endpoint, { timeoutMs: options.timeout }));
          const receiptToken = receiptData?.token;
          // The diagnostic RPC is optional. Eligibility and the current badge are mandatory.
          const check = await supabase.rpc("get_push_state", {
            p_delivery_id: delivery.delivery_id, p_subscription_id: delivery.subscription_id,
          }).abortSignal(AbortSignal.timeout(3000));
          let state = null;
          let count: number;
          if (check.error?.code === "PGRST202") {
            // Older schema during rollout. No preference is known, keep the copy private.
            const legacy = await supabase.rpc("current_push_unread_count", { p_delivery_id: delivery.delivery_id });
            if (legacy.error) throw new Error("Cannot verify delivery");
            if (legacy.data === null) return "obsolete";
            count = legacy.data;
          } else {
            if (check.error) throw new Error("Cannot verify delivery");
            if (check.data === null) return "obsolete";
            state = pushStateSchema.parse(check.data);
            if (state.endpoint !== delivery.endpoint || state.p256dh !== delivery.p256dh || state.auth !== delivery.auth_secret) {
              throw new Error("Device changed");
            }
            count = state.count;
          }
          const presentation = reminderPresentation(delivery);
          const discreet = state?.privatePush ?? true;
          const payload = buildPushPayload({
            title: discreet ? "Có khoản đến hạn cần xử lý" : delivery.title,
            body: discreet ? "" : presentation.body,
            tag: discreet ? createHash("sha256").update(presentation.tag).digest("hex") : presentation.tag,
            path: discreet ? "/notifications" : deliveryPath(delivery),
            unreadCount: count, state,
            origin: state?.origin || receiptData?.origin || (process.env.VERCEL_ENV === "production" ? "https://tindung.vercel.app" : request.nextUrl.origin),
            receiptToken,
          });
          const result = await webpush.sendNotification(
            { endpoint: delivery.endpoint, keys: { p256dh: delivery.p256dh, auth: delivery.auth_secret } },
            JSON.stringify(payload),
            { ...options, agent, TTL: 86400, urgency: "high" },
          );
          await providerResult("ACCEPTED");
          return result;
        } catch (error) {
          await providerResult("FAILED");
          throw error;
        } finally {
          agent?.destroy();
        }
      },
      complete: async (delivery: ClaimedDelivery, succeeded: boolean, errorMessage: string | null) => {
        const { error } = await supabase.rpc("complete_push_delivery", { p_delivery_id: delivery.delivery_id, p_succeeded: succeeded, p_error: errorMessage });
        return !error;
      },
      remove: async (delivery: ClaimedDelivery) => {
        const { error } = await supabase.from("push_subscriptions").delete().eq("id", delivery.subscription_id)
          .eq("endpoint", delivery.endpoint).eq("p256dh", delivery.p256dh);
        if (error) throw new Error("cleanup failed");
      },
    });
    return NextResponse.json({ date, deliveryHour, generated: Number(generated ?? 0), ...result },
      { status: result.stateUpdateFailed > 0 || result.queueRemaining || result.failed > 0 ? 500 : 200 });
  } catch {
    return NextResponse.json({ error: "Không thể nhận lượt gửi thông báo" }, { status: 500 });
  }
}

export const GET = runNotifications;
export const POST = runNotifications;
