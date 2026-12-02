# Xanadu Resurrection

**An immutable, span-addressed archive for AI answers — every generated sentence is verified against the source characters it cites, ghost claims are named, and citations drift visibly when a source is edited.**

![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Python-009688?logo=fastapi&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-d97706)

> Built for **Kiroween 2026** (Resurrection). Ted Nelson's Xanadu promised that a quotation is a pointer to permanent characters, not a copy. This prototype applies that promise to language models: it keeps every document version in the browser, addresses quotes as half-open character ranges, and proves (or refutes) every sentence of an AI answer against the archive.

---

## Key Features

- **Live claim verification.** The backend wraps retrieved spans as `[SPAN docId@vN:start-end]…[/SPAN]`, demands `<cite span="…">` tags from the model, then checks each sentence: the cited span must exist in the retrieved set, the quote must still appear verbatim in the document, and at least 30% of the sentence's content words must come from the cited text. Citations naming spans the model was never given are dropped outright.
- **Answer-level verdict tracking.** The Proof pane summarises every answer as **Verified**, **Contains ghost claims**, or **Outdated**, with a live count of supported / ghost / outdated sentences.
- **Citation drift detection on edit.** Every edit appends a new immutable version plus a SHA-256 hash. `checkSpanStaleness()` remaps the old offsets through `diff-match-patch` (`diff_main` + `diff_xIndex`), falls back to a fuzzy `TextQuoteSelector` (32-char prefix/suffix) when the offsets shift, and flags the claim **outdated** if the quoted text was actually mutated, removed, or its source deleted.
- **Ghost claim highlighting.** Unsupported sentences are not faded into the background — they get a red rail, full contrast and a "Ghost claim" flag, so the failure is the first thing a reader sees.
- **Interactive source inspection.** Click a claim to highlight its span in the Reader; hover a sentence to light the matching `<mark>`; "Show source" reveals the exact quote inside ~80 characters of real context; "Jump to source" scrolls the reader pane to that version, even an older one.
- **Animated link traversal.** Asking a question streams SSE `hop` events from the backend. Each hop fires a particle along the traversed edge in the force-directed graph, and `react-xarrows` draws a bridge from the answer sentence to the source passage on screen.
- **Append-only I-Space.** Documents, versions, span links and saved answers live in `localStorage` under `xanadu:v1`. Editing never mutates history — the only destructive path is a user-confirmed "Delete permanently".
- **Import and Demo mode.** Drop PDF / Markdown / text files (PDF text extracted page by page with pdf.js, headers/footers stripped), or paste text; `[[wikilinks]]`, `#^block-id` and heading fragments are turned into span links. If the backend is unreachable or slow, a recorded demo answer replays with a visible **Demo** badge.

---

## Architecture & Tech Stack

