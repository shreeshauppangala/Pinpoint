'use client';

import type { MessageSource } from '@askmydocs/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AppSidebar, ChatThread, CitationDrawer } from '@/components';
import { fetchConversation } from '@/lib/api';

export default function ConversationPage() {
  const params = useParams<{ id: string }>();
  const conversationId = params.id;
  const [selectedSource, setSelectedSource] = useState<MessageSource | null>(null);

  const convQuery = useQuery({
    queryKey: ['conversation', conversationId],
    queryFn: () => fetchConversation(conversationId),
    enabled: Boolean(conversationId),
  });

  return (
    <div className="flex h-screen flex-col bg-slate-50 md:flex-row">
      <AppSidebar activeConversationId={conversationId} />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold text-slate-900">
              {convQuery.data?.conversation.title ?? 'Conversation'}
            </h1>
            {convQuery.data?.conversation.docScope?.length ? (
              <p className="text-xs text-slate-500">
                Scoped to {convQuery.data.conversation.docScope.length}{' '}
                {convQuery.data.conversation.docScope.length === 1 ? 'document' : 'documents'}
              </p>
            ) : (
              <p className="text-xs text-slate-500">All ready documents</p>
            )}
          </div>
        </header>

        {convQuery.isLoading ? (
          <div className="flex flex-1 items-center justify-center text-sm text-slate-500">
            Loading conversation...
          </div>
        ) : convQuery.isError ? (
          <div className="p-6">
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
            >
              Could not load this conversation. It may have been deleted.
            </div>
          </div>
        ) : convQuery.data ? (
          <ChatThread
            conversationId={conversationId}
            initialMessages={convQuery.data.messages}
            onSelectSource={setSelectedSource}
          />
        ) : null}
      </div>

      <CitationDrawer source={selectedSource} onClose={() => setSelectedSource(null)} />
    </div>
  );
}
