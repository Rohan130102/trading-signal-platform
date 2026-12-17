import { BUSY_MESSAGE, parseRetryAfter } from '@signaldesk/domain';
import { API } from './config';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: {
      issues?: { field: string; code: string; message: string }[];
      next?: string;
      tradeId?: string;
      ref?: string;
    },
    /** Seconds the server asked to wait before trying again (429). */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
  }

  get isNetwork(): boolean {
    return this.status === 0;
  }
}

const TIMEOUT_MS = 20_000;

let token: string | null = null;
let onSessionEnded: (() => void) | null = null;

export function setApiToken(value: string | null): void {
  token = value;
}

export function getApiToken(): string | null {
  return token;
}

/** Runs when the server says this session is over, wherever in the app that was noticed. */
export function setSessionEndedHandler(handler: (() => void) | null): void {
  onSessionEnded = handler;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!API.origin) throw new ApiError(0, 'NOT_CONFIGURED', API.problem ?? 'No server address is set.');
  const sentWith = token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${API.origin}/api/v1${path}`, {
      method,
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        ...(sentWith ? { authorization: `Bearer ${sentWith}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Handled below: a proxy error page is not JSON.
  }
  if (!response.ok) {
    const error = (parsed as { error?: { code?: string; message?: string; details?: ApiError['details'] } } | null)
      ?.error;
    // A wrong password also answers 401, so only a session we actually sent counts as ended.
    if (response.status === 401 && sentWith && sentWith === token) onSessionEnded?.();
    if (!error && response.status >= 500) {
      throw new ApiError(
        response.status,
        'SERVER_UNAVAILABLE',
        'The server is unavailable right now. Please try again shortly.',
      );
    }
    if (response.status === 429) {
      throw new ApiError(
        429,
        'RATE_LIMITED',
        BUSY_MESSAGE,
        error?.details,
        parseRetryAfter(response.headers.get('retry-after')),
      );
    }
    throw new ApiError(
      response.status,
      error?.code ?? 'ERROR',
      error?.message ?? 'Something went wrong.',
      error?.details,
    );
  }
  return parsed as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, body),
};

/**
 * An image the API serves only to a signed-in viewer (trade and feedback screenshots), as an Image source: the
 * session goes in the request header, never in the address.
 */
export function apiImageSource(path: string): { uri: string; headers?: Record<string, string> } {
  return {
    uri: `${API.origin ?? ''}/api/v1${path}`,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  };
}

/** A picture chosen on this phone, ready to send. */
export interface LocalImage {
  uri: string;
  mimeType: string;
}

/**
 * Sends one image as the body of a PUT, with upload progress. The id is in the path, chosen before the first
 * try, so a retry after a lost answer stores it once. Errors carry the server's own message.
 */
export async function uploadImage<T>(
  path: string,
  image: LocalImage,
  options: { headers?: Record<string, string>; onProgress?: (fraction: number) => void } = {},
): Promise<T> {
  if (!API.origin) throw new ApiError(0, 'NOT_CONFIGURED', API.problem ?? 'No server address is set.');
  let blob: Blob;
  try {
    blob = await (await fetch(image.uri)).blob();
  } catch {
    throw new ApiError(0, 'UNREADABLE', 'That image could not be read on this phone. Choose it again.');
  }
  const sentWith = token;
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `${API.origin}/api/v1${path}`);
    xhr.setRequestHeader('content-type', image.mimeType);
    xhr.setRequestHeader('accept', 'application/json');
    if (sentWith) xhr.setRequestHeader('authorization', `Bearer ${sentWith}`);
    for (const [name, value] of Object.entries(options.headers ?? {})) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) options.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let parsed: { error?: { code?: string; message?: string } } | null = null;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        // A proxy error page is not JSON.
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(parsed as T);
      if (xhr.status === 401 && sentWith && sentWith === token) onSessionEnded?.();
      reject(
        new ApiError(
          xhr.status,
          parsed?.error?.code ?? 'ERROR',
          parsed?.error?.message ??
            (xhr.status >= 500 ? 'The server is unavailable right now. Please try again shortly.' : 'Upload failed.'),
        ),
      );
    };
    xhr.onerror = () =>
      reject(new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and retry.'));
    xhr.ontimeout = () => reject(new ApiError(0, 'TIMEOUT', 'The upload took too long. Retry.'));
    xhr.timeout = 120_000;
    xhr.send(blob);
  });
}

export function queryString(params: Record<string, string | number | undefined | null | false>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.length ? `?${parts.join('&')}` : '';
}
