# Architecture

## Data flow
```mermaid
flowchart LR
  S[Upload / Notion / GitHub] --> I[Ingestion service]
  I -->|checksum changed| N[(Postgres: notes)]
  N --> Q[[BullMQ embed queue]]
  Q --> C[Chunking 200-500 tok]
  C --> E[Embedder: OpenAI or hash]
  E --> V[(Qdrant: chunk vectors)]
  E --> CH[(Postgres: chunks + FTS)]
  V --> G[Graph builder]
  G --> NEO[(Neo4j: Note, RELATED_TO, CONTRADICTS)]
  V --> CL[Clustering: k-means / Louvain]
  CL --> N
```
Query path: question -> embedding -> Qdrant top-k (+ Postgres full-text, fused with RRF) -> Neo4j neighbours and contradictions -> prompt with delimited notes -> answer with [n] citations.

## Stores
| Store | Holds |
|---|---|
| Postgres | users, workspaces, sources (encrypted tokens), notes, chunks, clusters, audit log, note_links (wikilinks) |
| Qdrant | one vector per chunk with workspace/source/note payload (cosine, HNSW) |
| Neo4j | Note/Concept nodes, RELATED_TO / CONTRADICTS / SUPPORTS / MENTIONS / REFERENCES edges |
| Redis | BullMQ queues: embedding jobs, scheduled source sync |

## Design decisions
- Modular monolith (one NestJS app) plus optional LLM calls; no microservices.
- Every query is scoped by workspace id from the JWT; ownership is checked before any vector/graph deletion.
- Embedding model/dimension is recorded; a mismatch is detected at boot and fixed with `reindex:all`.
- The graph layer degrades gracefully: if Neo4j is down, ingestion, search, clustering and chat still work.

