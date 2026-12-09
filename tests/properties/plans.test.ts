import * as hegel from "@hegeldev/hegel";
import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { describe, expect, test } from "vitest";
import {
  build,
  callbacks,
  exitMismatches,
  interpret,
  parVias,
  type Plan,
  seqVias,
  label,
  orderingViolations,
  plans,
} from "./model";
import {
  anyUses,
  type Chaos,
  drawChaos,
  drawLeaves,
  leafSpecs,
  settle,
  sorted,
  withoutExits,
  World,
  stacks,
  useStackLimit,
} from "./support";

// MM-1160: random plans, run with the library, against the reference model.

type Shape = (tc: TestCase, chaos: Chaos) => Plan;

const leafPlan = (tc: TestCase, chaos: Chaos, label: string): Plan => ({
  kind: "leaf",
  spec: tc.draw(leafSpecs(chaos), label),
});

const leafPlans = (tc: TestCase, chaos: Chaos): Array<Plan> =>
  drawLeaves(tc, leafSpecs(chaos), "leaves", { maxSize: 4 }).map((spec) => ({
    kind: "leaf",
    spec,
  }));

/** Each combinator over plain leaves. */
const shapes: Record<string, Shape> = {
  par: (tc, chaos) => ({
    kind: "par",
    via: tc.draw(gs.sampledFrom(parVias), "via"),
    children: leafPlans(tc, chaos),
  }),
  seq: (tc, chaos) => ({
    kind: "seq",
    via: tc.draw(gs.sampledFrom(seqVias), "via"),
    children: leafPlans(tc, chaos),
  }),
  map: (tc, chaos) => ({
    kind: "map",
    callback: tc.draw(callbacks(chaos), "callback"),
    child: leafPlan(tc, chaos, "child"),
  }),
  flatMap: (tc, chaos) => ({
    kind: "flatMap",
    callback: tc.draw(callbacks(chaos), "callback"),
    parent: leafPlan(tc, chaos, "parent"),
    child: leafPlan(tc, chaos, "child"),
  }),
  mapError: (tc, chaos) => ({
    kind: "mapError",
    callback: tc.draw(callbacks(chaos), "callback"),
    child: leafPlan(tc, chaos, "child"),
  }),
  orElse: (tc, chaos) => ({
    kind: "orElse",
    callback: tc.draw(callbacks(chaos), "callback"),
    child: leafPlan(tc, chaos, "child"),
    fallback: leafPlan(tc, chaos, "fallback"),
  }),
};

describe.each(stacks)("nested brackets run $name", ({ limit }) => {
  useStackLimit(limit);

  describe.each(Object.entries(shapes))("%s", (_, shape) => {
    test("forgets its runs", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const root = label(shape(tc, chaos));
        const use = tc.draw(anyUses, "use");

        // whatever one run did, the next does what the model says for it,
        // though its resources behave differently on every second run
        const world = new World();
        const task = build(world, root)(world.use(use));
        for (const run of [0, 1, 2, 3]) {
          world.run = run;
          world.log.length = 0;
          const settled = await settle(task);
          world.check();

          const expected = interpret(root, use, run);
          expect(settled, `run ${String(run)}`).toStrictEqual(expected.settled);
          expect(sorted(withoutExits(world.log))).toStrictEqual(
            sorted(expected.log),
          );
        }
      }));
  });

  describe("random plans", () => {
    test("do what the model says, release everything, and keep order", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const root = label(tc.draw(plans(chaos), "plan"));
        const use = tc.draw(anyUses, "use");

        const world = new World();
        const settled = await settle(build(world, root)(world.use(use)));
        world.check();

        const expected = interpret(root, use);
        expect(settled).toStrictEqual(expected.settled);
        expect(sorted(withoutExits(world.log))).toStrictEqual(
          sorted(expected.log),
        );
        expect(exitMismatches(world.log, expected.exits)).toStrictEqual([]);
        expect(orderingViolations(root, world.log)).toStrictEqual([]);
      }));

    test("of many parts do what the model says too", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const parts = tc.draw(
          gs.arrays(plans(chaos, { maxDepth: 3, maxLeaves: 6 }), {
            minSize: 3,
            maxSize: 8,
          }),
          "parts",
        );
        const root = label(
          tc.draw(gs.booleans(), "parallel")
            ? { kind: "par", via: "sequenceArray", children: parts }
            : { kind: "seq", via: "sequenceSeqArray", children: parts },
        );
        const use = tc.draw(anyUses, "use");

        const world = new World();
        const settled = await settle(build(world, root)(world.use(use)));
        world.check();

        const expected = interpret(root, use);
        expect(settled).toStrictEqual(expected.settled);
        expect(sorted(withoutExits(world.log))).toStrictEqual(
          sorted(expected.log),
        );
        expect(exitMismatches(world.log, expected.exits)).toStrictEqual([]);
        expect(orderingViolations(root, world.log)).toStrictEqual([]);
      }));

    test("run again, do what the model says for each run", () =>
      hegel.testAsync(async (tc) => {
        const chaos = drawChaos(tc);
        const root = label(tc.draw(plans(chaos, { maxLeaves: 8 }), "plan"));
        const use = tc.draw(anyUses, "use");

        // a bracket is a description: running it again runs everything again,
        // and nothing one run did carries over to the next, though its
        // resources may behave differently
        const world = new World();
        const task = build(world, root)(world.use(use));
        for (const run of [0, 1, 2]) {
          world.run = run;
          world.log.length = 0;
          const settled = await settle(task);
          world.check();

          const expected = interpret(root, use, run);
          expect(settled, `run ${String(run)}`).toStrictEqual(expected.settled);
          expect(sorted(withoutExits(world.log))).toStrictEqual(
            sorted(expected.log),
          );
          expect(exitMismatches(world.log, expected.exits)).toStrictEqual([]);
        }
      }));
  });
});
