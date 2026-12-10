import { GoogleGenAI } from '@google/genai';

export interface EmbedBatchOptions {
  taskType?: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';
}

export interface EmbeddingProvider {
  embedBatch(texts: string[], options?: EmbedBatchOptions): Promise<number[][]>;
}

const GEMINI_BATCH_LIMIT = 100;

function normalizeL2(values: number[]): number[] {
  let sumSq = 0;
  for (const v of values) {
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) {
    return values;
  }
  return values.map((v) => v / norm);
}

/** Embedding provider backed by Google Gemini (`gemini-embedding-001` via `@google/genai`). */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  private readonly client: GoogleGenAI | null;
  private readonly model: string;
  private readonly dimensions: number;

  constructor(options: { apiKey: string; model: string; dimensions: number }) {
    this.client = options.apiKey ? new GoogleGenAI({ apiKey: options.apiKey }) : null;
    this.model = options.model;
    this.dimensions = options.dimensions;
  }

  async embedBatch(texts: string[], options?: EmbedBatchOptions): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const allVectors: number[][] = [];

    for (let i = 0; i < texts.length; i += GEMINI_BATCH_LIMIT) {
      const slice = texts.slice(i, i + GEMINI_BATCH_LIMIT);
      const vectors = await this.embedSliceWithRetry(slice, options?.taskType);
      allVectors.push(...vectors);
    }

    return allVectors;
  }

  private async embedSliceWithRetry(
    texts: string[],
    taskType?: EmbedBatchOptions['taskType'],
  ): Promise<number[][]> {
    if (!this.client) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await this.client.models.embedContent({
          model: this.model,
          contents: texts,
          config: {
            outputDimensionality: this.dimensions,
            ...(taskType ? { taskType } : {}),
          },
        });
        const embeddings = response.embeddings ?? [];
        if (embeddings.length !== texts.length) {
          throw new Error(
            `Gemini embedding response count mismatch: expected ${texts.length}, got ${embeddings.length}`,
          );
        }
        return embeddings.map((item) => {
          if (!item.values || item.values.length === 0) {
            throw new Error('Missing embedding values in Gemini response');
          }
          return normalizeL2(item.values);
        });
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
