import { useMemo } from "react";
import type { PageIcon } from "../lib/pagePreview";
import { propertyRows, yamlOf, type PropertyRow } from "../lib/properties";
import { ChevronRight } from "./icons";
import { PageIconView } from "./PageIconView";
import "./Properties.css";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dayAndTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A date as the person's Mac writes them (a day is a day, wherever they are). */
function dateShown(value: string): string {
  const date = new Date(value.length === 10 ? `${value}T00:00` : value.replace(" ", "T"));
  return (value.length === 10 ? day : dayAndTime).format(date);
}

/** A property's value, by its kind: one place for each, where a field to change it
 * can stand later. */
function Value({ row }: { row: PropertyRow }) {
  switch (row.kind) {
    case "date":
      return <time dateTime={row.value} title={row.value}>{dateShown(row.value)}</time>;
    case "yesno":
      return row.value ? "Yes" : "No";
    case "list":
      return row.value.length === 0 ? <Nothing /> : row.value.map((item, i) => <span key={i} className="property-item">{item}</span>);
    case "empty":
      return <Nothing />;
    case "source":
      return <pre>{row.value}</pre>;
    default:
      return row.value === "" ? <Nothing /> : row.value;
  }
}
const Nothing = () => <span className="property-nothing">empty</span>;

/** The app's own settings that the page shows by itself: over its title, at its top, in the sidebar's order. */
const SHOWN_ELSEWHERE = new Set(["cover", "cover-y", "order"]);

interface PropertiesProps {
  raw: string;
  /** The page's title, as it is shown. */
  title: string | null;
  /** The page's icon, as `icon:` gives it; `onIcon`: changes it (not in a
   * read-only notebook). */
  icon: PageIcon | null;
  onIcon?: () => void;
}

/** The page's settings (its frontmatter), as rows of name and value. Only the icon
 * is changed here: nothing else looks as if it could be. Nothing at all while they say
 * only what the page shows anyway (its icon, cover, title): a page that got an icon isn't
 * one with "Properties" under its title. */
export function Properties({ raw, title, icon, onIcon }: PropertiesProps) {
  const rows = useMemo(() => propertyRows(raw), [raw]);
  const isShown = (row: PropertyRow) =>
    SHOWN_ELSEWHERE.has(row.key) || (row.key === "icon" && icon !== null) || (row.key === "title" && row.kind === "text" && row.value === title);
  if (rows?.every(isShown)) return null;
  return (
    <details className="properties">
      <summary>
        <ChevronRight />
        Properties
      </summary>
      {rows ? (
        <dl>
          {rows.map((row) => (
            <div key={row.key} data-kind={row.kind}>
              <dt title={row.key}>{row.key}</dt>
              <dd>
                {row.key === "icon" && icon ? <PageIconView icon={icon} /> : <Value row={row} />}
                {row.key === "icon" && onIcon && (
                  <button type="button" className="link-button" onClick={onIcon}>
                    Change…
                  </button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <>
          <p className="properties-why">The app can't read these properties as they are written, so it shows them and leaves them alone.</p>
          <pre>{yamlOf(raw)}</pre>
        </>
      )}
    </details>
  );
}
