const rateLimitCodes = new Set([
  "over_request_rate_limit",
  "over_email_send_rate_limit",
]);

/** @param {{ code?: unknown, status?: unknown } | null | undefined} error */
export function isAuthRateLimitError(error) {
  return error?.status === 429 || (typeof error?.code === "string" && rateLimitCodes.has(error.code));
}

/** @param {{ code?: unknown, status?: unknown } | null | undefined} error */
export function loginErrorMessage(error) {
  return isAuthRateLimitError(error)
    ? "Có quá nhiều lần đăng nhập. Vui lòng chờ vài phút rồi thử lại."
    : "Tên đăng nhập hoặc mật khẩu không đúng. Vui lòng thử lại.";
}
