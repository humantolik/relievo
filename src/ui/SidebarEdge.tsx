import { useRef } from "react";
import { SIDEBAR_MAX, SIDEBAR_MIN, widthInReach } from "./useSidebar";

const KEY_STEP = 16;

/** The sidebar's edge: dragged, it sets how wide the sidebar is; a double click
 * gives it the app's own width back. By keyboard: the arrows. While it is dragged
 * only the CSS variable follows the pointer, so a long tree isn't drawn again. */
export function SidebarEdge({ width, onWidth }: { width: number | null; onWidth: (width: number | null) => void }) {
  const edge = useRef<HTMLDivElement>(null);
  const shown = () => edge.current!.previousElementSibling!.getBoundingClientRect().width;
  const app = () => edge.current!.closest<HTMLElement>(".app")!;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const [from, start, before] = [e.clientX, shown(), app().style.getPropertyValue("--sidebar")];
    let to: number | null = null;
    // The pointer is the edge's until it is let go, wherever that is: a release
    // over the page is no click there.
    el.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("edge-dragging");
    const move = (m: PointerEvent) => {
      if (to === null && Math.abs(m.clientX - from) < 2) return;
      to = widthInReach(start + m.clientX - from);
      app().style.setProperty("--sidebar", `${to}px`);
    };
    const end = (kept: boolean) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key, true);
      document.documentElement.classList.remove("edge-dragging");
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      if (to === null) return;
      if (kept) onWidth(to);
      else app().style.setProperty("--sidebar", before);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      k.preventDefault();
      k.stopPropagation();
      cancel();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key, true);
  };

  return (
    <div
      ref={edge}
      className="sidebar-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      title="Drag to make the sidebar wider or narrower"
      onPointerDown={onPointerDown}
      // Neither a selection nor the caret of the page moves.
      onMouseDown={(e) => e.preventDefault()}
      onDoubleClick={() => onWidth(null)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? -KEY_STEP : e.key === "ArrowRight" ? KEY_STEP : 0;
        if (step === 0) return;
        e.preventDefault();
        onWidth(shown() + step);
      }}
    />
  );
}
