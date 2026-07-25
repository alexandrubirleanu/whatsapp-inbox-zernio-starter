/**
 * Shared fetch wrapper for all API calls.
 *
 * Always sets `credentials: 'include'` so the cookie-session auth works,
 * without relying on every call site to remember to pass it.
 */
export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(path, {
    ...init,
    credentials: 'include',
  })
}
