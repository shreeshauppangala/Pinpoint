# AI Log

Running record of places where the AI assistant made a mistake, how it was caught, and what changed.

## 1. Atlas Search stop-word matching bypassed the relevance gate

### The mistake

In Phase 3 (`apps/api/src/repositories/chunkRepository.ts`, prior to `cbdb2d9`), `keywordSearch` passed the raw user question directly into MongoDB Atlas `$search` (`text: { query, path: 'content' }`) without filtering English stop words, while `RetrievalService` allowed retrieval to pass the relevance gate whenever `hasKeywordHit` was true (`bestVectorScore < MIN_SIMILARITY && !hasKeywordHit`).

### How I caught it

Running `apps/api/src/test/chat.test.ts` against a live `mongodb/mongodb-atlas-local` container (`"trips the relevance gate on unsupported questions without calling the answer model"`): the unrelated question `"What is the capital of Mars?"` had a cosine vector score below `0.62`, yet `$search` matched stop words (`is`, `the`, `of`) in the sample lease PDF and invoked the answer LLM instead of tripping the gate.

### The fix

Added `extractKeywordQuery` in `apps/api/src/repositories/chunkRepository.ts` to strip punctuation, single-character tokens, and common English stop words before running `$search` (returning `[]` when no meaningful terms remain). Guarded by the integration test in `apps/api/src/test/chat.test.ts`.

### What I changed in my process or CLAUDE.md

Never rely on mocked search responses alone for hybrid retrieval gates — test `$vectorSearch` and `$search` together against real `mongodb/mongodb-atlas-local` with stop-word-heavy unanswerable questions.

---

## 2. MongoDB `undefined` serialization broke Zod response validation

### The mistake

In Phase 2 (`apps/api/src/db/client.ts` and `apps/api/src/services/documentService.ts`), optional fields on `DocumentDoc` (`statusDetail`, `pageCount`, `replacesId`) were inserted with `undefined` values without `ignoreUndefined: true` on `MongoClient`, causing the MongoDB driver to store `null` and `GET /api/documents/:id` to fail Zod `DocumentDetailResponseSchema.parse` with HTTP `500`.

### How I caught it

Running `apps/api/src/test/ingestion.test.ts` against real MongoDB: `POST /api/documents` passed (`202` from the in-memory object), while `GET /api/documents/:id` and duplicate-hash `POST /api/documents` failed with `500`.

### The fix

Enabled `ignoreUndefined: true` on `MongoClient` in `apps/api/src/db/client.ts` and normalized nullable optional fields (`?? undefined`) in `toDocumentPublic`.

### What I changed in my process or CLAUDE.md

Always test round-trip reads from MongoDB through the exact response Zod schemas rather than trusting create-time in-memory objects.

---

## 3. CI `typecheck` failed on a fresh clone because `@askmydocs/shared` had not emitted `dist/`

### The mistake

In Phase 0–4 (`package.json`, `.github/workflows/ci.yml`), `npm run typecheck` ran `tsc --noEmit` in `@askmydocs/shared` before `@askmydocs/api` and `@askmydocs/web`. On a clean CI checkout where `packages/shared/dist/` does not exist, `@askmydocs/api` failed with `TS2307: Cannot find module '@askmydocs/shared'`.

### How I caught it

GitHub Actions CI failed on the `Run npm run typecheck` step.

### The fix

Updated `typecheck` and `test` in `package.json` (`f4016a8`) to build `@askmydocs/shared` first, updated `.github/workflows/ci.yml` to run `format:check`, `build`, and `docker compose up -d db --wait` before `npm test`, and verified locally after deleting `packages/shared/dist`, `apps/api/dist`, and `apps/web/.next`.

### What I changed in my process or CLAUDE.md

Verify scripts from a clean state (`dist/` and `.next/` removed) rather than assuming prior local builds exist.
