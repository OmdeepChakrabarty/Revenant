/**
 * ReaderAndProof.tsx — Features 1, 2 and 4 (micro view).
 *
 * ReaderPane: immutable version history + inline "Save as v+1" editor, with
 * every cited span highlighted as a <mark id={spanId}>.
 * ProofPane: sentence-level grounded claims, high-contrast Ghost Claims and the
 * scoped "Then vs. Now" diff once a cited source has moved on.
 * SpanBridges: react-xarrows bridge for the single active claim.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import Xarrow, { useXarrow } from "react-xarrows";
import {
  activeDocuments,
  checkSpanStaleness,
  diffSegments,
  getLatestVersion,
  getVersion,
  getVersionsForDoc,
  sourceAvailability,
} from "./xanadu";
import type { AIAnswerRecord, DiffSegment, SpanAddress, StaleCheck, TraversalHop, XanaduStore } from "./xanadu";

export type AnswerSource = "recorded" | "live" | "fallback";

export interface CitedSpanEntry {
  span: SpanAddress;
  check: StaleCheck;
}

interface ReaderPaneProps {
  className?: string;
  store: XanaduStore;
  activeDocId: string;
  citations: Map<string, CitedSpanEntry>;
  selectedSpanId: string | null;
  /** Doc version the last jump pointed at, so a citation can open its own vN. */
  targetVersion: string | null;
  activeClaimSpanIds: string[];
  onSelectDoc: (docId: string) => void;
  onSelectSpan: (spanId: string) => void;
  onHoverSpan: (spanId: string | null) => void;
  onSave: (docId: string, content: string) => Promise<void>;
  onOpenImport: () => void;
  onResetDemoData: () => void;
  importing: boolean;
}

interface MarkRange {
  spanId: string;
  start: number;
  end: number;
  /** The quote is gone; this range shows where it stood before the edit. */
  drift?: boolean;
}

interface MarkHandlers {
  selectedSpanId: string | null;
  activeSpanIds: Set<string>;
  dimOthers: boolean;
  onSelectSpan: (spanId: string) => void;
  onHoverSpan: (spanId: string | null) => void;
}

function renderWithMarks(content: string, marks: MarkRange[], handlers: MarkHandlers) {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  const sorted = [...marks].sort((a, b) => a.start - b.start);
  sorted.forEach((mark, index) => {
    if (mark.start < cursor || mark.end > content.length || mark.start >= mark.end) return;
    if (mark.start > cursor) nodes.push(content.slice(cursor, mark.start));
    const active = handlers.activeSpanIds.has(mark.spanId);
    const dimmed = handlers.dimOthers && !active;
    const drift = !!mark.drift;
    nodes.push(
      <mark
        key={`${mark.spanId}-${index}`}
        id={mark.spanId}
        tabIndex={0}
        role="button"
        aria-label={
          drift
            ? `Changed passage ${mark.spanId}. The quoted text no longer matches this document. Show the claim it supported.`
            : `Cited span ${mark.spanId}. Show the claim it supports.`
        }
        className={[
          drift ? "drift" : "",
          active ? "active" : "",
          dimmed ? "dim" : "",
          handlers.selectedSpanId === mark.spanId ? "selected" : "",
        ]
          .filter(Boolean)
          .join(" ") || undefined}
        title={drift ? `${mark.spanId} · changed after this citation was written` : mark.spanId}
        onClick={() => handlers.onSelectSpan(mark.spanId)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          handlers.onSelectSpan(mark.spanId);
        }}
        onMouseEnter={() => handlers.onHoverSpan(mark.spanId)}
        onMouseLeave={() => handlers.onHoverSpan(null)}
        onFocus={() => handlers.onHoverSpan(mark.spanId)}
        onBlur={() => handlers.onHoverSpan(null)}
      >
        {content.slice(mark.start, mark.end)}
      </mark>,
    );
    cursor = mark.end;
  });
  if (cursor < content.length) nodes.push(content.slice(cursor));
  return nodes;
}

