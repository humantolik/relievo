// What the headless app puts into the page before the app's own code runs
// (Playwright's addInitScript): Tauri's side of `window`, and eyes and hands
// for the server: what can be read on screen, where a text is, what is at a
// point, copy and paste through a clipboard of its own.
//
// `installInPage` is sent as source, so it uses nothing outside itself.

export function installInPage() {
  if (window !== window.top) return;

  // --- Tauri -----------------------------------------------------------------

  const callbacks = new Map();
  const listeners = new Map();
  let nextId = 1;
  const runCallback = (id, data) => callbacks.get(id)?.(data);

  async function invoke(cmd, args = {}) {
    if (cmd === "plugin:event|listen") {
      const id = nextId++;
      if (!listeners.has(args.event)) listeners.set(args.event, new Map());
      listeners.get(args.event).set(id, args.handler);
      return id;
    }
    if (cmd === "plugin:event|unlisten") {
      listeners.get(args.event)?.delete(args.eventId);
      return null;
    }
    const answer = await window.__headlessInvoke(cmd, args);
    if (answer.ok) return answer.value;
    throw answer.error;
  }

  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    invoke,
    callbacks,
    runCallback,
    unregisterCallback: (id) => callbacks.delete(id),
    transformCallback(callback, once = false) {
      const id = nextId++;
      callbacks.set(id, (data) => {
        if (once) callbacks.delete(id);
        return callback?.(data);
      });
      return id;
    },
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    // The form Tauri uses on Windows: headless WebKit can't be taught a
    // scheme of its own, and the app's CSP allows both.
    convertFileSrc: (file, protocol = "asset") => `http://${protocol}.localhost/${encodeURIComponent(file)}`,
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (event, id) => listeners.get(event)?.delete(id) };

  /** An event from the Rust side; how many listened. */
  function emit(event, payload) {
    const heard = [...(listeners.get(event) ?? [])];
    for (const [id, handler] of heard) runCallback(handler, { event, id, payload });
    return heard.length;
  }

  // --- What is on screen -------------------------------------------------------

  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const cut = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const spaces = (s) => s.replace(/[\s\u00a0\u200b\ufeff]+/g, " ");
  const short = (s, n = 60) => {
    const one = spaces(s).trim();
    return one.length > n ? `${one.slice(0, n)}…` : one;
  };

  /** The part of the window `el` can be seen in: every box above it that
   * hides what overflows cuts it down. */
  function clipOf(el) {
    let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let at = el; at && at !== document.documentElement; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (at !== document.body && (style.overflowX !== "visible" || style.overflowY !== "visible")) clip = cut(clip, box(at.getBoundingClientRect()));
      if (style.position === "fixed") break;
    }
    return clip;
  }

  const opaque = (el) => {
    const { backgroundColor, backgroundImage } = getComputedStyle(el);
    if (backgroundImage !== "none") return true;
    const alpha = /rgba?\([^)]*?(?:[,/]\s*([\d.]+))?\)$/.exec(backgroundColor);
    return backgroundColor.startsWith("rgba") ? Number(alpha?.[1] ?? 1) > 0.9 : backgroundColor !== "transparent";
  };

  /** What lies over `el` at a point: null when nothing does, "over" when a
   * click there would go to something else, "hidden" when it can't be read
   * either. */
  function coverAt(el, x, y) {
    if (getComputedStyle(el).pointerEvents === "none") return null;
    const stack = document.elementsFromPoint(x, y);
    const own = stack.findIndex((over) => over === el || el.contains(over) || over.contains(el));
    if (own === 0) return null;
    return stack.slice(0, own < 0 ? undefined : own).some(opaque) ? "hidden" : "over";
  }

  const skipped = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const isField = (el) => el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
  const fieldText = (el) => (el.tagName === "SELECT" ? (el.selectedOptions[0]?.text ?? "") : el.value || el.placeholder || "");

  /** The text a `::before` or `::after` draws (a placeholder, a marker). */
  function drawn(el, pseudo) {
    const { content, display, opacity, visibility } = getComputedStyle(el, pseudo);
    if (display === "none" || opacity === "0" || visibility === "hidden") return "";
    const attr = /^attr\(([\w-]+)\)$/.exec(content);
    const text = attr ? (el.getAttribute(attr[1]) ?? "") : (/^"(.*)"$/s.exec(content)?.[1] ?? "");
    return text && display !== "inline" ? ` ${text} ` : text;
  }

  /** Whether `el` stands in a line of its parent's text (code in a sentence). */
  function inText(el) {
    const { display } = getComputedStyle(el);
    if (display === "inline" || display === "contents") return true;
    return display.startsWith("inline-") && [...el.parentElement.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
  }

  /** The page's text in reading order, one entry per block (paragraph, cell,
   * button, field): its parts are text nodes, fields and drawn texts. */
  function blocksOfText() {
    const groups = new Map();
    const add = (el, part) => {
      let block = el;
      while (block !== document.body && block.parentElement && inText(block)) block = block.parentElement;
      if (!groups.has(block)) groups.set(block, { el: block, parts: [] });
      groups.get(block).parts.push({ el, ...part });
    };
    (function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data) add(node.parentElement, { node, text: node.data });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || skipped.has(node.tagName) || !shown(node)) {
        // An element that can't be seen may hold one that can (visibility).
        if (node.nodeType === Node.ELEMENT_NODE && !skipped.has(node.tagName) && getComputedStyle(node).display !== "none") for (const child of node.children) walk(child);
        return;
      }
      if (node.tagName === "BR") return void add(node, { text: " " });
      if (isField(node)) {
        if (node.type !== "checkbox" && node.type !== "radio" && node.type !== "file") groups.set(node, { el: node, parts: [{ el: node, field: true, text: fieldText(node) }] });
        return;
      }
      const before = drawn(node, "::before");
      if (before) add(node, { drawn: true, text: before });
      for (const child of node.childNodes) walk(child);
      const after = drawn(node, "::after");
      if (after) add(node, { drawn: true, text: after });
    })(document.body);
    return [...groups.values()];
  }

  const rangeRects = (node, from, to) => {
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    return [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
  };

  /** Whether a rect of `el` can be read: mostly inside `clip`, nothing opaque over it. */
  function readable(el, rect, clip) {
    const seen = cut(box(rect), clip);
    const [w, h] = [seen.right - seen.left, seen.bottom - seen.top];
    if (w <= 0 || h < Math.min(rect.height / 2, 6)) return false;
    return coverAt(el, (seen.left + seen.right) / 2, (seen.top + seen.bottom) / 2) !== "hidden";
  }

  /** What of a part can be read, and where. */
  function seenPart(part) {
    const clip = clipOf(part.el);
    if (!part.node) {
      const rect = part.el.getBoundingClientRect();
      const ok = rect.width > 0 && rect.height > 0 && readable(part.el, rect, clip);
      return { text: ok || part.text === " " ? part.text : "", rects: ok ? [rect] : [] };
    }
    const rects = rangeRects(part.node, 0, part.node.length);
    const inside = (r) => r.left >= clip.left - 1 && r.right <= clip.right + 1 && r.top >= clip.top - 1 && r.bottom <= clip.bottom + 1;
    if (rects.length === 0) return { text: part.text.trim() ? "" : " ", rects };
    if (rects.every(inside)) return rects.some((r) => readable(part.el, r, clip)) ? { text: part.text, rects } : { text: "", rects: [] };
    if (!rects.some((r) => readable(part.el, r, clip))) return { text: "", rects: [] };
    // Partly out of sight: word by word, and letter by letter in a word cut off.
    let text = "";
    const kept = [];
    const see = (from, to) => {
      const at = rangeRects(part.node, from, to);
      const ok = at.length > 0 && at.every((r) => inside(r) && readable(part.el, r, clip));
      if (ok) kept.push(...at);
      return ok;
    };
    for (const { 0: word, index } of part.text.matchAll(/\S+/g)) {
      if (see(index, index + word.length)) text += `${word} `;
      else {
        const some = [...word].filter((_, i) => see(index + i, index + i + 1)).join("");
        if (some) text += `${some}… `;
      }
    }
    return { text, rects: kept };
  }

  const around = (rects) => ({
    left: Math.min(...rects.map((r) => r.left)),
    top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.max(...rects.map((r) => r.bottom)),
  });

  const REGION = 'dialog, [role="dialog"], [role="menu"], [role="listbox"], aside, nav, main';

  /** What a person can read in the window now, as lines with their places.
   * `everything`: also what is scrolled out of sight. `apart`: things side by
   * side aren't put on one line, so each has its own place. */
  function readScreen(everything = false, apart = false) {
    const lines = [];
    let last = null;
    for (const { el, parts } of blocksOfText()) {
      const seen = parts.map((part) => {
        if (!everything) return seenPart(part);
        return { text: part.text, rects: part.node ? rangeRects(part.node, 0, part.node.length) : [part.el.getBoundingClientRect()] };
      });
      const rects = seen.flatMap((s) => s.rects);
      const text = spaces(seen.map((s) => s.text).join("")).trim();
      if (!text || rects.length === 0) continue;
      const at = around(rects);
      const region = el.closest(REGION);
      const row = el.closest("tr");
      // Next to the last one on the same line, or in the same table row.
      const beside =
        !apart &&
        last !== null &&
        last.region === region &&
        ((row !== null && row === last.row) ||
          (at.left >= last.at.right - 2 && Math.abs((at.top + at.bottom - last.at.top - last.at.bottom) / 2) < Math.min(at.bottom - at.top, last.at.bottom - last.at.top) / 2));
      if (beside) {
        last.line.text += row ? ` | ${text}` : `   ${text}`;
      } else {
        const r = region?.getBoundingClientRect();
        const name = region && `${region.getAttribute("role") ?? region.tagName.toLowerCase()} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
        lines.push({ text, x: Math.round((at.left + at.right) / 2), y: Math.round((at.top + at.bottom) / 2), region: name });
      }
      last = { region, row, at, line: lines.at(-1) };
    }
    return lines;
  }

  /** Every place `wanted` is written, best first: `rank` 0 is a block that
   * says just that, 1 whole words, 2 part of a word (+0.5 when only the
   * letter case differs). `end`: "start", "end" or the middle of the text. */
  function findText(wanted, end) {
    const query = spaces(wanted).trim();
    const found = [];
    const place = (el, rects, rank, context, how) => {
      const clip = clipOf(el);
      const inSight = rects.map((r) => cut(box(r), clip)).filter((r) => r.right - r.left > 1 && r.bottom - r.top > 3);
      const r = end === "end" ? inSight.at(-1) : inSight[0];
      if (!r) {
        const all = rects.length ? around(rects) : null;
        const where = !all ? "not drawn" : all.top >= clip.bottom ? "below" : all.bottom <= clip.top ? "above" : all.left >= clip.right ? "to the right" : "to the left";
        found.push({ rank, context, how, where });
        return;
      }
      const x = end === "start" ? r.left + 0.5 : end === "end" ? r.right - 0.5 : (r.left + r.right) / 2;
      const y = (r.top + r.bottom) / 2;
      found.push({ rank, context, how, x, y, covered: coverAt(el, x, y) !== null });
    };
    for (const { el, parts } of blocksOfText()) {
      // A field's text and a drawn one have no letters to point at: the whole box.
      for (const p of parts.filter((part) => part.field || part.drawn)) {
        const text = spaces(p.text).trim();
        if (text.toLowerCase().includes(query.toLowerCase())) place(p.el, [p.el.getBoundingClientRect()], text === query ? 0 : text.startsWith(query) ? 1 : 2, short(text), null);
      }
      // The block's text with spaces folded, and where each letter is.
      let text = "";
      const at = [];
      for (const p of parts) {
        if (p.drawn || p.field) continue;
        [...p.text].reduce((offset, letter) => {
          const one = spaces(letter);
          if (one !== " " || (text && !text.endsWith(" "))) {
            for (let i = 0; i < one.length; i++) at.push({ node: p.node, offset, to: offset + letter.length, el: p.el });
            text += one;
          }
          return offset + letter.length;
        }, 0);
      }
      for (const [hay, needle, more] of [[text, query, 0], [text.toLowerCase(), query.toLowerCase(), 0.5]]) {
        // Folding the case can change a text's length (İ): no match then.
        if (hay.length !== at.length || !needle) continue;
        let hit = false;
        for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
          hit = true;
          const [first, final] = [at[i], at[i + needle.length - 1]];
          if (!first.node || !final.node) continue;
          const range = document.createRange();
          range.setStart(first.node, first.offset);
          range.setEnd(final.node, final.to);
          const letter = /[\p{L}\p{N}]/u;
          const whole = !letter.test(hay[i - 1] ?? "") && !letter.test(hay[i + needle.length] ?? "");
          const rank = hay.trim() === needle ? 0 : whole ? 1 : 2;
          place(first.el, [...range.getClientRects()], rank + more, short(text), null);
        }
        if (hit) break;
      }
    }
    if (found.length === 0) {
      // What has no text of its own: an icon's name, as a screen reader says it.
      for (const el of document.querySelectorAll("[aria-label], [title], img[alt]")) {
        const name = spaces(el.getAttribute("aria-label") ?? el.getAttribute("title") ?? el.getAttribute("alt")).trim();
        if (!name.toLowerCase().includes(query.toLowerCase()) || !shown(el)) continue;
        place(el, [el.getBoundingClientRect()], name === query ? 0 : name.toLowerCase() === query.toLowerCase() ? 0.5 : 2, short(name), "name");
      }
    }
    return found.sort((a, b) => a.rank - b.rank);
  }

  /** Resolves once the page has been drawn (again), a second at most. */
  const redrawn = () => new Promise((resolve) => void (setTimeout(resolve, 1000), requestAnimationFrame(() => requestAnimationFrame(resolve))));

  /** Resolves once the page has been drawn and nothing in it has changed for
   * a moment (1.5 s at most). */
  const quiet = () =>
    new Promise((resolve) => {
      const watch = new MutationObserver(() => {
        clearTimeout(still);
        still = setTimeout(done, 80);
      });
      const done = () => {
        watch.disconnect();
        clearTimeout(limit);
        void redrawn().then(resolve);
      };
      let still = setTimeout(done, 80);
      const limit = setTimeout(() => {
        clearTimeout(still);
        done();
      }, 1500);
      watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    });

  const ROLES = { A: "link", BUTTON: "button", IMG: "image", TEXTAREA: "text field", SELECT: "list", H1: "heading", H2: "heading", H3: "heading", H4: "heading", LABEL: "button", LI: "list item", TD: "cell", TH: "cell", P: "text" };

  /** A few words on an element: what it is and what it says. */
  function describe(el) {
    if (!el || el === document.body || el === document.documentElement) return "nothing";
    const near = el.closest('a, button, input, textarea, select, label, img, [role]:not([role="group"]), [contenteditable="true"], li, td, th, h1, h2, h3, h4, p');
    if (!near) return "blank space";
    if (near.isContentEditable && near.contentEditable === "true") return "an editable text";
    const role = near.getAttribute("role") ?? (near.tagName === "INPUT" ? (near.type === "checkbox" ? "checkbox" : "text field") : (ROLES[near.tagName] ?? "something"));
    const says = near.getAttribute("aria-label") ?? (isField(near) ? fieldText(near) : near.textContent) ?? "";
    const name = short(says || near.getAttribute("alt") || near.getAttribute("title") || "");
    return name ? `${role} “${name}”` : role;
  }

  const describeAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return { what: describe(el), cursor: el ? getComputedStyle(el).cursor : null, tooltip: el?.closest("[title]")?.getAttribute("title") || null };
  };

  /** The boxes that scroll under a point, inner first, and where they stand. */
  function scrollersAt(x, y) {
    const out = [];
    for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(el);
      const root = el === document.scrollingElement;
      const down = el.scrollHeight - el.clientHeight;
      const right = el.scrollWidth - el.clientWidth;
      if ((down > 0 && (root || /auto|scroll/.test(overflowY))) || (right > 0 && (root || /auto|scroll/.test(overflowX)))) out.push({ top: Math.round(el.scrollTop), left: Math.round(el.scrollLeft), down, right });
    }
    return out;
  }

  /** Brings the first place `wanted` is written into view. */
  function scrollToText(wanted) {
    const query = spaces(wanted).trim().toLowerCase();
    for (const { parts } of blocksOfText()) {
      if (!spaces(parts.map((p) => p.text).join("")).toLowerCase().includes(query)) continue;
      const own = parts.find((p) => spaces(p.text).toLowerCase().includes(query)) ?? parts[0];
      own.el.scrollIntoView({ block: "center", behavior: "instant" });
      return true;
    }
    return false;
  }

  // --- The keyboard's shortcuts, and a clipboard of its own ---------------------

  const focused = () => document.activeElement ?? document.body;

  /** A key pressed with Cmd held, sent by script: Playwright's own WebKit
   * window would take some of them for its menu. */
  function shortcut(type, init) {
    return focused().dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, ...init }));
  }

  /** Where copy, cut and paste go: the field with the caret, or the element
   * the selection starts in. */
  function clipboardTarget() {
    const el = focused();
    if (isField(el)) return el;
    const at = getSelection()?.anchorNode;
    const from = at?.nodeType === Node.ELEMENT_NODE ? at : at?.parentElement;
    return from && (el === document.body || el.contains(from)) ? from : el;
  }

  const base64 = (bytes) => {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(binary);
  };
  const toFile = ({ name, type, dataBase64 }) => new File([Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0))], name, { type });

  /** Copy or cut. Resolves to what goes on the clipboard (null: nothing was
   * selected) and whether the page still has to delete it itself. */
  async function copy(kind) {
    const target = clipboardTarget();
    const data = new DataTransfer();
    const event = new ClipboardEvent(kind, { bubbles: true, cancelable: true, composed: true, clipboardData: data });
    if (!target.dispatchEvent(event)) {
      const texts = Object.fromEntries([...data.types].filter((t) => t !== "Files").map((t) => [t, data.getData(t)]));
      const files = await Promise.all([...data.files].map(async (f) => ({ name: f.name, type: f.type, dataBase64: base64(new Uint8Array(await f.arrayBuffer())) })));
      return { clip: { texts, files }, remove: false };
    }
    if (isField(target)) {
      const text = target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0);
      return { clip: text ? { texts: { "text/plain": text }, files: [] } : null, remove: kind === "cut" && text !== "" };
    }
    const selection = getSelection();
    if (!selection || selection.isCollapsed) return { clip: null, remove: false };
    const holder = document.createElement("div");
    holder.append(selection.getRangeAt(0).cloneContents());
    return { clip: { texts: { "text/plain": selection.toString(), "text/html": holder.innerHTML }, files: [] }, remove: kind === "cut" && target.isContentEditable };
  }

  const transfer = ({ texts, files }) => {
    const data = new DataTransfer();
    for (const [type, text] of Object.entries(texts)) data.setData(type, text);
    for (const file of files) data.items.add(toFile(file));
    return data;
  };

  /** Paste. The text the browser itself would type now, or null. */
  function paste(clip) {
    const target = clipboardTarget();
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData: transfer(clip) });
    if (!target.dispatchEvent(event)) return null;
    return isField(target) ? (clip.texts["text/plain"] ?? null) : null;
  }

  /** Files let go over a point, as from Finder. False when nothing there takes them. */
  function dropFiles(files, x, y) {
    const data = transfer({ texts: {}, files });
    const over = (type) => {
      const el = document.elementFromPoint(x, y) ?? document.body;
      return !el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: data }));
    };
    over("dragenter");
    // Any drag over a page's own text is taken by the browser, prevented or not.
    const editable = document.elementFromPoint(x, y)?.isContentEditable === true;
    if (!over("dragover") && !editable) {
      over("dragleave");
      return false;
    }
    return over("drop");
  }

  // The page's own ways to the clipboard (a Copy button) use the same one.
  const own = {
    writeText: (text) => window.__headlessClipboard({ texts: { "text/plain": String(text) }, files: [] }),
    readText: async () => (await window.__headlessClipboard(null))?.texts["text/plain"] ?? "",
    write: async (items) => {
      const texts = {};
      const files = [];
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("text/")) texts[type] = await blob.text();
          else files.push({ name: "image", type, dataBase64: base64(new Uint8Array(await blob.arrayBuffer())) });
        }
      }
      await window.__headlessClipboard({ texts, files });
    },
    read: () => Promise.reject(new DOMException("Not in the headless app", "NotAllowedError")),
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: own });
  const execCommand = document.execCommand.bind(document);
  document.execCommand = (command, ...rest) => {
    if (!/^(copy|cut|paste)$/i.test(command)) return execCommand(command, ...rest);
    if (/^paste$/i.test(command)) return false;
    void copy(command.toLowerCase()).then(({ clip }) => clip && window.__headlessClipboard(clip));
    return true;
  };

  /** Another app comes to the front, or this one again. */
  function windowFocus(comes) {
    const el = focused();
    const send = (type, bubbles) => el !== document.body && el.dispatchEvent(new FocusEvent(type, { bubbles }));
    if (comes) {
      window.dispatchEvent(new FocusEvent("focus"));
      send("focus", false);
      send("focusin", true);
    } else {
      send("blur", false);
      send("focusout", true);
      window.dispatchEvent(new FocusEvent("blur"));
    }
  }

  Object.defineProperty(window, "__headless", {
    value: { emit, quiet, drawn: redrawn, readScreen, findText, describeAt, focusedOn: () => describe(document.activeElement), scrollersAt, scrollToText, shortcut, copy, paste, dropFiles, windowFocus },
  });
}
