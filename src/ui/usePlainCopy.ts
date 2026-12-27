import { useEffect } from "react";

/** What is copied from the window itself (a title, a notice, Properties) is its
 * words alone. WebKit would add the colours it is shown in, and what was copied
 * from a dark window would be pale on white in a letter. The page's text is the
 * editor's to copy, and a field's is the field's. */
export function usePlainCopy() {
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      // (A title selected whole ends in a line break of its box.)
      const text = (document.getSelection()?.toString() ?? "").replace(/\n+$/, "");
      if (e.defaultPrevented || !e.clipboardData || !text || target?.closest("input, textarea, .ProseMirror")) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", text);
    };
    document.addEventListener("copy", onCopy);
    return () => document.removeEventListener("copy", onCopy);
  }, []);
}
