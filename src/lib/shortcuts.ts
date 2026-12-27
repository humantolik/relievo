// The app's shortcuts, all of them, in one table: what handles a key asks it here
// (`pressed`, `keysOf`), what names one takes its name from here (`shortcutName`), and the
// list a person opens with ⌘? is drawn from it (ui/ShortcutsDialog.tsx). So the list
// says what the app does. test/shortcutTable.test.ts holds the native menus
// (src-tauri/src/lib.rs) to it, and editor/shortcutTable.browser.test.ts every key the
// editor knows.
//
// To add one: a line here, and `pressed(e, "its-id")` (the window) or `keysOf("its-id")`
// (a keymap of the editor) where it is done. "Mod" is ⌘ on a Mac and Ctrl elsewhere;
// `other` is for what differs there. Letters count by what they type, or by the key's
// place on a layout with other letters (Ukrainian); so do / and the brackets.

interface Shortcut {
  /** What it does, as the list says it. */
  does: string;
  /** Its keys, the one that is shown first. */
  keys: string | readonly string[];
  /** Its keys where there is no ⌘. */
  other?: string | readonly string[];
  /** How the list names them, on a Mac and elsewhere, when the first alone says too little. */
  shown?: readonly [string, string];
}

const GROUPS = {
  "Go": {
    search: { does: "Search the notebook, or do something by its name", keys: "Mod-k" },
    find: { does: "Find on this page", keys: "Mod-f" },
    replace: { does: "Find and replace on this page", keys: "Alt-Mod-f", other: "Mod-h" },
    next: { does: "Next match", keys: "Mod-g" },
    previous: { does: "Previous match", keys: "Shift-Mod-g" },
    back: { does: "Back to the page before", keys: "Mod-[" },
    forward: { does: "Forward again", keys: "Mod-]" },
    pages: { does: "To the pages in the sidebar", keys: "Mod-1" },
    contents: { does: "To this page's headings and tasks", keys: "Mod-2" },
    tasks: { does: "To the notebook's open tasks", keys: "Mod-3" },
    sidebar: { does: "Show or hide the sidebar", keys: "Ctrl-Mod-s", other: "Mod-Alt-s" },
    top: { does: "To the top of the page", keys: "Mod-ArrowUp" },
    bottom: { does: "To the end of the page", keys: "Mod-ArrowDown" },
  },
  "Pages": {
    "new-page": { does: "New page", keys: "Mod-n" },
    rename: { does: "Rename the page", keys: "F2" },
    duplicate: { does: "Duplicate, in the sidebar", keys: "Mod-d" },
    trash: { does: "Move to Trash, in the sidebar", keys: ["Mod-Backspace", "Mod-Delete"], other: ["Mod-Delete", "Mod-Backspace"] },
    print: { does: "Print the page, or save it as a PDF", keys: "Mod-p" },
    "row-menu": { does: "What can be done with a page, in the sidebar", keys: ["Ctrl-Enter", "Shift-F10", "ContextMenu"] },
  },
  "Tasks and lines": {
    tick: { does: "Tick the task, or untick it", keys: "Mod-Enter" },
    "move-up": { does: "Move the line or block up", keys: "Alt-Mod-ArrowUp", other: "Alt-ArrowUp" },
    "move-down": { does: "Move it down", keys: "Alt-Mod-ArrowDown", other: "Alt-ArrowDown" },
    indent: { does: "Indent the item", keys: "Tab" },
    outdent: { does: "Outdent the item", keys: "Shift-Tab" },
    "line-break": { does: "New line in the same paragraph", keys: "Shift-Enter" },
    fold: { does: "Open or close the block", keys: "Mod-Enter" },
    "block-menu": { does: "Turn into something else; the options of a block or photo", keys: "Mod-/" },
    "move-photo": { does: "Move the chosen photo in its grid", keys: ["Ctrl-Mod-ArrowLeft", "Ctrl-Mod-ArrowRight", "Ctrl-Mod-ArrowUp", "Ctrl-Mod-ArrowDown"], other: ["Alt-Shift-ArrowLeft", "Alt-Shift-ArrowRight", "Alt-Shift-ArrowUp", "Alt-Shift-ArrowDown"], shown: ["⌃⌘← → ↑ ↓", "Alt+Shift+arrows"] },
  },
  "Text": {
    bold: { does: "Bold", keys: "Mod-b" },
    italic: { does: "Italic", keys: "Mod-i" },
    strikethrough: { does: "Strikethrough", keys: "Alt-Mod-x" },
    highlight: { does: "Highlight", keys: "Shift-Mod-h" },
    code: { does: "Code", keys: "Mod-e" },
    "copy-markdown": { does: "Copy as Markdown", keys: "Shift-Mod-c" },
    undo: { does: "Undo", keys: "Mod-z" },
    redo: { does: "Redo", keys: ["Shift-Mod-z", "Mod-y"] },
  },
  "Turn the line into": {
    text: { does: "Text", keys: "Alt-Mod-0" },
    "heading-1": { does: "Heading 1", keys: "Alt-Mod-1" },
    "heading-2": { does: "Heading 2", keys: "Alt-Mod-2" },
    "heading-3": { does: "Heading 3", keys: "Alt-Mod-3" },
    "numbered-list": { does: "Numbered list", keys: "Alt-Mod-7" },
    "bullet-list": { does: "Bulleted list", keys: "Alt-Mod-8" },
    quote: { does: "Quote", keys: "Shift-Mod-b" },
    "code-block": { does: "Code block", keys: "Alt-Mod-c" },
  },
  "In proposed changes": {
    accept: { does: "Accept what is taken", keys: "Mod-Enter" },
    reject: { does: "Reject all of it", keys: ["Mod-Backspace", "Mod-Delete"], other: ["Mod-Delete", "Mod-Backspace"] },
    "each-change": { does: "From change to change", keys: ["ArrowDown", "ArrowUp"], shown: ["↑ ↓", "Up, Down"] },
    "take-or-refuse": { does: "Take the change, or refuse it", keys: ["ArrowLeft", "ArrowRight"], shown: ["← →", "Left, Right"] },
  },
  "The app": {
    "text-larger": { does: "Larger text", keys: "Mod-=" },
    "text-smaller": { does: "Smaller text", keys: "Mod--" },
    "text-normal": { does: "Normal text size", keys: "Mod-0" },
    shortcuts: { does: "This list", keys: "Shift-Mod-/" },
    settings: { does: "Settings", keys: "Mod-," },
  },
} as const satisfies Record<string, Record<string, Shortcut>>;

