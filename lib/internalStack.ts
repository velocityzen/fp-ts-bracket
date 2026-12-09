// Keeps the stack flat however deeply brackets nest.
//
// A bracket that runs another one, or the `use` it was given, does it
// synchronously, so brackets nested through `ap`, `flatMap` or `map` take a
// few stack frames per level and would overflow the stack once they are
// thousands deep. Each of them runs the next through `enter`, which counts
// how many are running inside one another on the current stack and, past
// `stack.limit`, starts the next on a fresh microtask instead. Shallow
// brackets keep running synchronously.

/**
 * How many brackets run inside one another before the next one waits for a
 * fresh stack. At least 1. Tests lower it to make every bracket take the
 * slow path.
 *
 * @internal
 */
export const stack = { limit: 128 };

/** How many calls to `enter` are on the current stack. */
let depth = 0;

/**
 * Calls `f(x)` and runs the task it returns: `f` is a bracket and `x` the
 * `use` to give it, or `f` is a `use` and `x` the resources. A synchronous
 * throw from either step becomes a rejected promise. Deep inside other
 * calls, it does it on a fresh microtask instead, where the stack is empty
 * again. Taking `f` and `x` apart, rather than a closure over both, saves
 * an allocation on every call.
 *
 * @internal
 */
export const enter = <X, A>(
  f: (x: X) => () => Promise<A>,
  x: X,
): Promise<A> => {
  if (depth >= stack.limit) {
    // microtasks only run once the stack has unwound, so depth is 0 there
    return Promise.resolve().then(() => enter(f, x));
  }

  depth += 1;
  try {
    return f(x)();
  } catch (error) {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passes a thrown value through
    return Promise.reject(error);
  } finally {
    depth -= 1;
  }
};
