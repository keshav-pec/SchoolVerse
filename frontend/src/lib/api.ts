import { defaultMessageFor, type ApiErrorBody, type ApiErrorDetails } from '@shared';

const BASE_URL = import.meta.env.VITE_API_URL ?? '/api/v1';

/** Endpoints that must never trigger an automatic refresh-and-retry. */
const NO_REFRESH = ['/auth/login', '/auth/signup', '/auth/refresh', '/auth/logout', '/auth/activate', '/auth/forgot-password', '/auth/reset-password', '/auth/step-up'];

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ApiErrorDetails;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, details?: ApiErrorDetails, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }

  get fieldErrors(): Record<string, string> {
    return this.details?.fields ?? {};
  }
}

let refreshInFlight: Promise<boolean> | null = null;

/** Single-flight refresh: concurrent 401s share one refresh request. */
function refreshSession(): Promise<boolean> {
  refreshInFlight ??= fetch(`${BASE_URL}/auth/refresh`, { method: 'POST', credentials: 'include' })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown, allowRefresh = true, extraHeaders?: Record<string, string>): Promise<T> {
  let res: Response;
  try {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      credentials: 'include',
      // The browser sets the multipart boundary itself for FormData.
      headers: body !== undefined && !isForm ? { 'Content-Type': 'application/json', ...extraHeaders } : extraHeaders,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', "We can't reach SchoolVerse right now. Check your connection and try again.");
  }

  if (res.status === 401 && allowRefresh && !NO_REFRESH.includes(path)) {
    // Retry even when this refresh lost: another tab may have just renewed the shared cookies. A 401 means the
    // request never ran, so repeating it once is safe.
    await refreshSession();
    return request<T>(method, path, body, false, extraHeaders);
  }

  if (res.status === 204) return undefined as T;

  const json = (await res.json().catch(() => null)) as ({ data: T } & Partial<ApiErrorBody>) | null;
  if (!res.ok) {
    const err = json?.error;
    const code = err?.code ?? 'INTERNAL_ERROR';
    throw new ApiError(res.status, code, err?.message ?? defaultMessageFor(code), err?.details, err?.requestId);
  }
  return (json as { data: T }).data;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  /** `headers` is for the few calls that need one (the `Idempotency-Key` of a billing run). */
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>('POST', path, body ?? {}, true, headers),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, body),
  /** multipart/form-data upload (logo). */
  upload: <T>(path: string, form: FormData) => request<T>('POST', path, form),
};

/** A file the API streams (a bill or statement PDF). Signed-in cookies go with it. With a `body` it is a POST, for a download that is also recorded. */
export async function fetchBlob(path: string, body?: Record<string, unknown>): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, { credentials: 'include', ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', "We can't reach SchoolVerse right now. Check your connection and try again.");
  }
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as Partial<ApiErrorBody> | null;
    const code = json?.error?.code ?? 'INTERNAL_ERROR';
    throw new ApiError(res.status, code, json?.error?.message ?? defaultMessageFor(code), json?.error?.details, json?.error?.requestId);
  }
  return res.blob();
}
