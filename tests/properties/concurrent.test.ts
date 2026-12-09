import { AsyncLocalStorage } from "node:async_hooks";
import * as hegel from "@hegeldev/hegel";
import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import * as E from "fp-ts/lib/Either";
import type * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../../lib/Bracket";
import {
  build,
  exitMismatches,
  type Expected,
  interpret,
  label,
  type Leaves,
  type Node,
  orderingViolations,
  plans,
} from "./model";
import {
  acquireOn,
  anyUses,
  describe as describeThrown,
  describeExit,
  drawChaos,
  type LeafSpec,
  raise,
  type Settled,
  sorted,
  type UseSpec,
  withoutExits,
  stacks,
  useStackLimit,
} from "./support";

// MM-1161: one TaskEither, run several times at once, as a state machine
// that decides when every acquisition, use and release finishes.
//
// A TaskEither built from brackets is a description: every run must keep
// its own state, its own resources and its own outcome. The run each piece
// of work belongs to comes from AsyncLocalStorage, which follows promise
// continuations, so the machine sees if a run touches another's resources.

const currentRun = new AsyncLocalStorage<number>();

interface Pending {
  readonly label: string;
  readonly finish: () => void;
}

/** Every string in `value` that names an acquired resource. */
const resourcesIn = (value: unknown): Array<string> =>
  typeof value === "string"
    ? value.includes("@")
      ? [value]
      : []
    : Array.isArray(value)
      ? value.flatMap(resourcesIn)
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(resourcesIn)
        : [];

/** `value` with run tags taken off its resources, as the model names them. */
const untagged = (value: unknown): unknown =>
  typeof value === "string"
    ? value.replace(/@\d+$/, "")
    : Array.isArray(value)
      ? value.map(untagged)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, untagged(v)]),
          )
        : value;

/** Leaves and a `use` whose every step waits for the machine. */
class Controlled implements Leaves {
  readonly pending: Array<Pending> = [];
  readonly logs: Array<Array<string>> = [];
  /** open resources, and the run that acquired each */
  readonly open = new Map<string, number>();
  readonly violations: Array<string> = [];
  readonly using: Array<number> = [];
  acquired = 0;
  released = 0;

  private run(what: string): number {
    const run = currentRun.getStore();
    if (run === undefined) {
      this.violations.push(`${what} ran outside any run`);
      return -1;
    }
    return run;
  }

  private log(run: number, line: string) {
    (this.logs[run] ??= []).push(line);
  }

  /** A promise that settles with `f()` once the machine finishes it. */
  private later<A>(what: string, f: () => A): Promise<A> {
    return new Promise<A>((resolve, reject) => {
      this.pending.push({
        label: what,
        finish: () => {
          try {
            resolve(f());
          } catch (error) {
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- defects need not be Errors
            reject(error);
          }
        },
      });
    });
  }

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
            this.log(
              this.run(`release ${name}`),
              `exit ${name} ${describeExit(exit)}`,
            );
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
      const run = this.run(`acquire ${name}`);
      const outcome = acquireOn(spec, run);
      this.log(run, `acquire ${name}`);
      if (outcome === "throw") {
        raise(spec.defect, `acquire ${name}`);
      }