## File to feature map
| File | Holds | Feature | Verification |
|---|---|---|---|
| `src/auth/auth.ts` | users, bcrypt hashes, access-JWT claims (sub, workspace, token version), hashed refresh tokens, MFA state, workspace membership lookup | Register/login, 15-min JWT + rotating refresh tokens with reuse detection, logout / sign out everywhere, TOTP MFA + recovery codes, login lockout, role enforcement on every request | live |
| `src/roles.ts` | role levels, `@Role()` metadata | Owner / editor / viewer permission model | unit + live |
| `src/workspaces.ts` | workspaces, members, pending invites, active workspace | Team workspaces: create, switch, invite by email (applied on registration), change roles, remove/leave, transfer ownership, delete | live (49 API checks in `scripts/smoke-team.sh`, UI flows in a browser) |
| `src/auth/totp.ts` | base32 secret, 30 s step counter | RFC 6238 TOTP generate/verify with replay protection | unit (RFC vectors) + live |
| `src/auth/recovery.ts` | 8 one-time codes, HMAC hashes | MFA recovery codes | unit + live |
| `src/crypto.ts` | AES-256-GCM key from ENCRYPT_KEY | Encryption of source tokens and MFA secrets | live |
| `src/ingestion/ingestion.ts` | note text, checksum, source ref, encrypted tokens | Upload (md/txt/pdf/docx), Obsidian vault zip import, Notion + GitHub sync, incremental updates, delete | md/txt/pdf/docx + GitHub (mock) live; Notion unverified |
| `src/ingestion/scheduler.ts` | BullMQ repeatable job | Auto-sync of connected sources (default 6 h) | live |
| `src/ingestion/connectors.ts` | OAuth state JWTs, encrypted refresh tokens / API keys, Drive file lists, Zotero items, OneNote pages | Google Drive, Zotero and OneNote (Microsoft Graph, rotating refresh tokens) sync | logic live against local mock servers; real Google/Microsoft/Zotero unverified |
| `src/ingestion/sync.ts` | source type to sync function, status and last_error | Single entry point for all source syncs (manual and scheduled) | live |
| `src/ingestion/controller.ts` | upload, sources, notes, settings routes | HTTP routes for ingestion and sources | live |
| `src/embeddings/chunking.ts` | paragraph units, token estimate, overlap | Structure-aware chunking, 200-500 tokens, 50 overlap | unit + live |
| `src/embeddings/embedder.ts` | texts to vectors, model/dim/version, query/doc prefixes | OpenAI, any OpenAI-compatible local server (BGE via Hugging Face TEI, Ollama, vLLM...) or the offline hash embedder; version tracking | hash live; compatible provider live against a mock server; OpenAI and a real BGE server unverified |
| `src/embeddings/embed.queue.ts` | BullMQ queue, retries, chunk rows | Batch embedding pipeline, retries with backoff, orphan-vector guard | live |
| `src/search/vector.store.ts` | Qdrant collection, payload filters | Vector storage/search, dimension guard, workspace-scoped deletes | live |
| `src/search/search.ts` | vector hits + Postgres full-text hits | Semantic, hybrid (weighted RRF) and similar-note search | live |
| `src/graph/graph.ts` | Neo4j nodes/edges, cluster rows | RELATED_TO edges, k-means + Louvain clustering, PageRank, network API, accepted edges | clustering live; Neo4j parts unverified |
| `src/graph/math.ts` | vectors, edge lists | k-means++, PageRank, Louvain (pure functions) | unit |
| `src/graph/topics.ts` | per-cluster term counts | c-TF-IDF topic keywords and emerging-topic detection (not BERTopic itself: no UMAP/HDBSCAN) | unit + live |
| `scripts/smoke-graph.sh` / `.github/workflows/ci.yml` | API calls against a running stack; CI service containers incl. Neo4j | Graph assertions (edges, clusters, accepted edges, REFERENCES, deletion cleanup in Neo4j) run in CI next to `smoke.sh` and `smoke-team.sh` | Part A live; Part B and the CI job never executed |
| `scripts/bench.py` / `scripts/bench-layout.mjs` | synthetic notes, timings | Indexing throughput, search latency percentiles, cluster rebuild time; force-layout cost per tick | live (1 vCPU sandbox, hash embedder) |
| `scripts/a11y-audit.py` / `frontend/src/a11y.ts` | axe-core results in a headless browser / keyboard-activation helper | Accessibility and phone-layout audit; keyboard-operable lists, tabs and dialog | live (0 violations on the audited screens) |
| `src/graph/neo4j.ts / llm.ts` | Bolt driver / Anthropic API client | Graph access, LLM labels and edge classification | unverified |
| `src/assistant/assistant.ts` | retrieved notes, graph context, prompt | RAG chat with citations, summarize, gaps, ideas, concepts | chat fallback + degraded paths live; LLM paths unverified |
| `src/audit.ts` | audit_log rows (no content) | Audit trail, GET /audit, account erasure | live |
| `src/db.ts / db/init.sql` | Postgres schema and idempotent migrations | Users, workspaces, sources, notes, chunks, clusters, audit | live |
| `src/main.ts` | helmet, rate limiter, CORS, audit middleware | Hardening: 100 req/min/IP, closed CORS by default | live |
| `src/scripts/reindex-all.ts` | collection recreate + re-embed | Re-index after changing embedding model/dimension | live |
| `frontend/src/Graph.tsx` | canvas, d3-force simulation, transforms | Network / Cluster / Timeline views, synaptic pulse, hulls | screenshots (demo + real data) |
| `frontend/src/Universe.tsx` | Three.js InstancedMesh, halos, orbit controls | 3D Universe view | screenshots (demo data) |
| `frontend/src/Flow.tsx` | React Flow nodes/edges, static force layout, cluster colours | Node Map view (structured, draggable, minimap) | screenshots on demo data (60 nodes); capped at 250 nodes |
| `frontend/src/App.tsx` | app state, search, discoveries strip, login | Observatory layout, semantic search UI, Discoveries | live against real backend |
| `frontend/src/Ask.tsx` | chat messages, citations | Ask-your-notes assistant UI | demo data |
| `frontend/src/Lab.tsx` | ideas, gaps, concepts cards | Ideas / Gaps / Concepts tabs | demo data |
| `frontend/src/Settings.tsx` | settings, sources, audit, MFA, deletion | Settings panel (sync, re-index, MFA, delete account) | demo data; API calls tested separately |
| `frontend/src/api.ts / demo.ts` | HTTP client / seeded demo dataset | Real API client; VITE_DEMO=true mode used for screenshots | live + demo |

