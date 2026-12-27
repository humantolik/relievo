// A change of the page's file that isn't in the editor's document, among the
// steps of an edit, so that one undo takes back both: its properties (the
// frontmatter), and the text what isn't changed is written from (keptSource.ts).
// The step changes nothing in the document; the page's session acts on it
// (pageSession.ts), also when it is undone or done again.

import type { Node } from "@milkdown/kit/prose/model";
import { Step, StepMap, StepResult } from "@milkdown/kit/prose/transform";

export class FileStep extends Step {
  /** The file's whole text, before and after. */
  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super();
  }

  apply(doc: Node) {
    return StepResult.ok(doc);
  }

  getMap() {
    return StepMap.empty;
  }

  invert() {
    return new FileStep(this.to, this.from);
  }

  map() {
    return this;
  }

  toJSON() {
    return { stepType: "relievoFile", from: this.from, to: this.to };
  }

  static fromJSON(_schema: unknown, json: { from: string; to: string }) {
    return new FileStep(json.from, json.to);
  }
}

Step.jsonID("relievoFile", FileStep);
