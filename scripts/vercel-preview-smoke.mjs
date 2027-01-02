import { parse } from "parse5";

function requireEvidence(ok, reason) {
  if (!ok) throw new Error(`Dừng Preview trước đăng nhập hoặc chuyển alias. ${reason}`);
}

function mediaType(response) {
  return response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
}

function* elements(node, form) {
  if (node.tagName) {
    const attrs = Object.fromEntries(node.attrs.map(a => [a.name, a.value]));
    if (node.tagName === "form") form = node;
    yield { tag: node.tagName, attrs, form };
  }
  for (const child of node.childNodes ?? []) yield* elements(child, form);
}

function checkDocument(html, headers, url, next, scripts) {
  const policy = headers.get("content-security-policy") ?? "";
  const directives = policy.split(";").map(s => s.trim());
  const names = directives.filter(Boolean).map(s => s.split(/\s+/)[0].toLowerCase());
  requireEvidence(!policy.includes(",") && !names.includes("script-src-elem") &&
    new Set(names).size === names.length, "CSP mơ hồ hoặc có chỉ thị ghi đè.");
  const nonce = directives.find(s => s.startsWith("script-src "))
    ?.match(/^script-src 'self' 'nonce-([\w+/-]{20,}={0,2})' 'strict-dynamic'$/)?.[1];
  requireEvidence(nonce && directives.includes("form-action 'self'") &&
    directives.includes("frame-ancestors 'none'") && headers.get("cache-control")?.includes("no-store"),
    "Thiếu CSP, nonce hoặc no-store của ứng dụng.");

  const redirects = [...html.matchAll(/NEXT_REDIRECT;([^;]+);([^;]+);(\d+);/g)];
  requireEvidence(next
    ? redirects.length && redirects.length === html.split("NEXT_REDIRECT;").length - 1 && redirects.every(([, mode, path, status]) =>
      mode === "replace" && path === next && status === "307")
    : !html.includes("NEXT_REDIRECT;"), "Chuyển hướng Next.js không khớp.");
  let refresh = 0;
  let forms = 0;
  let usernames = 0;
  let passwords = 0;
  let sources = 0;
  for (const { tag, attrs: a, form } of elements(parse(html))) {
    requireEvidence(!["base", "iframe", "frame", "object", "embed"].includes(tag) &&
      !["formaction", "formmethod", "formtarget", "form"].some(k => k in a),
      "Có khung, base hoặc thuộc tính ghi đè biểu mẫu.");
    if (tag === "meta" && a["http-equiv"]?.trim().toLowerCase() === "refresh") {
      requireEvidence(next && ++refresh === 1 && a.id === "__next-page-redirect" &&
        a.content === `1;url=${next}`, "Meta refresh không khớp.");
    }
    if (tag === "form") {
      forms++;
      requireEvidence(!next && a.method?.toLowerCase() === "post" && !a.target &&
        new URL(a.action ?? "", url).href === url.href, "Biểu mẫu phải POST về đúng /login.");
    }
    if (tag === "input" && a.name === "username" && form) usernames++;
    if (tag === "input" && a.type?.toLowerCase() === "password") {
      requireEvidence(form && a.name === "password", "Trường mật khẩu ngoài biểu mẫu đăng nhập.");
      passwords++;
    }
    if (tag === "script") {
      requireEvidence(a.nonce === nonce && !("href" in a), "Script thiếu nonce hợp lệ hoặc có href.");
      if (!("src" in a)) continue;
      sources++;
    } else if (tag !== "link" || !(a.as?.toLowerCase() === "script" ||
        a.rel?.toLowerCase().split(/\s+/).includes("modulepreload"))) {
      continue;
    }
    const asset = new URL(tag === "script" ? a.src : a.href, url);
    requireEvidence(asset.origin === url.origin && !asset.username && !asset.password &&
      /^\/_next\/static\/[\w./~-]+\.js$/.test(asset.pathname), "Nguồn script ngoài phạm vi Next.js.");
    scripts.add(asset.href);
    requireEvidence(scripts.size <= 64, "Số nguồn script vượt giới hạn kiểm tra.");
  }
  requireEvidence(sources > 0, "Thiếu script Next.js.");
  if (!next) requireEvidence(forms === 1 && usernames === 1 && passwords === 1,
    "Không nhận diện được một biểu mẫu đăng nhập duy nhất.");
  return nonce;
}

// Never follow a URL supplied by a redirect. Request only the known steps and validated static JS.
export async function smokePreview(origin, request = fetch) {
  const scripts = new Set();
  async function get(url) {
    const response = await request(url, {
      redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(15_000),
    });
    requireEvidence(!response.headers.has("x-vercel-mitigated"), "Vercel chặn yêu cầu trước ứng dụng.");
    requireEvidence(!response.redirected && !response.headers.has("refresh") &&
      (response.status === 307 || !response.headers.has("location")), "Phản hồi chuyển hướng bất thường.");
    return response;
  }

  async function page(path, next) {
    const url = new URL(path, origin);
    const response = await get(url);
    if (next && response.status === 307) {
      const location = response.headers.get("location");
      requireEvidence(location && new URL(location, url).href === origin + next,
        `Sai đích HTTP từ ${path}.`);
      return;
    }
    requireEvidence(response.status === 200 && mediaType(response) === "text/html",
      `${path} trả ${response.status}. Có thể bị chặn bởi lớp bảo vệ trước ứng dụng.`);
    return checkDocument(await response.text(), response.headers, url, next, scripts);
  }

  await page("/", "/dashboard");
  await page("/dashboard", "/login");
  const nonce = await page("/login");
  requireEvidence(nonce !== await page("/login"), "Nonce đăng nhập lặp lại.");

  const manifest = await get(new URL("/manifest.webmanifest", origin));
  requireEvidence(manifest.status === 200 && mediaType(manifest) === "application/manifest+json" &&
    (await manifest.json()).start_url === "/dashboard", "Manifest không khớp ứng dụng.");

  for (const path of ["/api/google-sync/export", "/api/google-sync/investments", "/api/notifications/run"]) {
    const response = await get(new URL(path, origin));
    const body = response.status === 401 && mediaType(response) === "application/json" &&
      response.headers.get("content-security-policy")?.includes("form-action 'self'")
      ? await response.json() : null;
    requireEvidence(body?.error === "Unauthorized" && Object.keys(body).length === 1,
      `${path} thiếu bằng chứng 401 của ứng dụng. Kiểm tra Vercel Protection và API.`);
  }

  for (const src of scripts) {
    const response = await get(new URL(src));
    requireEvidence(response.status === 200 &&
      ["application/javascript", "text/javascript"].includes(mediaType(response)),
      "Tệp script chuyển hướng, bị chặn hoặc sai kiểu nội dung.");
    await response.body?.cancel();
  }
  return { staticScripts: scripts.size };
}
