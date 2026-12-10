import { HealthResponseSchema, type HealthResponse } from '@askmydocs/shared';

export async function fetchHealth(baseUrl = ''): Promise<HealthResponse> {
  const res = await fetch(`${baseUrl}/api/health`, {
    cache: 'no-store',
  });
  const json: unknown = await res.json();
  return HealthResponseSchema.parse(json);
}
