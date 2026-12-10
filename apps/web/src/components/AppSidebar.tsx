'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  ApiClientError,
  deleteAccount,
  deleteConversation,
  fetchMe,
  listConversations,
  logout,
} from '@/lib/api';

export function AppSidebar({ activeConversationId }: { activeConversationId?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const deleteTitleId = useId();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileDrawerId = useId();

  const meQuery = useQuery({ queryKey: ['auth', 'me'], queryFn: fetchMe });
  const convsQuery = useQuery({ queryKey: ['conversations'], queryFn: listConversations });

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (deleteDialogOpen && !dialog.open) {
      dialog.showModal();
    } else if (!deleteDialogOpen && dialog.open) {
      dialog.close();
    }
  }, [deleteDialogOpen]);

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

  const deleteAccountMutation = useMutation({
    mutationFn: (password: string) => deleteAccount(password),
    onSuccess: () => {
      setDeleteDialogOpen(false);
      queryClient.clear();
      router.push('/login');
      router.refresh();
    },
    onError: (err) => {
      setDeleteError(err instanceof ApiClientError ? err.message : 'Failed to delete account');
    },
  });

  function handleDeleteAccountSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDeleteError(null);
    if (!deletePassword) {
      setDeleteError('Please enter your password to confirm.');
      return;
    }
    deleteAccountMutation.mutate(deletePassword);
  }

  const conversations = convsQuery.data?.conversations ?? [];

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white md:w-64 md:border-r md:border-b-0">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <Link href="/documents" className="text-base font-semibold text-slate-900">
          AskMyDocs
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={mobileMenuOpen}
            aria-controls={mobileDrawerId}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 md:hidden"
          >
            {mobileMenuOpen ? 'Hide chats' : 'History'}
          </button>
          <button
            type="button"
            onClick={() => logoutMutation.mutate()}
            disabled={logoutMutation.isPending}
            className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign out
          </button>
        </div>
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

      <div
        id={mobileDrawerId}
        className={`${mobileMenuOpen ? 'block' : 'hidden'} flex-1 overflow-y-auto p-3 md:block`}
      >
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
        <div
          className={`${mobileMenuOpen ? 'flex' : 'hidden'} items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500 md:flex`}
        >
          <span className="truncate">{meQuery.data.user.email}</span>
          <button
            type="button"
            onClick={() => {
              setDeletePassword('');
              setDeleteError(null);
              setDeleteDialogOpen(true);
            }}
            className="shrink-0 text-xs font-medium text-red-700 hover:underline"
          >
            Delete account
          </button>
        </div>
      ) : null}

      <dialog
        ref={deleteDialogRef}
        aria-labelledby={deleteTitleId}
        onClose={() => setDeleteDialogOpen(false)}
        className="m-auto w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <form onSubmit={handleDeleteAccountSubmit}>
          <h1 id={deleteTitleId} className="text-lg font-semibold text-slate-900">
            Delete your account?
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            This permanently removes your account, all uploaded files, extracted text, embeddings,
            and conversation history. Enter your password to confirm.
          </p>

          {deleteError ? (
            <div
              role="alert"
              className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
            >
              {deleteError}
            </div>
          ) : null}

          <div className="mt-4">
            <label
              htmlFor="delete-account-password"
              className="block text-xs font-medium text-slate-700"
            >
              Password
            </label>
            <input
              id="delete-account-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </div>

          <div className="mt-6 flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setDeleteDialogOpen(false)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={deleteAccountMutation.isPending}
              className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
            >
              {deleteAccountMutation.isPending ? 'Deleting...' : 'Delete account'}
            </button>
          </div>
        </form>
      </dialog>
    </aside>
  );
}
