import type { EmbeddingProvider } from '../providers/embeddings.js';
import type { UnassignedChunk } from './chunk.js';

const EMBED_BATCH_SIZE = 64;

export function buildEmbeddingInput(filename: string, chunk: UnassignedChunk): string {
  const pageLabel =
    chunk.pageStart === chunk.pageEnd
      ? `${chunk.pageStart}`
      : `${chunk.pageStart}-${chunk.pageEnd}`;
  const sectionPart = chunk.section ? ` | Section: ${chunk.section}` : '';
  return `Document: ${filename} | Page: ${pageLabel}${sectionPart}\n\n${chunk.content}`;
}

export async function embedChunks(
  filename: string,
  chunks: UnassignedChunk[],
  provider: EmbeddingProvider,
): Promise<UnassignedChunk[]> {
  if (chunks.length === 0) {
    return [];
  }

  const embedded: UnassignedChunk[] = [];

  for (let i = 0; i < chunks.length; i += EMBED_BATCH_SIZE) {
    const batch = chunks.slice(i, i + EMBED_BATCH_SIZE);
    const inputs = batch.map((chunk) => buildEmbeddingInput(filename, chunk));
    const vectors = await provider.embedBatch(inputs, { taskType: 'RETRIEVAL_DOCUMENT' });

    if (vectors.length !== batch.length) {
      throw new Error(
        `Embedding batch mismatch: expected ${batch.length} vectors, got ${vectors.length}`,
      );
    }

    for (let j = 0; j < batch.length; j += 1) {
      const chunk = batch[j];
      const vector = vectors[j];
      if (!chunk || !vector) {
        throw new Error('Missing embedding vector in batch response');
      }
      embedded.push({
        ...chunk,
        embedding: vector,
      });
    }
  }

  return embedded;
}
