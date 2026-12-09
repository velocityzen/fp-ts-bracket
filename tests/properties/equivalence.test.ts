import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { identity } from "fp-ts/lib/function";
import * as RA from "fp-ts/lib/ReadonlyArray";
import { describe, expect, test } from "vitest";
import * as B from "../../lib/Bracket";
import {
  anyLeaves,
  anyUses,
  cleanLeaves,
  cleanUses,
  drawLeaves,
  type LeafSpec,
  type Settled,
  settle,
  sorted,
  type UseOutcome,
  World,
} from "./support";

// MM-1158: every way of combining a list of brackets agrees.

type Combine = (
  brackets: ReadonlyArray<B.Bracket<string, string>>,
) => B.Bracket<string, ReadonlyArray<string>>;

const tuple = (
  brackets: ReadonlyArray<B.Bracket<string, string>>,
): [B.Bracket<string, string>, ...Array<B.Bracket<string, string>>] =>
  brackets as [B.Bracket<string, string>, ...Array<B.Bracket<string, string>>];

const parallel: Record<string, Combine> = {
  sequenceT: (bs) => B.sequenceT(...tuple(bs)),
  sequenceArray: B.sequenceArray,
  traverseArray: B.traverseArray(identity),
  nestedAp: RA.traverse(B.ApplicativePar)(identity),
};

const sequential: Record<string, Combine> = {
  sequenceTSeq: (bs) => B.sequenceTSeq(...tuple(bs)),
  sequenceSeqArray: B.sequenceSeqArray,
  traverseSeqArray: B.traverseSeqArray(identity),
  nestedAp: RA.traverse(B.ApplicativeSeq)(identity),
};

interface Run {
  readonly settled: Settled<ReadonlyArray<string>>;
  readonly log: ReadonlyArray<string>;
}

/** Runs one combination against a fresh world and checks nothing leaked. */
async function runWith(
  combine: Combine,
  leaves: ReadonlyArray<LeafSpec>,
  use: UseOutcome,
): Promise<Run> {
  const world = new World();
  const bracket = combine(
    leaves.map((spec, i) => world.leaf(`r${String(i)}`, spec)),
  );
  const settled = await settle(bracket(world.use(use)));
  world.check();

  // tuples and readonly arrays compare alike
  return {
    settled:
      settled.tag === "resolved" && settled.value._tag === "Right"
        ? {
            ...settled,
            value: { ...settled.value, right: [...settled.value.right] },
          }
        : settled,
    log: world.log,
  };
}

async function runAll(
  combinations: Record<string, Combine>,
  leaves: ReadonlyArray<LeafSpec>,
  use: UseOutcome,
) {
  const runs: Array<[string, Run]> = [];
  for (const [name, combine] of Object.entries(combinations)) {
    runs.push([name, await runWith(combine, leaves, use)]);
  }
  return runs;
}

function expectAgreement(
  runs: ReadonlyArray<[string, Run]>,
  logs: "exact" | "multiset",
) {
  const [[, first], ...rest] = runs as [[string, Run], ...Array<[string, Run]>];
  for (const [name, run] of rest) {
    expect(run.settled, name).toStrictEqual(first.settled);
    expect(logs === "exact" ? run.log : sorted(run.log), name).toStrictEqual(
      logs === "exact" ? first.log : sorted(first.log),
    );
  }
}

describe("combining a list of brackets", () => {
  test("parallel versions agree, and release everything", () =>
    hegel.testAsync(async (tc) => {
      const leaves = drawLeaves(tc, anyLeaves, "leaves", { minSize: 1 });
      const use = tc.draw(anyUses, "use");

      expectAgreement(await runAll(parallel, leaves, use), "multiset");
    }));

  test("sequential versions agree step for step, and release everything", () =>
    hegel.testAsync(async (tc) => {
      const leaves = drawLeaves(tc, anyLeaves, "leaves", { minSize: 1 });
      const use = tc.draw(anyUses, "use");

      expectAgreement(await runAll(sequential, leaves, use), "exact");
    }));

  test("without defects, parallel and sequential give the same Either", () =>
    hegel.testAsync(async (tc) => {
      const leaves = drawLeaves(tc, cleanLeaves, "leaves", { minSize: 1 });
      const use = tc.draw(cleanUses, "use");

      const par = await runWith(B.sequenceArray, leaves, use);
      const seq = await runWith(B.sequenceSeqArray, leaves, use);

      expect(par.settled).toStrictEqual(seq.settled);
    }));

  test("use runs once, after every acquisition, with the resources in order", () =>
    hegel.testAsync(async (tc) => {
      const leaves = drawLeaves(tc, anyLeaves, "leaves");
      const parallelMode = tc.draw(gs.booleans(), "parallel");
      const world = new World();
      const brackets = leaves.map((spec, i) =>
        world.leaf(`r${String(i)}`, spec),
      );
      const bracket = parallelMode
        ? B.sequenceArray(brackets)
        : B.sequenceSeqArray(brackets);

      const seen: Array<ReadonlyArray<string>> = [];
      await settle(
        bracket((resources) => {
          seen.push(resources);
          return world.use<ReadonlyArray<string>>("right")(resources);
        }),
      );
      world.check();

      const allAcquired =
        world.log.filter((l) => l.startsWith("acquired")).length ===
        leaves.length;
      expect(seen.length).toBe(allAcquired ? 1 : 0);
      if (allAcquired) {
        expect(seen[0]).toStrictEqual(leaves.map((_, i) => `r${String(i)}`));
      }
    }));

  test("sequential runs acquire in order and release in reverse", () =>
    hegel.testAsync(async (tc) => {
      const leaves = drawLeaves(tc, anyLeaves, "leaves");
      const use = tc.draw(anyUses, "use");
      const { log } = await runWith(B.sequenceSeqArray, leaves, use);

      const acquired = log
        .filter((l) => l.startsWith("acquired "))
        .map((l) => l.slice(9));
      const released = log
        .filter((l) => l.startsWith("release "))
        .map((l) => l.slice(8));

      expect(acquired).toStrictEqual(
        leaves.slice(0, acquired.length).map((_, i) => `r${String(i)}`),
      );
      expect(released).toStrictEqual([...acquired].reverse());
    }));
});
