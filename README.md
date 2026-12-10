# AskMyDocs

Sign up, upload your documents, and ask questions in plain language. Every answer shows exactly where it came from, or says it could not find one.

---

## 1. What it is and how to run it

AskMyDocs is a single-tenant-isolated RAG web application built as an npm workspaces monorepo (`apps/web`, `apps/api`, `packages/shared`) backed by MongoDB 8 with Atlas Vector Search and Atlas Search.

### Quick start (one command)

1. Copy the environment template and add your API keys:

   ```sh
   cp .env.example .env
   ```

   Set `GEMINI_API_KEY` (Google AI Studio free tier supports `gemini-3.8-flash`, `gemini-3.5-flash-lite`, and `gemini-embedding-001`) and a strong `SESSION_SECRET` (required to be >= 32 non-default characters when `NODE_ENV=production`).

2. Start all services (`db`, `api`, `worker`, `web`):

   ```sh
   docker compose up --build
   ```

3. Open [http://localhost:3000](http://localhost:3000):
   - Sign up on `/signup` (minimum 10-character password)
   - Upload PDF, TXT, or MD files on `/documents` and wait for status `ready`
   - Start a conversation on `/chat` (all ready documents or a selected subset) and click any `[S#]` citation chip to inspect the source page text and excerpt

### Ports & services

| Service  | Port    | Purpose                                                           |
| -------- | ------- | ----------------------------------------------------------------- |
| `web`    | `3000`  | Next.js App Router UI and same-origin `/api/*` rewrite proxy      |
| `api`    | `4000`  | Express 5 REST + SSE API (runs DB migrations on startup)          |
| `worker` | —       | Background ingestion worker polling the MongoDB `jobs` collection |
| `db`     | `27017` | `mongodb/mongodb-atlas-local` (replica set + `mongot` search)     |

---

## 2. How it works

```text
Browser (Next.js UI)
   | same-origin /api/* (rewrite)
   v
Express API ----------------------------+
  auth, documents, conversations, chat   |
  every query: filter userId = session   |
   |                |                    |
   | insert job     | SSE answer stream  |
   v                v                    v
jobs collection  Retrieval service    Google Gemini API
   |             (hybrid search)      (rewrite, answer, vision)
   v                |
Ingestion worker    |  Gemini Embeddings API
 parse > chunk >    |  (gemini-embedding-001)
 parse > chunk >    |
 embed > store      v
   |           MongoDB (replica set)
   +--------->  users, sessions, documents,
                chunks (vector + keyword indexes),
                conversations, messages, jobs
   |
   v
Storage volume (original files, random UUID keys)
```

### Ingestion pipeline (`apps/api/src/services/ingestionService.ts`)

1. **Validate & queue:** Multer streams uploads to a temp directory; `DocumentService` checks extension allowlist (`.pdf`, `.txt`, `.md`), size (`MAX_FILE_MB=25`), magic bytes (`%PDF-` for PDFs, no NUL bytes for text/markdown), per-user limit (`MAX_DOCS_PER_USER=100`), SHA-256 content-hash deduplication, and filename conflicts (`409` unless `replacesDocumentId` is provided). Files move to `STORAGE_DIR` under random UUID keys and a job is queued in `jobs`.
2. **Parse & selective vision fallback:** `unpdf` extracts per-page positioned text and scores table likelihood (`parse.ts`). Pages with `< 40` characters or high table-likelihood are split individually with `pdf-lib` and sent to Gemini (`vision.ts`) up to `MAX_VISION_PAGES=40`, emitting `UNREADABLE_PAGE` / cap warnings when pages cannot be read. Plain `.txt`/`.md` files are paginated into ~3,000-character logical pages.
3. **Chunk & embed:** `chunk.ts` creates ~500-token chunks with ~60-token overlap, keeping Markdown tables as atomic `kind: 'table'` chunks (repeating headers when tables > 800 tokens are split). `embed.ts` embeds batches of 64 via `gemini-embedding-001` (`EMBEDDING_DIMS=1536`) with document/page/section context prefixes.
4. **Index consistency & atomic swap:** Chunks are inserted with `active: false`, probed via `$vectorSearch` until `chunks_vec` sees them, and activated in a single MongoDB transaction. If `replacesId` is set, the same transaction deletes the old document, its chunks, jobs, and citing assistant messages, updates `conversations.docScope`, and deletes the old file post-commit.

### Retrieval & answering (`retrievalService.ts`, `chatService.ts`)

1. **Condense & embed:** Multi-turn follow-ups are condensed into a standalone search query via the rewrite model.
2. **Scoped hybrid search:** `$vectorSearch` (`chunks_vec`) and `$search` (`chunks_text`, with stop-word filtering) both enforce `userId`, `active: true`, and optional `documentId` filters inside the search stage itself, then merge via Reciprocal Rank Fusion (`k = 60`).
3. **Hydrate & gate:** Winning chunk IDs are re-loaded from `chunks` with `{ userId, active: true }` and checked against `ready` owning documents to eliminate search-index lag. Table chunks expand adjacent table neighbors. If `bestVectorScore < MIN_SIMILARITY` (`0.62`) and there is no keyword hit, the LLM call is skipped and the standard not-found notice is returned.
4. **Stream & validate:** Sources are wrapped in delimited `<source id='S#' ...>` blocks with no model tools. After streaming (`status`, `token`, `sources`, `done`), `[S#]` markers are validated against retrieved chunks; invalid markers are stripped, and zero valid markers fall back to `NOT_FOUND_MESSAGE` (`grounded: false`).

---

## 3. Decisions and trade-offs

| Decision                                                                             | Alternative                                | Why                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **MongoDB (`mongodb-atlas-local`) for documents, vectors, keyword search, and jobs** | Postgres + pgvector + Redis                | Keeps one operational store with native `$vectorSearch`, `$search`, embedded message sources, and multi-document transactions for atomic swap/delete. Requires the `mongodb-atlas-local` image (or Atlas) and explicit application-level cascade deletion + index-lag hydration. |
| **`ScopedDb` wrapper + `SystemQueries` boundary**                                    | Raw `Db` passed to repositories            | MongoDB has no row-level security; `ScopedDb` injects `userId` into every filter and aggregation pipeline stage, and static tests verify no repository imports `Db`. Four pre-session/worker-queue queries live in `SystemQueries`.                                              |
| **Replace-on-upload atomic swap (`replacesDocumentId`)**                             | Multi-version document history             | Keeps the previous version live during ingestion/failure and atomically swaps in one transaction so old and new chunks are never simultaneously retrievable.                                                                                                                     |
| **Hard delete including citing assistant messages**                                  | Nullifying `sources` while keeping answers | Answers derived from a deleted document still leak its facts; deleting citing messages inside the same transaction removes derived content too.                                                                                                                                  |
| **Refuse-when-unsure gate + post-stream citation validation**                        | Returning best-effort ungrounded answers   | Enforces "no answer beats a wrong answer" by skipping the LLM below `MIN_SIMILARITY` (when no keyword hit exists) and stripping fabricated `[S#]` markers.                                                                                                                       |
| **Selective Gemini multimodal fallback capped per document**                         | Running OCR/vision on every page           | Reserves slower, rate-limited vision calls for scanned pages and high table-likelihood pages while keeping native text extraction fast.                                                                                                                                          |
| **`@node-rs/argon2` for password hashing**                                           | `node-argon2`                              | Prebuilt `musl` binaries run on `node:22-alpine` without adding `python3`/`make`/`g++` to the container image.                                                                                                                                                                   |

---

## 4. Mapping user needs to features and tests

| User need               | Implemented features                                                                                                                                                          | Verified by automated tests                                                                                                                                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trustworthy answers** | System prompt rules, `<source>` wrapping, `MIN_SIMILARITY` gate, `[S#]` validation, `NotFoundNotice`, `CitationDrawer`                                                        | [chat.test.ts](apps/api/src/test/chat.test.ts), [chunk.test.ts](apps/api/src/test/chunk.test.ts)                                                                                                                                                               |
| **Privacy**             | Argon2id + hashed opaque sessions, `Origin` check, `requireUser` from session only, `404` cross-tenant responses, `ScopedDb` wrapper                                          | [auth.test.ts](apps/api/src/test/auth.test.ts), [isolation-hardening.test.ts](apps/api/src/test/isolation-hardening.test.ts), [scoped-db.test.ts](apps/api/src/test/scoped-db.test.ts)                                                                         |
| **Versions**            | `replacesDocumentId`, `409` filename-match conflict dialog, live old version during processing/failure, atomic swap, SHA-256 dedup                                            | [versions-deletion.test.ts](apps/api/src/test/versions-deletion.test.ts), [ingestion.test.ts](apps/api/src/test/ingestion.test.ts)                                                                                                                             |
| **Long PDFs & tables**  | Per-page positioned extraction, table-likelihood scoring, `pdf-lib` + Gemini vision fallback, atomic/header-repeated table chunks, warnings, limits                           | [ingestion.test.ts](apps/api/src/test/ingestion.test.ts), [chunk.test.ts](apps/api/src/test/chunk.test.ts), [isolation-hardening.test.ts](apps/api/src/test/isolation-hardening.test.ts)                                                                       |
| **Untrusted content**   | Magic-byte/extension/size checks, random UUID storage keys, strict Zod schemas, tool-less LLM + `<source>` delimiting, `rehype-sanitize` (no images), CSP/Helmet, rate limits | [ingestion.test.ts](apps/api/src/test/ingestion.test.ts), [chat.test.ts](apps/api/src/test/chat.test.ts), [isolation-hardening.test.ts](apps/api/src/test/isolation-hardening.test.ts), [packages/shared/src/index.test.ts](packages/shared/src/index.test.ts) |
| **Deletion**            | Transactional removal of document, chunks, jobs, citing messages, `docScope` refs, stored file, and `DELETE /api/auth/account`                                                | [versions-deletion.test.ts](apps/api/src/test/versions-deletion.test.ts)                                                                                                                                                                                       |

---

## 5. Test and evaluation status

- **Automated tests (all passing against `mongodb/mongodb-atlas-local`, with mocked `EmbeddingProvider`, `VisionProvider`, and `ChatLlmProvider`):**
  - `@askmydocs/shared`: **6/6** passing (`packages/shared/src/index.test.ts`)
  - `@askmydocs/api`: **40/40** passing across 10 test files (`config`, `chunk`, `migrate`, `health`, `auth`, `ingestion`, `chat`, `versions-deletion`, `isolation-hardening`, `scoped-db`)
- **Live-provider evaluation set:** The manual 25-question live evaluation run against external documents (`PRD section 14`) has **not** been run in this workspace (requires a live `GEMINI_API_KEY`). `MIN_SIMILARITY=0.62` is therefore currently at its PRD starting default rather than empirically tuned on live embeddings.

---

## 6. What I chose not to build and why

### Explicitly out of scope for v1

- **Sharing or teams:** Doubles/multiplies the authorization surface and complicates privacy isolation guarantees.
- **Google Drive or external connectors:** Keeps ingestion scoped to explicit user-controlled uploads.
- **DOCX, PPTX, and spreadsheet ingestion:** PDF, TXT, and MD cover the core brief; additional formats can be added later behind the parser interface.
- **Multi-language OCR tuning and handwriting recognition:** Beyond the baseline vision fallback scope.
- **Billing, admin panel, email verification, password reset, and MFA:** Documented pre-launch blockers, intentionally omitted from v1.
- **Fine-tuning, autonomous agents, or model tool use:** Disabling tool use reduces prompt-injection blast radius.

### PRD items deferred / not covered by automated browser tests

- **S3-compatible object storage adapter:** The `StorageAdapter` interface is implemented in `apps/api/src/providers/storage.ts`, with only `LocalStorageAdapter` built for local volume runs.
- **Automated browser E2E tests (Playwright/Cypress):** Next.js routes, middleware, and React components are verified via TypeScript (`tsc --noEmit`), ESLint, `next build`, and API integration tests, without automated headless browser E2E specs.
- **Live 25-question evaluation harness:** Not yet executed against live Gemini APIs.

---

## 7. Biggest risks

- **Grounded hallucinations:** Even with inline `[S#]` citations, a model can misread a table cell or conflate two clauses; citations make errors verifiable, not impossible.
- **Prompt injection residual risk:** Delimiting `<source>` blocks, disabling model tools, and sanitizing Markdown reduce impact rather than eliminating adversarial text attempts.
- **Third-party data transmission & retention:** Uploaded text and flagged page images are sent to Google Gemini (embeddings, vision, query rewrite, and answers). On the Gemini API free tier, prompts and files may be used by Google per AI Studio's free-tier terms. Hard deletion removes local files and MongoDB records but cannot reach external backups or provider-side retention.
- **Search-index eventual consistency:** `chunks_vec` and `chunks_text` update asynchronously; ingestion probes the index before activation and retrieval re-hydrates winners from `chunks` with `{ userId, active: true }` and `status: 'ready'`.
- **Table/scan extraction quality:** Dense or degraded scans beyond `MAX_VISION_PAGES` or failed vision calls rely on warning badges rather than guaranteed extraction.
- **Threshold calibration:** `MIN_SIMILARITY=0.62` has not yet been calibrated against a live multi-document evaluation corpus.
- **Atlas Local dependency:** Running vector and keyword stages locally requires `mongodb/mongodb-atlas-local`; a plain MongoDB Community container will not execute `$vectorSearch` or `$search`.

---

## 8. How to run the tests

1. Ensure the MongoDB Atlas Local container is running:

   ```sh
   docker compose up -d db --wait
   ```

2. Run the full verification suite:

   ```sh
   npm run format:check
   npm run typecheck
   npm run lint
   npm run build
   npm test
   ```
