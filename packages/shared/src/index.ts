import { z } from 'zod';

export const UuidSchema = z.string().uuid();

export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Please enter a valid email address')
  .max(254);

export const PasswordMinLength = 10;

export const SignupInputSchema = z.object({
  email: EmailSchema,
  password: z
    .string()
    .min(PasswordMinLength, `Password must be at least ${PasswordMinLength} characters`)
    .max(256, 'Password must be at most 256 characters'),
});
export type SignupInput = z.infer<typeof SignupInputSchema>;

export const LoginInputSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, 'Password is required').max(256),
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const UserPublicSchema = z.object({
  id: UuidSchema,
  email: EmailSchema,
  createdAt: z.string().datetime(),
});
export type UserPublic = z.infer<typeof UserPublicSchema>;

export const AuthResponseSchema = z.object({
  user: UserPublicSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const DocumentStatusSchema = z.enum(['queued', 'processing', 'ready', 'failed']);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;

export const DocumentWarningSchema = z.object({
  code: z.string().min(1),
  page: z.number().int().positive().optional(),
  message: z.string().min(1),
});
export type DocumentWarning = z.infer<typeof DocumentWarningSchema>;

export const DocumentPublicSchema = z.object({
  id: UuidSchema,
  filename: z.string().min(1),
  mime: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  status: DocumentStatusSchema,
  statusDetail: z.string().optional(),
  warnings: z.array(DocumentWarningSchema),
  pageCount: z.number().int().positive().optional(),
  replacesId: UuidSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentPublic = z.infer<typeof DocumentPublicSchema>;

export const DocumentListResponseSchema = z.object({
  documents: z.array(DocumentPublicSchema),
});
export type DocumentListResponse = z.infer<typeof DocumentListResponseSchema>;

export const DocumentDetailResponseSchema = z.object({
  document: DocumentPublicSchema,
});
export type DocumentDetailResponse = z.infer<typeof DocumentDetailResponseSchema>;

export const DocumentPageResponseSchema = z.object({
  documentId: UuidSchema,
  page: z.number().int().positive(),
  text: z.string(),
});
export type DocumentPageResponse = z.infer<typeof DocumentPageResponseSchema>;

export const UploadConflictResponseSchema = z.object({
  error: z.string(),
  candidate: DocumentPublicSchema,
});
export type UploadConflictResponse = z.infer<typeof UploadConflictResponseSchema>;

export const DocumentIdParamSchema = z.object({
  id: UuidSchema,
});

export const DocumentPageParamsSchema = z.object({
  id: UuidSchema,
  n: z.coerce.number().int().positive(),
});

export const UploadDocumentFieldsSchema = z.object({
  replacesDocumentId: UuidSchema.optional(),
});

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
