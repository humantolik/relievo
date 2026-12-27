// Types for freshness.mjs (plain JavaScript: the launcher runs it before the bundle exists).
export declare const BUNDLE: string;
export declare function bundleProblem(repo: string): string | null;
export declare function engineProblem(repo: string, engine: string): string | null;
export declare function engineInputs(repo: string, engine: string): string[];