/** Clip long unchanged equal segments around edits so long papers stay scannable in Then vs. Now. */
function scopeDiffSegments(segments: DiffSegment[], contextChars = 160): DiffSegment[] {
  const hasChange = segments.some((s) => s.op !== "eq");
  if (!hasChange) return segments;
  return segments.map((segment, idx) => {
    if (segment.op !== "eq" || segment.text.length <= contextChars * 2 + 40) return segment;
    const isFirst = idx === 0;
    const isLast = idx === segments.length - 1;
    if (isFirst) {
      return { op: "eq", text: `…${segment.text.slice(-contextChars)}` };
    }
    if (isLast) {
      return { op: "eq", text: `${segment.text.slice(0, contextChars)}…` };
    }
    return {
      op: "eq",
      text: `${segment.text.slice(0, contextChars)}\n[…]\n${segment.text.slice(-contextChars)}`,
    };
  });
}

function scopeBeforeContent(content: string, segments: DiffSegment[], contextChars = 160): string {
  if (content.length <= 700) return content;
  const firstEq = segments[0]?.op === "eq" ? segments[0].text.length : 0;
  const start = Math.max(0, firstEq - contextChars);
  const lastEq = segments[segments.length - 1]?.op === "eq" ? segments[segments.length - 1].text.length : 0;
  const end = Math.min(content.length, content.length - Math.max(0, lastEq - contextChars));
  const prefix = start > 0 ? "…" : "";
  const suffix = end < content.length ? "…" : "";
  return `${prefix}${content.slice(start, end)}${suffix}`;
}

