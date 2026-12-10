'use client';

import type { MessageSource } from '@askmydocs/shared';

interface CitationChipProps {
  ordinal: number;
  source?: MessageSource;
  onSelect: (source: MessageSource) => void;
}

export function CitationChip({ ordinal, source, onSelect }: CitationChipProps) {
  if (!source) {
    return (
      <span className="mx-0.5 inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">
        [S{ordinal}]
      </span>
    );
  }

  const pages =
    source.pageStart === source.pageEnd
      ? `p.${source.pageStart}`
      : `p.${source.pageStart}-${source.pageEnd}`;

  return (
    <button
      type="button"
      onClick={() => onSelect(source)}
      title={`${source.documentName} (${pages})`}
      className="mx-0.5 inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-xs font-medium text-sky-800 transition-colors hover:border-sky-300 hover:bg-sky-100"
    >
      <span>S{ordinal}</span>
      <span className="max-w-[140px] truncate text-sky-700">{source.documentName}</span>
      <span className="text-sky-600">{pages}</span>
    </button>
  );
}
