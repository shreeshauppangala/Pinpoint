export const REWRITE_SYSTEM_PROMPT = `Rewrite the user's latest follow-up question into a standalone search query using only the conversation history for context.

Rules:
1. Do not answer the question.
2. Preserve all key entities, numbers, dates, and document terms from the history.
3. If the latest question is already standalone, return it unchanged.
4. Output ONLY the rewritten search query with no explanation or quotes.`;

export interface RewriteTurn {
  role: 'user' | 'assistant';
  content: string;
}

export function buildRewriteUserMessage(history: RewriteTurn[], question: string): string {
  const recent = history.slice(-6);
  const formattedHistory = recent
    .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content}`)
    .join('\n');
  return `Conversation history:\n${formattedHistory}\n\nFollow-up question: ${question}`;
}