```text
┌──────────────────────────── Browser (all state, localStorage) ────────────────────────────┐
│                                                                                       │
│  App.tsx ── 3-pane shell ── shared state (store, answer, hops, focus)                  │
│     │                                                                                 │
│     ├── GraphView.tsx        react-force-graph-2d   macro: document link graph           │
│     ├── ReaderAndProof.tsx   Reader pane (versions, <mark> spans, inline editor)          │
│     │                        Proof pane (claims, verdict, Then vs. Now diff)             │
│     │                        SpanBridges  react-xarrows   micro: claim → source           │
│     └── xanadu.ts            types · append-only store · staleness · SSE client · import  │
│                                                                                       │
└───────────────────────────────┬───────────────────────────────────────────────────────┘
                                │ POST /ask  (fetch + ReadableStream, SSE)
                                ▼
┌──────────────────────── Stateless FastAPI backend (no database) ────────────────────────┐
│  app.py         POST /ask  → event: hop … then event: answer | error                   │
│                 GET  /health                                                            │
│  xanadu.py      span building, span-id parsing, BFS link-graph walk, overlap scoring     │
│  provenance.py  Gemini REST call (httpx) · <cite> prompt · GHOST_MODE=simple verifier     │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

| Layer | What it does | Key files |
| :-- | :-- | :-- |
| **Frontend** | React 19 + TypeScript + Vite. No state library: a single append-only store is passed down. | `frontend/src/App.tsx`, `GraphView.tsx`, `ReaderAndProof.tsx`, `xanadu.ts` |
| **Staleness** | `diff-match-patch-typescript` offset remapping, then a re-implemented Hypothesis `TextQuoteSelector` fallback. | `frontend/src/xanadu.ts` |
| **Visualisation** | `react-force-graph-2d` for hops; `react-xarrows` for claim↔span bridges. | `GraphView.tsx`, `ReaderAndProof.tsx` |
| **API** | FastAPI with exactly two routes and permissive CORS driven by `ALLOWED_ORIGIN`. | `backend/app.py` |
| **Retrieval** | Token overlap picks a start document, then breadth-first walk (2 hops, max 6 spans) over the request's link graph. | `backend/xanadu.py` |
| **Verification** | `httpx` REST call to Gemini, deterministic `GHOST_MODE=simple` sentence checker, no ML model installed. | `backend/provenance.py` |

**Span addressing.** Every quote is a half-open, 0-based, version-pinned range:

```text
doc_transclusion@v1:412-560          spanId
exact   "Because the address is pinned to a version, …"
prefix  32 chars before start (fallback anchor)
suffix  32 chars after end   (fallback anchor)
```

Because the address carries the version, a quotation can never silently change. Because it carries context, it can still be found after the document is edited.

---

## Project Structure

```text
xanadu-resurrection/
├── AGENTS.md                 # Non-negotiable project rules (immutability, span format, 7-file cap)
├── COMPONENTS.md             # Third-party licence ledger and reused-algorithm disclosure
├── LICENSE                   # MIT
├── .kiro/                    # Kiro workspace folder (tracked, never gitignored)
├── backend/                  # Stateless FastAPI service, deployed as its own Vercel project
│   ├── requirements.txt      # fastapi, pydantic, httpx, uvicorn
│   ├── app.py                # POST /ask (SSE) + GET /health + CORS; Pydantic contracts
│   ├── xanadu.py             # Pure span + link-graph helpers (no I/O)
│   └── provenance.py         # AI Proof Engine: prompt, LLM call, fake mode, verifier
└── frontend/                 # Vite + React + TypeScript, its own Vercel project
    ├── package.json          # scripts: dev, build, preview, typecheck
    ├── vite.config.ts        # dev server on port 5173, dist output
    ├── tsconfig.json         # strict mode
    ├── index.html            # Bento shell layout + full design-token stylesheet
    └── src/
        ├── App.tsx           # 3-pane workspace shell, shared state, import/sources dialogs
        ├── xanadu.ts         # Types, append-only store, seed docs, staleness, SSE client, importers
        ├── GraphView.tsx     # ForceGraph2D hop animation and active-node halo
        └── ReaderAndProof.tsx# Reader, Proof pane, verdict, Then-vs-Now diff, Xarrow bridges
```

---

## Getting Started (Local Setup)

### Prerequisites

- **Python 3.11+**
- **Node.js 20+** with npm
- No database, no Docker, no API key required for the offline demo.

### 1. Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app:app --reload --port 8000
```

Health check: <http://localhost:8000/health> returns `{"ok": true}`.

Skip the LLM entirely with fake mode — it returns a fixed answer containing one cited (supported) and one uncited (ghost) sentence:

```bash
LLM_MODE=fake uvicorn app:app --reload --port 8000
```

Backend environment variables:

| Variable | Default | Purpose |
| :-- | :-- | :-- |
| `LLM_MODE` | `live` | `live` calls the LLM; `fake` returns the deterministic two-sentence answer. With `live` and no key, `/ask` streams an `error` event. |
| `LLM_API_KEY` | — | Free-tier Gemini key, sent as `x-goog-api-key`. Required in `live` mode. |
| `LLM_MODEL` | `gemini-2.5-flash` | Model used in `backend/provenance.py`. |
| `GHOST_MODE` | `simple` | The deterministic verifier (the only mode implemented). |
| `ALLOWED_ORIGIN` | `http://localhost:5173` | Comma-separated CORS allow-list. |

