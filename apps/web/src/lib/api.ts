import {
  ApiErrorSchema,
  AuthResponseSchema,
  HealthResponseSchema,
  type AuthResponse,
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
