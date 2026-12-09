import * as hegel from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { describe, expect, test } from "vitest";
import {
  build,
  type Expected,
  interpret,
  label,
  orderingViolations,
  plans,
} from "./model";
import {
  drawChaos,
  settle,
  sorted,
  anyUses,
  withoutExits,
  World,
} from "./support";

// MM-1160: random plans, run with the library, against the reference model.

function expectExits(
  log: ReadonlyArray<string>,
  exits: Expected["exits"],
): void {
  const seen = log
    .filter((line) => line.startsWith("exit "))
    .map((line) => {
      const [, name, ...rest] = line.split(" ");
      return [name, rest.join(" ")] as const;
    });

  expect(sorted(seen.map(([name]) => name))).toStrictEqual(
    sorted([...exits.keys()]),
  );
  for (const [name, exit] of seen) {
    expect(exits.get(name), `the exit ${name} saw`).toContain(exit);
  }
}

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
      expectExits(world.log, expected.exits);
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
      expectExits(world.log, expected.exits);
      expect(orderingViolations(root, world.log)).toStrictEqual([]);
    }));

  test("agree when built twice from the same plan", () =>
    hegel.testAsync(async (tc) => {
      const chaos = drawChaos(tc);
      const root = label(tc.draw(plans(chaos, { maxLeaves: 8 }), "plan"));
      const use = tc.draw(anyUses, "use");

      // a bracket is a description: running it again runs everything again
      const world = new World();
      const bracket = build(world, root);
      const first = await settle(bracket(world.use(use)));
      world.check();
      const firstLog = [...world.log];
      world.log.length = 0;
      const second = await settle(bracket(world.use(use)));
      world.check();

      expect(second).toStrictEqual(first);
      expect(world.log).toStrictEqual(firstLog);
    }));
});
