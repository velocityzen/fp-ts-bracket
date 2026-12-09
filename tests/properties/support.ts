import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import * as E from "fp-ts/lib/Either";
import * as TE from "fp-ts/lib/TaskEither";
import { inspect } from "node:util";
import { afterAll, beforeAll } from "vitest";
import * as B from "../../lib/Bracket";
import { stack } from "../../lib/internalStack";

/**
 * Shared generators and a recording world for the property tests.
 *
 * A leaf is a resource whose acquisition and release do what the test drew:
 * succeed, fail with a Left, throw while being called, or reject later. What
 * they throw is drawn too: an Error, a string, a plain object, `null` or
 * `undefined`. Leaves resolve synchronously, after microtasks or after
 * macrotask hops, so a run is deterministic for a given draw but timings vary
 * widely between draws.
 *
 * Each test case also draws a chaos level, from 0 (nothing fails) to 3 (every
 * outcome equally likely), so that happy paths, rare failures and storms of
 * failures all get explored.
 */

export type AcquireOutcome = "right" | "left" | "throw" | "reject";
export type ReleaseOutcome = "right" | "left" | "throw" | "reject";
export type UseOutcome = "right" | "left" | "throw" | "reject";

/** What a defect throws: an Error, or a value that isn't one. */
export type DefectShape = "error" | "string" | "object" | "null" | "undefined";

/** How an outcome arrives: already resolved, after microtasks, or after macrotask hops. */
export type Clock = "sync" | "microtask" | "macrotask";

/**
 * - bracket: `Bracket`, released whatever happens
 * - exit: `BracketExit`, whose release records the exit it saw
 * - acquireOnly: `fromTaskEither`, acquired and never released
 * - of: `of`, nothing to acquire
 */
export type LeafKind = "bracket" | "exit" | "acquireOnly" | "of";

// gs.record needs a type alias: an interface has no index signature
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type LeafSpec = {
  readonly kind: LeafKind;
  readonly acquire: AcquireOutcome;
  /** what the acquisition does on every second run: resources are flaky */
  readonly reacquire: AcquireOutcome;
  readonly acquireDelay: number;
  readonly release: ReleaseOutcome;
  readonly releaseDelay: number;
  readonly clock: Clock;
  readonly defect: DefectShape;
};

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type UseSpec = {
  readonly outcome: UseOutcome;
  readonly delay: number;
  readonly clock: Clock;
  readonly defect: DefectShape;
};

export type Chaos = 0 | 1 | 2 | 3;

/** What a run ended with: an Either, or a rejection with a described defect. */
export type Settled<A> =
  | { readonly tag: "resolved"; readonly value: E.Either<string, A> }
  | { readonly tag: "rejected"; readonly defect: string };

/** A thrown Error the world made. */
export class Defect extends Error {}

/** A run that never settled: always a failure, never a result to compare. */
export class Timeout extends Error {}

/** Throws what `shape` says, for the source `message` names. */
export function raise(shape: DefectShape, message: string): never {
  throw thrown(shape, message);
}

function thrown(shape: DefectShape, message: string): unknown {
  switch (shape) {
    case "error":
      return new Defect(message);
    case "string":
      return `defect: ${message}`;
    case "object":
      return { defect: message };
    case "null":
      return null;
    case "undefined":
      return undefined;
  }
}

/** How a thrown value reads in a Settled or a log. */
export function describe(value: unknown): string {
  if (value instanceof Defect) {
    return `error ${value.message}`;
  }
  if (typeof value === "string" && value.startsWith("defect: ")) {
    return `string ${value.slice("defect: ".length)}`;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "defect" in value &&
    typeof value.defect === "string"
  ) {
    return `object ${value.defect}`;
  }
  if (value === null || value === undefined) {
    return String(value);
  }
  // anything else is a bug in the library or the test, and reads as such
  return `unexpected ${inspect(value)}`;
}

/** How a defect from `message`, thrown as `shape`, reads. */
export const describeDefect = (shape: DefectShape, message: string): string =>
  describe(thrown(shape, message));

/** How the exit a `BracketExit` release saw reads. */
export function describeExit(exit: B.Exit): string {
  switch (exit._tag) {
    case "Defect":
      return `defect ${describe(exit.defect)}`;
    case "Left":
      return typeof exit.left === "string"
        ? `left ${exit.left}`
        : `left unexpected ${JSON.stringify(exit.left)}`;
    case "Right":
      return "right";
  }
}

/** What the acquisition of `spec` does on run number `run`, counted from 0. */
export const acquireOn = (spec: LeafSpec, run: number): AcquireOutcome =>
  run % 2 === 0 ? spec.acquire : spec.reacquire;

// -------------------------------------------------------------------------------------
// generators
// -------------------------------------------------------------------------------------

export const chaosLevels = gs.sampledFrom<Chaos>([0, 1, 2, 3]);

export const drawChaos = (tc: TestCase): Chaos => tc.draw(chaosLevels, "chaos");

