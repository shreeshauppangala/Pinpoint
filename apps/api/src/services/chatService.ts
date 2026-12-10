import { randomUUID } from 'node:crypto';
import type { MongoClient } from 'mongodb';
import {
  NOT_FOUND_MESSAGE,
  type ConversationPublic,
  type MessagePublic,
  type MessageSource,
  type SseStage,
} from '@askmydocs/shared';
import type { ConversationDoc, MessageDoc } from '../db/collections.js';
import { NotFoundError } from '../errors.js';
import type { AnswerSourceBlock } from '../prompts/answer.js';
import type { ChatLlmProvider, ChatTurn } from '../providers/llm.js';
import { ConversationRepository } from '../repositories/conversationRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';
import { MessageRepository } from '../repositories/messageRepository.js';
import { RetrievalService, type RetrievedChunk } from './retrievalService.js';

export function toConversationPublic(doc: ConversationDoc): ConversationPublic {
  return {
    id: doc._id,
    title: doc.title,
    docScope: doc.docScope ?? undefined,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function toMessagePublic(doc: MessageDoc): MessagePublic {
  return {
    id: doc._id,
    conversationId: doc.conversationId,
    role: doc.role,
    content: doc.content,
    grounded: doc.grounded ?? undefined,
    createdAt: doc.createdAt.toISOString(),
    sources: doc.sources ?? [],
  };
}

export interface ValidatedAnswer {
  content: string;
  grounded: boolean;
  sources: MessageSource[];
}

const CITATION_MARKER_RE = /\[S(\d+)\]/g;

export function validateAndBuildSources(
  rawAnswer: string,
  retrievedChunks: RetrievedChunk[],
): ValidatedAnswer {
  const trimmed = rawAnswer.trim();
  if (!trimmed || trimmed === 'NOT_FOUND') {
    return {
      content: NOT_FOUND_MESSAGE,
      grounded: false,
      sources: [],
    };
  }

  const chunkByOrdinal = new Map<number, RetrievedChunk>();
  retrievedChunks.forEach((item, index) => {
    chunkByOrdinal.set(index + 1, item);
  });

  const usedOrdinals = new Set<number>();
  const cleaned = trimmed.replace(CITATION_MARKER_RE, (fullMatch, numStr: string) => {
    const ordinal = Number.parseInt(numStr, 10);
    if (chunkByOrdinal.has(ordinal)) {
      usedOrdinals.add(ordinal);
      return fullMatch;
    }
    return '';
  });

  if (usedOrdinals.size === 0) {
    return {
      content: NOT_FOUND_MESSAGE,
      grounded: false,
      sources: [],
    };
  }

  const normalizedText = cleaned
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const sources: MessageSource[] = Array.from(usedOrdinals)
    .sort((a, b) => a - b)
    .map((ordinal) => {
      const item = chunkByOrdinal.get(ordinal)!;
      return {
        ordinal,
        documentId: item.chunk.documentId,
        documentName: item.documentName,
        pageStart: item.chunk.pageStart,
        pageEnd: item.chunk.pageEnd,
        snippet: item.chunk.content.slice(0, 320),
      };
    });

  return {
    content: normalizedText,
    grounded: true,
    sources,
  };
}

function deriveConversationTitle(question: string): string {
  const cleaned = question.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 60) {
    return cleaned;
  }
  return `${cleaned.slice(0, 57).trimEnd()}...`;
}

export class ChatService {
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly documents: DocumentRepository;
  private readonly retrieval: RetrievalService;
  private readonly llm: ChatLlmProvider;
  private readonly client: MongoClient;

  constructor(deps: {
    conversations: ConversationRepository;
    messages: MessageRepository;
    documents: DocumentRepository;
    retrieval: RetrievalService;
    llm: ChatLlmProvider;
    client: MongoClient;
  }) {
    this.conversations = deps.conversations;
    this.messages = deps.messages;
    this.documents = deps.documents;
    this.retrieval = deps.retrieval;
    this.llm = deps.llm;
    this.client = deps.client;
  }

  async createConversation(
    userId: string,
    input: { title?: string; docScope?: string[] },
  ): Promise<ConversationPublic> {
    let validatedScope: string[] | undefined;
    if (input.docScope && input.docScope.length > 0) {
      const uniqueIds = Array.from(new Set(input.docScope));
      const owned = await this.documents.findByIds(userId, uniqueIds);
      if (owned.length !== uniqueIds.length) {
        throw new NotFoundError('One or more selected documents were not found');
      }
      validatedScope = uniqueIds;
    }

    const doc = await this.conversations.create(userId, {
      _id: randomUUID(),
      title: input.title ?? 'New chat',
      docScope: validatedScope,
      createdAt: new Date(),
    });
    return toConversationPublic(doc);
  }

  async listConversations(userId: string): Promise<ConversationPublic[]> {
    const docs = await this.conversations.listByUser(userId);
    return docs.map(toConversationPublic);
  }

  async getConversation(
    userId: string,
    conversationId: string,
  ): Promise<{ conversation: ConversationPublic; messages: MessagePublic[] }> {
    const conv = await this.conversations.findById(userId, conversationId);
    if (!conv) {
      throw new NotFoundError('Conversation not found');
    }
    const msgs = await this.messages.listByConversation(userId, conversationId);
    return {
      conversation: toConversationPublic(conv),
      messages: msgs.map(toMessagePublic),
    };
  }

  async deleteConversation(userId: string, conversationId: string): Promise<void> {
    const conv = await this.conversations.findById(userId, conversationId);
    if (!conv) {
      throw new NotFoundError('Conversation not found');
    }

    const session = this.client.startSession();
    try {
      await session.withTransaction(async () => {
        await this.messages.deleteByConversation(userId, conversationId, session);
        await this.conversations.deleteById(userId, conversationId, session);
      });
    } finally {
      await session.endSession();
    }
  }

  async askQuestion(
    userId: string,
    conversationId: string,
    question: string,
    callbacks: {
      onStatus: (stage: SseStage) => void;
      onToken: (delta: string) => void;
      signal?: AbortSignal;
    },
  ): Promise<{
    messageId: string;
    grounded: boolean;
    content: string;
    sources: MessageSource[];
  }> {
    const conv = await this.conversations.findById(userId, conversationId);
    if (!conv) {
      throw new NotFoundError('Conversation not found');
    }

    const priorMessages = await this.messages.listByConversation(userId, conversationId);
    const history: ChatTurn[] = priorMessages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    callbacks.onStatus('searching');
    const retrieval = await this.retrieval.retrieve(userId, question, history, conv.docScope);

    callbacks.onStatus('reading');

    let validated: ValidatedAnswer;
    if (!retrieval.passedGate) {
      validated = {
        content: NOT_FOUND_MESSAGE,
        grounded: false,
        sources: [],
      };
    } else {
      callbacks.onStatus('writing');
      const sourceBlocks: AnswerSourceBlock[] = retrieval.chunks.map((item, idx) => ({
        id: `S${idx + 1}`,
        documentName: item.documentName,
        pageStart: item.chunk.pageStart,
        pageEnd: item.chunk.pageEnd,
        content: item.chunk.content,
      }));

      const rawAnswer = await this.llm.streamAnswer({
        question,
        history,
        sources: sourceBlocks,
        signal: callbacks.signal,
        onToken: callbacks.onToken,
      });

      validated = validateAndBuildSources(rawAnswer, retrieval.chunks);
    }

    const userMsgId = randomUUID();
    const assistantMsgId = randomUUID();
    const now = new Date();
    const assistantTime = new Date(now.getTime() + 1);

    const session = this.client.startSession();
    try {
      await session.withTransaction(async () => {
        await this.messages.insertMany(
          userId,
          [
            {
              _id: userMsgId,
              conversationId,
              role: 'user',
              content: question,
              createdAt: now,
              sources: [],
            },
            {
              _id: assistantMsgId,
              conversationId,
              role: 'assistant',
              content: validated.content,
              grounded: validated.grounded,
              createdAt: assistantTime,
              sources: validated.sources,
            },
          ],
          session,
        );

        if (priorMessages.length === 0 && conv.title === 'New chat') {
          await this.conversations.updateTitle(
            userId,
            conversationId,
            deriveConversationTitle(question),
            session,
          );
        }
      });
    } finally {
      await session.endSession();
    }

    return {
      messageId: assistantMsgId,
      grounded: validated.grounded,
      content: validated.content,
      sources: validated.sources,
    };
  }
}
