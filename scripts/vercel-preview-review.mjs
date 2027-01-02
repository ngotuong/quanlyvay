import { parseArgs } from "node:util";
import { assertPromotionProvenance } from "./vercel-preview-provenance.mjs";
import { smokePreview } from "./vercel-preview-smoke.mjs";

// Reject an old, incomplete or contradictory resume command before any build or remote operation.
export function previewOptions(args) {
  const { values, tokens } = parseArgs({
    args: args[0] === "--" ? args.slice(1) : args,
    tokens: true,
    options: {
      candidate: { type: "string" },
      "reviewed-deployment": { type: "string" },
      "chrome-before": { type: "string" },
      "chrome-after": { type: "string" },
      "verified-authenticated-smoke": { type: "boolean" },
    },
  });
  if (tokens.length !== Object.keys(values).length) throw new Error("Không lặp tham số Preview.");
  const candidate = values.candidate;
  if (candidate !== undefined && !/^https:\/\/[a-z0-9-]+\.vercel\.app\/?$/.test(candidate)) {
    throw new Error("Cần URL Preview bất biến, không kèm tham số hoặc thông tin đăng nhập.");
  }
  if (Object.keys(values).every(k => k === "candidate")) return { candidate };
  if (values["chrome-before"] !== "clear" || values["chrome-after"] !== "clear") {
    throw new Error("Dừng vì Chrome cảnh báo hoặc thiếu xác nhận trước và sau đăng nhập. Giữ alias cũ.");
  }
  const reviewedId = values["reviewed-deployment"];
  if (!candidate || !/^dpl_[A-Za-z0-9]+$/.test(reviewedId) || !values["verified-authenticated-smoke"]) {
    throw new Error("Thiếu URL, ID đã kiểm hoặc xác nhận nghiệm thu có đăng nhập trên đúng candidate.");
  }
  return { candidate, reviewedId };
}

export async function reviewPreview({ candidate, rollback, options }, request) {
  const { candidate: checked } = assertPromotionProvenance({ candidate, rollback });
  if (options.reviewedId && (options.reviewedId !== checked.deploymentId ||
      options.candidate !== candidate.requestedUrl)) {
    throw new Error("URL hoặc ID đã nghiệm thu không khớp deployment vừa kiểm tra.");
  }
  const smoke = await smokePreview(checked.deploymentUrl, request);
  if (options.reviewedId) return { ...checked, ...smoke, status: "verified" };
  return {
    ...checked, ...smoke, status: "awaiting_browser_review",
    requiredEvidence: [
      "Chưa nhập mật khẩu. Đối chiếu ID, nguồn triển khai, nhãn Chrome và script động trên đúng URL.",
      "Có cảnh báo hoặc chưa rõ thì dừng. Giữ alias cũ. HTTP không xác nhận trạng thái Chrome.",
      "Thực hiện quy trình kiểm tra trước và sau đăng nhập trong docs/VERCEL_PREVIEW_RUNBOOK.md.",
    ],
  };
}