export const delays = gs.integers({ minValue: 0, maxValue: 6 });
export const clocks = gs.sampledFrom<Clock>(["sync", "microtask", "macrotask"]);
export const defectShapes = gs.sampledFrom<DefectShape>([
  "error",
  "string",
  "object",
  "null",
  "undefined",
]);

/**
 * `happy` first, so values shrink toward it, then `failures`, weighted by
 * chaos: never at 0, rarely at 1, often at 2, as often as `happy` at 3.
 */
export function weighted<T>(
  chaos: Chaos,
  happy: T,
  failures: ReadonlyArray<T>,
): gs.PrintableGenerator<T> {
  const copies = [0, 8, 2, 1][chaos];
  return gs.sampledFrom<T>(
    chaos === 0 ? [happy] : [...Array<T>(copies).fill(happy), ...failures],
  );
}

const memo = <K, V>(make: (key: K) => V) => {
  const cache = new Map<K, V>();
  return (key: K): V => {
    let value = cache.get(key);
    if (value === undefined) {
      value = make(key);
      cache.set(key, value);
    }
    return value;
  };
};

const leafKinds = gs.sampledFrom<LeafKind>([
  "bracket",
  "bracket",
  "exit",
  "exit",
  "acquireOnly",
  "of",
]);

const leafSpecsWith = (chaos: Chaos, defects: boolean) =>
  gs.record<LeafSpec>({
    kind: leafKinds,
    acquire: weighted<AcquireOutcome>(
      chaos,
      "right",
      defects ? ["left", "throw", "reject"] : ["left"],
    ),
    reacquire: weighted<AcquireOutcome>(
      chaos,
      "right",
      defects ? ["left", "throw", "reject"] : ["left"],
    ),
    acquireDelay: delays,
    release: weighted<ReleaseOutcome>(
      chaos,
      "right",
      defects ? ["left", "throw", "reject"] : ["left"],
    ),
    releaseDelay: delays,
    clock: clocks,
    defect: defectShapes,
  });

const anyLeafSpecs = memo((chaos: Chaos) => leafSpecsWith(chaos, true));
const cleanLeafSpecs = memo((chaos: Chaos) => leafSpecsWith(chaos, false));

/** Leaves that may fail in every way, as often as `chaos` says. */
export const leafSpecs = (chaos: Chaos): gs.PrintableGenerator<LeafSpec> =>
  anyLeafSpecs(chaos);

/** Leaves that may fail with a Left, but never throw or reject. */
export const cleanLeaves = (chaos: Chaos): gs.PrintableGenerator<LeafSpec> =>
  cleanLeafSpecs(chaos);

const usesWith = (outcomes: ReadonlyArray<UseOutcome>) =>
  gs.record<UseSpec>({
    outcome: gs.sampledFrom(outcomes),
    delay: delays,
    clock: clocks,
    defect: defectShapes,
  });

/**
 * A `use` that may return either way, throw or reject. It returns more often
 * than not, so that successes stay common enough to check well: acquisitions
 * and releases fail often enough by themselves.
 */
export const anyUses = usesWith([
  "right",
  "right",
  "right",
  "left",
  "left",
  "throw",
  "reject",
]);

/** A `use` that returns a Right or a Left. */
export const cleanUses = usesWith(["right", "left"]);

export const rightUse: UseSpec = {
  outcome: "right",
  delay: 0,
  clock: "sync",
  defect: "error",
};

export function drawLeaves(
  tc: TestCase,
  leaves: gs.PrintableGenerator<LeafSpec>,
  label: string,
  options: { readonly minSize?: number; readonly maxSize?: number } = {},
): Array<LeafSpec> {
  return tc.draw(
    gs.arrays(leaves, {
      minSize: options.minSize ?? 0,
      maxSize: options.maxSize ?? 12,
    }),
    label,
  );
}

// -------------------------------------------------------------------------------------
// timing
// -------------------------------------------------------------------------------------

