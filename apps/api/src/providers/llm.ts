import { GoogleGenAI, type Content } from '@google/genai';
import {
  ANSWER_SYSTEM_PROMPT,
  buildAnswerUserMessage,
  type AnswerSourceBlock,
} from '../prompts/answer.js';
import {
  buildRewriteUserMessage,
  REWRITE_SYSTEM_PROMPT,
  type RewriteTurn,
} from '../prompts/rewrite.js';
import { buildVisionUserPrompt, VISION_SYSTEM_PROMPT } from '../prompts/vision.js';

export interface VisionProvider {
  extractPageMarkdown(pdfPageBytes: Uint8Array, pageNumber: number): Promise<string>;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatLlmProvider {
  rewriteQuery(history: RewriteTurn[], question: string): Promise<string>;
  streamAnswer(params: {
    question: string;
    history: ChatTurn[];
    sources: AnswerSourceBlock[];
    signal?: AbortSignal;
    onToken: (delta: string) => void;
  }): Promise<string>;
}

function isTransientError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const status = (err as { status?: unknown }).status;
  if (typeof status === 'number' && [429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  const msg = (err as { message?: unknown }).message;
  return (
    typeof msg === 'string' &&
    (msg.includes('UNAVAILABLE') || msg.includes('"code":503') || msg.includes('"code":429'))
  );
}

function thinkingConfigForModel(model: string) {
  // gemini-3.5-flash drops first-token latency from ~16s to <1s with thinkingBudget: 0,
  // whereas flash-lite models reject thinkingConfig with 400 INVALID_ARGUMENT.
  return model === 'gemini-3.5-flash' ? { thinkingConfig: { thinkingBudget: 0 } } : {};
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Vision and chat LLM provider backed by Google Gemini (`@google/genai`). */
export class GeminiLlmProvider implements VisionProvider, ChatLlmProvider {
  private readonly client: GoogleGenAI | null;
  private readonly visionModel: string;
  private readonly answerModel: string;
  private readonly rewriteModel: string;

  constructor(options: {
    apiKey: string;
    visionModel?: string;
    answerModel?: string;
    rewriteModel?: string;
  }) {
    this.client = options.apiKey ? new GoogleGenAI({ apiKey: options.apiKey }) : null;
    this.visionModel = options.visionModel ?? 'gemini-3.5-flash';
    this.answerModel = options.answerModel ?? 'gemini-3.5-flash';
    this.rewriteModel = options.rewriteModel ?? 'gemini-3.5-flash-lite';
  }

  private async callWithRetryAndFallback<T>(
    primaryModel: string,
    fallbackModel: string | undefined,
    fn: (model: string) => Promise<T>,
    signal?: AbortSignal,
    canFallback: () => boolean = () => true,
  ): Promise<T> {
    const attempts: Array<{ model: string; delayMs: number }> = [
      { model: primaryModel, delayMs: 0 },
      { model: primaryModel, delayMs: 800 },
    ];
    if (fallbackModel && fallbackModel !== primaryModel) {
      attempts.push({ model: fallbackModel, delayMs: 400 });
    }

    let lastError: unknown;
    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i]!;
      if (i > 0 && !canFallback()) {
        throw lastError;
      }
      if (attempt.delayMs > 0) {
        await sleepWithAbort(attempt.delayMs, signal);
      }
      try {
        return await fn(attempt.model);
      } catch (err) {
        lastError = err;
        if (signal?.aborted || !isTransientError(err) || !canFallback()) {
          throw err;
        }
      }
    }

    throw lastError;
  }

  async extractPageMarkdown(pdfPageBytes: Uint8Array, pageNumber: number): Promise<string> {
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const pdfBase64 = Buffer.from(pdfPageBytes).toString('base64');
    const client = this.client;

    const response = await this.callWithRetryAndFallback(
      this.visionModel,
      this.rewriteModel,
      (model) =>
        client.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: pdfBase64,
                  },
                },
                {
                  text: buildVisionUserPrompt(pageNumber),
                },
              ],
            },
          ],
          config: {
            systemInstruction: VISION_SYSTEM_PROMPT,
            maxOutputTokens: 8192,
            ...thinkingConfigForModel(model),
          },
        }),
    );

    return (response.text ?? '').trim();
  }

  async rewriteQuery(history: RewriteTurn[], question: string): Promise<string> {
    if (history.length === 0) {
      return question;
    }
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const client = this.client;
    const response = await this.callWithRetryAndFallback(this.rewriteModel, undefined, (model) =>
      client.models.generateContent({
        model,
        contents: buildRewriteUserMessage(history, question),
        config: {
          systemInstruction: REWRITE_SYSTEM_PROMPT,
          maxOutputTokens: 512,
          ...thinkingConfigForModel(model),
        },
      }),
    );

    const rewritten = (response.text ?? '').trim();
    return rewritten || question;
  }

  async streamAnswer(params: {
    question: string;
    history: ChatTurn[];
    sources: AnswerSourceBlock[];
    signal?: AbortSignal;
    onToken: (delta: string) => void;
  }): Promise<string> {
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const client = this.client;
    const contents: Content[] = [
      ...params.history.slice(-6).map((turn) => ({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.content }],
      })),
      {
        role: 'user',
        parts: [{ text: buildAnswerUserMessage(params.question, params.sources) }],
      },
    ];

    let emittedAnyToken = false;

    return this.callWithRetryAndFallback(
      this.answerModel,
      this.rewriteModel,
      async (model) => {
        // Note: No tools are provided to the answer model (SEC-1).
        const stream = await client.models.generateContentStream({
          model,
          contents,
          config: {
            systemInstruction: ANSWER_SYSTEM_PROMPT,
            maxOutputTokens: 4096,
            ...thinkingConfigForModel(model),
            ...(params.signal ? { abortSignal: params.signal } : {}),
          },
        });

        let fullText = '';
        for await (const chunk of stream) {
          const delta = chunk.text;
          if (delta) {
            emittedAnyToken = true;
            fullText += delta;
            params.onToken(delta);
          }
        }

        return fullText.trim();
      },
      params.signal,
      () => !emittedAnyToken,
    );
  }
}
