export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (HTTP ${response.status}). Please try again.`);
  }
  return response.json();
}

export function json(method: string, value: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : "The request failed. Please try again.";
}
