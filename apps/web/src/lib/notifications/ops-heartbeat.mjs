import { timingSafeEqual } from "node:crypto";

export async function receiveHeartbeat(request, secret, record) {
  const expected = Buffer.from("Bearer " + (secret || ""));
  const actual = Buffer.from(request.headers.get("authorization") || "");
  if (!secret || secret.length < 32 || expected.length !== actual.length || !timingSafeEqual(actual, expected)) {
    return new Response(null, { status: 401 });
  }
  const bad = () => new Response(null, { status: 400 });
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json" || !request.body) return bad();
  const reader = request.body.getReader();
  const chunks = [];
  let expired = false, size = 0, data;
  const timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, 3000);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 512) { await reader.cancel(); return bad(); }
      chunks.push(value);
    }
    if (expired) return bad();
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return bad(); }
  finally { clearTimeout(timer); reader.releaseLock(); }
  if (!data || typeof data.ok !== "boolean" || !["backup","google_sync"].includes(data.kind)) return bad();
  const fields = Object.keys(data).sort().join(",");
  if (data.ok ? fields !== "kind,ok" : fields !== "code,kind,ok" ||
      !(data.kind === "backup" ? ["BACKUP_FAILED","MIRROR_FAILED"] : ["SYNC_FAILED"]).includes(data.code)) return bad();
  try {
    if (await record(data.kind, data.ok, data.code ?? null)) return new Response(null, { status: 204 });
  } catch { /* Never include headers or upstream diagnostics in the response. */ }
  return new Response(null, { status: 503 });
}
