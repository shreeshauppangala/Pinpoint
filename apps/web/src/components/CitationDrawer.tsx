'use client';

import type { MessageSource } from '@askmydocs/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { fetchDocumentPage } from '@/lib/api';

interface CitationDrawerProps {
  source: MessageSource | null;
  onClose: () => void;
}

function renderHighlightedText(pageText: string, snippet: string) {
  const needle = snippet.trim().slice(0, 80);
  if (!needle) {
    return <span>{pageText}</span>;
  }

  const lowerPage = pageText.toLowerCase();
  const idx = lowerPage.indexOf(needle.toLowerCase());
  if (idx === -1) {
    // Try shorter 30-char anchor from snippet
    const shortNeedle = needle.slice(0, 30).trim();
    const shortIdx = shortNeedle ? lowerPage.indexOf(shortNeedle.toLowerCase()) : -1;
    if (shortIdx === -1) {
      return <span>{pageText}</span>;
    }
    const end = Math.min(pageText.length, shortIdx + snippet.length);
    return (
      <>
        <span>{pageText.slice(0, shortIdx)}</span>
        <mark className="rounded bg-amber-200 px-0.5 text-slate-900">
          {pageText.slice(shortIdx, end)}
        </mark>
        <span>{pageText.slice(end)}</span>
      </>
    );
  }

  const end = Math.min(pageText.length, idx + snippet.length);
  return (
    <>
      <span>{pageText.slice(0, idx)}</span>
      <mark className="rounded bg-amber-200 px-0.5 text-slate-900">{pageText.slice(idx, end)}</mark>
      <span>{pageText.slice(end)}</span>
    </>
  );
}

export function CitationDrawer({ source, onClose }: CitationDrawerProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const pageQuery = useQuery({
    queryKey: ['document-page', source?.documentId, source?.pageStart],
    queryFn: () => fetchDocumentPage(source!.documentId, source!.pageStart),
    enabled: source !== null,
  });

  useEffect(() => {
    if (!source) return;
    closeButtonRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [source, onClose]);

  if (!source) {
    return null;
  }

  const pageLabel =
    source.pageStart === source.pageEnd
      ? `Page ${source.pageStart}`
      : `Pages ${source.pageStart}-${source.pageEnd}`;

  return (
    <aside
      aria-label="Source citation"
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-xl lg:static lg:z-auto lg:w-96 lg:shadow-none"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-sky-700">
            Source [S{source.ordinal}]
          </p>
          <h2 className="mt-0.5 truncate text-sm font-semibold text-slate-900">
            {source.documentName}
          </h2>
          <p className="text-xs text-slate-500">{pageLabel}</p>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          aria-label="Close citation panel"
          className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
        >
          Close
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-3">
          <p className="text-xs font-medium text-sky-900">Cited excerpt</p>
          <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
            {source.snippet}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Page {source.pageStart} text
            </h3>
            <a
              href={`/api/documents/${encodeURIComponent(source.documentId)}/file`}
              className="text-xs font-medium text-sky-700 underline hover:text-sky-900"
            >
              Download original file
            </a>
          </div>

          {pageQuery.isLoading ? (
            <p className="mt-3 text-xs text-slate-500">Loading page text...</p>
          ) : pageQuery.isError ? (
            <p className="mt-3 text-xs text-red-700">Could not load page text.</p>
          ) : pageQuery.data ? (
            <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-800">
              {renderHighlightedText(pageQuery.data.text, source.snippet)}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
