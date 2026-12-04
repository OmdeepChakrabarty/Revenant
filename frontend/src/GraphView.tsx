/**
 * GraphView.tsx — Feature 4, macro view.
 * react-force-graph-2d renders the document graph; every incoming SSE `hop`
 * fires emitParticle() on the matching link, and the active node gets a hard-ink frame.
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
    if (charge && typeof charge.strength === "function") charge.strength(-120 - count * 10);
    const linkForce = fg.d3Force("link");
    if (linkForce && typeof linkForce.distance === "function") linkForce.distance(46 + count * 4);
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
        backgroundColor="rgba(0,0,0,0)"
        cooldownTicks={90}
        d3AlphaDecay={0.035}
        warmupTicks={25}
        onEngineStop={() => {
          try {
            graphRef.current?.zoomToFit(220, 34);
          } catch {
            /* ignore if unmounted */
          }
        }}
        linkColor={() => "rgba(18,18,18,0.42)"}
        linkWidth={1.8}
        linkDirectionalParticles={2}
        linkDirectionalParticleWidth={3.6}
        linkDirectionalParticleSpeed={0.006}
        linkDirectionalParticleColor={() => "#ff5a1f"}
        onNodeClick={(node: any) => onSelectNode(String(node.id))}
        onNodeHover={(node: any) => setHoveredNode(node ? String(node.id) : null)}
        nodeRelSize={6}
        nodeCanvasObject={(node: any, ctx: CanvasRenderingContext2D, scale: number) => {
          const active = node.id === activeNodeId;
          const isHopTarget = node.id === hop?.toDocId;
          const dimmed = !!node.dimmed;
          const radius = active ? 7.5 : 5.5;
          const offset = 2 / Math.max(scale, 0.5);

          if (active) {
            ctx.beginPath();
            ctx.arc(node.x, node.y, radius + 4.5, 0, Math.PI * 2);
            ctx.fillStyle = "#ffd23f";
            ctx.fill();
            ctx.strokeStyle = "#121212";
            ctx.lineWidth = 1.5 / Math.max(scale, 0.5);
            ctx.stroke();
          }

          // Hard offset ink shadow
          ctx.beginPath();
          ctx.arc(node.x + offset, node.y + offset, radius, 0, Math.PI * 2);
          ctx.fillStyle = "#121212";
          ctx.fill();

          // Node circle with crisp ink outline
          ctx.beginPath();
          ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = active
            ? "#ff5a1f"
            : dimmed
              ? "#cfc7b4"
              : isHopTarget
                ? "#ffd23f"
                : "#fffdf7";
          ctx.fill();
          ctx.strokeStyle = "#121212";
          ctx.lineWidth = 1.6 / Math.max(scale, 0.5);
          ctx.stroke();

          if (!labelled.has(String(node.id))) return;
          const rawLabel = String(node.label ?? node.id);
          const label = rawLabel.length > 22 ? `${rawLabel.slice(0, 21)}…` : rawLabel;
          const fontSize = Math.max(9 / scale, 2.5);
          ctx.font = `700 ${fontSize}px "Archivo", ui-sans-serif, system-ui, sans-serif`;
          const textWidth = ctx.measureText(label).width;
          const padX = 4 / scale;
          const padY = 2 / scale;

          // Clamp label inside visible viewport
          const matrix = ctx.getTransform();
          const zoom = matrix.a || 1;
          const edgePad = 8 * (window.devicePixelRatio || 1);
          const halfBox = (textWidth / 2 + padX) * zoom;
          const boxH = (fontSize + padY * 2) * zoom;
          const screenX = node.x * zoom + matrix.e;
          const screenY = node.y * zoom + matrix.f + (radius + 4) * zoom;
          const maxX = Math.max(halfBox + edgePad, ctx.canvas.width - halfBox - edgePad);
          const maxY = Math.max(edgePad, ctx.canvas.height - boxH - edgePad);
          const drawX = (Math.min(maxX, Math.max(halfBox + edgePad, screenX)) - matrix.e) / zoom;
          const drawY = (Math.min(maxY, Math.max(edgePad, screenY)) - matrix.f) / zoom;

          const rectX = drawX - textWidth / 2 - padX;
          const rectY = drawY;
          const rectW = textWidth + padX * 2;
          const rectH = fontSize + padY * 2;

          ctx.fillStyle = "#121212";
          ctx.fillRect(rectX + offset * 0.8, rectY + offset * 0.8, rectW, rectH);
          ctx.fillStyle = active ? "#ffd23f" : dimmed ? "#e9e2d2" : "#fffdf7";
          ctx.fillRect(rectX, rectY, rectW, rectH);
          ctx.strokeStyle = "#121212";
          ctx.lineWidth = 1.1 / Math.max(scale, 0.5);
          ctx.strokeRect(rectX, rectY, rectW, rectH);

          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillStyle = dimmed ? "#575248" : "#121212";
          ctx.fillText(label, drawX, drawY + padY);
        }}
        nodePointerAreaPaint={(node: any, color: string, ctx: CanvasRenderingContext2D) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(node.x, node.y, 10, 0, Math.PI * 2);
          ctx.fill();
        }}
      />
      <div className="graph-hint">{graph.nodes.length} docs · {graph.links.length} spans</div>
    </div>
  );
}
