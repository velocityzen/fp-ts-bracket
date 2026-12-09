import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as RA from "fp-ts/lib/ReadonlyArray";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, observe, run, type ResourceOptions } from "./helpers";

const traversals = [
  {
    name: "parallel",
    traverseArray: B.traverseArray,
    traverseWithIndex: B.traverseReadonlyArrayWithIndex,
    traverseNonEmptyWithIndex: B.traverseReadonlyNonEmptyArrayWithIndex,
    sequenceArray: B.sequenceArray,
    Applicative: B.ApplicativePar,
  },
  {
    name: "sequential",
    traverseArray: B.traverseSeqArray,
    traverseWithIndex: B.traverseSeqReadonlyArrayWithIndex,
    traverseNonEmptyWithIndex: B.traverseSeqReadonlyNonEmptyArrayWithIndex,
    sequenceArray: B.sequenceSeqArray,
    Applicative: B.ApplicativeSeq,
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
      t.traverseArray((n) => B.of(n)),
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

  test.each([100_000])(
    "handles %i items without overflowing the stack",
    async (count) => {
      const items = Array.from({ length: count }, (_, i) => i);
      const check = (result: E.Either<never, ReadonlyArray<number>>) => {
        expect(E.isRight(result) && result.right.length).toBe(count);
        expect(E.isRight(result) && result.right[count - 1]).toBe(count - 1);
      };

      check(
        await run(
          t.traverseArray((n: number) =>
            B.Bracket<never, number>(TE.of(n), B.noDispose),
          )(items),
        ),
      );
      check(
        await run(
          t.traverseArray((n: number) => B.of<never, number>(n))(items),
        ),
      );
    },
    20_000,
  );

  // the reference is what the traversals used to be: nested ap
  const reference = RA.traverseWithIndex(t.Applicative);

  test.each<[string, ReadonlyArray<ResourceOptions>]>([
    ["nothing fails", [{}, {}, {}]],
    ["an acquisition fails", [{}, { acquireError: "no 1" }, {}]],
    [
      "two acquisitions fail",
      [{}, { acquireError: "no 1", delay: 2 }, { acquireError: "no 2" }],
    ],
    ["a disposal fails", [{}, {}, { disposeError: "no dispose 2" }]],
    [
      "two disposals fail",
      [{ disposeError: "no dispose 0" }, {}, { disposeError: "no dispose 2" }],
    ],
    [
      "an acquisition and an earlier disposal fail",
      [{ disposeError: "no dispose 0" }, {}, { acquireError: "no 2" }],
    ],
  ])("matches nested ap when %s", async (_, options) => {
    const build =
      (
        traverse: typeof reference,
      ): Parameters<typeof observe<string, ReadonlyArray<number>>>[0] =>
      ({ resource }) =>
        pipe(
          options,
          traverse((i, o) => resource(`r${i}`, i, o)),
        );

    const actual = await observe(build(t.traverseWithIndex));
    const expected = await observe(build(reference));

    expect(actual.result).toStrictEqual(expected.result);
    expect(actual.open).toStrictEqual([]);
    expect(expected.open).toStrictEqual([]);
    if (t.name === "sequential") {
      expect(actual.log).toStrictEqual(expected.log);
    } else {
      // parallel runs may interleave differently
      expect([...actual.log].sort()).toStrictEqual([...expected.log].sort());
    }
  });
});

test("the sequential traversal releases in reverse order", async () => {
  const { log, resource } = createResources();
  await run(
    pipe(
      ["a", "b", "c"],
      B.traverseSeqArray((name) => resource(name, name)),
    ),
  );

  expect(log).toStrictEqual([
    "acquire a",
    "acquired a",
    "acquire b",
    "acquired b",
    "acquire c",
    "acquired c",
    "dispose c",
    "dispose b",
    "dispose a",
  ]);
});
