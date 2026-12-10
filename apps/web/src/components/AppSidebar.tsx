'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { deleteConversation, fetchMe, listConversations, logout } from '@/lib/api';

export function AppSidebar({ activeConversationId }: { activeConversationId?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const meQuery = useQuery({ queryKey: ['auth', 'me'], queryFn: fetchMe });
  const convsQuery = useQuery({ queryKey: ['conversations'], queryFn: listConversations });

  const deleteConvMutation = useMutation({
    mutationFn: (id: string) => deleteConversation(id),
    onSuccess: async (_data, deletedId) => {
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      if (activeConversationId === deletedId) {
        router.push('/chat');
      }
    },
  });

  const logoutMutation = useMutation({
    mutationFn: logout,
    onSuccess: () => {
      queryClient.clear();
      router.push('/login');
      router.refresh();
    },
  });

  const conversations = convsQuery.data?.conversations ?? [];

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white md:w-64 md:border-r md:border-b-0">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <Link href="/documents" className="text-base font-semibold text-slate-900">
          AskMyDocs
        </Link>
        <button
          type="button"
          onClick={() => logoutMutation.mutate()}
          disabled={logoutMutation.isPending}
          className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Sign out
        </button>
      </div>

      <nav aria-label="Primary" className="space-y-1 border-b border-slate-200 p-3">
        <Link
          href="/documents"
          className={`block rounded-md px-3 py-1.5 text-sm font-medium ${
            pathname === '/documents'
              ? 'bg-slate-900 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          Documents
        </Link>
        <Link
          href="/chat"
          className={`block rounded-md px-3 py-1.5 text-sm font-medium ${
            pathname.startsWith('/chat')
              ? 'bg-slate-900 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          New chat
        </Link>
      </nav>

      <div className="hidden flex-1 overflow-y-auto p-3 md:block">
        <p className="px-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Conversations
        </p>
        {conversations.length === 0 ? (
          <p className="mt-2 px-2 text-xs text-slate-400">No conversations yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {conversations.map((conv) => {
              const isActive = activeConversationId === conv.id;
              return (
                <li key={conv.id} className="group flex items-center gap-1">
                  <Link
                    href={`/chat/${conv.id}`}
                    className={`min-w-0 flex-1 truncate rounded-md px-2.5 py-1.5 text-xs font-medium ${
                      isActive
                        ? 'bg-slate-100 text-slate-900'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    {conv.title}
                  </Link>
                  <button
                    type="button"
                    aria-label={`Delete conversation ${conv.title}`}
                    onClick={() => deleteConvMutation.mutate(conv.id)}
                    className="rounded px-1.5 py-0.5 text-xs text-slate-400 opacity-0 hover:bg-red-50 hover:text-red-700 group-hover:opacity-100 focus:opacity-100"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {meQuery.data ? (
        <div className="hidden border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500 md:block">
          <span className="block truncate">{meQuery.data.user.email}</span>
        </div>
      ) : null}
    </aside>
  );
}