      return this.later(`run ${String(run)}: acquire ${name}`, () => {
        switch (outcome) {
          case "left":
            return E.left(`acquire ${name}`);
          case "reject":
            return raise(spec.defect, `acquire ${name}`);
          default: {
            const resource = `${name}@${String(run)}`;
            if (tracked) {
              this.acquired += 1;
              this.open.set(resource, run);
            }
            this.log(run, `acquired ${name}`);
            return E.right(resource);
          }
        }
      });
    };
  }

  private release(
    name: string,
    spec: LeafSpec,
    resource: string,
  ): TE.TaskEither<string, void> {
    const run = this.run(`release ${name}`);
    const owner = this.open.get(resource);
    if (owner === undefined) {
      this.violations.push(
        `run ${String(run)} released ${resource}, which isn't open`,
      );
    } else if (owner !== run) {
      this.violations.push(
        `run ${String(run)} released ${resource} of run ${String(owner)}`,
      );
    }
    if ((this.using[run] ?? 0) > 0) {
      this.violations.push(
        `run ${String(run)} released ${resource} while its use was running`,
      );
    }
    this.open.delete(resource);
    this.released += 1;
    this.log(run, `release ${name}`);

    if (spec.release === "throw") {
      raise(spec.defect, `release ${name}`);
    }

    return () =>
      this.later(`run ${String(run)}: release ${name}`, () => {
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

  use(spec: UseSpec) {
    return (resources: unknown): TE.TaskEither<string, unknown> => {
      const run = this.run("use");
      for (const resource of resourcesIn(resources)) {
        if (!resource.endsWith(`@${String(run)}`)) {
          this.violations.push(`run ${String(run)}'s use got ${resource}`);
        }
      }

      if (spec.outcome === "throw") {
        this.log(run, "use");
        raise(spec.defect, "use");
      }

      return () => {
        this.using[run] = (this.using[run] ?? 0) + 1;
        this.log(run, "use");
        return this.later(`run ${String(run)}: use`, () => {
          switch (spec.outcome) {
            case "left":
              return E.left("use");
            case "reject":
              return raise(spec.defect, "use");
            default:
              return E.right(resources);
          }
        }).finally(() => {
          this.using[run] -= 1;
        });
      };
    };
  }
}

interface State {
  readonly world: Controlled;
  readonly task: TE.TaskEither<string, unknown>;
  readonly settled: Array<Settled<unknown> | undefined>;
  started: number;
}

/** Lets every continuation that can run, run. Nothing here waits on a timer. */
const flush = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

async function start(state: State): Promise<void> {
  const run = state.started++;
  state.world.logs[run] = [];
  state.settled[run] = undefined;

  void currentRun
    .run(run, state.task)
    .then(
      (value): Settled<unknown> => ({ tag: "resolved", value }),
      (error: unknown): Settled<unknown> => ({
        tag: "rejected",
        defect: describeThrown(error),
      }),
    )
    .then((settled) => {
      state.settled[run] = settled;
      const left = [...state.world.open].filter(([, owner]) => owner === run);
      if (left.length > 0) {
        state.world.violations.push(
          `run ${String(run)} settled with ${left.map(([r]) => r).join(", ")} open`,
        );
      }
    });

  await flush();
}

const machine: hegel.stateful.StateMachine<State> = {
  rules: {
    start: async (tc, state) => {
      tc.assume(state.started < 4);
      await start(state);
    },
    finishOne: {
      weight: 6,
      apply: async (tc: TestCase, state: State) => {
        const { pending } = state.world;
        tc.assume(pending.length > 0);
        const i = tc.draw(
          gs.integers({ minValue: 0, maxValue: pending.length - 1 }),
          "which",
        );
        const [step] = pending.splice(i, 1);
        step.finish();
        await flush();
      },
    },
  },
  invariants: {
    noBrokenRules: {
      alwaysCheck: true,
      check: (_tc, { world }) => {
        if (world.violations.length > 0) {
          throw new Error(world.violations.join("\n"));
        }
      },
    },
    countsAddUp: {
      alwaysCheck: true,
      check: (_tc, { world }) => {
        if (world.open.size !== world.acquired - world.released) {
          throw new Error(
            `${String(world.open.size)} open, but ${String(
              world.acquired,
            )} acquired and ${String(world.released)} released`,
          );
        }
      },
    },
  },
};

/** Finishes whatever is pending, oldest first, until every run settles. */
async function drain(state: State): Promise<void> {
  const unsettled = () =>
    state.settled.flatMap((s, run) => (s === undefined ? [run] : []));

  while (unsettled().length > 0) {
    const step = state.world.pending.shift();
    if (step === undefined) {
      throw new Error(
        `runs ${unsettled().join(", ")} hang with nothing left to finish`,
      );
    }
    step.finish();
    await flush();
  }
}

function expectRun(
  root: Node,
  expected: Expected,
  settled: Settled<unknown> | undefined,
  log: ReadonlyArray<string>,
) {
  const actual =
    settled?.tag === "resolved" && settled.value._tag === "Right"
      ? { ...settled, value: E.right(untagged(settled.value.right)) }
      : settled;

  expect(actual).toStrictEqual(expected.settled);
  expect(sorted(withoutExits(log))).toStrictEqual(sorted(expected.log));
  expect(exitMismatches(log, expected.exits)).toStrictEqual([]);
  expect(orderingViolations(root, log)).toStrictEqual([]);
}

describe.each(stacks)("nested brackets run $name", ({ limit }) => {
  useStackLimit(limit);

  test("concurrent runs of one TaskEither keep to themselves", () =>
    hegel.testAsync(async (tc) => {
      const chaos = drawChaos(tc);
      // a group at the root, where runs have the most state to keep apart
      const parts = tc.draw(
        gs.arrays(plans(chaos, { maxDepth: 3, maxLeaves: 4 }), {
          minSize: 1,
          maxSize: 4,
        }),
        "parts",
      );
      const root = label(
        tc.draw(gs.booleans(), "parallel")
          ? { kind: "par", via: "sequenceArray", children: parts }
          : { kind: "seq", via: "sequenceSeqArray", children: parts },
      );
      const use = tc.draw(anyUses, "use");

      const world = new Controlled();
      const state: State = {
        world,
        task: build(world, root)(world.use(use)),
        settled: [],
        started: 0,
      };
      await start(state);
      await start(state);

      await hegel.stateful.runAsync(tc, machine, state);
      await drain(state);

      expect(world.violations).toStrictEqual([]);
      expect([...world.open.keys()]).toStrictEqual([]);
      expect(world.released).toBe(world.acquired);

      // however the machine interleaved them, each run did what the model says
      state.settled.forEach((settled, run) => {
        expectRun(root, interpret(root, use, run), settled, world.logs[run]);
      });
    }));
});
