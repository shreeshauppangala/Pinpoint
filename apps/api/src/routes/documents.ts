import { randomUUID } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import multer from 'multer';
import {
  DocumentDetailResponseSchema,
  DocumentIdParamSchema,
  DocumentListResponseSchema,
  DocumentPageParamsSchema,
  DocumentPageResponseSchema,
  UploadConflictResponseSchema,
  UploadDocumentFieldsSchema,
} from '@askmydocs/shared';
import type { AppConfig } from '../config.js';
import { AppError, ValidationError } from '../errors.js';
import { DocumentService, DocumentUploadConflictError } from '../services/documentService.js';

export interface DocumentsRouterDeps {
  documentService: DocumentService;
  requireUser: RequestHandler;
  uploadRateLimiter?: RequestHandler;
  config: Pick<AppConfig, 'STORAGE_DIR' | 'MAX_FILE_MB'>;
}

export function createDocumentsRouter({
  documentService,
  requireUser,
  uploadRateLimiter,
  config,
}: DocumentsRouterDeps): Router {
  const router = Router();
  const tempDir = path.join(config.STORAGE_DIR, '_tmp');

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        mkdir(tempDir, { recursive: true })
          .then(() => cb(null, tempDir))
          .catch((err) =>
            cb(err instanceof Error ? err : new Error('Failed to create temp dir'), ''),
          );
      },
      filename: (_req, _file, cb) => {
        cb(null, randomUUID());
      },
    }),
    limits: {
      fileSize: config.MAX_FILE_MB * 1024 * 1024,
      files: 1,
    },
  });

  router.use(requireUser);

  const uploadMiddleware: RequestHandler[] = uploadRateLimiter
    ? [uploadRateLimiter, upload.single('file')]
    : [upload.single('file')];

  router.post('/', ...uploadMiddleware, async (req, res) => {
    const file = req.file;
    if (!file) {
      throw new ValidationError('No file provided');
    }

    const userId = req.userId!;
    const fields = UploadDocumentFieldsSchema.safeParse(req.body ?? {});
    if (!fields.success) {
      await unlink(file.path).catch(() => undefined);
      throw new ValidationError(fields.error.issues[0]?.message ?? 'Invalid upload parameters');
    }

    try {
      const result = await documentService.uploadDocument(userId, {
        tempFilePath: file.path,
        originalFilename: file.originalname,
        sizeBytes: file.size,
        replacesDocumentId: fields.data.replacesDocumentId,
      });

      const status = result.deduplicated ? 200 : 202;
      res.status(status).json(DocumentDetailResponseSchema.parse({ document: result.document }));
    } catch (err) {
      if (err instanceof DocumentUploadConflictError) {
        res.status(409).json(
          UploadConflictResponseSchema.parse({
            error: err.message,
            candidate: err.candidate,
          }),
        );
        return;
      }
      throw err;
    }
  });

  router.get('/', async (req, res) => {
    const documents = await documentService.listDocuments(req.userId!);
    res.status(200).json(DocumentListResponseSchema.parse({ documents }));
  });

  router.get('/:id', async (req, res) => {
    const params = DocumentIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid document ID');
    }

    const document = await documentService.getDocument(req.userId!, params.data.id);
    res.status(200).json(DocumentDetailResponseSchema.parse({ document }));
  });

  router.get('/:id/file', async (req, res) => {
    const params = DocumentIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid document ID');
    }

    const file = await documentService.getDocumentFile(req.userId!, params.data.id);
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    file.stream.on('error', (err) => {
      if (!res.headersSent) {
        res.status(404).json({ error: 'Document file not found' });
      } else {
        res.destroy(err);
      }
    });
    file.stream.pipe(res);
  });

  router.get('/:id/pages/:n', async (req, res) => {
    const params = DocumentPageParamsSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid document or page parameter');
    }

    const page = await documentService.getDocumentPage(req.userId!, params.data.id, params.data.n);
    res.status(200).json(DocumentPageResponseSchema.parse(page));
  });

  router.delete('/:id', async (req, res) => {
    const params = DocumentIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid document ID');
    }

    await documentService.deleteDocument(req.userId!, params.data.id);
    res.status(200).json({ ok: true });
  });

  // Convert Multer errors into AppError responses cleanly
  router.use(((err, _req, _res, next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(new AppError(413, `File exceeds maximum size of ${config.MAX_FILE_MB} MB`));
        return;
      }
      next(new ValidationError(err.message));
      return;
    }
    next(err);
  }) as ErrorRequestHandler);

  return router;
}
