export function uploadFilename(request: Request, fallback: string) {
  const encoded = request.headers.get("x-filename-utf8");
  if (encoded) {
    try { return decodeURIComponent(encoded).trim() || fallback; } catch { /* Use the plain header. */ }
  }
  return request.headers.get("x-filename")?.trim() || fallback;
}
