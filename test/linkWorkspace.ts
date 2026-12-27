// A workspace with every kind of reference the oracle knows, in every form
// (relative, root-relative, shortest path, `./`, `../` and `/` wikilinks,
// embeds, HTML, cover:/icon:, property links, a link out of the workspace),
// for the whole-workspace tests of the rewriter and the page operations.
// Each one works at the start: the tests check that it still does after an
// operation. Cases the oracle and the app read differently are left out (see
// rewriteOracle.test.ts).

export const LINK_WORKSPACE: Record<string, string> = {
  "Index.md": [
    "---",
    'cover: "Projects/Client A/_assets/cover.jpg"',
    'up: "[[Client A]]"',
    "---",
    "# Index",
    "",
    '[Client A](Projects/Client%20A.md) and [the brief](Projects/Client%20A/Brief.md#Goals "Brief").',
    "![photo](Projects/Client%20A/_assets/photo.png)",
    "[[Client A]] [[Client A/Brief|brief]] ![[photo.png|300]] [[Brief#Goals]]",
    '<img src="Projects/Client%20A/_assets/photo.png" width="200">',
    "[ref][r] and [Нотатки](%D0%9D%D0%BE%D1%82%D0%B0%D1%82%D0%BA%D0%B8.md)",
    "",
    "[r]: <Projects/Client A/Brief.md>",
    "",
    "- [ ] task [[Note]]",
    "",
    "> quote [Note](Archive/Note.md)",
    "",
    "| a | b |",
    "| - | - |",
    "| [[Client A\\|c]] | ![s](attachments/shot.png) |",
    "",
  ].join("\n"),
  "Projects.md": "[Client A](Projects/Client%20A.md) [[Client A]] [o](Projects/Other.md)\n",
  "Projects/Client A.md": [
    "---",
    'cover: "Client A/_assets/cover.jpg"',
    'icon: "../attachments/shot.png"',
    "---",
    "Back to [Projects](../Projects.md), [Index](../Index.md), [[Index]], [spec](../../Specs/spec.md).",
    "![p](Client%20A/_assets/photo.png) [b](Client%20A/Brief.md) [[Client A/Brief]] [[../Top]] [[./Client A/Notes]]",
    '<a href="../Top.md">top</a> [me](Client%20A.md#Goals) [here](#Goals)',
    "",
  ].join("\n"),
  "Projects/Client A/Brief.md":
    "# Goals\n\nUp: [Client A](../Client%20A.md), sibling [[Notes]] [[./Notes]], top [top](../../Top.md), [[Top]] [[/Top]].\n\n![p](_assets/photo.png)\n\n>\t<img src=\"_assets/photo.png\">\n",
  "Projects/Client A/Notes.md": "Back to [Brief](Brief.md) and ![[cover.jpg]].\n",
  "Projects/Client A/_assets/photo.png": "png",
  "Projects/Client A/_assets/cover.jpg": "jpg",
  "Projects/Other.md":
    "[b](Client%20A/Brief.md) [[Brief]] ![[photo.png]] [shot](../attachments/shot.png)\n\nFrom the root [r](Projects/Client%20A/Notes.md) ![r](Projects/Client%20A/_assets/photo.png), by name [s](Notes.md) [t](Client%20A/_assets/cover.jpg).\n",
  "Archive.md": "[[Note]] [n](Archive/Note.md)\n",
  "Archive/Note.md":
    "[c](../Projects/Client%20A.md) [[Client A#Goals]] ![[Projects/Client A/_assets/photo.png]] [[../Projects/Client A/Brief]] [[/Projects/Client A|ca]]\n",
  "attachments/shot.png": "png",
  "Top.md":
    "[[Index]] [i](Index.md) [b](Projects/Client%20A/Brief.md) [n](%D0%9D%D0%BE%D1%82%D0%B0%D1%82%D0%BA%D0%B8.md)\n\n<img src=Projects/Client%20A/_assets/photo.png>\n",
  "Нотатки.md": "[x](Projects/Client%20A.md) [[Brief]] [t](Top.md)\n",
};
