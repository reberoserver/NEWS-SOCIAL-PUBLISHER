import type { PostMediaItem } from '../../shared/types';

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });

  const text = await response.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const errMsg =
      typeof data['error'] === 'string' && data['error']
        ? data['error']
        : `Request failed (${response.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export async function uploadMediaFile(file: File): Promise<PostMediaItem> {
  const response = await fetch('/api/uploads/media', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'x-file-name': encodeURIComponent(file.name),
    },
    body: file,
  });

  const text = await response.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const errMsg =
      typeof data['error'] === 'string' && data['error']
        ? data['error']
        : `Media upload failed (${response.status})`;
    throw new Error(errMsg);
  }

  return data as unknown as PostMediaItem;
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}
