import { getAuthenticatedProfile } from "@/lib/auth/session";
import { getBadgeState } from "@/lib/business/queries";

export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  const profile = await getAuthenticatedProfile();
  if (!profile || profile.must_change_password) return new Response(null, { status: 401, headers });
  const state = await getBadgeState();
  if (!state?.revision) return new Response(null, { status: 503, headers });
  const { count, revision, scope } = state;
  return Response.json({ count, revision, scope }, { headers });
}
