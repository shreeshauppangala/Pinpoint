'use client';

import type { MessagePublic, MessageSource, SseStage } from '@pinpoint/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError, streamChatMessage } from '@/lib/api';
import { MessageBubble } from './MessageBubble';
import { useOnlineStatus } from './OfflineBanner';

interface ChatThreadProps {
  conversationId: string;
  initialMessages: MessagePublic[];
  onSelectSource: (source: MessageSource) => void;
}

function stageLabel(stage: SseStage): string {
  switch (stage) {
    case 'searching':
      return 'Searching your documents...';
    case 'reading':
      return 'Reading matching excerpts...';
    case 'writing':
      return 'Writing grounded answer...';
  }
}

export function ChatThread({ conversationId, initialMessages, onSelectSource }: ChatThreadProps) {
  const queryClient = useQueryClient();
  const bottomRef = useRef<HTMLDivElement>(null);
  const isOnline = useOnlineStatus();

  const [messages, setMessages] = useState<MessagePublic[]>(initialMessages);
  const [question, setQuestion] = useState('');
  const [streamingStage, setStreamingStage] = useState<SseStage | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingSources, setStreamingSources] = useState<MessageSource[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);

  useEffect(() => {
    setMessages(initialMessages);
  }, [initialMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, streamingStage]);

  async function submitQuestion(text: string) {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return;

    setStreamError(null);
    setLastFailedQuestion(null);
    setIsStreaming(true);
    setStreamingStage('searching');
    setStreamingText('');
    setStreamingSources([]);

    const optimisticUserMsg: MessagePublic = {
      id: `temp-user-${Date.now()}`,
      conversationId,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
      sources: [],
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);

    let finalSources: MessageSource[] = [];

    try {
      await streamChatMessage(conversationId, trimmed, {
        onStatus: (stage) => setStreamingStage(stage),
        onToken: (delta) => setStreamingText((prev) => prev + delta),
        onSources: (sources) => {
          finalSources = sources;
          setStreamingSources(sources);
        },
        onDone: (payload) => {
          const assistantMsg: MessagePublic = {
            id: payload.messageId,
            conversationId,
            role: 'assistant',
            content: payload.content,
            grounded: payload.grounded,
            createdAt: new Date().toISOString(),
            sources: finalSources,
          };
          setMessages((prev) => [...prev, assistantMsg]);
          setStreamingText('');
          setStreamingSources([]);
          setStreamingStage(null);
          void queryClient.invalidateQueries({ queryKey: ['conversations'] });
          void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
        },
        onError: (errMsg) => {
          setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
          setStreamError(errMsg);
          setLastFailedQuestion(trimmed);
        },
      });
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Connection lost while streaming answer. Please retry.';
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setStreamError(msg);
      setLastFailedQuestion(trimmed);
    } finally {
      setIsStreaming(false);
      setStreamingStage(null);
    }
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const current = question;
    if (!current.trim() || isStreaming) return;
    setQuestion('');
    void submitQuestion(current);
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-6 sm:px-6">
        {messages.length === 0 && !isStreaming ? (
          <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-6 text-center">
            <p className="text-sm font-medium text-slate-900">
              Ask a question about your documents
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Every factual claim includes an inline citation chip you can click to inspect the
              source page.
            </p>
          </div>
        ) : null}

        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} onSelectSource={onSelectSource} />
        ))}

        {isStreaming ? (
          <div className="space-y-2">
            {streamingStage ? (
              <p className="text-xs font-medium text-slate-500" role="status">
                {stageLabel(streamingStage)}
              </p>
            ) : null}
            {streamingText ? (
              <MessageBubble
                message={{
                  role: 'assistant',
                  content: streamingText,
                  sources: streamingSources,
                }}
                isStreaming
                onSelectSource={onSelectSource}
              />
            ) : null}
          </div>
        ) : null}

        {streamError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            <span>{streamError}</span>
            {lastFailedQuestion ? (
              <button
                type="button"
                onClick={() => void submitQuestion(lastFailedQuestion)}
                className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
              >
                Retry
              </button>
            ) : null}
          </div>
        ) : null}

        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleSubmit}
        className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6"
      >
        <div className="flex items-end gap-2">
          <label htmlFor="chat-question-input" className="sr-only">
            Ask a question
          </label>
          <textarea
            id="chat-question-input"
            rows={2}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                const current = question;
                if (current.trim() && !isStreaming) {
                  setQuestion('');
                  void submitQuestion(current);
                }
              }
            }}
            placeholder={isOnline ? 'Ask a question about your documents...' : 'Offline...'}
            disabled={isStreaming || !isOnline}
            className="flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-50"
          />
          <button
            type="submit"
            disabled={isStreaming || !isOnline || question.trim().length === 0}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isStreaming ? 'Answering...' : 'Send'}
          </button>
        </div>
      </form>
    </div>
  );
}
