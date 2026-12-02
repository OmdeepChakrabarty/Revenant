/**
 * GraphView.tsx — Feature 4, macro view.
 * react-force-graph-2d renders the document graph; every incoming SSE `hop`
 * fires emitParticle() on the matching link, and the active node gets a halo.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import ForceGraph2D from "react-force-graph-2d";
import type { GraphData, TraversalHop } from "./xanadu";

interface GraphViewProps {
  graph: GraphData;
  activeNodeId: string | null;
  hop: TraversalHop | null;
  onSelectNode: (docId: string) => void;
}

function nodeId(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) return String((value as { id: string }).id);
  return "";
}

export default function GraphView({ graph, activeNodeId, hop, onSelectNode }: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const graphRef = useRef<any>(null);
  const lastKey = useRef("");
  const [width, setWidth] = useState(300);
  const [height, setHeight] = useState(300);
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);

  // ForceGraph mutates its data, so hand it a private copy.
  const data = useMemo(
    () => ({
      nodes: graph.nodes.map((node) => ({ ...node })),
      links: graph.links.map((link) => ({ ...link })),
    }),
    [graph],
  );

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      setWidth(Math.max(180, Math.floor(box.width)));
      setHeight(Math.max(220, Math.floor(box.height)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A replay restarts from step 1, so a null hop resets the "already fired" key.
  useEffect(() => {
    if (!hop) lastKey.current = "";
  }, [hop]);

  useEffect(() => {
    if (!hop) return;
    const key = `${hop.step}:${hop.spanId}`;
    if (key === lastKey.current) return;
    lastKey.current = key;
    const fg = graphRef.current;
    if (!fg) return;
    const link = data.links.find(
      (candidate) =>
        nodeId(candidate.source) === hop.fromDocId && nodeId(candidate.target) === hop.toDocId,
    );
    if (link) {
      try {
        fg.emitParticle(link);
      } catch {
        /* graph may still be initialising on the first hop */
      }
    }
  }, [hop, data]);

  // Spread imported documents out: more charge and longer links as the graph grows.
  useEffect(() => {
    const fg = graphRef.current;
    if (!fg) return;
    const count = Math.max(1, data.nodes.length);
    const charge = fg.d3Force("charge");
    if (charge && typeof charge.strength === "function") charge.strength(-160 - count * 12);
    const linkForce = fg.d3Force("link");
    if (linkForce && typeof linkForce.distance === "function") linkForce.distance(55 + count * 6);
    fg.d3ReheatSimulation?.();
  }, [data]);

  // Labels only where they help: active, hovered and their neighbours.
  const labelled = useMemo(() => {
    const ids = new Set<string>();
    if (activeNodeId) ids.add(activeNodeId);
    if (hoveredNode) ids.add(hoveredNode);
    for (const link of data.links) {
      const source = nodeId(link.source);
      const target = nodeId(link.target);
      if (source === activeNodeId) ids.add(target);
      if (target === activeNodeId) ids.add(source);
      if (source === hoveredNode) ids.add(target);
      if (target === hoveredNode) ids.add(source);
    }
    return ids;
  }, [activeNodeId, hoveredNode, data.links]);

  return (
    <div className="graph-box" ref={containerRef}>
      <ForceGraph2D
        ref={graphRef}
        graphData={data}
        width={width}
        height={height}
        backgroundColor="#141416"
        cooldownTicks={140}
        d3AlphaDecay={0.025}
        warmupTicks={20}
        linkColor={() => "rgba(161,161,170,0.28)"}
        linkWidth={1.2}
        linkDirectionalParticles={2}
        linkDirectionalParticleWidth={2.2}
        linkDirectionalParticleSpeed={0.006}
        linkDirectionalParticleColor={() => "#d97706"}
        onNodeClick={(node: any) => onSelectNode(String(node.id))}
        onNodeHover={(node: any) => setHoveredNode(node ? String(node.id) : null)}
        nodeRelSize={5}
        nodeCanvasObject={(node: any, ctx: CanvasRenderingContext2D, scale: number) => {
          const active = node.id === activeNodeId;
          const dimmed = !!node.dimmed;
          const radius = active ? 7 : 5;
          if (active) {
            ctx.beginPath();
            ctx.arc(node.x, node.y, radius + 7, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(217,119,6,0.14)";
            ctx.fill();
            ctx.beginPath();
            ctx.arc(node.x, node.y, radius + 3, 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(217,119,6,0.7)";
            ctx.lineWidth = 1.3;
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = active
            ? "#d97706"
            : dimmed
              ? "#2e2e33"
              : node.id === hop?.toDocId
                ? "#ea580c"
                : "#52525b";
          ctx.fill();

          if (!labelled.has(String(node.id))) return;
          const label = String(node.label ?? node.id);
          const fontSize = Math.max(9 / scale, 2.6);
          ctx.font = `${fontSize}px ui-sans-serif, system-ui, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillStyle = active || node.id === hoveredNode ? "#f4f4f5" : dimmed ? "#52525b" : "#a1a1aa";
          // node.x/y are world coordinates, so clamp through the canvas
          // transform to keep labels inside the visible viewport.
          const matrix = ctx.getTransform();
          const zoom = matrix.a || 1;
          const pad = 6 * (window.devicePixelRatio || 1);
          const halfLabel = (ctx.measureText(label).width / 2) * zoom;
          const screenX = node.x * zoom + matrix.e;
          const screenY = node.y * zoom + matrix.f + (radius + 2) * zoom;
          const maxX = Math.max(halfLabel + pad, ctx.canvas.width - halfLabel - pad);
          const maxY = Math.max(pad, ctx.canvas.height - fontSize * zoom - pad);
          ctx.fillText(
            label,
            (Math.min(maxX, Math.max(halfLabel + pad, screenX)) - matrix.e) / zoom,
            (Math.min(maxY, Math.max(pad, screenY)) - matrix.f) / zoom,
          );
        }}
        nodePointerAreaPaint={(node: any, color: string, ctx: CanvasRenderingContext2D) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(node.x, node.y, 9, 0, Math.PI * 2);
          ctx.fill();
        }}
      />
      <div className="graph-hint">{graph.nodes.length} docs · {graph.links.length} spans</div>
    </div>
  );
}
