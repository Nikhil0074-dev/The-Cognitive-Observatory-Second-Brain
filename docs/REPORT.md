# Project report: The Cognitive Observatory (second-brain search and mind-map system)

*Draft for a final-year project or thesis. Everything about the system and its measured behaviour is taken from this repository and `docs/verification.md`. Sections marked **[you]** need your own work or judgement; the references are well-known foundational papers cited from memory: **check every reference detail (venue, year, pages) before submission.***

## Abstract
Knowledge workers accumulate notes in many tools that store but do not connect them, and keyword search fails when the exact words are forgotten. This project builds a personal knowledge system that ingests notes from files and services, splits them into chunks, embeds them as vectors, links similar notes in a graph, clusters them into topics, and presents the result as an interactive map with search by meaning and a question-answering assistant that cites its sources. It supports team workspaces with roles. The system is a NestJS backend over Postgres, Qdrant, Neo4j and Redis with a React frontend. Core behaviour was verified end to end against real Postgres, Redis and Qdrant; search latency met the 100 ms target at the 95th percentile on a single shared core with 2,000 notes; the interface passes an automated accessibility audit. Graph features, live third-party integrations and retrieval quality with real embeddings were not verified, and an evaluation protocol for the latter is proposed.

## 1. Introduction
**Problem.** Notes in separate tools cannot be searched together, relationships across domains stay hidden, and large collections become unnavigable lists. **Objectives.** (1) unify ingestion across sources; (2) search by meaning rather than keywords; (3) expose relationships as a graph and a map; (4) answer questions from the user's own notes with citations; (5) discover hidden links, contradictions and emerging topics; (6) be safe to share (authentication, isolation, privacy). **Contributions.** A working end-to-end implementation (about 1597 lines of backend TypeScript, 882 lines of frontend, 128 lines of unit tests and 347 lines of test and benchmark scripts); a measured evaluation of its pipeline; a list of defects found by testing; and an honest account of what remains unverified.

## 2. Background and related work **[you: expand with your own survey]**
- Retrieval-augmented generation grounds a language model in retrieved passages (Lewis et al., 2020).
- Dense retrieval with sentence embeddings (Reimers and Gurevych, 2019; BGE models, Xiao et al., 2023) finds semantically similar text; approximate nearest-neighbour search uses HNSW graphs (Malkov and Yashunin, 2020). Lexical ranking such as BM25 (Robertson and Zaragoza, 2009) remains strong for exact terms.
- Rank fusion combines rankings without calibrating scores; reciprocal rank fusion (Cormack, Clarke and Buettcher, 2009) is the method used here.
- Community detection by modularity optimisation (Blondel et al., 2008, "Louvain") groups nodes of a similarity graph without a preset count; PageRank (Page et al., 1998) measures node importance.
- Topic modelling with class-based TF-IDF over clusters (Grootendorst, 2022, BERTopic) inspired the topic keywords; this system uses the c-TF-IDF step only, not the UMAP/HDBSCAN stages.
- One-time passwords: HOTP (RFC 4226) and TOTP (RFC 6238).
- Comparable products: Obsidian (manual links), Notion (databases), and assistants over personal notes. **[you: compare features and positioning properly.]**

