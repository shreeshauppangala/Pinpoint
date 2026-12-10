import {
  ApiErrorSchema,
  AuthResponseSchema,
  ConversationDetailResponseSchema,
  ConversationListResponseSchema,
  CreateConversationResponseSchema,
  DocumentDetailResponseSchema,
  DocumentListResponseSchema,
  DocumentPageResponseSchema,
  HealthResponseSchema,
  SseDonePayloadSchema,
  SseErrorPayloadSchema,
  SseSourcesPayloadSchema,
  SseStatusPayloadSchema,
  SseTokenPayloadSchema,
  UploadConflictResponseSchema,
  type AuthResponse,
  type ConversationDetailResponse,
  type ConversationListResponse,
  type CreateConversationInput,
  type CreateConversationResponse,
  type DocumentDetailResponse,
  type DocumentListResponse,
  type DocumentPageResponse,
  type DocumentPublic,
  type HealthResponse,
  type LoginInput,
  type MessageSource,
  type SignupInput,
  type SseStage,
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

export async function deleteAccount(password: string): Promise<void> {
  await requestJson('/api/auth/account', {
    method: 'DELETE',
    body: JSON.stringify({ password }),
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

export async function fetchDocumentPage(
  documentId: string,
  pageNumber: number,
): Promise<DocumentPageResponse> {
  const json = await requestJson(
    `/api/documents/${encodeURIComponent(documentId)}/pages/${pageNumber}`,
    { cache: 'no-store' },
  );
  return DocumentPageResponseSchema.parse(json);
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

export async function listConversations(): Promise<ConversationListResponse> {
  const json = await requestJson('/api/conversations', { cache: 'no-store' });
  return ConversationListResponseSchema.parse(json);
}

export async function createConversation(
  input: CreateConversationInput,
): Promise<CreateConversationResponse> {
  const json = await requestJson('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return CreateConversationResponseSchema.parse(json);
}

export async function fetchConversation(
  conversationId: string,
): Promise<ConversationDetailResponse> {
  const json = await requestJson(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    cache: 'no-store',
  });
  return ConversationDetailResponseSchema.parse(json);
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await requestJson(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
  });
}

export interface ChatStreamHandlers {
  onStatus?: (stage: SseStage) => void;
  onToken?: (delta: string) => void;
  onSources?: (sources: MessageSource[]) => void;
  onDone?: (payload: { messageId: string; grounded: boolean; content: string }) => void;
  onError?: (error: string) => void;
}

export async function streamChatMessage(
  conversationId: string,
  question: string,
  handlers: ChatStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ question }),
    signal,
  });

  if (!res.ok) {
    throw new ApiClientError(res.status, await parseErrorMessage(res));
  }

  if (!res.body) {
    throw new ApiClientError(500, 'Streaming response body unavailable');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }

    if (eventName === 'status') {
      const parsed = SseStatusPayloadSchema.safeParse(payload);
      if (parsed.success) handlers.onStatus?.(parsed.data.stage);
    } else if (eventName === 'token') {
      const parsed = SseTokenPayloadSchema.safeParse(payload);
      if (parsed.success) handlers.onToken?.(parsed.data.delta);
    } else if (eventName === 'sources') {
      const parsed = SseSourcesPayloadSchema.safeParse(payload);
      if (parsed.success) handlers.onSources?.(parsed.data.sources);
    } else if (eventName === 'done') {
      const parsed = SseDonePayloadSchema.safeParse(payload);
      if (parsed.success) handlers.onDone?.(parsed.data);
    } else if (eventName === 'error') {
      const parsed = SseErrorPayloadSchema.safeParse(payload);
      if (parsed.success) handlers.onError?.(parsed.data.error);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const block = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      if (block.trim()) {
        dispatchBlock(block);
      }
      sepIdx = buffer.indexOf('\n\n');
    }
  }

  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}
