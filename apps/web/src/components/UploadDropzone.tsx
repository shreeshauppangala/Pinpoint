'use client';

import type { DocumentPublic } from '@askmydocs/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { ApiClientError, UploadConflictClientError, uploadDocument } from '@/lib/api';
import { useOnlineStatus } from './OfflineBanner';

const MAX_SIZE_BYTES = 25 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.pdf', '.txt', '.md'];

interface UploadItem {
  id: string;
  filename: string;
  progress: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
}

interface PendingConflict {
  file: File;
  candidate: DocumentPublic;
}

function validateFileClientSide(file: File): string | null {
  const lower = file.name.toLowerCase();
  const hasAllowedExt = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!hasAllowedExt) {
    return `"${file.name}": Only PDF, TXT, and MD files are allowed.`;
  }
  if (file.size === 0) {
    return `"${file.name}": File is empty.`;
  }
  if (file.size > MAX_SIZE_BYTES) {
    return `"${file.name}": File exceeds the 25 MB limit.`;
  }
  return null;
}

function buildCopyFilename(originalName: string): string {
  const dotIdx = originalName.lastIndexOf('.');
  const suffix = `-${Date.now().toString().slice(-4)}`;
  if (dotIdx <= 0) {
    return `${originalName}${suffix}`;
  }
  return `${originalName.slice(0, dotIdx)}${suffix}${originalName.slice(dotIdx)}`;
}

export function UploadDropzone() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const conflictDialogRef = useRef<HTMLDialogElement>(null);
  const conflictTitleId = useId();

  const isOnline = useOnlineStatus();
  const [isDragging, setIsDragging] = useState(false);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);

  useEffect(() => {
    const dialog = conflictDialogRef.current;
    if (!dialog) return;
    if (conflict && !dialog.open) {
      dialog.showModal();
    } else if (!conflict && dialog.open) {
      dialog.close();
    }
  }, [conflict]);

  async function processSingleFile(
    file: File,
    options?: { replacesDocumentId?: string; overrideFilename?: string },
  ) {
    const displayName = options?.overrideFilename ?? file.name;
    const validationError = validateFileClientSide(file);
    const itemId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (validationError) {
      setUploads((prev) => [
        { id: itemId, filename: displayName, progress: 0, status: 'error', error: validationError },
        ...prev,
      ]);
      return;
    }

    setUploads((prev) => [
      { id: itemId, filename: displayName, progress: 0, status: 'uploading' },
      ...prev,
    ]);

    try {
      await uploadDocument(file, {
        replacesDocumentId: options?.replacesDocumentId,
        overrideFilename: options?.overrideFilename,
        onProgress: (percent) => {
          setUploads((prev) =>
            prev.map((item) => (item.id === itemId ? { ...item, progress: percent } : item)),
          );
        },
      });

      setUploads((prev) =>
        prev.map((item) =>
          item.id === itemId ? { ...item, progress: 100, status: 'done' } : item,
        ),
      );
      await queryClient.invalidateQueries({ queryKey: ['documents'] });
    } catch (err) {
      if (err instanceof UploadConflictClientError) {
        setUploads((prev) => prev.filter((item) => item.id !== itemId));
        setConflict({ file, candidate: err.candidate });
        return;
      }

      const message =
        err instanceof ApiClientError ? err.message : 'Upload failed. Please try again.';
      setUploads((prev) =>
        prev.map((item) =>
          item.id === itemId ? { ...item, status: 'error', error: message } : item,
        ),
      );
    }
  }

  function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    for (const file of Array.from(fileList)) {
      void processSingleFile(file);
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer.files);
  }

  function onInputChange(e: ChangeEvent<HTMLInputElement>) {
    handleFiles(e.target.files);
    e.target.value = '';
  }

  return (
    <section aria-label="Upload documents" className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={onDrop}
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          isDragging
            ? 'border-slate-900 bg-slate-100'
            : 'border-slate-300 bg-white hover:border-slate-400'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.txt,.md"
          multiple
          onChange={onInputChange}
          className="sr-only"
          id="document-upload-input"
        />
        <p className="text-sm font-medium text-slate-900">
          Drag and drop PDF, TXT, or MD files here
        </p>
        <p className="mt-1 text-xs text-slate-500">Maximum 25 MB and 200 pages per file</p>
        <button
          type="button"
          disabled={!isOnline}
          onClick={() => fileInputRef.current?.click()}
          className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isOnline ? 'Choose files' : 'Offline — upload disabled'}
        </button>
      </div>

      {uploads.length > 0 ? (
        <ul className="space-y-2" aria-live="polite">
          {uploads.map((item) => (
            <li
              key={item.id}
              className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-medium text-slate-800">{item.filename}</span>
                {item.status === 'uploading' ? (
                  <span className="text-xs text-slate-500">{item.progress}%</span>
                ) : item.status === 'done' ? (
                  <span className="text-xs font-medium text-emerald-700">Queued for indexing</span>
                ) : (
                  <span className="text-xs font-medium text-red-700">Failed</span>
                )}
              </div>
              {item.status === 'uploading' ? (
                <progress
                  value={item.progress}
                  max={100}
                  className="mt-2 h-1.5 w-full overflow-hidden rounded"
                />
              ) : null}
              {item.error ? <p className="mt-1 text-xs text-red-700">{item.error}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}

      <dialog
        ref={conflictDialogRef}
        aria-labelledby={conflictTitleId}
        onClose={() => setConflict(null)}
        className="m-auto w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        {conflict ? (
          <div>
            <h1 id={conflictTitleId} className="text-lg font-semibold text-slate-900">
              Duplicate filename detected
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              This looks like a new version of{' '}
              <span className="font-medium text-slate-900">{conflict.candidate.filename}</span>.
              Replace it, or upload as a separate document?
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConflict(null)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const current = conflict;
                  setConflict(null);
                  void processSingleFile(current.file, {
                    overrideFilename: buildCopyFilename(current.file.name),
                  });
                }}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              >
                Upload as separate
              </button>
              <button
                type="button"
                onClick={() => {
                  const current = conflict;
                  setConflict(null);
                  void processSingleFile(current.file, {
                    replacesDocumentId: current.candidate.id,
                  });
                }}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
              >
                Replace existing
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </section>
  );
}