## 3. Requirements and status
| Requirement (from the specification) | Status | Verification |
|---|---|---|
| FR1 multi-source ingestion | Markdown, text, PDF (with OCR), DOCX, images, Obsidian vault, Notion, GitHub, Google Drive, OneNote, Zotero. Not built: Logseq, Roam, EPUB, HTML, Dropbox, OneDrive, Mendeley, arXiv, GitLab, YouTube/audio, Raindrop, Pocket | files, Obsidian vault live; GitHub, Drive, OneNote, Zotero against mock servers; Notion unverified |
| FR2 embedding engine | OpenAI, any OpenAI-compatible local server, offline hash embedder; queue with retries; version tracking and reindex. Not built: LLM topic-boundary chunking, cost tracking | hash and compatible provider live; OpenAI and real BGE unverified |
| FR3 vector search | Semantic, hybrid (rank fusion), similar notes, source filter. Not built: date, tag, project, author filters | live |
| FR4 knowledge graph | similarity edges, wikilink references, user-accepted edges, LLM contradiction/support edges, concept nodes. Only Note and Concept node types | syntax checked; behaviour unverified (CI job written, never run) |
| FR5 visualizer | network, cluster, timeline, node map (React Flow), 3D universe; search highlight, relationship filters, keyboard and pinch. Not built: node dragging, expand/collapse, lasso select | rendering checked in a browser; frame rates not measured |
| FR6 discovery | hidden links, c-TF-IDF topics, emerging-topic detection (not BERTopic itself) | topics live; hidden links need Neo4j |
| FR7 gap detection, FR9 idea generation | LLM based | unverified (need an API key) |
| FR8 RAG assistant | retrieval, graph context, citations, extractive fallback without a key | fallback live; LLM answers unverified |
| Security (spec part L) | JWT with refresh rotation, MFA, encryption at rest, RLS-equivalent workspace scoping, audit log, rate limits, erasure. Not built: Vault, WAF, Prometheus | live |

## 4. System design
**Architecture.** See `docs/architecture.md` for the data-flow diagram and the file-to-feature table. One NestJS application (auth, ingestion, embeddings, search, graph, assistant, audit, workspaces) with BullMQ workers; Postgres holds users, notes, chunks, clusters and the audit log; Qdrant holds one vector per chunk; Neo4j holds the graph; Redis holds the queues.
**Chunking.** Headings start a new chunk; paragraphs are packed to 200-500 estimated tokens with a 50-token overlap; very long paragraphs are split at sentence boundaries.
**Hybrid search.** Two ranked lists (vector similarity over chunks grouped by note, and Postgres full-text rank over a stored `tsvector`) are fused with weighted reciprocal-rank fusion: score(d) = w_v/(60+rank_v(d)) + w_k/(60+rank_k(d)), with weights 0.7 and 0.3.
**Graph construction.** After a note is embedded, its mean chunk vector is matched against other notes; neighbours above a threshold become RELATED_TO edges. Markdown wikilinks become REFERENCES edges. Optional LLM classification adds CONTRADICTS or SUPPORTS edges.
**Clustering and topics.** k-means (k about the square root of n/2, capped at 12) or Louvain over a top-8 nearest-neighbour graph; each cluster is described by class-based TF-IDF keywords; a topic is flagged emerging when it is mostly recent and clearly more recent than the workspace as a whole.
**Assistant.** Retrieve with hybrid search, add graph neighbours and known contradictions, build a prompt with the notes in delimited tags, require inline numbered citations, return only cited sources.
**Security design.** Short-lived access tokens, rotating refresh tokens with reuse detection, per-request role lookup, TOTP MFA with single-use recovery codes, AES-256-GCM for stored secrets, content-free audit log, ownership checks before any destructive operation, rate limits, dependency audit gate in CI.

