// Draws a proposed change in its page (lib/proposalPage.ts), as plain elements: no
// picture is asked for, no link leads anywhere, no HTML is run, whatever the text says.
// Every line that changes is there; long stretches that stay are folded, with how many
// lines they are.

import { memo, useMemo, useState, type ReactNode } from "react";
import type { DiffLine } from "../../lib/lineDiff";
import type { Inside } from "../../lib/markdownLines";
import { pageOf, type Part, type Row, type Stretch } from "../../lib/proposalPage";
import { visibly } from "../../lib/characters";
import { Words } from "./Words";

/** What is said beside a line. */
export interface Note {
  text: string;
  warns?: true;
}

interface ChangedPageProps {
  stretches: readonly Stretch[];
  /** By the piece's number. */
  taken: ReadonlySet<number>;
  /** Null when there is only one thing to decide: the buttons below do that. */
  onTake: ((piece: number, take: boolean) => void) | null;
  /** What is said beside lines, by `rowKey`. */
  notes: ReadonlyMap<string, readonly Note[]>;
  /** The number a line of the agent's text has on the page as it would be. */
  numberOf: (now: number) => number | null;
  lines: { before: readonly string[]; proposed: readonly string[] };
}

export const rowKey = ({ was, now }: { was?: number; now?: number }) => (now !== undefined ? `now ${now}` : `was ${was}`);

/** Lines of a stretch that stays, on each side of a fold. */
const AROUND = 3;
/** A stretch this long is worth folding. */
const FOLDED_FROM = 12;

export const ChangedPage = memo(function ChangedPage({ stretches, taken, onTake, notes, numberOf, lines }: ChangedPageProps) {
  const pieces = stretches.filter((stretch) => stretch.piece !== null).length;
  return (
    <div className="changed-page">
      {stretches.map((stretch, i) =>
        stretch.piece === null ? (
          <Stays key={`stays ${i}`} rows={stretch.rows} first={i === 0} last={i === stretches.length - 1} numberOf={numberOf} lines={lines} notes={notes} />
        ) : (
          <PieceView
            key={`piece ${stretch.piece}`}
            stretch={stretch}
            of={pieces}
            isTaken={taken.has(stretch.piece)}
            onTake={onTake}
            notes={notes}
            numberOf={numberOf}
            lines={lines}
          />
        ),
      )}
    </div>
  );
});

/** A page as it reads, with nothing to decide: plain elements as above, without its
 * settings. For one that isn't open, a deleted one say. */
export function PageAsRead({ text }: { text: string }) {
  const rows = useMemo(() => pageOf(text, text, []).flatMap((stretch) => stretch.rows).filter((row) => row.kind !== "settings"), [text]);
  return (
    <div className="changed-page">
      <Rows rows={rows} notes={NO_NOTES} numberOf={() => null} lines={NO_LINES} />
    </div>
  );
}
const NO_LINES = { before: [], proposed: [] };

type RowsProps = Pick<ChangedPageProps, "notes" | "numberOf" | "lines"> & { rows: readonly Row[]; /** As the file has them. */ asLines?: boolean };

/** Lines that stay: folded, but for those next to a change. */
function Stays({ rows, first, last, ...props }: RowsProps & { first: boolean; last: boolean }) {
  const [open, setOpen] = useState(false);
  const [before, after] = [first ? 0 : AROUND, last ? 0 : AROUND];
  // (The page's properties are no text of the page: they are shown where they change.)
  const settings = rows.filter((row) => row.kind === "settings").length;
  const folds = !open && (rows.length > FOLDED_FROM || settings > 0);
  if (!folds) return <Rows rows={rows} {...props} />;
  const from = rows.length > FOLDED_FROM ? before : 0;
  const to = rows.length > FOLDED_FROM ? rows.length - after : settings;
  const hidden = rows.slice(from, to);
  // (Where one is, in a long page: the last heading that is folded.)
  const heading = hidden.filter((row) => row.kind === "heading").at(-1);
  return (
    <>
      <Rows rows={rows.slice(0, from)} {...props} />
      <button type="button" className="folded" onClick={() => setOpen(true)}>
        {settings === hidden.length ? `The page's properties stay as they are (${count(hidden.length)})` : `${count(hidden.length)} ${hidden.length === 1 ? "stays" : "stay"} as ${hidden.length === 1 ? "it is" : "they are"}`}
        {heading && !last && (
          <>
            , down to “<Words text={heading.parts.map((part) => part.text).join("").slice(0, 60)} />”
          </>
        )}
      </button>
      <Rows rows={rows.slice(to)} {...props} />
    </>
  );
}
const count = (n: number) => `${n.toLocaleString("en-US")} line${n === 1 ? "" : "s"}`;

interface PieceViewProps extends Omit<RowsProps, "rows"> {
  stretch: Extract<Stretch, { piece: number }>;
  of: number;
  isTaken: boolean;
  onTake: ChangedPageProps["onTake"];
}

