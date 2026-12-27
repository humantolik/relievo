// How much work some code does, counted instead of timed: times depend on how
// busy the machine is. For the tests that a big page costs as much as it is
// long, and not the square of it.

/** What `run` copies or moves with an array's splice, slice and reverse (in
 * elements) and with a string's slice (in characters). */
export function workOf(run: () => void): { elements: number; characters: number } {
  const work = { elements: 0, characters: 0 };
  const { splice, slice, reverse } = Array.prototype;
  const sliceText = String.prototype.slice;
  Array.prototype.splice = function (this: unknown[], ...args: [number, number]) {
    work.elements += Math.max(0, this.length - (args[0] < 0 ? this.length + args[0] : args[0])) + args.length;
    return splice.apply(this, args);
  };
  Array.prototype.slice = function (this: unknown[], ...args) {
    const copy = slice.apply(this, args);
    work.elements += copy.length;
    return copy;
  };
  Array.prototype.reverse = function (this: unknown[]) {
    work.elements += this.length;
    return reverse.call(this);
  };
  String.prototype.slice = function (this: string, ...args) {
    const text = sliceText.apply(this, args);
    work.characters += text.length;
    return text;
  };
  try {
    run();
  } finally {
    Object.assign(Array.prototype, { splice, slice, reverse });
    Object.assign(String.prototype, { slice: sliceText });
  }
  return work;
}