export async function hops(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Runs `f` when `clock` and `delay` say; a throw from `f` rejects. */
export function after<A>(clock: Clock, delay: number, f: () => A): Promise<A> {
  if (clock === "sync" || delay === 0) {
    return new Promise<A>((resolve) => {
      resolve(f());
    });
  }
  if (clock === "microtask") {
    let ticks = Promise.resolve();
    for (let i = 0; i < delay; i++) {
      ticks = ticks.then(() => undefined);
    }
    return ticks.then(f);
  }
  return hops(delay).then(f);
}

// -------------------------------------------------------------------------------------
// the world
// -------------------------------------------------------------------------------------

/**
 * Records every acquisition and release, the exit every `BracketExit` release
 * saw, and every broken rule: a release of something that isn't open, or one
 * that starts while `use` is still running.
 */
export class World {
  readonly log: Array<string> = [];
  readonly open = new Set<string>();
  readonly violations: Array<string> = [];
  acquired = 0;
  released = 0;
  /** how many `use` calls are running right now */
  using = 0;
  /** which run this is, counted from 0; set it before running again */
  run = 0;

  leaf(name: string, spec: LeafSpec): B.Bracket<string, string> {
    switch (spec.kind) {
      case "of":
        return B.of(name);
      case "acquireOnly":
        return B.fromTaskEither(this.acquire(name, spec, false));
      case "bracket":
        return B.Bracket(this.acquire(name, spec, true), (resource) =>
          this.release(name, spec, resource),
        );
      case "exit":
        return B.BracketExit(
          this.acquire(name, spec, true),
          (resource, exit) => {
            this.log.push(`exit ${name} ${describeExit(exit)}`);
            return this.release(name, spec, resource);
          },
        );
    }
  }

  private acquire(
    name: string,
    spec: LeafSpec,
    tracked: boolean,
  ): TE.TaskEither<string, string> {
    return () => {
      const outcome = acquireOn(spec, this.run);
      this.log.push(`acquire ${name}`);
      if (outcome === "throw") {
        raise(spec.defect, `acquire ${name}`);
      }

      return after(spec.clock, spec.acquireDelay, () => {
        switch (outcome) {
          case "left":
            return E.left(`acquire ${name}`);
          case "reject":
            return raise(spec.defect, `acquire ${name}`);
          default:
            if (tracked) {
              this.acquired += 1;
              this.open.add(name);
            }
            this.log.push(`acquired ${name}`);
            return E.right(name);
        }
      });
    };
  }

  private release(
    name: string,
    spec: LeafSpec,
    resource: string,
  ): TE.TaskEither<string, void> {
    if (!this.open.has(resource)) {
      this.violations.push(`released ${resource}, which isn't open`);
    }
    if (this.using > 0) {
      this.violations.push(`released ${resource} while use was running`);
    }
    this.open.delete(resource);
    this.released += 1;
    this.log.push(`release ${resource}`);

    if (spec.release === "throw") {
      raise(spec.defect, `release ${name}`);
    }

    return () =>
      after(spec.clock, spec.releaseDelay, () => {
        switch (spec.release) {
          case "left":
            return E.left(`release ${name}`);
          case "reject":
            return raise(spec.defect, `release ${name}`);
          default:
            return E.right(undefined);
        }
      });
  }

  /** A `use` that does what was drawn, and records that it is running. */
  use<A>(spec: UseSpec) {
    return (resource: A): TE.TaskEither<string, A> => {
      if (spec.outcome === "throw") {
        this.log.push("use");
        raise(spec.defect, "use");
      }

      return () => {
        this.using += 1;
        this.log.push("use");
        return after(spec.clock, spec.delay, () => {
          switch (spec.outcome) {
            case "left":
              return E.left("use");
            case "reject":
              return raise(spec.defect, "use");
            default:
              return E.right(resource);
          }
        }).finally(() => {
          this.using -= 1;
        });
      };
    };
  }

  /** Every rule held, and nothing was left open. */
  check(): void {
    if (this.violations.length > 0) {
      throw new Error(this.violations.join("\n"));
    }
    if (this.open.size > 0 || this.acquired !== this.released) {
      throw new Error(
        `left open: ${[...this.open].join(", ")} (acquired ${String(
          this.acquired,
        )}, released ${String(this.released)})`,
      );
    }
  }
}

/** Runs a TaskEither to completion, as a value, under a deadline. */
export async function settle<A>(
  task: TE.TaskEither<string, A>,
  ms = 2000,
): Promise<Settled<A>> {
  try {
    return { tag: "resolved", value: await withDeadline(task(), ms) };
  } catch (error) {
    if (error instanceof Timeout) {
      throw error;
    }
    return { tag: "rejected", defect: describe(error) };
  }
}

/**
 * Rejects when `promise` has not settled after `ms`. Hegel has no per-test
 * timeout, and a hang is a failure Hegel should shrink, not a stuck run.
 */
export function withDeadline<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Timeout(`did not settle within ${String(ms)} ms`));
    }, ms);
  });

  return Promise.race([promise, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

export function sorted(items: ReadonlyArray<string>): Array<string> {
  return [...items].sort();
}

/** The log without the exits releases saw, which are checked on their own. */
export const withoutExits = (log: ReadonlyArray<string>): Array<string> =>
  log.filter((line) => !line.startsWith("exit "));

/**
 * The log with each exit reduced to whether it was a Right. Which failure an
 * aborted release sees can depend on grouping and timing, but whether it saw
 * a success cannot.
 */
export const exitKinds = (log: ReadonlyArray<string>): Array<string> =>
  log.map((line) => {
    if (!line.startsWith("exit ")) {
      return line;
    }
    const [, name, kind] = line.split(" ");
    return `exit ${name} ${kind === "right" ? "right" : "failed"}`;
  });

/**
 * The two ways nested brackets run: on one stack, as shallow ones do, or
 * each on a fresh microtask, as past the stack limit (MM-1178). Every
 * property must hold either way.
 */
export const stacks = [
  { name: "on one stack", limit: stack.limit },
  { name: "each on a fresh stack", limit: 1 },
];

/** Sets the stack limit for the tests of the enclosing describe. */
export const useStackLimit = (limit: number) => {
  const saved = stack.limit;
  beforeAll(() => {
    stack.limit = limit;
  });
  afterAll(() => {
    stack.limit = saved;
  });
};
