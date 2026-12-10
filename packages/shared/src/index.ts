import { z } from 'zod';

export const UuidSchema = z.string().uuid();

export const DocumentStatusSchema = z.enum(['queued', 'processing', 'ready', 'failed']);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;

export const DocumentWarningSchema = z.object({
  code: z.string().min(1),
  page: z.number().int().positive().optional(),
  message: z.string().min(1),
});
export type DocumentWarning = z.infer<typeof DocumentWarningSchema>;

export const MessageSourceSchema = z.object({
  ordinal: z.number().int().positive(),
  documentId: UuidSchema,
  documentName: z.string().min(1),
  pageStart: z.number().int().positive(),
  pageEnd: z.number().int().positive(),
  snippet: z.string(),
});
export type MessageSource = z.infer<typeof MessageSourceSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.enum(['connected', 'disconnected']),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.string(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
