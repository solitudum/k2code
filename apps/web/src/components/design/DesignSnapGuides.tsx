import type { SnapGuide } from "@t3tools/shared/designLayout";

import { canvasPosition } from "./designCanvas.logic";

export function DesignSnapGuides(props: { readonly guides: ReadonlyArray<SnapGuide> }) {
  if (props.guides.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {props.guides.map((guide) =>
        guide.orientation === "vertical" ? (
          <div
            key={`v:${guide.position}:${guide.start}:${guide.end}`}
            className="absolute w-px bg-primary/75"
            style={{
              ...canvasPosition(guide.position, guide.start),
              height: `max(1px, ${guide.end - guide.start}px * var(--design-zoom))`,
            }}
          />
        ) : (
          <div
            key={`h:${guide.position}:${guide.start}:${guide.end}`}
            className="absolute h-px bg-primary/75"
            style={{
              ...canvasPosition(guide.start, guide.position),
              width: `max(1px, ${guide.end - guide.start}px * var(--design-zoom))`,
            }}
          />
        ),
      )}
    </div>
  );
}
