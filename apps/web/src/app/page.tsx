export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center px-6 py-16 text-center">
      <h1 className="text-3xl font-semibold tracking-tight text-slate-900">AskMyDocs</h1>
      <p className="mt-3 text-base text-slate-600">
        Sign up, upload your documents, and ask questions in plain language. Every answer shows
        exactly where it came from, or says it could not find one.
      </p>
      <p className="mt-6 rounded-md border border-slate-200 bg-white px-4 py-2 text-sm text-slate-500">
        Workspace scaffold ready. Authentication and document workflows coming in the next phases.
      </p>
    </main>
  );
}
