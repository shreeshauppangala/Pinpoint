# Architectural Decisions

Running log of trade-offs and deviations made during implementation.

## 2026-12-10: Use `@node-rs/argon2` for Argon2id password hashing

- **Choice:** `@node-rs/argon2` with `Algorithm.Argon2id` (`2`).
- **Alternative:** `argon2` (`node-argon2`), which can require `python3`, `make`, and `g++` via `node-gyp` on `node:22-alpine` (`musl`).
- **Why:** `@node-rs/argon2` ships prebuilt `linux-x64-musl` and `linux-arm64-musl` binaries, avoiding native build toolchains in the Docker image while providing standard Argon2id hashing.

## 2026-12-10: Origin check enforcement on non-GET requests

- **Choice:** Validate `Origin` (and `Referer` fallback) against `WEB_ORIGIN` on every non-GET/HEAD/OPTIONS request; in `production`, reject cookie-bearing mutations that omit both `Origin` and `Referer`.
- **Alternative:** Unconditionally reject every non-GET request lacking an `Origin` header in all environments.
- **Why:** Browsers always send `Origin` on cross-origin and same-origin mutations; allowing omitted `Origin` in non-production when no mismatched header is sent keeps CLI/Supertest harnesses clean while still rejecting forged or missing origins in production.

## 2026-12-10: Store extracted page text on `documents.pages`

- **Choice:** Store extracted per-page text (`pages: [{ page, text }]`) on the `documents` collection (excluded from `list`/`findById` projections and returned only by `GET /api/documents/:id/pages/:n`).
- **Alternative:** Create a separate `document_pages` collection or reconstruct page text from overlapping `chunks`.
- **Why:** Reconstructing from chunks introduces overlap artifacts and loses skipped content; keeping `pages` on `documents` avoids a separate collection to cascade-delete and fits comfortably under MongoDB's 16 MB BSON limit given the 200-page cap.

## 2026-12-10: Isolate pre-auth and worker-claim queries in `SystemQueries`

- **Choice:** Restrict all repositories in `apps/api/src/repositories/` to `ScopedDbContext` (`ScopedDb` bound to `userId`), and isolate the four pre-session / cross-user worker-queue queries (`findUserByEmailForAuth`, `findActiveSessionByTokenHash`, `claimNextJob`, `sweepExpiredLeases`) in `apps/api/src/db/systemQueries.ts`.
- **Alternative:** Allow `Db` injection into `UserRepository`, `SessionRepository`, and `JobRepository`.
- **Why:** Removing raw `Db` imports from every repository file lets static tests enforce `ScopedDb` usage across the entire repository layer without exceptions.

## 2026-12-10: Migrate LLM, vision, and embeddings to Google Gemini (`@google/genai`)

- **Choice:** Replace `@anthropic-ai/sdk` and `openai` with `@google/genai` (`GeminiLlmProvider` and `GeminiEmbeddingProvider`), defaulting to `gemini-3.5-flash` (answer & PDF vision, with `thinkingBudget: 0`), `gemini-3.5-flash-lite` (query rewrite & transient fallback), and `gemini-embedding-001` with `outputDimensionality: 1536` and L2 normalization.
- **Alternative:** Keep separate OpenAI + Anthropic paid APIs or switch vector index dimensions to `768`/`3072`.
- **Why:** Allows running the entire stack on Google AI Studio's free tier with a single `GEMINI_API_KEY`, while keeping `EMBEDDING_DIMS=1536` compatible with the existing MongoDB Atlas Vector Search `chunks_vec` index definition.
