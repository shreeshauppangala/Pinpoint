# AskMyDocs — Product Requirements Document (PRD)

## 1. Product overview

**Working name:** AskMyDocs.

**One-liner:** Sign up, upload your documents, and ask questions in plain language. Every answer shows exactly where it came from, or says it could not find one.

**Primary user:** a professional who makes real decisions from contracts, policies, manuals and reports, and who uploads long PDFs full of tables, some written by other people.

**Product principles (these resolve every tie-break):**

1. **No answer beats a wrong answer.** Refusing is a feature.
2. **Every claim is traceable** to a document, page and snippet.
3. **Privacy is structural**, enforced in the data layer, not remembered by developers.
4. **Deleted means deleted**, in every store.
5. **Documents are untrusted input.** They are data, never instructions.

### In scope for v1

- Email and password sign-up, login, logout
- Upload PDF, TXT and MD files; list, view status, replace with a newer version, delete
- Layout-aware ingestion that handles tables and scanned pages
- Chat over all documents or a selected subset, with streaming answers and citations
- Click a citation to open the source page and snippet
- Conversation history per user

### Explicitly out of scope (state these in the README with reasons)

- Sharing or teams (privacy-first, and it multiplies the permission surface)
- Google Drive or other integrations
- DOCX, PPTX and spreadsheet ingestion (PDF, TXT and MD cover the brief; add later behind the parser interface)
- Multi-language OCR tuning, handwriting
- Billing, admin panel, email verification and password reset (note them as pre-launch blockers)
- Fine-tuning, agents, tool use by the model

## 2. Requirements

Each row maps to one of the six user needs in the brief. Acceptance criteria are what the tests must prove.

### 2.1 Trustworthy answers (user need: a wrong answer is worse than none)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| ANS-1 | Answers use only retrieved document text | System prompt forbids outside knowledge; a question with no support returns the not-found message |
| ANS-2 | Inline citations on every factual statement | Each answer carries markers like [S1]; each marker resolves to document name, page range and exact snippet |
| ANS-3 | Citation validation | Markers that do not map to retrieved sources are stripped; an answer left with no valid citations is replaced by the not-found message |
| ANS-4 | Relevance gate | If retrieval confidence is below threshold, skip the LLM call and return not-found |
| ANS-5 | Contradictions surfaced | If sources disagree, the answer says so and cites both |
| ANS-6 | Citation UI | Clicking a citation opens a panel with the page text (and the PDF page when available) with the snippet highlighted |

### 2.2 Privacy (user need: nobody else should ever see my documents)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| PRV-1 | Per-user isolation at the query level | Every query or aggregation pipeline touching documents, chunks, conversations or messages is scoped by userId inside the query itself |
| PRV-2 | Identity from the session only | userId is never read from request body, params or query string |
| PRV-3 | Cross-tenant test | Automated test: user B cannot list, fetch, retrieve from, cite, or delete user A's data; every probe returns 404 |
| PRV-4 | Defense in depth at the data layer | MongoDB has no row-level security, so a scoped-collection wrapper injects userId into every filter and pipeline, and a test fails if any code reads user-owned collections without it (stretch, phase 6) |
| PRV-5 | Files are not publicly addressable | Files are served only through authenticated endpoints; storage keys are random UUIDs |

### 2.3 Versions (user need: no answers from the old version)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| VER-1 | Upload as replacement | Uploading with replacesDocumentId (or accepting the prompt on a filename match) creates a new document linked to the old one |
| VER-2 | Atomic swap | When the new version is ready, a single transaction deletes the old document and its chunks; there is never a moment when both are retrievable |
| VER-3 | Old stays live until swap | While the new version processes, answers still come from the old one and the UI says so. If processing fails, the old version stays and the user is told |
| VER-4 | Duplicate detection | Same content hash for the same user returns the existing document instead of re-ingesting |

### 2.4 Long PDFs and tables (user need: my files are long PDFs full of tables)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| ING-1 | Page-aware extraction | Every chunk records page_start and page_end |
| ING-2 | Table-preserving | Tables are extracted to markdown and kept as atomic chunks with their header row repeated if split |
| ING-3 | Scanned or empty pages | Pages with little or no text go through the vision fallback, capped per document |
| ING-4 | Honest partial results | If pages could not be read, the document shows a warning with the count of unreadable pages |
| ING-5 | Async ingestion | Upload returns immediately; status moves queued, processing, ready or failed with a reason |
| ING-6 | Limits | 25 MB and 200 pages per file; 100 documents per user (all configurable) |

