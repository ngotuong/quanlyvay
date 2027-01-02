import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { previewOptions, reviewPreview } from "./vercel-preview-review.mjs";

function fixture(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/vercel-preview/${name}.json`, import.meta.url), "utf8"));
}

const candidate = fixture("correct");
const rollback = fixture("rollback");
const url = candidate.requestedUrl;
const resume = ["--candidate", url, "--reviewed-deployment", candidate.deployment.id,
  "--chrome-before", "clear", "--chrome-after", "clear", "--verified-authenticated-smoke"];
const login = `<form action="" method="POST"><input name="username">
  <input type="password" name="password"><button>Đăng nhập</button></form>`;

function fakeSite(change) {
  let count = 0;
  return async (target, init) => {
    assert.equal(target.origin, url);
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.equal(init.method ?? "GET", "GET");
    const path = target.pathname;
    const next = { "/": "/dashboard", "/dashboard": "/login" }[path];
    const nonce = "fixture".repeat(3) + ++count;
    const data = {
      status: 200,
      headers: {
        "content-security-policy": `frame-ancestors 'none'; form-action 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
        "cache-control": "private, no-store",
        "content-type": "text/html",
      },
      body: "",
    };
    if (next || path === "/login") {
      data.body = `<script nonce="${nonce}" src="/_next/static/chunks/app.js"></script>` +
        (next ? `<meta id="__next-page-redirect" http-equiv="refresh" content="1;url=${next}">
        <script nonce="${nonce}">"NEXT_REDIRECT;replace;${next};307;"</script>` : login);
    } else if (path === "/_next/static/chunks/app.js") {
      data.headers["content-type"] = "text/javascript; charset=utf-8";
      data.body = "void 0";
    } else if (path === "/manifest.webmanifest") {
      data.headers["content-type"] = "application/manifest+json";
      data.body = '{"start_url":"/dashboard"}';
    } else {
      assert.ok(["/api/google-sync/export", "/api/google-sync/investments", "/api/notifications/run"].includes(path));
      data.status = 401;
      data.headers["content-type"] = "application/json";
      data.body = '{"error":"Unauthorized"}';
    }
    change?.(path, data);
    return new Response(data.body, data);
  };
}

function run(change, args = resume) {
  return reviewPreview({ candidate, rollback, options: previewOptions(args) }, fakeSite(change));
}

test("no browser evidence pauses before credentials and never emits a resume command", async () => {
  for (const args of [[], ["--", "--candidate", url]]) {
    const review = await run(undefined, args);
    assert.equal(review.status, "awaiting_browser_review");
    assert.equal(review.deploymentId, candidate.deployment.id);
    assert.equal(review.nextCommand, undefined);
  }
});

test("authenticated review bound to immutable URL and ID passes both Next and HTTP redirect flows", async () => {
  assert.equal((await run()).status, "verified");
  const result = await run((path, data) => {
    if (path === "/" || path === "/dashboard") {
      data.status = 307;
      data.headers.location = path === "/" ? "/dashboard" : url + "/login";
      data.body = "";
    }
  }, ["--", ...resume]);
  assert.equal(result.status, "verified");
  assert.equal(result.staticScripts, 1);
});

test("missing, conflicting, negative, or old flags stop before remote work", () => {
  for (const args of [
    ["--candidate", url, "--verified-authenticated-smoke"],
    resume.slice(2), resume.slice(0, -1), [...resume, "--chrome-before", "warning"],
    [...resume, "--chrome-after", "clear"], [...resume, "--typo"],
    resume.map((v, i) => i === 5 ? "warning" : v),
    resume.map((v, i) => i === 7 ? "unknown" : v),
    resume.map(v => v === url ? url + "/login" : v),
  ]) assert.throws(() => previewOptions(args));
});

test("unrelated evidence or rollback is rejected before reaching the website", async () => {
  const options = previewOptions(resume);
  for (const edited of [{ reviewedId: "dpl_Other" }, { candidate: rollback.requestedUrl }]) {
    await assert.rejects(reviewPreview({ candidate, rollback, options: { ...options, ...edited } },
      () => assert.fail()), /không khớp deployment/);
  }
  await assert.rejects(reviewPreview({ candidate, rollback: candidate, options },
    () => assert.fail()), /cùng deployment/);
});

for (const [name, route, change, reason] of [
  ["external HTTP redirect", "/", d => { d.status = 307; d.headers.location = "//outside.invalid"; }, /đích HTTP/],
  ["Next destination", "/dashboard", d => { d.body = d.body.replace(";/login;", ";//outside.invalid;"); }, /Next.js/],
  ["unexpected refresh", "/login", d => { d.body += '<meta http-equiv="refresh" content="0;url=/">'; }, /refresh/],
  ["header refresh", "/login", d => { d.headers.refresh = "0"; }, /chuyển hướng/],
  ["fake login", "/login", d => { d.body = "Sign in to Vercel"; }, /script Next.js/],
  ["cross-origin form", "/login", d => { d.body = d.body.replace('action=""', 'action="&#47;/outside.invalid"'); }, /POST/],
  ["GET login", "/login", d => { d.body = d.body.replace("POST", "GET"); }, /POST/],
  ["submit override", "/login", d => { d.body += '<button formaction="/other">'; }, /ghi đè/],
  ["base URL", "/login", d => { d.body += '<base href="//outside.invalid">'; }, /base/],
  ["second form", "/login", d => { d.body += login; }, /duy nhất/],
  ["missing CSP nonce", "/login", d => { d.body = d.body.replace("nonce=", "data-test="); }, /nonce/],
  ["conflicting CSP", "/login", d => { d.headers["content-security-policy"] = "form-action *; " + d.headers["content-security-policy"]; }, /CSP/],
  ["challenge", "/login", d => { d.headers["x-vercel-mitigated"] = "challenge"; }, /Vercel chặn/],
  ["third-party script", "/login", d => { d.body = d.body.replace("/_next/", "//outside.invalid/_next/"); }, /Nguồn script/],
  ["external preload", "/login", d => { d.body += '<link rel="modulepreload" href="//outside.invalid/a.js">'; }, /Nguồn script/],
  ["script redirect", "/_next/static/chunks/app.js", d => { d.status = 307; d.headers.location = "/login"; }, /Tệp script/],
  ["wrong manifest", "/manifest.webmanifest", d => { d.body = "{}"; }, /Manifest/],
  ["Vercel login challenge", "/api/notifications/run", d => { d.headers["content-type"] = "text/html"; d.body = "<h1>Authentication Required</h1>"; }, /401 của ứng dụng/],
  ["gateway JSON", "/api/google-sync/export", d => { d.body = '{"error":"forbidden"}'; }, /401 của ứng dụng/],
  ["missing app headers", "/api/google-sync/investments", d => { delete d.headers["content-security-policy"]; }, /401 của ứng dụng/],
]) {
  test(`blocks ${name} even with positive manual evidence`, async () => {
    await assert.rejects(run((path, data) => { if (path === route) change(data); }), reason);
  });
}


test("replaying the same login page and nonce is rejected", async () => {
  let saved;
  await assert.rejects(run((path, data) => {
    if (path !== "/login") return;
    if (saved) Object.assign(data, saved);
    else saved = data;
  }), /Nonce đăng nhập lặp lại/);
});