## 5. Evaluation
### 5.1 Functional verification
Unit tests (128 lines: chunking, clustering, PageRank, Louvain, TOTP against the RFC 6238 test vectors, recovery codes, Obsidian parsing, topics, roles, connectors). API suites against real Postgres, Redis and Qdrant: `smoke.sh`, `smoke-team.sh` (49 checks of roles, invites, revocation, transfer, deletion), plus ad-hoc suites for uploads, OCR, vault import, GitHub/Drive/Zotero/OneNote against mock servers, token refresh, account erasure and embedding-model changes. A browser audit covers accessibility, keyboard navigation, pinch zoom and phone layout. Testing found and fixed defects including a cross-workspace vector deletion, triple re-embedding on retries, shared rate limits behind a proxy, a Docker build that would have failed, and unreadable PDFs with the first library (full list in `docs/verification.md`).
### 5.2 Performance
Environment: 1 vCPU, 4 GB RAM, all services on one machine, hash embedder, 2,000 synthetic notes. p95 latency: semantic about 70 ms, hybrid about 68 ms, similar-notes about 65 ms (target under 100 ms). Pipeline indexing about 100 notes/s. Louvain rebuild about 3 s (83 s before batching the neighbour queries). Layout simulation: 4.4 ms per frame at 1,000 nodes, 33 ms at 5,000, 54 ms at 10,000. Not measured: drawing time and real frame rates, 3D performance, indexing with real embedding services.
### 5.3 Retrieval quality **[you: not yet done]**
The hash embedder is lexical, so no retrieval-quality claim can be made. Proposed protocol: (1) assemble a labelled corpus (for example 300-1,000 of your own notes, or a public set such as a few thousand Wikipedia articles) and 50-100 queries with relevant notes marked by hand; (2) compare BM25 only, vectors only (OpenAI embedding, BGE via the local server, optionally the hash embedder as a lower bound), and hybrid fusion with weights 0.5/0.7/0.9; (3) report nDCG@10, recall@10 and MRR with confidence intervals (bootstrap over queries); (4) compare Louvain and k-means clusters against hand-assigned topics with adjusted Rand index; (5) for the assistant, grade a sample of answers for correctness and citation support. This is what turns "it works" into a research result.
### 5.4 User study **[you: not yet done]**
Suggested design: 8-12 participants find answers in a prepared note collection with the system versus their usual tool; measure time to find and success rate; collect a usability questionnaire (for example SUS). Obtain ethics approval if required by your institution.

## 6. Limitations and threats to validity
Synthetic data and a single small machine; lexical embedder only; integrations tested against mocks; no Neo4j run; LLM-dependent features untested; code size is small (compact, dense), so treat it as a foundation; the accessibility audit is automated and partial; no real-device or screen-reader testing; the "emerging topic" and "hidden link" heuristics are not validated against human judgement.

## 7. Future work
Run the CI integration job and fix findings; the retrieval and user studies above; real browser frame-rate measurements and level-of-detail rendering for large maps; BERTopic proper or an equivalent validated topic method; invite emails and note authorship; more connectors; deployment hardening (secrets management, WAF, monitoring).

## 8. Conclusion
The project delivers a working, tested pipeline from messy notes to a searchable, explorable and shareable knowledge map, with measured performance within its latency target on modest hardware. Its main open questions are empirical: how good retrieval is with real embeddings, and whether the discovery features agree with human judgement. The evaluation plan above addresses them.

## References (verify details before submission)
- Blondel, V. D., Guillaume, J.-L., Lambiotte, R., Lefebvre, E. (2008). Fast unfolding of communities in large networks. *Journal of Statistical Mechanics: Theory and Experiment*.
- Cormack, G. V., Clarke, C. L. A., Buettcher, S. (2009). Reciprocal rank fusion outperforms Condorcet and individual rank learning methods. *SIGIR*.
- Grootendorst, M. (2022). BERTopic: Neural topic modeling with a class-based TF-IDF procedure. arXiv:2203.05794.
- Lewis, P. et al. (2020). Retrieval-augmented generation for knowledge-intensive NLP tasks. *NeurIPS*.
- Malkov, Y. A., Yashunin, D. A. (2020). Efficient and robust approximate nearest neighbor search using hierarchical navigable small world graphs. *IEEE TPAMI* (arXiv 2016).
- Page, L., Brin, S., Motwani, R., Winograd, T. (1998). The PageRank citation ranking: bringing order to the web. Stanford technical report.
- Reimers, N., Gurevych, I. (2019). Sentence-BERT: Sentence embeddings using Siamese BERT-networks. *EMNLP*.
- Robertson, S., Zaragoza, H. (2009). The probabilistic relevance framework: BM25 and beyond. *Foundations and Trends in Information Retrieval*.
- Xiao, S. et al. (2023). C-Pack: Packaged resources to advance general Chinese embedding (BGE models). arXiv:2309.07597.
- M'Raihi, D. et al. (2005). HOTP: An HMAC-based one-time password algorithm. RFC 4226. M'Raihi, D. et al. (2011). TOTP: Time-based one-time password algorithm. RFC 6238.
