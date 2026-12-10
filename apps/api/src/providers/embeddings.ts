import OpenAI from 'openai';

export interface EmbeddingProvider {
  embedBatch(texts: string[]): Promise<number[][]>;
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  private readonly client: OpenAI | null;
  private readonly model: string;
  private readonly dimensions: number;

  constructor(options: { apiKey: string; model: string; dimensions: number }) {
    this.client = options.apiKey ? new OpenAI({ apiKey: options.apiKey }) : null;
    this.model = options.model;
    this.dimensions = options.dimensions;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }
    if (!this.client) {
      throw new Error('OPENAI_API_KEY is not configured');
    }

    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await this.client.embeddings.create({
          model: this.model,
          input: texts,
          dimensions: this.dimensions,
        });
        return response.data
          .slice()
          .sort((a, b) => a.index - b.index)
          .map((item) => item.embedding);
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          const delayMs = 500 * 2 ** (attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    throw lastError;
  }
}
