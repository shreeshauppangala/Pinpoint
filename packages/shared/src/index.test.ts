import { describe, expect, it } from 'vitest';
import {
  CreateConversationInputSchema,
  DeleteAccountInputSchema,
  DocumentPageParamsSchema,
  DocumentPublicSchema,
  HealthResponseSchema,
  LoginInputSchema,
  SendMessageInputSchema,
  SignupInputSchema,
  UploadDocumentFieldsSchema,
  UuidSchema,
} from './index.js';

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

  it('validates document schemas and page params', () => {
    const doc = DocumentPublicSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      filename: 'contract.pdf',
      mime: 'application/pdf',
      sizeBytes: 1024,
      status: 'ready',
      warnings: [],
      pageCount: 4,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(doc.status).toBe('ready');

    const params = DocumentPageParamsSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      n: '2',
    });
    expect(params.n).toBe(2);

    const badReplace = UploadDocumentFieldsSchema.safeParse({
      replacesDocumentId: { $ne: null },
    });
    expect(badReplace.success).toBe(false);
  });

  it('validates conversation and message input schemas', () => {
    const conv = CreateConversationInputSchema.parse({
      title: 'Lease questions',
      docScope: ['11111111-1111-4111-8111-111111111111'],
    });
    expect(conv.docScope).toHaveLength(1);

    const badMsg = SendMessageInputSchema.safeParse({
      question: { $ne: '' },
    });
    expect(badMsg.success).toBe(false);

    const badDelete = DeleteAccountInputSchema.safeParse({ password: { $ne: '' } });
    expect(badDelete.success).toBe(false);
  });
});
