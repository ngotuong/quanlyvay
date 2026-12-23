import { createAdminClient } from "@/lib/supabase/admin";
import { receiveHeartbeat } from "@/lib/notifications/ops-heartbeat.mjs";

export async function POST(request: Request) {
  return receiveHeartbeat(request, process.env.OPS_HEARTBEAT_SECRET, async (kind: string, ok: boolean, code: string | null) => {
    // Preview shares the production database. Never certify a job from a preview deployment.
    if (process.env.VERCEL_ENV === "preview") return false;
    const { error } = await createAdminClient().rpc("record_ops_heartbeat", {
      p_kind: kind, p_ok: ok, p_error_code: code,
    }).abortSignal(AbortSignal.timeout(4000));
    return !error;
  });
}