type Groups = typeof GROUPS;
export type ShortcutId = { [G in keyof Groups]: keyof Groups[G] }[keyof Groups];

const TABLE = Object.assign({}, ...Object.values(GROUPS)) as Record<ShortcutId, Shortcut>;

/** macOS uses Cmd where other systems use Ctrl. */
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** A shortcut's keys on this system, as an editor's keymap names them (`Shift-Mod-g`). */
export function keysOf(id: ShortcutId, mac = isMac()): string[] {
  const { keys, other } = TABLE[id];
  return [(!mac && other) || keys].flat();
}

/** The letter a shortcut's key stands for: the one it types when that is Latin,
 * else by the key's place, so it works with the Ukrainian layout on too, where
 * those keys type л, а and п (PLAN, Phase 7). */
export function letterOf(e: KeyboardEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : "";
}

/** Whether a key press is of the key `name`, whatever else is held. */
function isKey(e: KeyboardEvent, name: string): boolean {
  if (/^[a-z]$/.test(name)) return letterOf(e) === name;
  // (By its place: with Shift, or on a French keyboard, it types no digit.)
  if (/^\d$/.test(name)) return e.code === `Digit${name}` || e.code === `Numpad${name}`;
  switch (name) {
    // (Where a German keyboard has its plus.)
    case "[":
      return e.code === "BracketLeft" && !/^[-+=]$/.test(e.key);
    case "]":
      return e.code === "BracketRight" && !/^[-+=]$/.test(e.key);
    case "=":
      return e.key === "=" || e.key === "+" || e.code === "NumpadAdd";
    case "-":
      return e.key === "-" || e.code === "NumpadSubtract";
    // By its place where it types no Latin sign: on the Ukrainian layout it is "б".
    case ",":
      return e.key === "," || (e.code === "Comma" && !/^[ -~]$/.test(e.key));
    default:
      return e.key === name;
  }
}

