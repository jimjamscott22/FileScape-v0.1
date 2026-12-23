import { useRef, useState, type CSSProperties, type ReactNode } from "react";

const minimum = 15;
const maximum = 34;

export function ExplorerPanes({ tree, contents, inspector }: { tree: ReactNode; contents: ReactNode; inspector: ReactNode }) {
  const [treeWidth, setTreeWidth] = useState(19);
  const [inspectorWidth, setInspectorWidth] = useState(24);
  return (
    <div className="explorer" style={{ "--tree-width": `${treeWidth}%`, "--inspector-width": `${inspectorWidth}%` } as CSSProperties}>
      {tree}
      <PaneSplitter pane="directory-tree" width={treeWidth} onResize={setTreeWidth} />
      {contents}
      <PaneSplitter pane="inspector-pane" width={inspectorWidth} onResize={setInspectorWidth} />
      {inspector}
    </div>
  );
}

function PaneSplitter({ pane, width, onResize }: {
  pane: "directory-tree" | "inspector-pane";
  width: number;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number; available: number } | null>(null);
  const direction = pane === "directory-tree" ? 1 : -1;

  function resize(value: number) {
    onResize(Math.min(maximum, Math.max(minimum, Math.round(value))));
  }

  return (
    <div className="pane-splitter" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={pane === "directory-tree" ? "Resize directory tree" : "Resize Inspector"}
      aria-controls={pane} aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width}
      aria-valuetext={`${width}% of workspace width`}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || !event.currentTarget.parentElement) return;
        drag.current = { x: event.clientX, width, available: event.currentTarget.parentElement.clientWidth };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const { x, width: start, available } = drag.current;
        resize(start + direction * (event.clientX - x) * 100 / available);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 5 : 2;
        switch (event.key) {
          case "ArrowLeft": resize(width - direction * step); break;
          case "ArrowRight": resize(width + direction * step); break;
          case "Home": resize(minimum); break;
          case "End": resize(maximum); break;
          default: return;
        }
        event.preventDefault();
      }} />
  );
}
