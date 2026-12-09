import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import * as E from "fp-ts/lib/Either";
import * as TE from "fp-ts/lib/TaskEither";
import * as B from "../../lib/Bracket";

/**
 * Shared generators and a recording world for the property tests.
 *
 * A leaf is a resource whose acquisition and disposal do what the test drew:
 * succeed, fail with a Left, or throw (synchronously, or as a rejection after
 * the delay). Delays count macrotask hops, so a run is deterministic for a
 * given draw.
 */

export type AcquireOutcome = "right" | "left" | "throw" | "reject";
export type DisposeOutcome = "right" | "left" | "throw";
export type UseOutcome = "right" | "left" | "throw";

export interface LeafSpec {
  readonly acquire: AcquireOutcome;
  readonly dispose: DisposeOutcome;
  readonly delay: number;
}

/** What a run ended with: an Either, or a rejection with a defect's message. */
export type Settled<A> =
  | { readonly tag: "resolved"; readonly value: E.Either<string, A> }
  | { readonly tag: "rejected"; readonly message: string };

/** A thrown value the world made, so it can be told apart from a test bug. */
export class Defect extends Error {}

export const delays = gs.integers({ minValue: 0, maxValue: 3 });

/** Leaves that never throw: every outcome is a Right or a Left. */
export const cleanLeaves: gs.PrintableGenerator<LeafSpec> = gs.record({
  acquire: gs.sampledFrom<AcquireOutcome>(["right", "right", "left"]),
  dispose: gs.sampledFrom<DisposeOutcome>(["right", "right", "left"]),
  delay: delays,
});

/** Leaves that may also throw or reject. */
export const anyLeaves: gs.PrintableGenerator<LeafSpec> = gs.record({
  acquire: gs.sampledFrom<AcquireOutcome>([
    "right",
    "right",
    "left",
    "throw",
    "reject",
  ]),
  dispose: gs.sampledFrom<DisposeOutcome>(["right", "right", "left", "throw"]),
  delay: delays,
});

export const cleanUses = gs.sampledFrom<UseOutcome>(["right", "left"]);
export const anyUses = gs.sampledFrom<UseOutcome>(["right", "left", "throw"]);

export function drawLeaves(
  tc: TestCase,
  leaves: gs.PrintableGenerator<LeafSpec>,
  label: string,
  options: { readonly minSize?: number; readonly maxSize?: number } = {},
): Array<LeafSpec> {
  return tc.draw(
    gs.arrays(leaves, {
      minSize: options.minSize ?? 0,
      maxSize: options.maxSize ?? 5,
    }),
    label,
  );
}

export async function hops(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/**
 * Records every acquisition and release, and every broken rule: a release of
 * something that isn't open, or a release that starts while `use` is still
 * running.
 */
export class World {
  readonly log: Array<string> = [];
  readonly open = new Set<string>();
  readonly violations: Array<string> = [];
  acquired = 0;
  released = 0;
  /** how many `use` calls are running right now */
  using = 0;

  leaf(name: string, spec: LeafSpec): B.Bracket<string, string> {
    const acquire: TE.TaskEither<string, string> =
      spec.acquire === "throw"
        ? () => {
            this.log.push(`acquire ${name}`);
            throw new Defect(`acquire ${name}`);
          }
        : async () => {
            this.log.push(`acquire ${name}`);
            await hops(spec.delay);
            switch (spec.acquire) {
              case "left":
                return E.left(`acquire ${name}`);
              case "reject":
                throw new Defect(`acquire ${name}`);
              default:
                this.acquired += 1;
                this.open.add(name);
                this.log.push(`acquired ${name}`);
                return E.right(name);
            }
          };

    const dispose = (resource: string): TE.TaskEither<string, void> => {
      if (!this.open.has(resource)) {
        this.violations.push(`released ${resource}, which isn't open`);
      }
      if (this.using > 0) {
        this.violations.push(`released ${resource} while use was running`);
      }
      this.open.delete(resource);
      this.released += 1;
      this.log.push(`release ${resource}`);

      switch (spec.dispose) {
        case "throw":
          throw new Defect(`dispose ${name}`);
        case "left":
          return TE.left(`dispose ${name}`);
        default:
          return TE.right(undefined);
      }
    };

    return B.Bracket(acquire, dispose);
  }

  /** A `use` that does what was drawn, and records that it is running. */
  use<A>(outcome: UseOutcome, delay = 0) {
    return (resource: A): TE.TaskEither<string, A> =>
      async () => {
        this.using += 1;
        this.log.push("use");
        try {
          await hops(delay);
          switch (outcome) {
            case "throw":
              throw new Defect("use");
            case "left":
              return E.left("use");
            default:
              return E.right(resource);
          }
        } finally {
          this.using -= 1;
        }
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
  ms = 1000,
): Promise<Settled<A>> {
  try {
    return { tag: "resolved", value: await withDeadline(task(), ms) };
  } catch (error) {
    if (error instanceof Defect) {
      return { tag: "rejected", message: error.message };
    }
    throw error;
  }
}

/**
 * Rejects when `promise` has not settled after `ms`. Hegel has no per-test
 * timeout, and a hang is a failure Hegel should shrink, not a stuck run.
 */
export function withDeadline<T>(promise: Promise<T>, ms = 1000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`did not settle within ${String(ms)} ms`));
    }, ms);
  });

  return Promise.race([promise, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

export function sorted(items: ReadonlyArray<string>): Array<string> {
  return [...items].sort();
}
