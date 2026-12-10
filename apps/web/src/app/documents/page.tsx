'use client';

import { AppSidebar, DocumentList, UploadDropzone } from '@/components';

export default function DocumentsPage() {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50 md:flex-row">
      <AppSidebar />
      <main className="flex-1 overflow-y-auto px-6 py-8">
        <div className="mx-auto max-w-4xl space-y-8">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Documents</h1>
            <p className="mt-1 text-sm text-slate-600">
              Upload PDF, TXT, or Markdown files. Tables and scanned pages are extracted
              automatically.
            </p>
          </div>

          <UploadDropzone />
          <DocumentList />
        </div>
      </main>
    </div>
  );
}
