import { Fragment } from "react";
import { listedName, shortcutGroups, TYPED } from "../lib/shortcuts";
import { Dialog } from "./Dialogs";
import "./ShortcutsDialog.css";

/** Every key the app knows (⌘?, Help, ⌘K), drawn from the table that the keys
 * themselves are read from (lib/shortcuts.ts). */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" onCancel={onClose} className="shortcuts-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onClose();
        }}
      >
        {/* (Focusable, so that the arrows scroll it.) */}
        <div className="shortcut-groups" tabIndex={0} data-autofocus role="region" aria-label="The shortcuts">
          <div>
          {shortcutGroups().map(({ group, shortcuts }) => (
            <section key={group} aria-label={group}>
              <h3>{group}</h3>
              <dl>
                {shortcuts.map(({ id, does }) => (
                  <Fragment key={id}>
                    <dt>{does}</dt>
                    <dd>
                      <kbd>{listedName(id)}</kbd>
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </section>
          ))}
          <section aria-label="Typed on the page">
            <h3>Typed on the page</h3>
            <dl>
              {TYPED.map(({ keys, does }) => (
                <Fragment key={keys}>
                  <dt>{does}</dt>
                  <dd>
                    <kbd>{keys.trim()}</kbd>
                    {keys.endsWith(" ") && " and a space"}
                  </dd>
                </Fragment>
              ))}
            </dl>
          </section>
          </div>
        </div>
        <div className="dialog-actions">
          <button type="submit" className="primary">
            Done
          </button>
        </div>
      </form>
    </Dialog>
  );
}
