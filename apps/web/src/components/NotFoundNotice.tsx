'use client';

import { NOT_FOUND_MESSAGE } from '@askmydocs/shared';

export function NotFoundNotice({ message }: { message?: string }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
    >
      <p className="font-medium text-amber-900">No grounded answer found</p>
      <p className="mt-1 text-amber-800">{message || NOT_FOUND_MESSAGE}</p>
    </div>
  );
}
