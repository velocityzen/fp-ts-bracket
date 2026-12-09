import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, run } from "./helpers";

const traversals = [
  {
    name: "parallel",
    traverseArray: B.traverseArray,
    traverseWithIndex: B.traverseReadonlyArrayWithIndex,
    traverseNonEmptyWithIndex: B.traverseReadonlyNonEmptyArrayWithIndex,
    sequenceArray: B.sequenceArray,
  },
  {
    name: "sequential",
    traverseArray: B.traverseSeqArray,
    traverseWithIndex: B.traverseSeqReadonlyArrayWithIndex,
    traverseNonEmptyWithIndex: B.traverseSeqReadonlyNonEmptyArrayWithIndex,
    sequenceArray: B.sequenceSeqArray,
  },
] as const;

describe.each(traversals)("$name traversals", (t) => {
  test("traverseArray keeps the input order and releases everything", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      pipe(
        [3, 1, 2],
        t.traverseArray((n) => resource(`r${n}`, n * 10, { delay: n })),
      ),
    );

    expect(result).toStrictEqual(E.right([30, 10, 20]));
    expect(log.filter((line) => line.startsWith("dispose"))).toHaveLength(3);
    expect(open.size).toBe(0);
  });

  test("the WithIndex variants pass each element's index", async () => {
    const { resource } = createResources();
    const label = (i: number, s: string) => resource(s, `${i}:${s}`);

    expect(
      await run(pipe(["a", "b", "c"], t.traverseWithIndex(label))),
    ).toStrictEqual(E.right(["0:a", "1:b", "2:c"]));
    expect(
      await run(pipe(["x", "y"] as const, t.traverseNonEmptyWithIndex(label))),
    ).toStrictEqual(E.right(["0:x", "1:y"]));
  });

  test("sequenceArray collects brackets", async () => {
    const { resource } = createResources();
    const result = await run(
      t.sequenceArray([resource("a", 1), resource("b", 2)]),
    );

    expect(result).toStrictEqual(E.right([1, 2]));
  });

  test("an empty array calls use with an empty array", async () => {
    let used: unknown;
    const result = await pipe(
      [] as Array<number>,
      t.traverseArray((n) => B.of<string, number>(n)),
    )((values) => {
      used = values;
      return TE.of("empty");
    })();

    expect(result).toStrictEqual(E.right("empty"));
    expect(used).toStrictEqual([]);
  });

  test("a failed acquisition skips use and releases the acquired ones", async () => {
    const { open, resource } = createResources();
    let used = false;
    const result = await pipe(
      [1, 2, 3],
      t.traverseArray((n) =>
        resource(`r${n}`, n, {
          acquireError: n === 2 ? "no r2" : undefined,
        }),
      ),
    )(() => {
      used = true;
      return TE.of(0);
    })();

    expect(result).toStrictEqual(E.left("no r2"));
    expect(used).toBe(false);
    expect(open.size).toBe(0);
  });
});