/** One change, with what it does in words, and its two buttons. Whether it is taken or
 * refused, the same lines are there: nothing moves under the hand. */
const PieceView = memo(function PieceView({ stretch: { piece, rows, says, needsLines }, of, isTaken, onTake, ...props }: PieceViewProps) {
  const label = of === 1 ? "The change" : `Change ${piece + 1} of ${of}`;
  return (
    <section className={`piece ${isTaken ? "taken" : "refused"}`} aria-label={label} data-piece={piece}>
      <div className="piece-head">
        <p>
          <b>{label}</b>{" "}
          <span>
            <Words text={says} />
          </span>
        </p>
        {onTake && <TakeOrRefuse what={label} isTaken={isTaken} onTake={(take) => onTake(piece, take)} />}
      </div>
      <Rows rows={rows} {...props} />
      {needsLines && (
        <div className="own-lines">
          <p>In the file:</p>
          <Rows rows={rows} asLines {...props} notes={NO_NOTES} />
        </div>
      )}
    </section>
  );
});
const NO_NOTES: ReadonlyMap<string, readonly Note[]> = new Map();

export function TakeOrRefuse({ what, isTaken, onTake }: { what: string; isTaken: boolean; onTake: (take: boolean) => void }) {
  return (
    <div className="take-or-refuse" role="group" aria-label={what}>
      <button type="button" aria-pressed={isTaken} title={isTaken ? "It changes with your yes" : "Take it (←)"} onClick={() => !isTaken && onTake(true)}>
        {isTaken ? "Taken" : "Take"}
      </button>
      <button type="button" aria-pressed={!isTaken} title={isTaken ? "Refuse it: this stays as it was (→)" : "It stays as it was"} onClick={() => isTaken && onTake(false)}>
        {isTaken ? "Refuse" : "Refused"}
      </button>
    </div>
  );
}

function Rows({ rows, asLines = false, notes, numberOf, lines }: RowsProps) {
  return rows.map((row, i) => {
    const said = notes.get(rowKey(row));
    return (
      <div key={`${rowKey(row)} ${row.side}`} className="line">
        {asLines ? <FileLines row={row} numberOf={numberOf} lines={lines} /> : <PageLine row={row} above={rows[i - 1]} below={rows[i + 1]} />}
        {said?.map(({ text, warns }) => (
          <p key={text} className={`said${warns ? " warns" : ""}`} role="note">
            <Words text={text} />
          </p>
        ))}
      </div>
    );
  });
}

// --- As the page reads -----------------------------------------------------------------

const SIDES = { goes: "This goes: ", comes: "This comes: " } as const;

const PageLine = memo(function PageLine({ row, above, below }: { row: Row; above?: Row; below?: Row }) {
  const { kind, side, level, inside, item } = row;
  if (kind === "blank" && side === "stays") return null;
  if (kind === "signs" && row.parts.length === 0) return side === "stays" ? null : <p className="page-line signs">{side === "goes" ? <del>Signs of a block</del> : <ins>Signs of a block</ins>}</p>;
  const isWhole = side === "goes" || side === "comes";
  let content: ReactNode;
  if (kind === "rule") content = <hr />;
  else if (kind === "blank") content = <i>an empty line</i>;
  else if (kind === "row") {
    const cells = Array.from({ length: Math.max(level ?? 1, ...row.parts.map((part) => part.cell + 1)) }, (_, cell) => row.parts.filter((part) => part.cell === cell));
    content = cells.map((parts, i) => (
      <span key={i} className="cell">
        <Parts parts={parts} />
      </span>
    ));
  } else content = <Parts parts={row.parts} />;
  if (isWhole) {
    const Side = side === "goes" ? "del" : "ins";
    content = (
      <Side>
        <span className="unseen">{SIDES[side]}</span>
        {content}
      </Side>
    );
  }
  const heading = kind === "heading" ? { role: "heading", "aria-level": level } : {};
  // One look for one block on several lines: its corners are at its ends.
  const isSame = (other: Row | undefined, depth: number) => other?.inside[depth]?.id === inside[depth]?.id && other !== undefined && other.side === side;
  return (
    <div className={`page-line ${kind} ${side}${row.starts ? " starts" : ""}${kind === "heading" ? ` h${level}` : ""}${row.head ? " head" : ""}`}>
      {inside.reduceRight<ReactNode>(
        (within, one, depth) => (
          <Container one={one} item={depth === inside.length - 1 ? item : undefined} opens={!isSame(above, depth)} closes={!isSame(below, depth)}>
            {within}
          </Container>
        ),
        <div className="words" {...heading} style={kind === "row" ? { gridTemplateColumns: `repeat(${Math.max(level ?? 1, 1)}, minmax(0, 1fr))` } : undefined}>
          {content}
        </div>,
      )}
    </div>
  );
});

