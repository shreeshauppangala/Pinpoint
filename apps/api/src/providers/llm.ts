import Anthropic from '@anthropic-ai/sdk';
import { buildVisionUserPrompt, VISION_SYSTEM_PROMPT } from '../prompts/vision.js';

export interface VisionProvider {
  extractPageMarkdown(pdfPageBytes: Uint8Array, pageNumber: number): Promise<string>;
}

export class AnthropicLlmProvider implements VisionProvider {
  private readonly client: Anthropic | null;
  private readonly visionModel: string;

  constructor(options: { apiKey: string; visionModel: string }) {
    this.client = options.apiKey ? new Anthropic({ apiKey: options.apiKey }) : null;
    this.visionModel = options.visionModel;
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
}
