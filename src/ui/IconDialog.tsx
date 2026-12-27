import { useMemo, useRef, useState } from "react";
import { isMac } from "../lib/shortcuts";
import { hueName, type Hue } from "../lib/iconHue";
import { isEmoji } from "../lib/emoji";
import { Dialog, ErrorText, useOperation } from "./Dialogs";
import { useIconHues } from "./useIconHues";
import type { Outcome } from "./usePageOps";
import "./IconDialog.css";

/** For notes: places, work, days, people, food, trips. Any other emoji is typed
 * or pasted. */
const EMOJI =
  "🏠 📒 📓 📝 📌 📎 📁 📚 ✅ 📅 ⏰ 💡 ⭐ ❤️ 🔥 🎯 🚀 💼 💰 🧾 📈 🛒 🤝 ⚖️ 👤 👥 👶 🐾 🩺 🏋️ 🎓 🧪 🔧 🔑 🔒 💻 📱 📷 🎬 🎵 🎨 ✏️ 🎁 🎉 🍽️ 🥐 ☕ 🥕 🌿 🌲 🌸 ☀️ 🌙 🌊 ✈️ 🗺️ 🏕️ 🚗 🏗️ 🇺🇦".split(" ");
const COLUMNS = 10;

interface IconDialogProps {
  title: string;
  /** The page has an icon to take off. */
  has: boolean;
  /** The page is a section: its icon gives it its colour. (One inside a section has
   * that section's.) */
  section: boolean;
  run: (icon: string | null) => Promise<Outcome>;
  onClose: (outcome?: Outcome) => void;
}

const colourSaid = (hue: Hue | null) => (hue ? hueName(hue) : "Gray, no color");

/** Picks a page's icon: a click on an emoji sets it, a typed one with Enter. For a
 * section each says the colour it gives, before it is chosen. */
export function IconDialog({ title, has, section, run, onClose }: IconDialogProps) {
  const [typed, setTyped] = useState("");
  /** The emoji under the pointer or with the keyboard. */
  const [at, setAt] = useState<string | null>(null);
  const icon = typed.trim();
  const hues = useIconHues(useMemo(() => (section ? [...EMOJI, ...(isEmoji(icon) ? [icon] : [])] : []), [section, icon]));
  const looked = at ?? (isEmoji(icon) ? icon : null);
  const hue = looked === null ? undefined : hues.get(looked);
  const [wrong, setWrong] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const op = useOperation(onClose);
  const set = (icon: string | null) => void op.start(() => run(icon));

  // One stop for Tab, the arrows inside, as in any grid.
  const onGridKey = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS }[e.key];
    if (step === undefined) return;
    const all = Array.from(grid.current!.querySelectorAll<HTMLElement>("button"));
    e.preventDefault();
    all[all.indexOf(document.activeElement as HTMLElement) + step]?.focus();
  };

  return (
    <Dialog title={title} onCancel={() => onClose()} busy={op.busy} className="icon-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (isEmoji(icon)) set(icon);
          else setWrong(true);
        }}
      >
        <input
          className="dialog-input"
          value={typed}
          aria-label="Emoji"
          placeholder={`Type or paste an emoji${isMac() ? " (⌃⌘Space shows all)" : ""}`}
          readOnly={op.busy}
          data-autofocus
          onChange={(e) => {
            setTyped(e.target.value);
            setWrong(false);
            op.clearError();
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            grid.current?.querySelector<HTMLElement>("button")?.focus();
          }}
        />
        <div ref={grid} className="icon-grid" role="group" aria-label="Emoji to choose from" onKeyDown={onGridKey} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}>
          {EMOJI.map((emoji, i) => (
            <button
              key={emoji}
              type="button"
              disabled={op.busy}
              tabIndex={i === 0 ? 0 : -1}
              aria-label={hues.has(emoji) ? `${emoji}, ${colourSaid(hues.get(emoji)!)}` : undefined}
              data-hue={section ? (hues.get(emoji) ?? "none") : undefined}
              onPointerEnter={() => setAt(emoji)}
              onFocus={() => setAt(emoji)}
              onClick={() => set(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
        {section && (
          <p className="icon-colour" data-hue={hue ?? "none"}>
            {hue === undefined ? (
              "A section has the color of its icon."
            ) : (
              <>
                <i aria-hidden="true" />
                <span role="status">{colourSaid(hue)}</span>
              </>
            )}
          </p>
        )}
        <ErrorText text={wrong ? "An icon is an emoji, up to three of them." : op.error} />
        <div className="dialog-actions">
          {has && (
            <button type="button" disabled={op.busy} onClick={() => set(null)}>
              No icon
            </button>
          )}
          <button type="button" disabled={op.busy} onClick={() => onClose()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={op.busy || typed.trim() === ""}>
            Set
          </button>
        </div>
      </form>
    </Dialog>
  );
}
