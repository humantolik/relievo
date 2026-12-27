import type { Appearance } from "../lib/api";
import type { Behind } from "../lib/glass";
import type { Hue } from "../lib/iconHue";
import { LOOKS, type Look } from "../lib/looks";
import { shortcutName } from "../lib/shortcuts";
import type { PageWidth } from "../lib/pageWidth";
import { nextSize, NORMAL_SIZE, type TextSize } from "../lib/textSize";
import { Dialog } from "./Dialogs";
import { notKept } from "./useAppearance";
import "./SettingsDialog.css";

/** The window in small, in a look of its own: made of look.css's names and nothing
 * else, so it is what the look is. Shapes, not words: there is nothing to read. */
function LookPicture({ look, hue }: { look: Look; hue: Hue }) {
  return (
    <span className="look-picture" data-look={look} data-hue={hue} aria-hidden="true">
      <span className="look-list">
        {(["amber", hue, "teal", "none"] as const).map((of, i) => (
          <span key={i} className={i === 1 ? "look-row chosen" : "look-row"}>
            <i className="look-sign" data-hue={of} />
            <i className="look-line" />
          </span>
        ))}
      </span>
      <span className="look-sheet">
        <span className="look-head">
          <i className="look-path" />
          <i className="look-title" />
        </span>
        <i className="look-line" />
        <i className="look-line short" />
        <span className="look-card">
          <span className="look-task done">
            <i className="look-box" />
            <i className="look-line" />
          </span>
          <span className="look-task">
            <i className="look-box" />
            <i className="look-line short" />
          </span>
        </span>
      </span>
    </span>
  );
}

/** Light or dark, over what macOS says or as it says. */
const APPEARANCES: readonly { id: string; of: Appearance; name: string }[] = [
  { id: "system", of: null, name: "As macOS has it" },
  { id: "light", of: "light", name: "Light" },
  { id: "dark", of: "dark", name: "Dark" },
];

const WIDTHS: readonly { id: PageWidth; name: string }[] = [
  { id: "normal", name: "Normal" },
  { id: "wide", name: "Wide" },
];

/** What is behind the sidebar: the window's own colour, or what macOS shows through its glass. */
const GLASS: readonly { id: Behind; name: string }[] = [
  { id: "still", name: "The wallpaper, softened" },
  { id: "painted", name: "The window's color" },
  { id: "glass", name: "macOS's glass" },
];

/** What glass costs, said where it is chosen (measured: docs/look.md, "Glass"). */
export const GLASS_COSTS =
  "macOS's glass lets everything behind the window show through. It costs: macOS then draws this window again whenever anything on the screen moves, about a quarter of the graphics chip's time on the Mac it was measured on. It turns itself off in full screen, in Low Power Mode and under Reduce Transparency.";

interface SettingsDialogProps {
  look: Look;
  onLook: (look: Look) => void;
  appearance: Appearance;
  onAppearance: (appearance: Appearance) => void;
  size: TextSize;
  onSize: (size: TextSize) => void;
  width: PageWidth;
  onWidth: (width: PageWidth) => void;
  /** What can stand behind the sidebar; empty where there is no choice. */
  behind: readonly Behind[];
  glass: Behind;
  onGlass: (kind: Behind) => void;
  /** What went wrong when a choice was to be kept. */
  problem: string | null;
  /** The open page's section's hue, for the pictures. */
  hue: Hue | null;
  onClose: () => void;
}

/** The app's settings on this Mac (⌘,): the look, light or dark, and the size of the text. What is chosen
 * is there at once; there is nothing to confirm. */
export function SettingsDialog({ look, onLook, appearance, onAppearance, size, onSize, width, onWidth, behind, glass, onGlass, problem, hue, onClose }: SettingsDialogProps) {
  return (
    <Dialog title="Settings" onCancel={onClose} className="settings-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onClose();
        }}
      >
        <fieldset className="look-choice">
          <legend>Look</legend>
          {LOOKS.map(({ id, name, says }) => (
            <label key={id} className="look-option">
              <input type="radio" name="look" value={id} checked={look === id} data-autofocus={look === id || undefined} aria-describedby={`look-${id}`} onChange={() => onLook(id)} onClick={() => look === id && problem && onLook(id)} />
              <LookPicture look={id} hue={hue ?? "blue"} />
              <span className="look-name">{name}</span>
              <span className="look-says" id={`look-${id}`}>
                {says}
              </span>
            </label>
          ))}
        </fieldset>
        <p className="dialog-text muted">A section, which is a page at the top of the sidebar, takes its color from its icon. Without an icon it is gray.</p>
        <fieldset className="appearance-choice">
          <legend>Light or dark</legend>
          {APPEARANCES.map(({ id, of, name }) => (
            <label key={id}>
              <input type="radio" name="appearance" value={id} checked={appearance === of} onChange={() => onAppearance(of)} onClick={() => appearance === of && problem && onAppearance(of)} />
              {name}
            </label>
          ))}
        </fieldset>
        <fieldset className="appearance-choice size-choice">
          <legend>Text on the page</legend>
          <button type="button" title={shortcutName("text-smaller")} disabled={nextSize(size, -1) === size} onClick={() => onSize(nextSize(size, -1))}>
            Smaller
          </button>
          <output>{size} px</output>
          <button type="button" title={shortcutName("text-larger")} disabled={nextSize(size, 1) === size} onClick={() => onSize(nextSize(size, 1))}>
            Larger
          </button>
          <button type="button" title={shortcutName("text-normal")} disabled={size === NORMAL_SIZE} onClick={() => onSize(NORMAL_SIZE)}>
            Normal
          </button>
        </fieldset>
        <fieldset className="appearance-choice width-choice">
          <legend>Page width</legend>
          {WIDTHS.map(({ id, name }) => (
            <label key={id}>
              <input type="radio" name="width" value={id} checked={width === id} onChange={() => onWidth(id)} onClick={() => width === id && problem && onWidth(id)} />
              {name}
            </label>
          ))}
        </fieldset>
        {behind.length > 0 && (
          <>
            <fieldset className="appearance-choice glass-choice">
              <legend>Behind the sidebar</legend>
              {GLASS.filter(({ id }) => behind.includes(id)).map(({ id, name }) => (
                <label key={id}>
                  <input type="radio" name="glass" value={id} checked={glass === id} aria-describedby={id === "glass" ? "glass-costs" : undefined} onChange={() => onGlass(id)} onClick={() => glass === id && problem && onGlass(id)} />
                  {name}
                </label>
              ))}
            </fieldset>
            {behind.includes("glass") && (
              <p className="glass-costs" id="glass-costs">
                {GLASS_COSTS}
              </p>
            )}
          </>
        )}
        {problem && (
          <p className="dialog-error" role="alert">
            {notKept(problem)}
          </p>
        )}
        <div className="dialog-actions">
          <button type="submit" className="primary">
            Done
          </button>
        </div>
      </form>
    </Dialog>
  );
}
