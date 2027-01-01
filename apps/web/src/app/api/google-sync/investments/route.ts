import { timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  const secret = process.env.INVESTMENT_SYNC_SECRET?.trim() ?? "";
  const provided = Buffer.from(request.headers.get("x-investment-sync-secret")?.trim() ?? "");
  const expected = Buffer.from(secret);
  if (secret.length < 32 || secret === process.env.SYNC_SECRET?.trim()
    || provided.length !== expected.length || !timingSafeEqual(expected, provided)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  // The request cannot change the identity whose private workbook is exported.
  const owner = process.env.INVESTMENT_SYNC_OWNER_ID?.trim();
  if (!owner || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(owner)) {
    return NextResponse.json({ error: "Export unavailable" }, { status: 503, headers });
  }
  const { data, error } = await createAdminClient().rpc("get_investment_sync_snapshot", { p_owner: owner });
  if (error || data?.scope !== "investments" || !data.sourceVersion) {
    return NextResponse.json({ error: "Export unavailable" }, { status: 503, headers });
  }
  const { schemaVersion, scope, sourceVersion } = data;
  return NextResponse.json(request.nextUrl.searchParams.get("cursor") === sourceVersion
    ? { schemaVersion, scope, sourceVersion, unchanged: true }
    : data, { headers });
}