export function ReaderPane({
  className,
  store,
  activeDocId,
  citations,
  selectedSpanId,
  targetVersion,
  activeClaimSpanIds,
  onSelectDoc,
  onSelectSpan,
  onHoverSpan,
  onSave,
  onOpenImport,
  onResetDemoData,
  importing,
}: ReaderPaneProps) {
  const activeDocs = useMemo(() => activeDocuments(store), [store]);
  const versions = useMemo(() => getVersionsForDoc(store, activeDocId), [store, activeDocId]);
  const latest = versions[versions.length - 1];
  const [viewVersion, setViewVersion] = useState(latest?.version ?? 1);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latest?.content ?? "");
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);

  useEffect(() => {
    if (!latest) return;
    setViewVersion(latest.version);
    if (!editing) setDraft(latest.content);
  }, [latest, editing]);

  useEffect(() => {
    if (savedVersion === null) return;
    const timer = window.setTimeout(() => setSavedVersion(null), 3200);
    return () => window.clearTimeout(timer);
  }, [savedVersion]);

  // A jump from a claim may point at an older version: open exactly that one.
  useEffect(() => {
    if (!targetVersion) return;
    const match = versions.find((version) => version.docVersionId === targetVersion);
    if (match) setViewVersion(match.version);
  }, [targetVersion, versions]);

  const viewing = versions.find((v) => v.version === viewVersion) ?? latest;
  const citingSpans = [...citations.values()].filter((entry) => entry.span.docId === activeDocId);

  const marks: MarkRange[] = citingSpans.flatMap((entry) => {
    if (!viewing) return [];
    if (viewing.version !== latest?.version) {
      // Historical view: show the mark exactly where it was addressed.
      if (entry.span.docVersionId !== viewing.docVersionId) return [];
      return [{ spanId: entry.span.spanId, start: entry.span.start, end: entry.span.end }];
    }
    // Latest view: follow the remapped offsets, unless the text mutated.
    if (entry.check.stalenessStatus === "outdated") {
      // The quote is gone, but where it stood is still the evidence: mark it.
      const start = Math.min(Math.max(entry.check.newStart, 0), viewing.content.length);
      const end = Math.min(Math.max(entry.check.newEnd, start), viewing.content.length);
      if (end <= start) return [];
      return [{ spanId: entry.span.spanId, start, end, drift: true }];
    }
    return [{ spanId: entry.span.spanId, start: entry.check.newStart, end: entry.check.newEnd }];
  });

  const showingLatest = !!viewing && viewing.version === latest?.version;
  const driftCount = showingLatest
    ? citingSpans.filter((entry) => entry.check.stalenessStatus === "outdated").length
    : 0;

  const activeSpanIds = useMemo(() => new Set(activeClaimSpanIds), [activeClaimSpanIds]);
  const activeClaim = activeClaimSpanIds.length > 0 ? activeClaimSpanIds : null;

  const save = async () => {
    if (!latest || saving) return;
    setSaving(true);
    try {
      const nextVersion = latest.version + 1;
      await onSave(activeDocId, draft);
      setEditing(false);
      setSavedVersion(nextVersion);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={className ? `pane ${className}` : "pane"}>
      <div className="pane-head">
        <h2>Reader · I-Space</h2>
        <span className="mono muted">
          {versions.length} immutable version{versions.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="pane-body" id="reader-body">
        {activeDocs.length > 0 && (
          <>
            <div className="doc-list">
              {activeDocs.map((doc) => (
                <button
                  key={doc.docId}
                  className={`doc-item${doc.docId === activeDocId ? " active" : ""}${doc.useInQuestions === false ? " off" : ""}`}
                  onClick={() => onSelectDoc(doc.docId)}
                  title={doc.useInQuestions === false ? "Excluded from questions" : undefined}
                >
                  <span className="t">{doc.title}</span>
                  <span className="m">
                    {doc.docId} · v{doc.latestVersion}
                    {doc.useInQuestions === false ? " · excluded" : ""}
                  </span>
                </button>
              ))}
            </div>

            <div className="divider" />
          </>
        )}

        {activeDocs.length === 0 ? (
          <div className="empty source-empty">
            <p style={{ margin: "0 0 10px" }}>The archive has no active sources.</p>
            <div className="empty-actions">
              <button className="btn btn-sm" onClick={onOpenImport}>
                {importing ? "Importing…" : "Import documents"}
              </button>
              <button className="btn btn-sm" onClick={onResetDemoData}>
                Reset demo data
              </button>
            </div>
          </div>
        ) : !viewing ? (
          <div className="empty">Select a document to read it.</div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 160 }}>
                <h3 className="doc-title">{store.documents.find((d) => d.docId === activeDocId)?.title}</h3>
                <div className="doc-meta-row">
                  <span className="mono muted">{viewing.docVersionId}</span>
                  {citingSpans.length > 0 && (
                    <button
                      type="button"
                      className="reverse-index-btn"
                      onClick={() => onSelectSpan(citingSpans[0].span.spanId)}
                      title="Jump to the first claim in the Proof pane citing this document"
                    >
                      Cited by {citingSpans.length} span{citingSpans.length === 1 ? "" : "s"} →
                    </button>
                  )}
                </div>
              </div>
              {!editing && latest && (
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setDraft(latest.content);
                    setEditing(true);
                  }}
                >
                  {showingLatest ? "Edit" : `Edit latest (v${latest.version})`}
                </button>
              )}
            </div>

            <div className="version-strip">
              {versions.map((version) => (
                <button
                  key={version.docVersionId}
                  className={`btn btn-sm${version.version === viewVersion ? " btn-active" : ""}`}
                  onClick={() => setViewVersion(version.version)}
                  title={version.contentHash}
                >
                  v{version.version}
                </button>
              ))}
              {viewVersion !== latest?.version && (
                <>
                  <span className="badge badge-demo">read-only history</span>
                  {latest && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setViewVersion(latest.version)}
                    >
                      Latest (v{latest.version})
                    </button>
                  )}
                </>
              )}
              {savedVersion !== null && (
                <span className="save-flash" role="status">
                  Appended v{savedVersion}
                </span>
              )}
            </div>

            {!editing && marks.length > 0 && (
              <div className="reader-legend">
                <span>
                  <span className="legend-swatch" aria-hidden="true" />
                  Highlighted spans are live character addresses — click any span to inspect its claim
                </span>
              </div>
            )}

            {!editing && driftCount > 0 && (
              <p className="drift-note">
                <mark className="drift">changed</mark>{" · "}
                {driftCount === 1
                  ? "1 cited passage no longer matches the quoted text"
                  : `${driftCount} cited passages no longer match the quoted text`}
                {". The answer is outdated."}
              </p>
            )}

            {editing ? (
              <>
                <textarea
                  className="editor"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  spellCheck={false}
                  aria-label="Document editor"
                />
                <div className="editor-actions">
                  <button className="btn btn-primary" onClick={save} disabled={saving || draft === latest?.content}>
                    {saving ? "Appending…" : `Save as v${(latest?.version ?? 1) + 1}`}
                  </button>
                  <button className="btn" onClick={() => setEditing(false)} disabled={saving}>
                    Cancel
                  </button>
                  <span className="small muted">
                    {citingSpans.length > 0
                      ? "Tip: edit a highlighted passage to trigger citation drift."
                      : "History is append-only; nothing is overwritten."}
                  </span>
                </div>
              </>
            ) : (
              <div className="doc-text">
                {renderWithMarks(viewing.content, marks, {
                  selectedSpanId,
                  activeSpanIds,
                  dimOthers: !!activeClaim,
                  onSelectSpan,
                  onHoverSpan,
                })}
              </div>
            )}

            <div className="divider" />
            <p className="section-title">Provenance</p>
            <div className="small muted">
              SHA-256 · <span className="mono">{viewing.contentHash.slice(0, 24)}…</span>
              <br />
              parent · <span className="mono">{viewing.parentVersionId ?? "genesis (v1)"}</span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/* --------------------------------------------------------------- proof */

