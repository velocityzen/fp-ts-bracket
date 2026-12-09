import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { identity } from "fp-ts/lib/function";
import * as RA from "fp-ts/lib/ReadonlyArray";
import { describe, expect, test } from "vitest";
import * as B from "../../lib/Bracket";
import {
  anyUses,
  cleanLeaves,
  cleanUses,
  drawChaos,
  drawLeaves,
  exitKinds,
  type LeafSpec,
  leafSpecs,
  rightUse,
  type Settled,
  settle,
  sorted,
  type UseSpec,
  World,
  stacks,
  useStackLimit,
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
  traverseWithIndex: B.traverseReadonlyArrayWithIndex((_, b) => b),
  nestedAp: RA.traverse(B.ApplicativePar)(identity),
};

const sequential: Record<string, Combine> = {
  sequenceTSeq: (bs) => B.sequenceTSeq(...tuple(bs)),
  sequenceSeqArray: B.sequenceSeqArray,
  traverseSeqArray: B.traverseSeqArray(identity),
  traverseSeqWithIndex: B.traverseSeqReadonlyArrayWithIndex((_, b) => b),
  nestedAp: RA.traverse(B.ApplicativeSeq)(identity),
};

interface Run {
  readonly settled: Settled<ReadonlyArray<string>>;
  readonly log: ReadonlyArray<string>;
}

const name = (i: number) => `r${String(i)}`;

/** Runs one combination against a fresh world and checks nothing leaked. */
async function runWith(
  combine: Combine,
  leaves: ReadonlyArray<LeafSpec>,
  use: UseSpec,
): Promise<Run> {
  const world = new World();
  const bracket = combine(leaves.map((spec, i) => world.leaf(name(i), spec)));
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
  use: UseSpec,
) {
  const runs: Array<[string, Run]> = [];
  for (const [label, combine] of Object.entries(combinations)) {
    runs.push([label, await runWith(combine, leaves, use)]);
  }
  return runs;
}

/**
 * Parallel runs agree on what was acquired and released, and on whether each
 * release saw a success; sequential runs agree on everything, in order.
 */
function expectAgreement(
  runs: ReadonlyArray<[string, Run]>,
  logs: "exact" | "multiset",
) {
  const view = (log: ReadonlyArray<string>) =>
    logs === "exact" ? log : sorted(exitKinds(log));
  const [[, first], ...rest] = runs as [[string, Run], ...Array<[string, Run]>];
  for (const [label, run] of rest) {
    expect(run.settled, label).toStrictEqual(first.settled);
    expect(view(run.log), label).toStrictEqual(view(first.log));
  }
}

describe.each(stacks)("nested brackets run $name", ({ limit }) => {
  useStackLimit(limit);

  describe("combining a list of brackets", () => {
    test("parallel versions agree, and release everything", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const leaves = drawLeaves(tc, leafSpecs(chaos), "leaves", {
          minSize: 1,
        });
        const use = tc.draw(anyUses, "use");

        expectAgreement(await runAll(parallel, leaves, use), "multiset");
      }));

    test("sequential versions agree step for step, and release everything", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const leaves = drawLeaves(tc, leafSpecs(chaos), "leaves", {
          minSize: 1,
        });
        const use = tc.draw(anyUses, "use");

        expectAgreement(await runAll(sequential, leaves, use), "exact");
      }));

    test("without defects, parallel and sequential give the same Either", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const leaves = drawLeaves(tc, cleanLeaves(chaos), "leaves", {
          minSize: 1,
        });
        const use = tc.draw(cleanUses, "use");

        const par = await runWith(B.sequenceArray, leaves, use);
        const seq = await runWith(B.sequenceSeqArray, leaves, use);

        expect(par.settled).toStrictEqual(seq.settled);
      }));

    test("use runs once, after every acquisition, with the resources in order", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const leaves = drawLeaves(tc, leafSpecs(chaos), "leaves");
        const parallelMode = tc.draw(gs.booleans(), "parallel");
        const world = new World();
        const brackets = leaves.map((spec, i) => world.leaf(name(i), spec));
        const bracket = parallelMode
          ? B.sequenceArray(brackets)
          : B.sequenceSeqArray(brackets);

        const seen: Array<ReadonlyArray<string>> = [];
        await settle(
          bracket((resources) => {
            seen.push(resources);
            return world.use<ReadonlyArray<string>>(rightUse)(resources);
          }),
        );
        world.check();

        const acquired = new Set(
          world.log.flatMap((l) =>
            l.startsWith("acquired ") ? [l.slice("acquired ".length)] : [],
          ),
        );
        const allAcquired = leaves.every(
          (spec, i) => spec.kind === "of" || acquired.has(name(i)),
        );
        expect(seen.length).toBe(allAcquired ? 1 : 0);
        if (allAcquired) {
          expect(seen[0]).toStrictEqual(leaves.map((_, i) => name(i)));
        }
      }));

    test("sequential runs acquire in order and release in reverse", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const leaves = drawLeaves(tc, leafSpecs(chaos), "leaves");
        const use = tc.draw(anyUses, "use");
        const { log } = await runWith(B.sequenceSeqArray, leaves, use);

        const index = (line: string) => Number(line.split(" ")[1].slice(1));
        const started = log.filter((l) => l.startsWith("acquire "));
        const released = log.filter((l) => l.startsWith("release "));

        // every acquisition starts after the one before it has finished
        expect(started.map(index)).toStrictEqual(
          [...started.map(index)].sort((a, b) => a - b),
        );
        // and the resources that need a release get it in reverse
        const releasable = log
          .filter((l) => l.startsWith("acquired "))
          .map(index)
          .filter((i) => ["bracket", "exit"].includes(leaves[i].kind));
        expect(released.map(index)).toStrictEqual([...releasable].reverse());
      }));
  });
});
