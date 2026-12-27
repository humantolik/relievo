// By what else the items of the `/` menus are found: their names in Ukrainian.
// What is on the screen stays as it is. One table for the main menu, the
// one in a list and "Turn into" on a line with text.
//
// An item is found by its own label as ever, anywhere in it; by these by the beginning of a
// word; and both with the other keyboard layout on (`/сфкв` is `/card`, `/nf,kb` is
// `/табли`). The other layout is thought of only when what was typed finds nothing as it
// is: `/c` is Code and Card, not «список».

import { findWord, fold, queryWords, wrongLayout } from "../lib/searchText";

const NAMES: Record<string, readonly string[]> = {
  Text: ["текст", "абзац", "звичайний текст"],
  "Heading 1": ["заголовок 1", "великий заголовок"],
  "Heading 2": ["заголовок 2", "середній заголовок"],
  "Heading 3": ["заголовок 3", "малий заголовок"],
  Quote: ["цитата"],
  Divider: ["лінія", "розділювач", "риска"],
  "Bulleted list": ["список", "маркований список", "перелік", "крапки"],
  "Numbered list": ["нумерований список", "список з номерами", "номери"],
  "Task list": ["задача", "завдання", "список справ", "справи", "чекбокс", "галочка"],
  Image: ["картинка", "зображення", "фото", "малюнок"],
  Code: ["код", "програмний код"],
  Table: ["таблиця"],
  Math: ["формула", "математика"],
  Page: ["сторінка", "підсторінка", "нова сторінка"],
  Card: ["картка"],
  Toggle: ["розгортка", "розгорнути", "згорнути", "спойлер"],
  "Colored block": ["кольоровий блок", "виділений блок", "рамка"],
  Columns: ["колонки", "стовпці", "дві колонки"],
  "Photo grid": ["фото", "сітка фото", "галерея", "альбом"],
};

/** The letters of the Ukrainian layout, and the keys they are on. */
const UKRAINIAN = "йцукенгшщзфівапролдячсмить";
const LATIN = "qwertyuiopasdfghjklzxcvbnm";

const inLabel = (label: string, typed: string) => label.toLowerCase().includes(typed);
const inNames = (label: string, typed: string) => {
  const words = queryWords(typed);
  return words.length > 0 && (NAMES[label] ?? []).some((name) => words.every((word) => findWord(fold(name), word) >= 0));
};

/** Whether what was typed after the `/` means the item called `label`. */
export function meansItem(label: string, typed: string): boolean {
  const wanted = typed.toLowerCase();
  const labels = Object.keys(NAMES);
  if (labels.some((one) => inLabel(one, wanted) || inNames(one, wanted))) return inLabel(label, wanted) || inNames(label, wanted);
  const latin = Array.from(wanted, (letter) => LATIN[UKRAINIAN.indexOf(letter)] ?? letter).join("");
  return inLabel(label, latin) || wrongLayout(wanted).some((said) => inNames(label, said));
}

/**
 * An item's label that is also found by those names. Crepe has no hook for how it
 * filters (it asks each label `label.toLowerCase().includes(typed)`; its version is
 * pinned), so the label answers that itself. It is drawn as the element's content, where
 * a list of one text is that text.
 */
export function findable(label: string): string {
  const toLowerCase = () => ({ includes: (typed: string) => meansItem(label, typed) });
  return Object.assign([label], { toLowerCase }) as unknown as string;
}