### 2. Frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open <http://localhost:5173>. The frontend reads the backend base URL from `VITE_API_URL` (default `http://localhost:8000`); to point it elsewhere:

```bash
VITE_API_URL=http://localhost:8000 npm run dev
```

Type-check and production build:

```bash
cd frontend
npm run typecheck
npm run build
```

> **Note:** the backend must be run from inside `backend/` (`uvicorn app:app`) so its sibling modules `xanadu.py` and `provenance.py` import correctly. The Vite worker used by pdf.js is resolved through `pdfjs-dist/build/pdf.worker.min.mjs?url`, so PDF import works without extra configuration.

---

## How to Use / Demo Walkthrough

1. **Start in the seeded docuverse.** The store seeds five documents that quote each other (Xanadu overview, Nelson 1981, transclusion, web critique, ghost claims) and one recorded demo answer. The graph shows 5 nodes and the span links between them.
2. **Load an answer.** The Proof pane opens with the demo answer: sentence cards show **supported** and **ghost claim** flags, and the verdict line reads *Contains ghost claims* with a supported / ghost / outdated count.
3. **Inspect citations.** Click a claim — the Reader jumps to its cited passage and the matching `<mark>` pulses. Expand **Show source** to read the exact quote with ~80 characters of surrounding context, then press **Jump to source**. The `react-xarrows` bridge draws from the sentence to the passage.
4. **Ask a live question.** Type a question (default: *"Why does a Xanadu citation survive an edit?"*) and press **Ask the archive**. The backend streams `hop` events; particles fire along each traversed edge in the graph and the hop list fills in step by step.
5. **Edit a source and watch the verdict flip.** Select the document cited by a supported claim, change its text in the inline editor, and press save. The edit **appends v2** (v1 stays intact) and the claim immediately flips to **Outdated** — the verdict pill turns amber and the **Then vs. Now** disclosure shows a word-level diff of what changed.
6. **Test drift without breaking the quote.** Add text *around* a cited passage rather than inside it: `diff-match-patch` remaps the offsets and the claim stays **fresh**, proving the span follows its characters.
7. **Break provenance.** In the Sources drawer, soft-remove a cited document — its claims drop out of the graph and the Reader, and the answer reports **Source removed**. Deleted sources show **Source deleted**, and the jump button explains why it is disabled.
8. **Replay without a backend.** Stop the FastAPI server and ask again: the client times out and replays the recorded demo answer with a **Demo · backend unreachable** badge, so the whole flow still demonstrates.

### API quick test

With `LLM_MODE=fake` running, this two-document, one-link request starts in `a` (its link target is reachable) and returns two `hop` events followed by an `answer` containing both a `"supported"` and an `"unsupported"` sentence:

```bash
curl -N -X POST http://localhost:8000/ask \
  -H 'Content-Type: application/json' \
  -d '{
    "question": "Why is a quotation a pointer to the original characters?",
    "documents": [
      {"docId": "a", "title": "Overview", "version": 1,
       "content": "Nothing is copied and nothing is deleted; a quotation is a pointer to the original characters."},
      {"docId": "b", "title": "Transclusion", "version": 1,
       "content": "Transclusion means including one document inside another by reference rather than by copy."}
    ],
    "links": [{
      "linkId": "link_1", "linkType": "transclusion",
      "fromDocVersionId": "a@v1", "fromStart": 0, "fromEnd": 9,
      "toDocVersionId": "b@v1", "toStart": 0, "toEnd": 90,
      "exactQuote": "Transclusion means including one document inside another by reference rather than by copy.",
      "prefix": "", "suffix": ""
    }]
  }'
```

---

## Scope & Credits

The app is deliberately small: 3 Python files and 4 TypeScript files, a stateless backend with no database or disk writes, and all state in the browser. Reused libraries and adapted algorithms are disclosed in [COMPONENTS.md](./COMPONENTS.md). Licensed under [MIT](./LICENSE).
