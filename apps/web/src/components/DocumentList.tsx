'use client';

import type { DocumentPublic, DocumentStatus } from '@askmydocs/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { ApiClientError, deleteDocument, listDocuments, uploadDocument } from '@/lib/api';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusBadgeClasses(status: DocumentStatus): string {
  switch (status) {
    case 'ready':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'processing':
    case 'queued':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'failed':
      return 'bg-red-50 text-red-700 border-red-200';
  }
}

export function DocumentList() {
  const queryClient = useQueryClient();
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const deleteTitleId = useId();
  const pollStartedAtRef = useRef<number | null>(null);

  const [docToDelete, setDocToDelete] = useState<DocumentPublic | null>(null);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const docsQuery = useQuery({
    queryKey: ['documents'],
    queryFn: listDocuments,
    refetchInterval: (query) => {
      const docs = query.state.data?.documents ?? [];
      const hasInFlight = docs.some((d) => d.status === 'queued' || d.status === 'processing');
      if (!hasInFlight) {
        pollStartedAtRef.current = null;
        return false;
      }
      if (pollStartedAtRef.current === null) {
        pollStartedAtRef.current = Date.now();
      }
      const elapsed = Date.now() - pollStartedAtRef.current;
      // Poll every 2s initially, backing off to 10s after 20s
      return elapsed > 20_000 ? 10_000 : 2_000;
    },
  });

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (docToDelete && !dialog.open) {
      dialog.showModal();
    } else if (!docToDelete && dialog.open) {
      dialog.close();
    }
  }, [docToDelete]);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteDocument(id),
    onSuccess: async () => {
      setDocToDelete(null);
      setActionError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        queryClient.invalidateQueries({ queryKey: ['conversations'] }),
        queryClient.invalidateQueries({ queryKey: ['conversation'] }),
      ]);
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to delete document');
    },
  });

  const replaceMutation = useMutation({
    mutationFn: ({ file, replacesDocumentId }: { file: File; replacesDocumentId: string }) =>
      uploadDocument(file, { replacesDocumentId }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ['documents'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to replace document');
    },
  });

  function onReplaceClick(docId: string) {
    setReplaceTargetId(docId);
    replaceInputRef.current?.click();
  }

  function onReplaceFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file && replaceTargetId) {
      replaceMutation.mutate({ file, replacesDocumentId: replaceTargetId });
    }
    setReplaceTargetId(null);
  }

  if (docsQuery.isLoading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Loading your documents...
      </div>
    );
  }

  if (docsQuery.isError) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800"
      >
        <p>Could not load your documents.</p>
        <button
          type="button"
          onClick={() => void docsQuery.refetch()}
          className="mt-3 rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100"
        >
          Retry
        </button>
      </div>
    );
  }

  const documents = docsQuery.data?.documents ?? [];

  if (documents.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-900">No documents yet</p>
        <p className="mt-1 text-sm text-slate-500">
          Upload a PDF, TXT, or Markdown file above to start indexing and asking questions.
        </p>
      </div>
    );
  }

  return (
    <section aria-label="Document library" className="space-y-3">
      <input
        ref={replaceInputRef}
        type="file"
        accept=".pdf,.txt,.md"
        onChange={onReplaceFileSelected}
        className="sr-only"
      />

      {actionError ? (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {actionError}
        </div>
      ) : null}

      <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
        {documents.map((doc) => {
          const unreadableWarnings = doc.warnings.filter((w) => w.code === 'UNREADABLE_PAGE');
          return (
            <li key={doc.id} className="p-4 sm:px-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {doc.filename}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${statusBadgeClasses(doc.status)}`}
                    >
                      {doc.status}
                    </span>
                    {unreadableWarnings.length > 0 ? (
                      <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                        {unreadableWarnings.length} unreadable{' '}
                        {unreadableWarnings.length === 1 ? 'page' : 'pages'}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {formatBytes(doc.sizeBytes)}
                    {doc.pageCount ? ` • ${doc.pageCount} pages` : ''}
                    {doc.replacesId ? ' • Replacement version' : ''}
                  </p>
                  {doc.replacesId && (doc.status === 'queued' || doc.status === 'processing') ? (
                    <p className="mt-1.5 rounded border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
                      Newer version processing — answers still use the current active version until
                      this finishes.
                    </p>
                  ) : null}
                  {doc.replacesId && doc.status === 'failed' ? (
                    <p className="mt-1.5 text-xs text-red-700">
                      Replacement failed — previous version remains active.{' '}
                      {doc.statusDetail ? `Reason: ${doc.statusDetail}` : ''}
                    </p>
                  ) : null}
                  {!doc.replacesId && doc.status === 'failed' && doc.statusDetail ? (
                    <p className="mt-1.5 text-xs text-red-700">{doc.statusDetail}</p>
                  ) : null}
                  {doc.warnings.length > 0 ? (
                    <details className="mt-2 text-xs text-amber-900">
                      <summary className="cursor-pointer font-medium hover:underline">
                        {doc.warnings.length} ingestion{' '}
                        {doc.warnings.length === 1 ? 'warning' : 'warnings'}
                      </summary>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-amber-800">
                        {doc.warnings.map((w, idx) => (
                          <li key={`${w.code}-${w.page ?? idx}`}>
                            {w.page ? `Page ${w.page}: ` : ''}
                            {w.message}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={`/api/documents/${encodeURIComponent(doc.id)}/file`}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Download
                  </a>
                  <button
                    type="button"
                    onClick={() => onReplaceClick(doc.id)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    onClick={() => setDocToDelete(doc)}
                    className="rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <dialog
        ref={deleteDialogRef}
        aria-labelledby={deleteTitleId}
        onClose={() => setDocToDelete(null)}
        className="m-auto w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        {docToDelete ? (
          <div>
            <h1 id={deleteTitleId} className="text-lg font-semibold text-slate-900">
              Delete {docToDelete.filename}?
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              This permanently removes the file, its extracted text, chunks, embeddings, and any
              related chat answers. This action cannot be undone.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setDocToDelete(null)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(docToDelete.id)}
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                {deleteMutation.isPending ? 'Deleting...' : 'Delete permanently'}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </section>
  );
}
