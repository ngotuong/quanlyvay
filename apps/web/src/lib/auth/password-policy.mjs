export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_PATTERN = "[^\\x00-\\x1F\\x7F]+";
export const PASSWORD_REQUIREMENTS = "Từ 12 đến 128 ký tự; có thể dùng chữ, số, khoảng trắng và ký hiệu.";

const passwordPattern = new RegExp(`^${PASSWORD_PATTERN}$`);

/** @param {unknown} value */
export function isValidPassword(value) {
  return typeof value === "string"
    && value.length >= PASSWORD_MIN_LENGTH
    && value.length <= PASSWORD_MAX_LENGTH
    && passwordPattern.test(value);
}