## API
| Method | Path | Auth | Defined in |
|---|---|---|---|
| DELETE | `/api/account` | JWT | `src/audit.ts` |
| POST | `/api/assistant/chat` | JWT | `src/assistant/assistant.ts` |
| POST | `/api/assistant/summarize` | JWT | `src/assistant/assistant.ts` |
| GET | `/api/audit` | JWT | `src/audit.ts` |
| POST | `/api/auth/login` | public | `src/auth/auth.ts` |
| POST | `/api/auth/logout` | public | `src/auth/auth.ts` |
| POST | `/api/auth/logout-all` | JWT | `src/auth/auth.ts` |
| POST | `/api/auth/mfa/disable` | JWT | `src/auth/auth.ts` |
| POST | `/api/auth/mfa/enable` | JWT | `src/auth/auth.ts` |
| POST | `/api/auth/mfa/recovery` | JWT | `src/auth/auth.ts` |
| POST | `/api/auth/mfa/setup` | JWT | `src/auth/auth.ts` |
| POST | `/api/auth/refresh` | public | `src/auth/auth.ts` |
| POST | `/api/auth/register` | public | `src/auth/auth.ts` |
| POST | `/api/graph/analyze-pair` | JWT | `src/graph/graph.ts` |
| GET | `/api/graph/clusters` | JWT | `src/graph/graph.ts` |
| POST | `/api/graph/clusters/rebuild` | JWT | `src/graph/graph.ts` |
| POST | `/api/graph/edges` | JWT | `src/graph/graph.ts` |
| POST | `/api/graph/edges/rebuild` | JWT | `src/graph/graph.ts` |
| GET | `/api/graph/neighbors/:id` | JWT | `src/graph/graph.ts` |
| GET | `/api/graph/network` | JWT | `src/graph/graph.ts` |
| GET | `/api/graph/relationships` | JWT | `src/graph/graph.ts` |
| GET | `/api/graph/topics` | JWT | `src/graph/graph.ts` |
| GET | `/api/insights` | JWT | `src/assistant/assistant.ts` |
| GET | `/api/insights/concepts` | JWT | `src/assistant/assistant.ts` |
| POST | `/api/insights/concepts/extract` | JWT | `src/assistant/assistant.ts` |
| POST | `/api/insights/gaps` | JWT | `src/assistant/assistant.ts` |
| POST | `/api/insights/ideas` | JWT | `src/assistant/assistant.ts` |
| GET | `/api/notes` | JWT | `src/ingestion/controller.ts` |
| DELETE | `/api/notes/:id` | JWT | `src/ingestion/controller.ts` |
| GET | `/api/notes/:id` | JWT | `src/ingestion/controller.ts` |
| POST | `/api/notes/reindex` | JWT | `src/ingestion/controller.ts` |
| POST | `/api/notes/upload` | JWT | `src/ingestion/controller.ts` |
| POST | `/api/search/hybrid` | JWT | `src/search/search.ts` |
| POST | `/api/search/semantic` | JWT | `src/search/search.ts` |
| POST | `/api/search/similar-notes` | JWT | `src/search/search.ts` |
| GET | `/api/settings` | JWT | `src/ingestion/controller.ts` |
| GET | `/api/sources` | JWT | `src/ingestion/controller.ts` |
| POST | `/api/sources/:id/sync` | JWT | `src/ingestion/controller.ts` |
| GET | `/api/sources/drive/auth-url` | JWT | `src/ingestion/connectors.ts` |
| GET | `/api/sources/drive/callback` | public | `src/ingestion/connectors.ts` |
| POST | `/api/sources/github` | JWT | `src/ingestion/controller.ts` |
| POST | `/api/sources/notion` | JWT | `src/ingestion/controller.ts` |
| GET | `/api/sources/onenote/auth-url` | JWT | `src/ingestion/connectors.ts` |
| GET | `/api/sources/onenote/callback` | public | `src/ingestion/connectors.ts` |
| POST | `/api/sources/zotero` | JWT | `src/ingestion/controller.ts` |
| GET | `/api/workspaces` | JWT | `src/workspaces.ts` |
| POST | `/api/workspaces` | JWT | `src/workspaces.ts` |
| DELETE | `/api/workspaces/:id` | JWT | `src/workspaces.ts` |
| PATCH | `/api/workspaces/:id` | JWT | `src/workspaces.ts` |
| DELETE | `/api/workspaces/:id/invites/:email` | JWT | `src/workspaces.ts` |
| GET | `/api/workspaces/:id/members` | JWT | `src/workspaces.ts` |
| POST | `/api/workspaces/:id/members` | JWT | `src/workspaces.ts` |
| DELETE | `/api/workspaces/:id/members/:uid` | JWT | `src/workspaces.ts` |
| PATCH | `/api/workspaces/:id/members/:uid` | JWT | `src/workspaces.ts` |
| POST | `/api/workspaces/:id/switch` | JWT | `src/workspaces.ts` |
| POST | `/api/workspaces/:id/transfer` | JWT | `src/workspaces.ts` |