interface ProofPaneProps {
  className?: string;
  answer: AIAnswerRecord | null;
  store: XanaduStore;
  source: AnswerSource;
  loading: boolean;
  error: string | null;
  hop: TraversalHop | null;
  selectedSpanId: string | null;
  activeClaim: number | null;
  onHoverClaim: (sentenceIndex: number | null) => void;
  onPinClaim: (sentenceIndex: number) => void;
  onSelectSpan: (spanId: string) => void;
  onJumpToSource: (span: SpanAddress) => void;
  onRetryAsk?: () => void;
  onReplayDemo?: () => void;
}

function statusLabel(sentence: AIAnswerRecord["sentences"][number]): string {
  if (sentence.stalenessStatus === "outdated") return "outdated";
  if (sentence.groundingStatus === "unsupported") return "ghost claim";
  return "supported";
}

const CONTEXT_CHARS = 80;

/** Inline evidence: the exact quote inside ~80 chars of source context. */
function SourcePreview({
  span,
  store,
  onJump,
}: {
  span: SpanAddress;
  store: XanaduStore;
  onJump: (span: SpanAddress) => void;
}) {
  const availability = sourceAvailability(store, span.docId);
  const gone = availability !== "active";
  const version = getVersion(store, span.docVersionId);
  const content = version?.content ?? "";
  const before = content.slice(Math.max(0, span.start - CONTEXT_CHARS), span.start);
  const exact = content.slice(span.start, span.end) || span.exact;
  const after = content.slice(span.end, Math.min(content.length, span.end + CONTEXT_CHARS));
  const title = store.documents.find((doc) => doc.docId === span.docId)?.title ?? span.docId;
  const jumpTitle = gone
    ? availability === "removed"
      ? "This source was removed. Restore it to jump."
      : "This source was deleted permanently."
    : "Jump to this passage in the Reader";

  return (
    <div className={`source-preview${gone ? " gone" : ""}`}>
      <div className="source-preview-head">
        <span className="source-preview-title">{title}</span>
        <span className="cite-token" title={span.spanId}>
          {span.spanId.split(":")[0].split("@")[1] ?? `v${span.version}`}:{span.start}-{span.end}
        </span>
      </div>
      <p className="source-context">
        {before && <span className="ctx">…{before}</span>}
        <mark>{exact}</mark>
        {after && <span className="ctx">{after}…</span>}
      </p>
      <div className="claim-source-row">
        <span className="jump-wrap" title={jumpTitle}>
          <button
            type="button"
            className="btn btn-sm jump-btn"
            disabled={gone}
            aria-label={jumpTitle}
            onClick={() => onJump(span)}
          >
            Jump to source →
          </button>
        </span>
      </div>
    </div>
  );
}

