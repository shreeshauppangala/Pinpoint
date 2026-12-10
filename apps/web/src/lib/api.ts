import {
  ApiErrorSchema,
  AuthResponseSchema,
  DocumentDetailResponseSchema,
  DocumentListResponseSchema,
  HealthResponseSchema,
  UploadConflictResponseSchema,
  type AuthResponse,
  type DocumentDetailResponse,
  type DocumentListResponse,
  type DocumentPublic,
  type HealthResponse,
  type LoginInput,
  type SignupInput,
} from '@askmydocs/shared';

export class ApiClientError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
  }
}

export class UploadConflictClientError extends ApiClientError {
  readonly candidate: DocumentPublic;

  constructor(message: string, candidate: DocumentPublic) {
    super(409, message);
    this.name = 'UploadConflictClientError';
    this.candidate = candidate;
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const raw: unknown = await res.json();
    const parsed = ApiErrorSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data.error;
    }
  } catch {
    // Fall back to HTTP status text when body is not JSON
  }
  return res.statusText || 'Request failed';
}

async function requestJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  });

  if (!res.ok) {
    throw new ApiClientError(res.status, await parseErrorMessage(res));
  }

  return res.json();
}

export async function fetchHealth(baseUrl = ''): Promise<HealthResponse> {
  const json = await requestJson(`${baseUrl}/api/health`, { cache: 'no-store' });
  return HealthResponseSchema.parse(json);
}

export async function signup(input: SignupInput): Promise<AuthResponse> {
  const json = await requestJson('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return AuthResponseSchema.parse(json);
}

export async function login(input: LoginInput): Promise<AuthResponse> {
  const json = await requestJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return AuthResponseSchema.parse(json);
}

export async function logout(): Promise<void> {
  await requestJson('/api/auth/logout', {
    method: 'POST',
  });
}

export async function fetchMe(): Promise<AuthResponse> {
  const json = await requestJson('/api/auth/me', {
    cache: 'no-store',
  });
  return AuthResponseSchema.parse(json);
}

export async function listDocuments(): Promise<DocumentListResponse> {
  const json = await requestJson('/api/documents', {
    cache: 'no-store',
  });
  return DocumentListResponseSchema.parse(json);
}

export async function deleteDocument(documentId: string): Promise<void> {
  await requestJson(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: 'DELETE',
  });
}

export function uploadDocument(
  file: File,
  options?: {
    replacesDocumentId?: string;
    overrideFilename?: string;
    onProgress?: (percent: number) => void;
  },
): Promise<DocumentDetailResponse> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    if (options?.replacesDocumentId) {
      formData.append('replacesDocumentId', options.replacesDocumentId);
    }
    const targetFile =
      options?.overrideFilename && options.overrideFilename !== file.name
        ? new File([file], options.overrideFilename, { type: file.type })
        : file;
    formData.append('file', targetFile);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/documents');
    xhr.withCredentials = true;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && options?.onProgress) {
        options.onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(DocumentDetailResponseSchema.parse(body));
        } catch {
          reject(new ApiClientError(500, 'Unexpected upload response'));
        }
        return;
      }

      if (xhr.status === 409) {
        const parsedConflict = UploadConflictResponseSchema.safeParse(body);
        if (parsedConflict.success) {
          reject(
            new UploadConflictClientError(parsedConflict.data.error, parsedConflict.data.candidate),
          );
          return;
        }
      }

      const parsedErr = ApiErrorSchema.safeParse(body);
      reject(
        new ApiClientError(
          xhr.status || 500,
          parsedErr.success ? parsedErr.data.error : xhr.statusText || 'Upload failed',
        ),
      );
    };

    xhr.onerror = () => {
      reject(new ApiClientError(0, 'Network error during upload. Check your connection.'));
    };

    xhr.send(formData);
  });
}
