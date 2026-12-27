/// <reference types="vite/client" />
/// <reference path="../../src/test/browserCommands.d.ts" />
// The reader the attack compares the app with; it comes without types.
declare module "markdown-it" {
  export interface Token {
    type: string;
    level: number;
    nesting: number;
    map: [number, number] | null;
    content: string;
    children: Token[] | null;
  }
  export default class MarkdownIt {
    constructor(options?: { html?: boolean });
    parse(text: string, env: object): Token[];
    render(text: string): string;
  }
}