const TASK_WORDS: Record<string, string> = { " ": "open task", x: "done task", X: "done task", "/": "half done task", "-": "canceled task" };

function Container({ one, item, opens, closes, children }: { one: Inside; item?: Row["item"]; opens: boolean; closes: boolean; children: ReactNode }) {
  if (one.kind === "item") {
    const { mark, task } = item ?? {};
    return (
      <div className="in-item">
        {task !== undefined ? (
          <span className={`box ${task === " " ? "open" : /x/i.test(task) ? "done" : task === "/" ? "half" : task === "-" ? "cancelled" : "other"}`} role="img" aria-label={TASK_WORDS[task] ?? `task marked ${task}`}>
            {/[ xX/-]/.test(task) ? "" : task}
          </span>
        ) : (
          mark !== undefined && <span className={mark === "•" ? "bullet" : "number"}>{mark === "•" ? "" : mark}</span>
        )}
        {children}
      </div>
    );
  }
  return (
    <div className={`in-${one.kind}${opens ? " opens" : ""}${closes ? " closes" : ""}`} data-colour={one.colour}>
      {children}
    </div>
  );
}

const TAGS = { strong: "strong", emphasis: "em", strike: "s", code: "code", mark: "mark", note: "sup" } as const;

function Parts({ parts }: { parts: readonly Part[] }) {
  return parts.map((part, i) => {
    let content: ReactNode = part.text;
    if (part.of === "unseen") content = <span className="unseen-character">{part.text}</span>;
    else if (part.of === "picture") content = <span className="picture">Picture: {part.text}</span>;
    else if (part.of === "address") {
      content = (
        <span className="address">
          <span className="unseen">, which leads to </span>
          {part.text}
        </span>
      );
    } else if (part.of === "sign") content = <span className="sign">{part.text}</span>;
    else {
      for (const mark of part.marks) {
        if (mark === "link") content = <span className="link">{content}</span>;
        else if (mark === "html") content = <span className="html">{content}</span>;
        else {
          const Tag = TAGS[mark];
          content = <Tag>{content}</Tag>;
        }
      }
    }
    if (part.change === "goes") return <del key={i}>{content}</del>;
    if (part.change === "comes") return <ins key={i}>{content}</ins>;
    return <span key={i}>{content}</span>;
  });
}

// --- As the file has it ------------------------------------------------------------------

function FileLines({ row, numberOf, lines }: { row: Row; numberOf: (now: number) => number | null; lines: ChangedPageProps["lines"] }) {
  const { side, was, now } = row;
  return (
    <>
      {side !== "stays" && was !== undefined && <FileLine side="goes" number={was} line={lines.before[was - 1]} />}
      {now !== undefined && <FileLine side={side === "stays" ? "stays" : "comes"} number={numberOf(now)} line={lines.proposed[now - 1]} />}
    </>
  );
}

/** A line of the file as it is: what is at its end and shows nothing, in words. */
export function FileLine({ side, number, line }: { side: "stays" | "goes" | "comes"; number: number | null; line: string }) {
  const text = line.replace(/\r?\n$/, "").replace(/\r$/, "");
  const spaces = text.length - text.trimEnd().length;
  const said = [spaces > 0 && `${spaces === 1 ? "a space" : `${spaces} spaces`}`, /\r\n?$/.test(line) && "Windows line end", !line.endsWith("\n") && "no line end"].filter(Boolean).join(", ");
  const words = useMemo(() => visibly(spaces > 0 ? text.slice(0, -spaces) : text), [text, spaces]);
  const content = words.map((part, i) => (part.code ? <span key={i} className="unseen-character">{part.text}</span> : part.text));
  const Side = side === "goes" ? "del" : side === "comes" ? "ins" : "span";
  return (
    <div className={`file-line ${side}`}>
      <span className="number">{number ?? ""}</span>
      <span className="sign" aria-hidden="true">
        {side === "goes" ? "−" : side === "comes" ? "+" : ""}
      </span>
      <Side>
        {side !== "stays" && <span className="unseen">{SIDES[side]}</span>}
        {content}
        {side !== "stays" && said !== "" && <span className="unseen-character">{said}</span>}
        {text === "" && said === "" && side !== "stays" && <i>an empty line</i>}
      </Side>
    </div>
  );
}

/** Lines of a difference as the file has them, those that stay left out. */
export function ChangedLines({ difference }: { difference: readonly DiffLine[] }) {
  return (
    <div className="own-lines">
      {difference.map((line, i) =>
        line.kind === "same" ? null : (
          <FileLine key={i} side={line.kind === "removed" ? "goes" : "comes"} number={(line.after ?? line.before)!} line={`${line.text}${line.unended ? "" : "\n"}`} />
        ),
      )}
    </div>
  );
}