export function ProofPane({
  className,
  answer,
  store,
  source,
  loading,
  error,
  hop,
  selectedSpanId,
  activeClaim,
  onHoverClaim,
  onPinClaim,
  onSelectSpan,
  onJumpToSource,
  onRetryAsk,
  onReplayDemo,
}: ProofPaneProps) {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());

  const toggleExpanded = (sentenceIndex: number) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(sentenceIndex)) next.delete(sentenceIndex);
      else next.add(sentenceIndex);
      return next;
    });
  };

  const staleDocs = useMemo(() => {
    const map = new Map<string, { citedVersionId: string; latestVersionId: string }>();
    if (!answer) return map;
    for (const sentence of answer.sentences) {
      if (sentence.stalenessStatus !== "outdated") continue;
      for (const span of sentence.citedSpans) {
        const latest = getLatestVersion(store, span.docId);
        if (!latest || latest.docVersionId === span.docVersionId) continue;
        map.set(span.docId, {
          citedVersionId: span.docVersionId,
          latestVersionId: latest.docVersionId,
        });
      }
    }
    return map;
  }, [answer, store]);

  const verdict = useMemo(() => {
    if (!answer) return null;
    let supported = 0;
    let ghost = 0;
    let outdated = 0;
    for (const sentence of answer.sentences) {
      if (sentence.stalenessStatus === "outdated") outdated += 1;
      else if (sentence.groundingStatus === "unsupported") ghost += 1;
      else supported += 1;
    }
    const state = outdated > 0 ? "stale" : ghost > 0 ? "ghost" : "ok";
    const label =
      state === "stale" ? "Outdated" : state === "ghost" ? "Contains ghost claims" : "Verified";
    return { state, label, supported, ghost, outdated };
  }, [answer]);

  const badgeClass =
    source === "live" ? "badge badge-live" : source === "fallback" ? "badge badge-demo" : "badge";
  const badgeText =
    source === "live" ? "Live backend" : source === "fallback" ? "Demo · backend unreachable" : "Recorded demo";

  return (
    <section className={className ? `pane ${className}` : "pane"}>
      <div className="pane-head">
        <h2>Proof · V-Space</h2>
        <span className={badgeClass}>
          <span className="dot" />
          {badgeText}
        </span>
      </div>
      <div className="pane-body" id="proof-body">
        {verdict && (
          <div className="verdict" role="status" aria-live="polite">
            <span className={`verdict-pill verdict-${verdict.state}`}>
              <span className="dot" />
              {verdict.label}
            </span>
            <span className="verdict-counts">
              <b>{verdict.supported}</b> supported
              <span className="sep"> · </span>
              <b>{verdict.ghost}</b> ghost
              <span className="sep"> · </span>
              <b>{verdict.outdated}</b> outdated
            </span>
            {verdict.outdated > 0 && (
              <span className="verdict-note">
                A cited source changed after this answer was written.
              </span>
            )}
          </div>
        )}

        {error && (
          <div className="error-box" role="alert">
            <span>{error}</span>
            {(onRetryAsk || onReplayDemo) && (
              <div className="error-actions">
                {onRetryAsk && (
                  <button type="button" className="btn btn-sm" onClick={onRetryAsk} disabled={loading}>
                    Retry
                  </button>
                )}
                {onReplayDemo && (
                  <button type="button" className="btn btn-sm" onClick={onReplayDemo} disabled={loading}>
                    Replay demo
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {loading && (
          <div className="small muted pulsing" style={{ marginBottom: 10, fontWeight: 700 }}>
            Walking the link graph… {hop ? `hop ${hop.step} → ${hop.toDocId}` : "selecting a start document"}
          </div>
        )}

        {!answer ? (
          <div className="empty">
            {loading ? "Streaming spans…" : "Ask a question to generate a cited answer."}
          </div>
        ) : (
          <>
            <p className="section-title">Question</p>
            <p style={{ margin: "0 0 14px", fontSize: 14.5, fontWeight: 600 }}>{answer.question}</p>

            <p className="section-title">Claims</p>
            <div id="claim-list">
              {answer.sentences.map((sentence) => {
                const index = sentence.sentenceIndex;
                const label = statusLabel(sentence);
                const ghost = sentence.groundingStatus === "unsupported";
                const availability = sentence.citedSpans.map((span) => sourceAvailability(store, span.docId));
                const goneBadge = availability.includes("deleted")
                  ? "Source deleted"
                  : availability.includes("removed")
                    ? "Source removed"
                    : null;
                const isActive = activeClaim === index;
                const hasSource = sentence.citedSpans.length > 0;
                const isOpen = expanded.has(index);
                return (
                  <article
                    key={index}
                    id={`claim-${index}`}
                    aria-label={`Claim ${index + 1}: ${label}`}
                    className={[
                      "sentence",
                      ghost ? "ghost" : "",
                      isActive ? "selected" : "",
                      activeClaim !== null && !isActive ? "dimmed" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onMouseEnter={() => onHoverClaim(index)}
                    onMouseLeave={() => onHoverClaim(null)}
                  >
                    <div className="sentence-head">
                      <span className={`s-flag ${label === "supported" ? "s-ok" : label === "outdated" ? "s-stale" : "s-bad"}`}>
                        {label}
                      </span>
                      {goneBadge && <span className="s-flag s-stale">{goneBadge}</span>}
                      <div className="sentence-head-actions">
                        {hasSource && (
                          <button
                            type="button"
                            className="btn btn-sm claim-toggle"
                            aria-expanded={isOpen}
                            onClick={() => toggleExpanded(index)}
                          >
                            {isOpen ? "Hide source" : "Show source"}
                          </button>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="claim-body-btn"
                      aria-pressed={isActive}
                      onClick={() => onPinClaim(index)}
                      title={hasSource ? "Pin bridge and jump to cited source" : undefined}
                    >
                      {sentence.text}
                    </button>
                    {hasSource && (
                      <div className="claim-source-row">
                        {sentence.citedSpans.map((span) => (
                          <button
                            type="button"
                            key={span.spanId}
                            className="cite-chip"
                            title={span.spanId}
                            aria-label={`Show cited passage ${span.spanId} in the Reader`}
                            aria-pressed={selectedSpanId === span.spanId}
                            onClick={() => onSelectSpan(span.spanId)}
                          >
                            v{span.version}:{span.start}-{span.end}
                          </button>
                        ))}
                      </div>
                    )}
                    {isOpen &&
                      sentence.citedSpans.map((span) => (
                        <SourcePreview key={span.spanId} span={span} store={store} onJump={onJumpToSource} />
                      ))}
                    {ghost && (
                      <p className="ghost-note">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="square" aria-hidden="true">
                          <path d="M12 3L2 20h20L12 3z" />
                          <line x1="12" y1="10" x2="12" y2="14" />
                          <line x1="12" y1="17" x2="12.01" y2="17" />
                        </svg>
                        <span>
                          No retrievable source: every citation was missing, unverified, or unrelated to this
                          sentence.
                        </span>
                      </p>
                    )}
                  </article>
                );
              })}
            </div>

            {staleDocs.size > 0 && (
              <details className="diff-disclosure" open>
                <summary>
                  Then vs. Now · {staleDocs.size} changed {staleDocs.size === 1 ? "source" : "sources"}
                </summary>
                {[...staleDocs.entries()].map(([docId, info]) => {
                  const before = getVersion(store, info.citedVersionId);
                  const after = getLatestVersion(store, docId);
                  if (!before || !after) return null;
                  const segments = diffSegments(before.content, after.content);
                  const scopedSegments = scopeDiffSegments(segments);
                  const scopedBefore = scopeBeforeContent(before.content, segments);
                  return (
                    <div key={docId} style={{ marginBottom: 14 }}>
                      <div className="small" style={{ marginBottom: 6, fontWeight: 700 }}>
                        {store.documents.find((d) => d.docId === docId)?.title ?? docId}
                      </div>
                      <div className="diff-grid">
                        <div className="diff-col diff-old">
                          <h3>Then · {before.docVersionId}</h3>
                          <div className="diff-box">{scopedBefore}</div>
                        </div>
                        <div className="diff-col diff-new">
                          <h3>Now · {after.docVersionId}</h3>
                          <div className="diff-box">
                            {scopedSegments.map((segment, index) =>
                              segment.op === "del" ? (
                                <del key={index}>{segment.text}</del>
                              ) : segment.op === "ins" ? (
                                <ins key={index}>{segment.text}</ins>
                              ) : (
                                <span key={index}>{segment.text}</span>
                              ),
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------- bridges */

interface SpanBridgesProps {
  answer: AIAnswerRecord | null;
  activeClaim: number | null;
  visibleSpanIds: string[];
}

/** Number of marks rendered for the sentence in the current Reader view. */
function markCount(spanId: string): number {
  return document.querySelectorAll(`mark[id="${CSS.escape(spanId)}"]`).length;
}

/**
 * Draws at most one animated SVG bridge: from the active claim card to each of
 * its cited spans that is currently rendered. Must live inside the <Xwrapper>.
 * useXarrow() is called from a requestAnimationFrame-throttled capture-phase
 * scroll listener so bridges stay locked while panes scroll.
 */
export function SpanBridges({ answer, activeClaim, visibleSpanIds }: SpanBridgesProps) {
  const updateXarrow = useXarrow();
  const spanKey = visibleSpanIds.join("|");

  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        updateXarrow();
      });
    };
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const settle = window.setTimeout(schedule, 150);
    return () => {
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.clearTimeout(settle);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [updateXarrow]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => updateXarrow());
    return () => cancelAnimationFrame(frame);
  }, [answer, spanKey, activeClaim, updateXarrow]);

  if (!answer || activeClaim === null) return null;
  const sentence = answer.sentences.find((item) => item.sentenceIndex === activeClaim);
  if (!sentence) return null;

  const visible = new Set(visibleSpanIds);
  const bridges = sentence.citedSpans.filter(
    (span) => visible.has(span.spanId) && markCount(span.spanId) > 0,
  );

  return (
    <>
      {bridges.map((span) => (
        <Xarrow
          key={`${sentence.sentenceIndex}-${span.spanId}`}
          start={`claim-${sentence.sentenceIndex}`}
          end={span.spanId}
          color={sentence.groundingStatus === "supported" ? "#ff5a1f" : "#d92626"}
          strokeWidth={2.4}
          path="smooth"
          animateDrawing={0.3}
          headSize={5}
          zIndex={5}
          divContainerProps={{ className: "span-bridge" }}
        />
      ))}
    </>
  );
}

/** Small helper the shell uses to keep a citation lookup table memoised. */
export function buildCitationMap(
  answer: AIAnswerRecord | null,
  store: XanaduStore | null,
): Map<string, CitedSpanEntry> {
  const map = new Map<string, CitedSpanEntry>();
  if (!answer || !store) return map;
  for (const sentence of answer.sentences) {
    for (const span of sentence.citedSpans) {
      if (map.has(span.spanId)) continue;
      map.set(span.spanId, { span, check: checkSpanStaleness(span, store) });
    }
  }
  return map;
}
