const CSRF_COOKIE = "__Host-job-radar-csrf";
const MAX_JSON_BYTES = 32 * 1024;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function createCsrfToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function csrfTokenForRequest(request: Request): string {
  const existing = cookieValue(request, CSRF_COOKIE);
  return existing && /^[A-Za-z0-9_-]{43}$/.test(existing)
    ? existing
    : createCsrfToken();
}

export function csrfCookie(token: string): string {
  return `${CSRF_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800`;
}

function cookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key === name) return valueParts.join("=");
  }
  return null;
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

export function mutationRequestError(request: Request): string | null {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin !== url.origin) {
    return "invalid request origin";
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") {
    return "cross-site requests are not allowed";
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return "content type must be application/json";
  }

  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "",
    10,
  );
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BYTES) {
    return "request body is too large";
  }

  const headerToken = request.headers.get("x-csrf-token");
  const cookieToken = cookieValue(request, CSRF_COOKIE);
  if (
    !headerToken ||
    headerToken.length < 32 ||
    !cookieToken ||
    !constantTimeEqual(headerToken, cookieToken)
  ) {
    return "invalid CSRF token";
  }
  return null;
}
