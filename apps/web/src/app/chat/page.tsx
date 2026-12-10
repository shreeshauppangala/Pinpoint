'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AppSidebar, ScopeSelector } from '@/components';
import { createConversation, listDocuments } from '@/lib/api';

export default function ChatIndexPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);

  const docsQuery = useQuery({
    queryKey: ['documents'],
    queryFn: listDocuments,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      createConversation({
        docScope: selectedDocIds.length > 0 ? selectedDocIds : undefined,
      }),
    onSuccess: async ({ conversation }) => {
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      router.push(`/chat/${conversation.id}`);
    },
  });

  const documents = docsQuery.data?.documents ?? [];
  const readyCount = documents.filter((d) => d.status === 'ready').length;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 md:flex-row">
      <AppSidebar />
      <main className="flex-1 px-6 py-8">
        <div className="mx-auto max-w-2xl space-y-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              Start a new chat
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Ask questions across all your indexed documents or restrict retrieval to a selected
              subset.
            </p>
          </div>

          <ScopeSelector
            documents={documents}
            selectedIds={selectedDocIds}
            onChange={setSelectedDocIds}
            disabled={createMutation.isPending}
          />

          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={createMutation.isPending || readyCount === 0}
              onClick={() => createMutation.mutate()}
              className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {createMutation.isPending ? 'Starting...' : 'Start conversation'}
            </button>
            {readyCount === 0 ? (
              <Link href="/documents" className="text-xs font-medium text-sky-700 underline">
                Upload documents first
              </Link>
            ) : selectedDocIds.length > 0 ? (
              <span className="text-xs text-slate-600">
                Scoped to {selectedDocIds.length}{' '}
                {selectedDocIds.length === 1 ? 'document' : 'documents'}
              </span>
            ) : (
              <span className="text-xs text-slate-500">Searching all ready documents</span>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
