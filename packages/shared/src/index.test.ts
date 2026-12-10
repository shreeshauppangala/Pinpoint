import { describe, expect, it } from 'vitest';
import { HealthResponseSchema, UuidSchema } from './index.js';

describe('shared schemas', () => {
  it('validates a valid health response', () => {
    const parsed = HealthResponseSchema.parse({
      status: 'ok',
      db: 'connected',
      timestamp: new Date().toISOString(),
    });
    expect(parsed.status).toBe('ok');
  });

  it('rejects non-string operator objects for UUID fields', () => {
    const result = UuidSchema.safeParse({ $ne: null });
    expect(result.success).toBe(false);
  });
});