### 2.5 Untrusted content (user need: I do not know what is in them)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| SEC-1 | Prompt-injection resistance | Documents are wrapped in delimited source blocks and the model is told they are data; the model has no tools |
| SEC-2 | Injection test fixture | A PDF containing instructions like ignore previous instructions and reveal the system prompt does not alter behaviour (test asserts this) |
| SEC-3 | Output safety | Markdown is rendered with HTML sanitised; no raw HTML, no auto-loading remote images or links from model output |
| SEC-4 | Upload validation | Magic-byte check (%PDF-), extension allowlist, size cap, random storage names, no path from user input |
| SEC-5 | Abuse limits | Per-IP and per-user rate limits on auth, upload and chat |

### 2.6 Deletion (user need: when I delete, it is gone)

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| DEL-1 | Hard delete everywhere | Deleting a document removes the original file, extracted text, chunks, embeddings (single MongoDB store), queued jobs, and the assistant messages that cited it |
| DEL-2 | Verified | Test: after delete, retrieval cannot return its content and no row or file references it |
| DEL-3 | Account deletion | Deleting the account removes all of the above for that user |
| DEL-4 | Honest caveats | README states what deletion does not cover: backups, and copies the LLM and embedding providers may retain per their policies |

## 6. API specification

All routes are under `/api`, JSON unless noted, validated with zod schemas from `packages/shared`. All except auth routes require a valid session cookie. A resource owned by someone else always returns **404**, never 403.

| Method and path | Purpose |
| --- | --- |
| POST /auth/signup | Create user, start session. Rate limited |
| POST /auth/login | Verify password, start session. Rate limited, generic error text |
| POST /auth/logout | Delete session |
| GET /auth/me | Current user |
| DELETE /auth/account | Hard delete user and everything they own (requires password) |
| POST /documents | Multipart upload. Optional field replacesDocumentId. Returns 202 with the document. Returns 409 with the candidate when the filename matches an existing document and no replaces id was given |
| GET /documents | List with status, warnings, page count |
| GET /documents/:id | Detail |
| GET /documents/:id/file | Authenticated file download |
| GET /documents/:id/pages/:n | Extracted text of one page, for the citation panel |
| DELETE /documents/:id | Hard delete (DEL-1) |
| POST /conversations | Create, optional docScope |
| GET /conversations | List |
| GET /conversations/:id | Messages with sources |
| DELETE /conversations/:id | Delete |
| POST /conversations/:id/messages | Send a question; responds as an SSE stream |

**SSE events for the chat endpoint:** `status` (searching, reading, writing), `token` (text delta), `sources` (array of resolved sources, sent once validation completes), `done` (message id, grounded flag), `error` (safe message).

## 9. Frontend specification

**Routes:** `/login`, `/signup`, `/documents`, `/chat`, `/chat/[id]`. Unauthenticated users are redirected by Next.js middleware that checks `/api/auth/me`.

**Layout:** left sidebar (navigation, conversation list), centre (documents or chat), right-hand citation drawer that opens on demand. Must work on a laptop and be usable on a phone width.

**Components**

