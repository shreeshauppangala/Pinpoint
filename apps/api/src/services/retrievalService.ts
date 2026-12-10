import type { Logger } from 'pino';
import type { AppConfig } from '../config.js';
import type { ChunkDoc } from '../db/collections.js';
import type { EmbeddingProvider } from '../providers/embeddings.js';
import type { ChatLlmProvider, ChatTurn } from '../providers/llm.js';
import { ChunkRepository, type SearchHit } from '../repositories/chunkRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';

const RRF_K = 60;
const VECTOR_LIMIT = 30;
const VECTOR_CANDIDATES = 200;
const KEYWORD_LIMIT = 30;
const TOP_FUSED_CHUNKS = 8;

export interface RetrievedChunk {
  chunk: ChunkDoc;
  documentName: string;
}

export interface RetrievalResult {
  passedGate: boolean;
  standaloneQuestion: string;
  chunks: RetrievedChunk[];
  bestVectorScore: number;
  hasKeywordHit: boolean;
}

export function reciprocalRankFusion(
  vectorHits: SearchHit[],
  keywordHits: SearchHit[],
  topN = TOP_FUSED_CHUNKS,
): string[] {
  const scores = new Map<string, number>();

  vectorHits.forEach((hit, rank) => {
    scores.set(hit.id, (scores.get(hit.id) ?? 0) + 1 / (RRF_K + rank + 1));
  });

  keywordHits.forEach((hit, rank) => {
    scores.set(hit.id, (scores.get(hit.id) ?? 0) + 1 / (RRF_K + rank + 1));
  });

  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([id]) => id);
}

export class RetrievalService {
  private readonly chunks: ChunkRepository;
  private readonly documents: DocumentRepository;
  private readonly embeddings: EmbeddingProvider;
  private readonly llm: ChatLlmProvider;
  private readonly logger: Logger;
  private readonly minSimilarity: number;

  constructor(deps: {
    chunks: ChunkRepository;
    documents: DocumentRepository;
    embeddings: EmbeddingProvider;
    llm: ChatLlmProvider;
    logger: Logger;
    config: Pick<AppConfig, 'MIN_SIMILARITY'>;
  }) {
    this.chunks = deps.chunks;
    this.documents = deps.documents;
    this.embeddings = deps.embeddings;
    this.llm = deps.llm;
    this.logger = deps.logger;
    this.minSimilarity = deps.config.MIN_SIMILARITY;
  }

  async retrieve(
    userId: string,
    question: string,
    history: ChatTurn[],
    docScope?: string[],
  ): Promise<RetrievalResult> {
    let standaloneQuestion = question;
    if (history.length > 0) {
      try {
        standaloneQuestion = await this.llm.rewriteQuery(history, question);
      } catch (err) {
        this.logger.warn({ err }, 'Query rewrite failed; falling back to original question');
        standaloneQuestion = question;
      }
    }

    const [queryVector] = await this.embeddings.embedBatch([standaloneQuestion], {
      taskType: 'RETRIEVAL_QUERY',
    });
    if (!queryVector) {
      throw new Error('Failed to generate query embedding');
    }

    const [vectorHits, keywordHits] = await Promise.all([
      this.chunks.vectorSearch(userId, {
        queryVector,
        docScope,
        limit: VECTOR_LIMIT,
        numCandidates: VECTOR_CANDIDATES,
      }),
      this.chunks.keywordSearch(userId, {
        query: standaloneQuestion,
        docScope,
        limit: KEYWORD_LIMIT,
      }),
    ]);

    const winnerIds = reciprocalRankFusion(vectorHits, keywordHits, TOP_FUSED_CHUNKS);
    if (winnerIds.length === 0) {
      return {
        passedGate: false,
        standaloneQuestion,
        chunks: [],
        bestVectorScore: 0,
        hasKeywordHit: false,
      };
    }

    // Re-check userId and active=true directly against the collection to close index lag
    const hydrated = await this.chunks.hydrateByIds(userId, winnerIds);
    if (hydrated.length === 0) {
      return {
        passedGate: false,
        standaloneQuestion,
        chunks: [],
        bestVectorScore: 0,
        hasKeywordHit: false,
      };
    }

    const docIds = Array.from(new Set(hydrated.map((c) => c.documentId)));
    const owningDocs = await this.documents.findByIds(userId, docIds);
    const readyDocNames = new Map(
      owningDocs.filter((d) => d.status === 'ready').map((d) => [d._id, d.filename]),
    );

    const hydratedById = new Map<string, ChunkDoc>();
    for (const chunk of hydrated) {
      if (readyDocNames.has(chunk.documentId)) {
        hydratedById.set(chunk._id, chunk);
      }
    }

    const orderedWinners = winnerIds
      .map((id) => hydratedById.get(id))
      .filter((c): c is ChunkDoc => c !== undefined);

    if (orderedWinners.length === 0) {
      return {
        passedGate: false,
        standaloneQuestion,
        chunks: [],
        bestVectorScore: 0,
        hasKeywordHit: false,
      };
    }

    const vectorScoreById = new Map(vectorHits.map((h) => [h.id, h.score]));
    const keywordIdSet = new Set(keywordHits.map((h) => h.id));

    let bestVectorScore = 0;
    let hasKeywordHit = false;
    for (const chunk of orderedWinners) {
      const vecScore = vectorScoreById.get(chunk._id);
      if (vecScore !== undefined && vecScore > bestVectorScore) {
        bestVectorScore = vecScore;
      }
      if (keywordIdSet.has(chunk._id)) {
        hasKeywordHit = true;
      }
    }

    if (bestVectorScore < this.minSimilarity && !hasKeywordHit) {
      return {
        passedGate: false,
        standaloneQuestion,
        chunks: [],
        bestVectorScore,
        hasKeywordHit,
      };
    }

    // Neighbor expansion for split table chunks
    const adjacentTargets: Array<{ documentId: string; ordinal: number }> = [];
    for (const chunk of orderedWinners) {
      if (chunk.kind === 'table') {
        if (chunk.ordinal > 0) {
          adjacentTargets.push({ documentId: chunk.documentId, ordinal: chunk.ordinal - 1 });
        }
        adjacentTargets.push({ documentId: chunk.documentId, ordinal: chunk.ordinal + 1 });
      }
    }

    const expanded = [...orderedWinners];
    const seenIds = new Set(orderedWinners.map((c) => c._id));

    if (adjacentTargets.length > 0) {
      const neighbors = await this.chunks.findAdjacentTableChunks(userId, adjacentTargets);
      neighbors.sort((a, b) => a.ordinal - b.ordinal);
      for (const neighbor of neighbors) {
        if (!seenIds.has(neighbor._id) && readyDocNames.has(neighbor.documentId)) {
          seenIds.add(neighbor._id);
          expanded.push(neighbor);
        }
      }
    }

    const retrievedChunks: RetrievedChunk[] = expanded.map((chunk) => ({
      chunk,
      documentName: readyDocNames.get(chunk.documentId) ?? 'Document',
    }));

    return {
      passedGate: true,
      standaloneQuestion,
      chunks: retrievedChunks,
      bestVectorScore,
      hasKeywordHit,
    };
  }
}
