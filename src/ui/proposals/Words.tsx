import { visibly } from "../../lib/characters";

/** Text that an agent wrote, or that holds some of it: always plain text, on its own
 * (what runs from right to left in it turns nothing around it), and with what shows
 * nothing told by its code. */
export function Words({ text }: { text: string }) {
  return (
    <bdi>
      {visibly(text).map((part, i) =>
        part.code ? (
          <span key={i} className="unseen-character">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </bdi>
  );
}
