import { z } from "zod";
import { getAuthenticatedProfile } from "@/lib/auth/session";
import { pushAppOrigin } from "@/lib/notifications/origin";
import { parseAllowedPushEndpoint } from "@/lib/notifications/push-endpoint.mjs";
import { boundedJson } from "@/lib/notifications/receipt-request.mjs";
import { subscriptionSchema } from "@/lib/notifications/state";
import { createClient } from "@/lib/supabase/server";

const schema = subscriptionSchema.extend({
  oldEndpoint: z.string().url().max(2048).nullish(),
  device: z.string().uuid().nullish(),
}).strict();
const headers = { "Cache-Control": "private, no-store" };
const reject = (status: number) => new Response(null, { status, headers });

// Called by the active page and by pushsubscriptionchange. Never a first opt-in.
export async function POST(request: Request) {
  let origin: string;
  try { origin = await pushAppOrigin(); } catch { return reject(403); }
  if (new URL(origin).host !== request.headers.get("host") ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json") return reject(403);
  if (Number(request.headers.get("content-length")) > 8192) return reject(413);
  const profile = await getAuthenticatedProfile();
  if (!profile || profile.must_change_password) return reject(401);
  const parsed = schema.safeParse(await boundedJson(request, 8192));
  if (!parsed.success || !parseAllowedPushEndpoint(parsed.data.endpoint)
      || (parsed.data.oldEndpoint && !parseAllowedPushEndpoint(parsed.data.oldEndpoint))) return reject(400);
  const { endpoint, p256dh, auth, oldEndpoint, device } = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("refresh_push_device", {
    p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth, p_origin: origin,
    p_old_endpoint: oldEndpoint ?? null, p_device: device ?? null,
  });
  if (error) return reject(503);
  return data ? Response.json({ device: data }, { headers }) : reject(409);
}
