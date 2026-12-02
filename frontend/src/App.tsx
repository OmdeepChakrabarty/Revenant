/**
 * App.tsx — the 3-pane workspace shell.
 *
 * Left: document graph (macro link traversal). Middle: immutable reader/editor.
 * Right: verified proof view (micro span bridges). Shared state lives here.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Xwrapper } from "react-xarrows";
import GraphView from "./GraphView";
import { ProofPane, ReaderPane, SpanBridges, buildCitationMap } from "./ReaderAndProof";
import type { AnswerSource } from "./ReaderAndProof";
import {
  activeDocuments,
  askQuestion,
  buildGraph,
  consumeStorageError,
  deleteDocumentPermanently,
  DEMO_ANSWER,
  editDoc,
  estimateStorageBytes,
  getVersionsForDoc,
  IMPORT_LIMITS,
  importDocuments,
  loadOrSeedStore,
  refreshAnswerStaleness,
  resetDemoData,
  saveAnswer,
  setDocStatus,
  setDocUseInQuestions,
  sourceAvailability,
} from "./xanadu";
import type { AIAnswerRecord, ImportInput, SpanAddress, TraversalHop, XanaduStore } from "./xanadu";

const DEFAULT_QUESTION = "Why does a Xanadu citation survive an edit?";
const PULSE_CLASS = "pulse-hit";

function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "request timed out";
  if (error instanceof Error) return error.message;
  return "unknown error";
}

function parseSpanId(spanId: string): { docId: string; docVersionId: string } | null {
  const match = /^(.*)@v(\d+):\d+-\d+$/.exec(spanId);
  if (!match) return null;
  return { docId: match[1], docVersionId: `${match[1]}@v${match[2]}` };
}

function pulseElement(element: Element | null) {
  const target = element as HTMLElement | null;
  if (!target) return;
  target.classList.remove(PULSE_CLASS);
  void target.offsetWidth; // restart the animation
  target.classList.add(PULSE_CLASS);
  window.setTimeout(() => target.classList.remove(PULSE_CLASS), 1300);
}

interface FocusRequest {
  target: "reader" | "proof";
  elementId: string;
  nonce: number;
}

type SourcesConfirm =
  | { kind: "delete"; docId: string; title: string; versions: number }
  | { kind: "reset" }
  | null;

function App() {
  const [store, setStore] = useState<XanaduStore | null>(null);
  const [activeDocId, setActiveDocId] = useState("doc_xanadu_overview");
  const [answer, setAnswer] = useState<AIAnswerRecord | null>(null);
  const [source, setSource] = useState<AnswerSource>("recorded");
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hop, setHop] = useState<TraversalHop | null>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [activeClaim, setActiveClaim] = useState<number | null>(null);
  const [requestedVersion, setRequestedVersion] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [importing, setImporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  const pinnedClaim = useRef<number | null>(null);
  const focusNonce = useRef(0);
  const dragDepth = useRef(0);

  const clearTimers = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  // Load the append-only store (seeded on first run).
  useEffect(() => {
    let alive = true;
    loadOrSeedStore()
      .then((loaded) => {
        if (!alive) return;
        setStore(loaded);
        const saved = loaded.aiAnswers[loaded.aiAnswers.length - 1] ?? null;
        if (saved) {
          const refreshed = refreshAnswerStaleness(saved, loaded);
          setAnswer(refreshed);
          setSource("recorded");
          const firstCited = refreshed.sentences.flatMap((s) => s.citedSpans)[0];
          if (firstCited) setActiveDocId(firstCited.docId);
        }
      })
      .catch(() => {
        if (alive) setError("Local storage is unavailable; the workspace could not be seeded.");
      });
    return () => {
      alive = false;
    };
  }, []);

  const activeDocs = useMemo(() => (store ? activeDocuments(store) : []), [store]);

  const applyStore = useCallback((next: XanaduStore) => {
    setStore(next);
    setAnswer((previous) => (previous ? refreshAnswerStaleness(previous, next) : previous));
    const failed = consumeStorageError();
    setStorageError(failed);
    if (failed) setNotice(failed);
  }, []);

  // Never leave the Reader pointed at a source that was removed or deleted.
  useEffect(() => {
    if (!store) return;
    const active = activeDocuments(store);
    if (active.length === 0) {
      if (activeDocId !== "") setActiveDocId("");
      return;
    }
    if (!active.some((doc) => doc.docId === activeDocId)) setActiveDocId(active[0].docId);
  }, [store, activeDocId]);

  /* --------------------------------------------------- evidence navigation */

  const requestFocus = useCallback((target: FocusRequest["target"], elementId: string) => {
    focusNonce.current += 1;
    setFocusRequest({ target, elementId, nonce: focusNonce.current });
  }, []);

  // Scroll the pane's own scroll container (never the page) once the target exists.
  useEffect(() => {
    if (!focusRequest) return;
    let cancelled = false;
    let attempts = 0;
    let timer = 0;
    let frame = 0;

    const scroll = () => {
      if (cancelled) return;
      const element = document.getElementById(focusRequest.elementId);
      if (!element) {
        if (attempts < 14) {
          attempts += 1;
          timer = window.setTimeout(scroll, 60);
        }
        return;
      }
      const container = document.getElementById(
        focusRequest.target === "reader" ? "reader-body" : "proof-body",
      );
      if (container && container.scrollHeight > container.clientHeight + 4) {
        const box = container.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const delta = rect.top - box.top - (container.clientHeight - rect.height) / 2;
        container.scrollTo({ top: container.scrollTop + delta, behavior: "smooth" });
      } else {
        element.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
      pulseElement(element);
      setFocusRequest(null);
    };

    frame = requestAnimationFrame(scroll);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [focusRequest]);

  const claimIndexBySpan = useMemo(() => {
    const map = new Map<string, number>();
    answer?.sentences.forEach((sentence) => {
      sentence.citedSpans.forEach((span) => {
        if (!map.has(span.spanId)) map.set(span.spanId, sentence.sentenceIndex);
      });
    });
    return map;
  }, [answer]);

  const activeClaimSpanIds = useMemo(() => {
    if (activeClaim === null || !answer) return [];
    const sentence = answer.sentences.find((item) => item.sentenceIndex === activeClaim);
    return sentence ? sentence.citedSpans.map((span) => span.spanId) : [];
  }, [activeClaim, answer]);

  const clearClaimFocus = useCallback(() => {
    pinnedClaim.current = null;
    setActiveClaim(null);
  }, []);

  const hoverClaim = useCallback((index: number | null) => {
    setActiveClaim(index === null ? pinnedClaim.current : index);
  }, []);

  const openDoc = useCallback(
    (docId: string) => {
      clearClaimFocus();
      setSelectedSpanId(null);
      setRequestedVersion(null);
      setActiveDocId(docId);
    },
    [clearClaimFocus],
  );

  const focusSpanInReader = useCallback(
    (span: SpanAddress) => {
      if (!store || sourceAvailability(store, span.docId) !== "active") return;
      setSelectedSpanId(span.spanId);
      setActiveDocId(span.docId);
      setRequestedVersion(span.docVersionId);
      requestFocus("reader", span.spanId);
    },
    [requestFocus, store],
  );

  const pinClaim = useCallback(
    (sentenceIndex: number) => {
      pinnedClaim.current = sentenceIndex;
      setActiveClaim(sentenceIndex);
      const sentence = answer?.sentences.find((item) => item.sentenceIndex === sentenceIndex);
      const span = sentence?.citedSpans[0];
      if (span) focusSpanInReader(span);
    },
    [answer, focusSpanInReader],
  );

  const selectSpan = useCallback(
    (spanId: string) => {
      setSelectedSpanId(spanId);
      const sentenceIndex = claimIndexBySpan.get(spanId);
      if (sentenceIndex === undefined) return;
      pinnedClaim.current = sentenceIndex;
      setActiveClaim(sentenceIndex);
      requestFocus("proof", `claim-${sentenceIndex}`);
    },
    [claimIndexBySpan, requestFocus],
  );

  const hoverSpan = useCallback(
    (spanId: string | null) => {
      if (spanId === null) {
        hoverClaim(null);
        return;
      }
      const sentenceIndex = claimIndexBySpan.get(spanId);
      if (sentenceIndex !== undefined) hoverClaim(sentenceIndex);
    },
    [claimIndexBySpan, hoverClaim],
  );

  const openHop = useCallback(
    (step: TraversalHop) => {
      clearClaimFocus();
      const parsed = parseSpanId(step.spanId);
      setActiveDocId(step.toDocId);
      setSelectedSpanId(step.spanId);
      setRequestedVersion(parsed?.docVersionId ?? null);
      requestFocus("reader", step.spanId);
    },
    [clearClaimFocus, requestFocus],
  );

  const replayDemo = useCallback(
    (message: string) => {
      clearTimers();
      const demo = store ? refreshAnswerStaleness(DEMO_ANSWER, store) : DEMO_ANSWER;
      setAnswer(demo);
      setSource("fallback");
      setError(message);
      setHop(null);
      const firstCited = demo.sentences.flatMap((s) => s.citedSpans)[0];
      if (firstCited) setActiveDocId(firstCited.docId);
      demo.traversal.forEach((step, index) => {
        timers.current.push(window.setTimeout(() => setHop(step), 450 + index * 520));
      });
    },
    [clearTimers, store],
  );

  const ask = useCallback(async () => {
    const text = question.trim();
    if (!store || !text || loading) return;
    setLoading(true);
    setError(null);
    setHop(null);
    setSelectedSpanId(null);
    clearClaimFocus();
    try {
      const result = await askQuestion({ question: text, store, onHop: (event) => setHop(event) });
      const refreshed = refreshAnswerStaleness(result, store);
      setStore((previous) => (previous ? saveAnswer(previous, refreshed) : previous));
      const failed = consumeStorageError();
      setStorageError(failed);
      if (failed) setNotice(failed);
      setAnswer(refreshed);
      setSource("live");
      const firstCited = refreshed.sentences.flatMap((s) => s.citedSpans)[0];
      if (firstCited) setActiveDocId(firstCited.docId);
    } catch (caught) {
      replayDemo(`Backend unavailable (${errorMessage(caught)}). Replaying the recorded demo answer.`);
    } finally {
      setLoading(false);
    }
  }, [clearClaimFocus, loading, question, replayDemo, store]);

  /** Re-animate the particles for the answer currently on screen. */
  const replayTraversal = useCallback(() => {
    if (!answer) return;
    clearTimers();
    setHop(null);
    answer.traversal.forEach((step, index) => {
      timers.current.push(window.setTimeout(() => setHop(step), 350 + index * 520));
    });
  }, [answer, clearTimers]);

  const runImport = useCallback(
    async (inputs: ImportInput[]) => {
      if (!store || inputs.length === 0 || importing) return;
      setImporting(true);
      setImportStatus("Reading…");
      setError(null);
      setNotice(null);
      try {
        const result = await importDocuments(store, inputs, (message) => setImportStatus(message));
        applyStore(result.store);
        if (result.errors.length > 0) setError(result.errors.join(" "));
        if (result.importedDocIds.length === 0) {
          setNotice("Nothing was imported. See the message above.");
          return;
        }
        setActiveDocId(result.importedDocIds[0]);
        setImportOpen(false);
        const docs = `${result.importedDocIds.length} document${result.importedDocIds.length === 1 ? "" : "s"}`;
        const links = result.linkCount > 0
          ? ` and ${result.linkCount} span link${result.linkCount === 1 ? "" : "s"}`
          : "";
        setNotice(`Imported ${docs}${links}. Ask a question to test them.`);
      } catch (caught) {
        setError(`Import failed: ${errorMessage(caught)}`);
      } finally {
        setImporting(false);
        setImportStatus("");
      }
    },
    [applyStore, importing, store],
  );

  const importFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      void runImport(files.map((file) => ({ name: file.name, file })));
    },
    [runImport],
  );

  const saveDocument = useCallback(
    async (docId: string, content: string) => {
      if (!store) return;
      const { store: next } = await editDoc(store, docId, content);
      applyStore(next);
    },
    [applyStore, store],
  );

  const toggleSourceUse = useCallback(
    (docId: string, use: boolean) => {
      if (!store) return;
      applyStore(setDocUseInQuestions(store, docId, use));
    },
    [applyStore, store],
  );

  const removeSource = useCallback(
    (docId: string) => {
      if (!store) return;
      applyStore(setDocStatus(store, docId, "removed"));
    },
    [applyStore, store],
  );

  const restoreSource = useCallback(
    (docId: string) => {
      if (!store) return;
      applyStore(setDocStatus(store, docId, "active"));
    },
    [applyStore, store],
  );

  const deleteSource = useCallback(
    (docId: string) => {
      if (!store) return;
      applyStore(deleteDocumentPermanently(store, docId));
    },
    [applyStore, store],
  );

  const resetSources = useCallback(async () => {
    if (!store) return;
    applyStore(await resetDemoData(store));
  }, [applyStore, store]);

  const openSource = useCallback(
    (docId: string) => {
      openDoc(docId);
      setSourcesOpen(false);
    },
    [openDoc],
  );

  const jumpToSource = useCallback(
    (span: SpanAddress) => {
      focusSpanInReader(span);
    },
    [focusSpanInReader],
  );

  const graph = useMemo(
    () => (store ? buildGraph(store) : { nodes: [], links: [] }),
    [store],
  );
  const citations = useMemo(() => buildCitationMap(answer, store), [answer, store]);

  const visibleSpanIds = useMemo(() => {
    if (!answer) return [];
    return [...citations.entries()]
      .filter(([, entry]) => entry.span.docId === activeDocId && entry.check.stalenessStatus !== "outdated")
      .map(([spanId]) => spanId);
  }, [answer, citations, activeDocId]);

  if (!store) {
    return (
      <div className="app">
        <div className="bento">
          <header className="tile tile-brand">
            <div className="brand">
              <h1>
                Xanadu <span>Resurrection</span>
              </h1>
              <p>Immutable I-Space · verifiable AI citations</p>
            </div>
          </header>
          <div className="tile tile-notice muted">{error ?? "Loading the docuverse…"}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="app"
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragActive(true);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragActive(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files || event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDragActive(false);
        importFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="bento">
        <header className="tile tile-brand">
          <div className="brand">
            <h1>
              Xanadu <span>Resurrection</span>
            </h1>
            <p>Immutable I-Space · span-addressed citations · ghost-claim verification</p>
          </div>
          <div className="brand-side">
            <div className="tile-actions">
              <button
                className="btn btn-sm"
                onClick={() => setSourcesOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={sourcesOpen}
                title="Exclude, remove, restore or delete sources"
              >
                Sources ({activeDocs.length})
              </button>
              <button
                className="btn btn-sm"
                onClick={() => setImportOpen(true)}
                title="Import PDF, Markdown or text — or drop files anywhere"
              >
                {importing ? "Importing…" : "Import"}
              </button>
            </div>
            <div className="stat-strip" title="Every edit appends a new immutable version">
              <div className="stat">
                <span className="stat-n">{activeDocs.length}</span>
                <span className="stat-k">sources</span>
              </div>
              <div className="stat">
                <span className="stat-n">{store.documentVersions.length}</span>
                <span className="stat-k">versions</span>
              </div>
              <div className="stat">
                <span className="stat-n">{store.spanLinks.length}</span>
                <span className="stat-k">spans</span>
              </div>
            </div>
          </div>
        </header>

        <form
          className="tile tile-ask"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          <div className="question-row">
            <input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={DEFAULT_QUESTION}
              aria-label="Question"
            />
            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading || !question.trim() || activeDocs.length === 0}
              title={activeDocs.length === 0 ? "Import a document or reset the demo data first" : undefined}
            >
              {loading ? "Tracing…" : "Ask the archive"}
            </button>
          </div>
        </form>

        {notice && <div className="tile tile-notice">{notice}</div>}

        <Xwrapper>
          <section className="pane tile tile-graph">
            <div className="pane-head">
              <h2>Link graph</h2>
              <button
                className="btn btn-sm"
                onClick={replayTraversal}
                disabled={!answer || answer.traversal.length === 0}
                title="Replay the particles for the last traversal"
              >
                Replay
              </button>
            </div>
            <div className="pane-body tight">
              <GraphView
                graph={graph}
                activeNodeId={activeDocId}
                hop={hop}
                onSelectNode={openDoc}
              />
              <p className="small muted" style={{ margin: 0 }}>
                Nodes are documents; edges are span links. Asking a question streams retrieval hops and
                fires a particle along each traversed link.
              </p>
              <div className="hop-list">
                {answer?.traversal.slice(0, 4).map((step) => (
                  <button
                    type="button"
                    key={`${step.step}-${step.spanId}`}
                    className="hop clickable"
                    onClick={() => openHop(step)}
                    title="Open this document at the cited span"
                  >
                    <b>{step.step}</b>
                    <span>{step.fromDocId.replace("doc_", "")}</span>
                    <span className="arrow">→</span>
                    <span>{step.toDocId.replace("doc_", "")}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <ReaderPane
            key={activeDocId}
            className="tile tile-reader"
            store={store}
            activeDocId={activeDocId}
            citations={citations}
            selectedSpanId={selectedSpanId}
            targetVersion={requestedVersion}
            activeClaimSpanIds={activeClaimSpanIds}
            onSelectDoc={openDoc}
            onSelectSpan={selectSpan}
            onHoverSpan={hoverSpan}
            onSave={saveDocument}
            onOpenImport={() => setImportOpen(true)}
            onResetDemoData={resetSources}
            importing={importing}
          />

          <ProofPane
            className="tile tile-proof"
            answer={answer}
            store={store}
            source={source}
            loading={loading}
            error={error}
            hop={hop}
            selectedSpanId={selectedSpanId}
            activeClaim={activeClaim}
            onHoverClaim={hoverClaim}
            onPinClaim={pinClaim}
            onSelectSpan={selectSpan}
            onJumpToSource={jumpToSource}
            onSelectHop={openHop}
            onReplay={replayTraversal}
            canReplay={!!answer && answer.traversal.length > 0}
          />

          <SpanBridges answer={answer} activeClaim={activeClaim} visibleSpanIds={visibleSpanIds} />
        </Xwrapper>
      </div>

      {importOpen && (
        <ImportPanel
          importing={importing}
          status={importStatus}
          onClose={() => setImportOpen(false)}
          onFiles={importFiles}
          onPaste={(title, text) => {
            void runImport([{ name: title || "Pasted text", title, text }]);
          }}
        />
      )}

      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          Drop PDF, Markdown or text to import
        </div>
      )}

      {sourcesOpen && (
        <SourcesPanel
          store={store}
          storageError={storageError}
          onClose={() => setSourcesOpen(false)}
          onOpenDoc={openSource}
          onToggleUse={toggleSourceUse}
          onRemove={removeSource}
          onRestore={restoreSource}
          onDelete={deleteSource}
          onReset={resetSources}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------- import */

interface ImportPanelProps {
  importing: boolean;
  status: string;
  onClose: () => void;
  onFiles: (files: File[]) => void;
  onPaste: (title: string, text: string) => void;
}

function ImportPanel({ importing, status, onClose, onFiles, onPaste }: ImportPanelProps) {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="import-scrim" role="presentation" onClick={onClose}>
      <div
        className="import-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Import documents"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sources-head" style={{ padding: "0 0 12px" }}>
          <div>
            <h2>Import documents</h2>
            <p className="small muted" style={{ margin: 0 }}>
              PDF, Markdown or plain text · several files at once
            </p>
          </div>
          <button className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          className={`drop-zone${dragging ? " over" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setDragging(false);
            const files = Array.from(event.dataTransfer.files ?? []);
            if (files.length > 0) onFiles(files);
          }}
        >
          <p style={{ margin: "0 0 10px" }}>Drop files here</p>
          <label className="btn btn-sm import-btn">
            Choose files
            <input
              type="file"
              multiple
              accept=".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain"
              disabled={importing}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (files.length > 0) onFiles(files);
              }}
            />
          </label>
          <p className="small muted" style={{ margin: "10px 0 0" }}>
            PDF up to {(IMPORT_LIMITS.pdfBytes / 1024 / 1024).toFixed(0)} MB ·{" "}
            {IMPORT_LIMITS.docChars.toLocaleString()} characters per document ·{" "}
            {IMPORT_LIMITS.totalChars.toLocaleString()} total
          </p>
        </div>

        {importing && (
          <p className="small muted pulsing" style={{ margin: "10px 0 0" }}>
            {status || "Importing…"}
          </p>
        )}

        <div className="divider" />

        <p className="section-title">Paste text</p>
        <input
          className="import-title"
          placeholder="Document title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-label="Pasted document title"
        />
        <textarea
          className="import-text"
          placeholder="Paste Markdown or plain text here…"
          value={text}
          onChange={(event) => setText(event.target.value)}
          spellCheck={false}
          aria-label="Pasted document text"
        />
        <div className="import-actions">
          <button
            className="btn btn-primary btn-sm"
            disabled={importing || !text.trim()}
            onClick={() => onPaste(title.trim() || "Pasted text", text)}
          >
            Import pasted text
          </button>
          {status && !importing && <span className="small muted">{status}</span>}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ sources */

interface SourcesPanelProps {
  store: XanaduStore;
  storageError: string | null;
  onClose: () => void;
  onOpenDoc: (docId: string) => void;
  onToggleUse: (docId: string, use: boolean) => void;
  onRemove: (docId: string) => void;
  onRestore: (docId: string) => void;
  onDelete: (docId: string) => void;
  onReset: () => void;
}

function docSizeKb(store: XanaduStore, docId: string): number {
  const bytes = getVersionsForDoc(store, docId).reduce(
    (sum, version) => sum + version.content.length * 2,
    0,
  );
  return Math.max(0.1, Math.round((bytes / 1024) * 10) / 10);
}

function SourcesPanel({
  store,
  storageError,
  onClose,
  onOpenDoc,
  onToggleUse,
  onRemove,
  onRestore,
  onDelete,
  onReset,
}: SourcesPanelProps) {
  const [confirm, setConfirm] = useState<SourcesConfirm>(null);
  const active = store.documents.filter((doc) => doc.status !== "removed");
  const removed = store.documents.filter((doc) => doc.status === "removed");
  const usedBytes = estimateStorageBytes(store);
  const usedMb = usedBytes / (1024 * 1024);
  const quotaPct = Math.min(100, (usedBytes / (5 * 1024 * 1024)) * 100);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (confirm) setConfirm(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm, onClose]);

  return (
    <div className="sources-scrim" role="presentation" onClick={onClose}>
      <div
        className="sources-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Sources"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sources-head">
          <div>
            <h2>Sources</h2>
            <p className="small muted" style={{ margin: 0 }}>
              {active.length} active · {removed.length} removed
            </p>
          </div>
          <button className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="sources-body">
          {storageError && <div className="error-box">{storageError}</div>}
          <div className="storage-line">
            <span className="small muted">
              Storage: {usedMb < 0.01 ? "<0.01" : usedMb.toFixed(2)} MB of about 5 MB
            </span>
            <span className="storage-bar" aria-hidden="true">
              <span style={{ width: `${quotaPct}%` }} />
            </span>
          </div>

          <p className="section-title">Active sources</p>
          {active.length === 0 ? (
            <div className="empty">No active sources yet. Import a document or reset the demo data.</div>
          ) : (
            active.map((doc) => {
              const versions = getVersionsForDoc(store, doc.docId).length;
              const excluded = doc.useInQuestions === false;
              return (
                <div key={doc.docId} className={`source-row${excluded ? " off" : ""}`}>
                  <div className="source-main">
                    <span className="source-title">{doc.title}</span>
                    <span className="source-meta">
                      {versions} version{versions === 1 ? "" : "s"} · {docSizeKb(store, doc.docId)} KB ·{" "}
                      {excluded ? "excluded from questions" : "active"}
                    </span>
                  </div>
                  <div className="source-actions">
                    <label className="check" title="Excluded sources are not sent to /ask">
                      <input
                        type="checkbox"
                        checked={!excluded}
                        onChange={(event) => onToggleUse(doc.docId, event.target.checked)}
                      />
                      Use in questions
                    </label>
                    <button className="btn btn-sm" onClick={() => onOpenDoc(doc.docId)}>
                      Open
                    </button>
                    <button className="btn btn-sm" onClick={() => onRemove(doc.docId)}>
                      Remove
                    </button>
                  </div>
                </div>
              );
            })
          )}

          <p className="section-title" style={{ marginTop: 18 }}>
            Removed · {removed.length}
          </p>
          {removed.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>
              Nothing removed. Removed sources are hidden from the graph, the Reader and questions, but
              their history is kept.
            </p>
          ) : (
            removed.map((doc) => {
              const versions = getVersionsForDoc(store, doc.docId).length;
              return (
                <div key={doc.docId} className="source-row removed">
                  <div className="source-main">
                    <span className="source-title">{doc.title}</span>
                    <span className="source-meta">
                      {versions} version{versions === 1 ? "" : "s"} · {docSizeKb(store, doc.docId)} KB ·
                      removed
                    </span>
                  </div>
                  <div className="source-actions">
                    <button className="btn btn-sm" onClick={() => onRestore(doc.docId)}>
                      Restore
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() =>
                        setConfirm({
                          kind: "delete",
                          docId: doc.docId,
                          title: doc.title,
                          versions,
                        })
                      }
                    >
                      Delete permanently
                    </button>
                  </div>
                </div>
              );
            })
          )}

          <div className="divider" />
          <button className="btn btn-sm" onClick={() => setConfirm({ kind: "reset" })}>
            Reset demo data
          </button>
        </div>

        {confirm && (
          <div className="confirm-layer">
            <div className="confirm-box" role="alertdialog" aria-modal="true" aria-label="Confirm">
              <p className="confirm-title">
                {confirm.kind === "delete" ? "Delete source permanently?" : "Reset demo data?"}
              </p>
              <p className="small muted" style={{ marginTop: 0 }}>
                {confirm.kind === "delete"
                  ? `“${confirm.title}”, its ${confirm.versions} version${confirm.versions === 1 ? "" : "s"} and every link touching it will be erased. Saved answers keep their quote text but will report “Source deleted”.`
                  : "The archive returns to the 5 seed documents and their links. Imported documents are dropped. Saved answers are kept."}
              </p>
              <div className="confirm-actions">
                <button className="btn btn-sm" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    if (confirm.kind === "delete") onDelete(confirm.docId);
                    else void onReset();
                    setConfirm(null);
                  }}
                >
                  {confirm.kind === "delete" ? "Delete permanently" : "Reset demo data"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
