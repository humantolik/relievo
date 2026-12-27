import { notPortableIn } from "../lib/fileNames";
import type { PortableRename } from "../lib/pageOps";

interface PortableNameNoteProps {
  /** The page's file name, without `.md`. */
  fileName: string;
  rename: PortableRename;
  /** A rename is under way. */
  busy: boolean;
  /** Why the last try changed nothing. */
  problem: string | null;
  onRename: () => void;
}

/** FORMAT "Names that aren't portable": a page named with `? # ^ [ ] |`. It is
 * never renamed without this button, and showing this writes nothing. */
export function PortableNameNote({ fileName, rename, busy, problem, onRename }: PortableNameNoteProps) {
  const holds = notPortableIn(fileName).map((c) => `“${c}”`);
  const said = holds.length === 1 ? `a ${holds[0]}` : `${holds.slice(0, -1).join(", ")} and ${holds.at(-1)}`;
  return (
    <div className="banner info portable-note" role="group" aria-label="Page name">
      <p>
        This page's file name has {said} in it, and some programs can't open a link to such a name.
        {rename.blocked === "taken" && ` It can't be renamed to “${rename.name}”: another page or folder here has that name.`}
        {rename.blocked === "reserved" && ` It can't be renamed to “${rename.name}”: that name is kept for a page's images and files.`}
        {rename.blocked === null && " Renaming the file fixes that: every link follows, and the page keeps its title."}
      </p>
      {rename.blocked === null && problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {rename.blocked === null && (
        <div className="banner-actions">
          <button type="button" disabled={busy} onClick={onRename}>
            Rename to “{rename.name}”
          </button>
        </div>
      )}
    </div>
  );
}
