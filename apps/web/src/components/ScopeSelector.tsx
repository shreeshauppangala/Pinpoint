'use client';

import type { DocumentPublic } from '@askmydocs/shared';

interface ScopeSelectorProps {
  documents: DocumentPublic[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

export function ScopeSelector({ documents, selectedIds, onChange, disabled }: ScopeSelectorProps) {
  const readyDocs = documents.filter((d) => d.status === 'ready');
  const allSelected = selectedIds.length === 0;

  function toggleDoc(id: string) {
    if (selectedIds.includes(id)) {
      onChange(selectedIds.filter((item) => item !== id));
    } else {
      onChange([...selectedIds, id]);
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
          Search scope
        </span>
        <button
          type="button"
          disabled={disabled || allSelected}
          onClick={() => onChange([])}
          className="text-xs font-medium text-sky-700 hover:underline disabled:text-slate-400 disabled:no-underline"
        >
          All ready documents ({readyDocs.length})
        </button>
      </div>

      {readyDocs.length === 0 ? (
        <p className="mt-2 text-xs text-slate-500">
          No ready documents yet. Upload and wait for indexing on the Documents page.
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {readyDocs.map((doc) => {
            const checked = selectedIds.includes(doc.id);
            return (
              <label
                key={doc.id}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                  checked
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  disabled={disabled}
                  checked={checked}
                  onChange={() => toggleDoc(doc.id)}
                />
                <span className="max-w-[180px] truncate">{doc.filename}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