/** `/` or `?`, whichever a key press is: by the sign, wherever a keyboard has it (⇧7 is
 * a German one's `/`), else by the key's place (it types a full stop on the Ukrainian).
 * With ⌘ held macOS leaves ⇧ out of the sign: ⌘? comes as ⇧ and `/`. (Not taken here, it
 * opened macOS's own Help menu.) */
function slashOf(e: KeyboardEvent): "/" | "?" | null {
  if (e.key === "?" || (e.key === "/" && e.code !== "Slash")) return e.key;
  return e.code === "Slash" && !/^[-_]$/.test(e.key) ? (e.shiftKey ? "?" : "/") : null;
}

/** Whether a key press is the shortcut `id`: its key, with its modifiers and no others. */
export function pressed(e: KeyboardEvent, id: ShortcutId, mac = isMac()): boolean {
  if (e.isComposing) return false;
  return keysOf(id, mac).some((keys) => {
    const held = keys.split("-");
    // (`Mod--`: the key is the dash itself.)
    const name = held.pop() || (held.pop(), "-");
    const wants = (modifier: string) => held.includes(modifier);
    const [meta, ctrl] = mac ? [wants("Mod"), wants("Ctrl")] : [false, wants("Mod") || wants("Ctrl")];
    if (e.metaKey !== meta || e.ctrlKey !== ctrl || e.altKey !== wants("Alt")) return false;
    if (name === "/") return slashOf(e) === (wants("Shift") ? "?" : "/");
    return (e.shiftKey === wants("Shift") || name === "=") && isKey(e, name);
  });
}

const MAC_SIGNS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Mod: "⌘", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Enter: "↩", Backspace: "⌫", Delete: "⌦", Tab: "⇥" };
const OTHER_NAMES: Record<string, string> = { Mod: "Ctrl", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };
const ORDER = ["Ctrl", "Alt", "Shift", "Mod"];

/** A shortcut's name as menus have it: `⌥⌘↑` on a Mac, `Ctrl+Alt+Up` elsewhere. */
export function shortcutName(id: ShortcutId, mac = isMac()): string {
  return keysName(keysOf(id, mac)[0], mac);
}

/** The same for the list of shortcuts. */
export const listedName = (id: ShortcutId, mac = isMac()): string => TABLE[id].shown?.[mac ? 0 : 1] ?? shortcutName(id, mac);

export function keysName(keys: string, mac = isMac()): string {
  const held = keys.split("-");
  const name = held.pop() || (held.pop(), "-");
  // (⇧⌘/ is ⌘? to everyone, and ⌘= is ⌘+.)
  const [modifiers, key] = name === "/" && held.includes("Shift") && mac ? [held.filter((modifier) => modifier !== "Shift"), "?"] : [held, name];
  const shown = key === "=" ? "+" : key === "-" ? "−" : key.length === 1 ? key.toUpperCase() : key;
  if (mac) return [...ORDER.filter((modifier) => modifiers.includes(modifier)), shown].map((part) => MAC_SIGNS[part] ?? part).join("");
  return [...["Mod", "Ctrl", "Alt", "Shift"].filter((modifier) => modifiers.includes(modifier)), shown].map((part) => OTHER_NAMES[part] ?? part).join("+");
}

/** What typed at the start of a line, or anywhere, makes something. The list has it last. */
export const TYPED: readonly { keys: string; does: string }[] = [
  { keys: "/", does: "Everything that can be added" },
  { keys: "[[", does: "A link to a page" },
  { keys: "[] ", does: "A task" },
  { keys: "- ", does: "A list" },
  { keys: "1. ", does: "A numbered list" },
  { keys: "# ", does: "A heading, ## a smaller one" },
  { keys: "> ", does: "A quote" },
  { keys: "``` ", does: "A code block" },
  { keys: "---", does: "A line across the page" },
];

/** Every shortcut, by its group, for the list. */
export const shortcutGroups = (): { group: string; shortcuts: { id: ShortcutId; does: string }[] }[] =>
  Object.entries(GROUPS).map(([group, shortcuts]) => ({ group, shortcuts: Object.entries(shortcuts).map(([id, { does }]) => ({ id: id as ShortcutId, does })) }));
