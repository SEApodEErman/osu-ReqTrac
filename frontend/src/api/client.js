export const API_REQUEST_TIMEOUT_MS = 30000;
export const OSU_API_ACTIVITY_EVENT = 'reqtrac:api-activity';

export class ApiError extends Error {
  constructor(message, { status = 0, data = null, code = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.code = code || data?.code || null;
  }
}

/** @param {string} path
 * @param {{method?: string, body?: unknown, timeoutMs?: number, signal?: AbortSignal, keepalive?: boolean, responseType?: 'json' | 'blob', osuActivity?: boolean}} options
 */
export async function apiRequest(path, {
  method = 'GET', body, timeoutMs = API_REQUEST_TIMEOUT_MS, signal, keepalive = false, responseType = 'json', osuActivity = false,
} = {}) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  /** @type {RequestInit} */
  const init = { method, signal: controller.signal, keepalive };
  if (body instanceof FormData || body instanceof Blob || typeof body === 'string') {
    init.body = body;
    if (typeof body === 'string') init.headers = { 'Content-Type': 'application/json' };
    else if (body instanceof Blob && body.type) init.headers = { 'Content-Type': body.type };
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }

  const abortFromCaller = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const pendingResponse = fetch(path, init);
    if (osuActivity) window.dispatchEvent(new Event(OSU_API_ACTIVITY_EVENT));
    const response = await pendingResponse;
    if (response.ok && responseType === 'blob') return await response.blob();

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        // A non-JSON response has no structured details.
      }
    }
    if (!response.ok) {
      throw new ApiError(data?.error || data?.message || `The request failed (HTTP ${response.status}).`, { status: response.status, data });
    }
    return data;
  } catch (error) {
    if (signal?.aborted || error instanceof ApiError) throw error;
    if (controller.signal.aborted) {
      throw new ApiError('The local ReqTrac server took too long to respond. Try again in a moment.', { code: 'TIMEOUT' });
    }
    throw new ApiError('Could not reach the local ReqTrac server. Restart the app if this keeps happening.', { code: 'NETWORK' });
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', abortFromCaller);
    // Some actions queue osu! work just before returning their response.
    if (osuActivity) window.dispatchEvent(new Event(OSU_API_ACTIVITY_EVENT));
  }
}

export const api = {
  get: (path, options) => apiRequest(path, options),
  post: (path, body, options) => apiRequest(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => apiRequest(path, { ...options, method: 'PATCH', body }),
  delete: (path, body, options) => apiRequest(path, { ...options, method: 'DELETE', body }),
};
