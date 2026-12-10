import { describe, expect, it } from 'vitest';
import { HealthResponseSchema, LoginInputSchema, SignupInputSchema, UuidSchema } from './index.js';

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

  it('normalizes email and enforces minimum password length on signup', () => {
    const valid = SignupInputSchema.parse({
      email: '  Alice@Example.COM ',
      password: 'correct-horse-battery',
    });
    expect(valid.email).toBe('alice@example.com');

    const tooShort = SignupInputSchema.safeParse({
      email: 'alice@example.com',
      password: 'short',
    });
    expect(tooShort.success).toBe(false);
  });

  it('rejects NoSQL operator objects in login inputs', () => {
    const badEmail = LoginInputSchema.safeParse({
      email: { $ne: '' },
      password: 'password123',
    });
    const badPassword = LoginInputSchema.safeParse({
      email: 'alice@example.com',
      password: { $gt: '' },
    });
    expect(badEmail.success).toBe(false);
    expect(badPassword.success).toBe(false);
  });
});
