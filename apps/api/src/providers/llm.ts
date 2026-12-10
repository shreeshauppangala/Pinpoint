import Anthropic from '@anthropic-ai/sdk';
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

export class AnthropicLlmProvider implements VisionProvider, ChatLlmProvider {
  private readonly client: Anthropic | null;
  private readonly visionModel: string;
  private readonly answerModel: string;
  private readonly rewriteModel: string;

  constructor(options: {
    apiKey: string;
    visionModel?: string;
    answerModel?: string;
    rewriteModel?: string;
  }) {
    this.client = options.apiKey ? new Anthropic({ apiKey: options.apiKey }) : null;
    this.visionModel = options.visionModel ?? 'claude-sonnet-5-5';
    this.answerModel = options.answerModel ?? 'claude-sonnet-5-5';
    this.rewriteModel = options.rewriteModel ?? 'claude-haiku-5-5';
  }

  async extractPageMarkdown(pdfPageBytes: Uint8Array, pageNumber: number): Promise<string> {
    if (!this.client) {
      throw new Error('ANTHROPIC_API_KEY is not configured');
    }

    const pdfBase64 = Buffer.from(pdfPageBytes).toString('base64');
    const response = await this.client.messages.create({
      model: this.visionModel,
      max_tokens: 4096,
      system: VISION_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: pdfBase64,
              },
            },
            {
              type: 'text',
              text: buildVisionUserPrompt(pageNumber),
            },
          ],
        },
      ],
    });

    const textParts: string[] = [];
    for (const block of response.content) {
      if (block.type === 'text') {
        textParts.push(block.text);
      }
    }
    return textParts.join('\n').trim();
  }

  async rewriteQuery(history: RewriteTurn[], question: string): Promise<string> {
    if (history.length === 0) {
      return question;
    }
    if (!this.client) {
      throw new Error('ANTHROPIC_API_KEY is not configured');
    }

    const response = await this.client.messages.create({
      model: this.rewriteModel,
      max_tokens: 256,
      system: REWRITE_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: buildRewriteUserMessage(history, question),
        },
      ],
    });

    const textParts: string[] = [];
    for (const block of response.content) {
      if (block.type === 'text') {
        textParts.push(block.text);
      }
    }
    const rewritten = textParts.join(' ').trim();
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
      throw new Error('ANTHROPIC_API_KEY is not configured');
    }

    const recentHistory = params.history.slice(-6).map((turn) => ({
      role: turn.role,
      content: turn.content,
    }));

    // Note: No tools are provided to the answer model (SEC-1).
    const stream = await this.client.messages.create(
      {
        model: this.answerModel,
        max_tokens: 1536,
        stream: true,
        system: ANSWER_SYSTEM_PROMPT,
        messages: [
          ...recentHistory,
          {
            role: 'user',
            content: buildAnswerUserMessage(params.question, params.sources),
          },
        ],
      },
      params.signal ? { signal: params.signal } : undefined,
    );

    let fullText = '';
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        const delta = event.delta.text;
        fullText += delta;
        params.onToken(delta);
      }
    }

    return fullText.trim();
  }
}
