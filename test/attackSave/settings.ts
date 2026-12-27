/** What full.mjs asks of a run. */
export const setting = (name: string, otherwise = "") => (import.meta.env as Record<string, string | undefined>)[`VITE_ATTACK_${name}`] ?? otherwise;
