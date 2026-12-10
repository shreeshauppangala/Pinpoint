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
    this.visionModel = options.visionModel ?? 'gemini-3.8-flash';
    this.answerModel = options.answerModel ?? 'gemini-3.8-flash';
    this.rewriteModel = options.rewriteModel ?? 'gemini-3.5-flash-lite';
  }

  async extractPageMarkdown(pdfPageBytes: Uint8Array, pageNumber: number): Promise<string> {
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const pdfBase64 = Buffer.from(pdfPageBytes).toString('base64');
    const response = await this.client.models.generateContent({
      model: this.visionModel,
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
      },
    });

    return (response.text ?? '').trim();
  }

  async rewriteQuery(history: RewriteTurn[], question: string): Promise<string> {
    if (history.length === 0) {
      return question;
    }
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const response = await this.client.models.generateContent({
      model: this.rewriteModel,
      contents: buildRewriteUserMessage(history, question),
      config: {
        systemInstruction: REWRITE_SYSTEM_PROMPT,
        maxOutputTokens: 1024,
      },
    });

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

    // Note: No tools are provided to the answer model (SEC-1).
    const stream = await this.client.models.generateContentStream({
      model: this.answerModel,
      contents,
      config: {
        systemInstruction: ANSWER_SYSTEM_PROMPT,
        maxOutputTokens: 4096,
        ...(params.signal ? { abortSignal: params.signal } : {}),
      },
    });

    let fullText = '';
    for await (const chunk of stream) {
      const delta = chunk.text;
      if (delta) {
        fullText += delta;
        params.onToken(delta);
      }
    }

    return fullText.trim();
  }
}