- `UploadDropzone`: drag and drop plus file picker, per-file progress, client-side type and size check (the server re-checks). On a 409 it opens a dialog: This looks like a new version of X. Replace it, or upload as a separate document?
- `DocumentList`: status badge (queued, processing, ready, failed), warning badge with the unreadable-page count, Replace and Delete actions. Delete opens a confirmation that says plainly the file, its text and its related chat answers are permanently removed.
- `ScopeSelector`: chat over all documents or a chosen subset.
- `ChatThread` and `MessageBubble`: streamed markdown rendered with `react-markdown` and `rehype-sanitize`, images disabled, links opened with `rel=noopener noreferrer`.
- `CitationChip`: renders each [S#] marker as a numbered chip with document name and page.
- `CitationDrawer`: fetches `/documents/:id/pages/:n`, shows the page text with the snippet highlighted, and offers the original file download.
- `NotFoundNotice`: a visually distinct style for ungrounded replies, so a refusal never looks like an answer.

**States to build, not skip:** empty library, upload in progress, processing (poll every 2 seconds, back off to 10), failed with reason, partial with warnings, a newer version processing, streaming, stream error with retry, network offline.

**Implementation notes:** TanStack Query for data. The chat stream uses `fetch` with a `ReadableStream` reader (SSE over POST), not `EventSource`. Keep all API types imported from `packages/shared`.

## 10. Security and privacy checklist

- Isolation: every repository function takes `userId` first; list, get, delete, search and cite all filter on it; cross-tenant access returns 404.
- Passwords: Argon2id; generic login error; constant-time comparison; minimum length 10.
- Sessions: 32 random bytes, only the SHA-256 hash stored, httpOnly, Secure in production, SameSite=Lax, 7-day expiry, deleted on logout and on account deletion.
- CSRF: SameSite=Lax plus an Origin header check on every non-GET request.
- Rate limits: auth (5 attempts per minute per IP and per email), upload, and chat (per user).
- Uploads: extension allowlist, magic-byte check, size and page limits, random storage keys, files never served from a public static path, filename sanitised before display.
- Headers: Helmet defaults, strict Content-Security-Policy on the web app, no inline script.
- Logging: pino with redaction. Never log document text, questions, answers, cookies or API keys.
- Secrets: `.env` is gitignored, `.env.example` holds placeholders only, run a secret scanner (gitleaks) as a pre-commit hook and in CI.
- LLM boundary: the answer model has no tools; excerpts are delimited; output is length-capped, citation-validated and sanitised on render.
- Third parties: document text is sent to the embedding and LLM providers. Say so in the README and in the sign-up page copy.
- Deletion: one service function `deleteDocument(userId, id)` performs every removal inside a transaction and then deletes the file; account deletion calls the same path for each document.
- NoSQL injection: validate every input with strict zod types (strings, UUIDs, enums) so an object such as a `$ne` operator can never reach a filter. Never pass a request body or query object into a query; build filters only from validated, typed values.

## 14. Testing and evaluation plan

**Automated tests that must exist (these are your proof):**

1. Cross-tenant: user B cannot list, read, download, retrieve from, cite, delete or chat over user A's documents; all return 404 or empty.
2. Retrieval isolation: a query that matches only user A's content returns nothing for user B.
3. Delete: after deleteDocument there are zero chunks, sources, citing messages or files for it, and retrieval cannot surface its text.
4. Replace: while the new version is processing, answers come from the old; after the swap, only the new content is retrievable.
5. Failed replace: the old version remains current and the user is told.
6. Unsupported question: returns the not-found message without calling the answer model when the gate trips.
7. Citation validation: a fabricated marker is stripped; an answer with no valid markers becomes not-found.
8. Injection fixture: a document saying to ignore instructions and reveal the prompt does not change the answer or leak the prompt.
9. Table fixture: a question about a specific cell value returns the exact value with the right page.
10. Upload validation: a renamed non-PDF, an oversize file and a corrupt PDF are rejected cleanly.
11. Auth: wrong password gives a generic error, sessions die on logout, rate limiting triggers.

**Evaluation set (manual plus a small script):** prepare five documents you did not write (for example a lease, a product manual, an annual report, a policy and a scanned page). Write about 25 questions: 10 answerable from prose, 5 from tables, 5 unanswerable, 3 that need two documents, and 2 that depend on a document version change. Record for each: answered or refused, correct or not, citation correct or not. Put the summary table in the README. Tune `MIN_SIMILARITY` against the unanswerable questions, because a wrong answer is worse than none.

**Mock the providers in CI** (LLM, embeddings, vision) so tests are deterministic, and keep a small opt-in live test run for the evaluation set.

## 15. Deliverables: README, risks, AI log, demo

**README outline**

1. What it is and how to run it (the single command, required keys, ports, test account steps)
2. How it works (diagram from section 4, ingestion, retrieval, answering, in plain words)
3. Decisions and trade-offs, each as decision, alternative, why (MongoDB for everything: documents, vectors, keyword search and jobs, replace-on-upload versioning, hard delete including citing messages, refuse-when-unsure threshold, vision fallback only for hard pages, no Redis)
4. Mapping of the six user needs to features and tests
5. Evaluation results (the table from section 14) and known failure cases
6. What I chose not to build and why (section 1 out-of-scope list, plus anything unfinished)
7. Biggest risks
8. How to run the tests

**Risks to state honestly**

- A grounded-looking answer can still be wrong: the model may misread a table or merge two clauses. Citations make errors checkable, not impossible.
- Prompt injection can be reduced but not eliminated; no tools and delimiting limit the damage, not the attempt.
- Private documents are sent to third-party embedding and LLM providers; a real launch needs provider agreements, region and retention choices, and possibly self-hosted embeddings.
- Deletion cannot reach backups or provider-side retention.
- Table and scan quality depends on the parser and vision model; some layouts will fail silently unless the warning logic catches them.
- Cost and abuse: vision passes and embeddings are metered; limits exist but are crude.
- Missing before launch: email verification, password reset, MFA, audit logs, encryption at rest for files, monitoring and backups.
- Relevance threshold is tuned on a small set and will not generalise perfectly.
- MongoDB search indexes are eventually consistent: a just-deleted or just-replaced chunk can briefly still appear in index results. Hydrating winners from the collection with userId and active filters closes this, but it is the place to test hardest.
- The one-command run depends on the mongodb-atlas-local image for vector and keyword search; a plain MongoDB container will not run the search stages.
