# Project: AskMyDocs (chat with your documents, RAG)

Read docs/PRD.md and docs/ARCHITECTURE.md before changing anything. They are the source of truth. If you want to deviate, say so and explain why before editing.

## Stack

TypeScript everywhere. apps/web: Next.js App Router + Tailwind. apps/api: Express 5 + zod + the official MongoDB driver. MongoDB 8 with Atlas Vector Search and Atlas Search (mongodb-atlas-local in Docker). Jobs are a Mongo collection with leases. Vitest + Supertest for tests. packages/shared holds zod schemas and API types used by both apps.

## Non-negotiable rules

1. Tenant isolation: every repository function takes userId as its first argument and every query and aggregation pipeline on user-owned collections filters on it in the same query. Never take userId from the request body, params or query. Only req.userId from the session.
2. Another user's resource returns 404, never 403.
3. Retrieval filters by userId inside the $vectorSearch and $search stages (declared as filter fields in the indexes), then hydrates winners from the collection with userId and active filters, because search indexes are eventually consistent. Never filter after retrieval.
4. Document text is untrusted. Always wrap it in delimited source blocks. The answer model gets no tools.
5. Answers need validated citations. Strip markers that do not map to retrieved sources. If nothing valid remains, return the not-found message.
6. Delete means delete: file, chunks, embeddings, sources, and the assistant messages that cited it, inside one transaction plus file removal.
7. Never log document text, questions, answers, cookies or keys. Never commit secrets.
8. Routes stay thin. Logic lives in services. Database access lives only in repositories.
9. All external input is validated with zod. No any types. No silent catches. Reject objects and arrays where a string is expected, so operator keys like $ne can never reach a query.

## Workflow

- Work in small commits with clear messages (feat, fix, test, docs, refactor).
- Write or update tests with every behaviour change. Run npm test and npm run lint before saying a task is done.
- Do not mark something complete if a test for it does not exist.
- Do not add dependencies without saying why.
- When unsure about a requirement, check the PRD section, then ask. Do not guess.

## Commands

npm run dev (all apps) | npm test | npm run lint | npm run db:migrate | docker compose up --build

## Definition of done for any task

Behaviour matches the PRD acceptance criteria, tests pass, no isolation gaps (check that the new query or pipeline has a userId filter), and docs/DECISIONS.md is updated if a trade-off was made.
