import { Router, type RequestHandler } from 'express';
import {
  ConversationDetailResponseSchema,
  ConversationIdParamSchema,
  ConversationListResponseSchema,
  CreateConversationInputSchema,
  CreateConversationResponseSchema,
  SendMessageInputSchema,
  SseDonePayloadSchema,
  SseErrorPayloadSchema,
  SseSourcesPayloadSchema,
  SseStatusPayloadSchema,
  SseTokenPayloadSchema,
} from '@pinpoint/shared';
import { AppError, ValidationError } from '../errors.js';
import { ChatService } from '../services/chatService.js';

export interface ConversationsRouterDeps {
  chatService: ChatService;
  requireUser: RequestHandler;
  chatRateLimiter?: RequestHandler;
}

export function createConversationsRouter({
  chatService,
  requireUser,
  chatRateLimiter,
}: ConversationsRouterDeps): Router {
  const router = Router();
  router.use(requireUser);

  router.post('/', async (req, res) => {
    const parsed = CreateConversationInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new ValidationError(parsed.error.issues[0]?.message ?? 'Invalid conversation input');
    }

    const conversation = await chatService.createConversation(req.userId!, parsed.data);
    res.status(201).json(CreateConversationResponseSchema.parse({ conversation }));
  });

  router.get('/', async (req, res) => {
    const conversations = await chatService.listConversations(req.userId!);
    res.status(200).json(ConversationListResponseSchema.parse({ conversations }));
  });

  router.get('/:id', async (req, res) => {
    const params = ConversationIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid conversation ID');
    }

    const detail = await chatService.getConversation(req.userId!, params.data.id);
    res.status(200).json(ConversationDetailResponseSchema.parse(detail));
  });

  router.delete('/:id', async (req, res) => {
    const params = ConversationIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid conversation ID');
    }

    await chatService.deleteConversation(req.userId!, params.data.id);
    res.status(200).json({ ok: true });
  });

  const messageMiddlewares: RequestHandler[] = chatRateLimiter ? [chatRateLimiter] : [];

  router.post('/:id/messages', ...messageMiddlewares, async (req, res) => {
    const params = ConversationIdParamSchema.safeParse(req.params);
    if (!params.success) {
      throw new ValidationError('Invalid conversation ID');
    }

    const body = SendMessageInputSchema.safeParse(req.body ?? {});
    if (!body.success) {
      throw new ValidationError(body.error.issues[0]?.message ?? 'Invalid question');
    }

    const userId = req.userId!;
    const conversationId = params.data.id;

    // Verify ownership before starting SSE stream so missing/foreign resources return 404 JSON
    await chatService.getConversation(userId, conversationId);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendEvent = (event: string, payload: unknown): void => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      }
    };

    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 10_000);

    try {
      const result = await chatService.askQuestion(userId, conversationId, body.data.question, {
        signal: abortController.signal,
        onStatus: (stage) => {
          sendEvent('status', SseStatusPayloadSchema.parse({ stage }));
        },
        onToken: (delta) => {
          sendEvent('token', SseTokenPayloadSchema.parse({ delta }));
        },
      });

      sendEvent('sources', SseSourcesPayloadSchema.parse({ sources: result.sources }));
      sendEvent(
        'done',
        SseDonePayloadSchema.parse({
          messageId: result.messageId,
          grounded: result.grounded,
          content: result.content,
        }),
      );
      res.end();
    } catch (err) {
      if (!abortController.signal.aborted) {
        const safeMessage =
          err instanceof AppError
            ? err.message
            : 'Unable to generate an answer right now. Please try again.';
        req.log?.error({ err }, 'Chat stream error');
        sendEvent('error', SseErrorPayloadSchema.parse({ error: safeMessage }));
      }
      if (!res.writableEnded) {
        res.end();
      }
    } finally {
      clearInterval(keepaliveTimer);
    }
  });

  return router;
}
