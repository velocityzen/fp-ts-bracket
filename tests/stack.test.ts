import * as E from "fp-ts/lib/Either";
import * as RA from "fp-ts/lib/ReadonlyArray";
import * as TE from "fp-ts/lib/TaskEither";
import { pipe } from "fp-ts/lib/function";
import { afterEach, describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { stack } from "../lib/internalStack";

// MM-1178: brackets nested thousands deep used to overflow the stack.

const deep = 100_000;

const add = (n: number) => (x: number) => n + x;

/** Resources that count their acquisitions and releases. */
const counted = (fail?: number) => {
  const counts = { acquired: 0, released: 0 };
  const resource = (i: number) =>
    B.Bracket<string, number>(
      i === fail
        ? TE.left(`no ${String(i)}`)
        : TE.fromIO(() => {
            counts.acquired += 1;
            return 1;
          }),
      () =>
        TE.fromIO(() => {
          counts.released += 1;
        }),
    );
  return { counts, resources: (n: number) => RA.makeBy(n, resource) };
};

const sum = (total: number) => TE.right<string, number>(total);

describe("deeply nested brackets keep the stack flat", () => {
  test("ap in parallel", async () => {
    const { counts, resources } = counted();
    const nested = resources(deep).reduce(
      (acc, b) => pipe(acc, B.map(add), B.ap(b)),
      B.of<string, number>(0),
    );

    expect(await nested(sum)()).toStrictEqual(E.right(deep));
    expect(counts).toStrictEqual({ acquired: deep, released: deep });
  });

  test("ap in sequence", async () => {
    const { counts, resources } = counted();
    const nested = resources(deep).reduce(
      (acc, b) => B.ApplySeq.ap(B.Functor.map(acc, add), b),
      B.of<string, number>(0),
    );

    expect(await nested(sum)()).toStrictEqual(E.right(deep));
    expect(counts).toStrictEqual({ acquired: deep, released: deep });
  });

  test("flatMap", async () => {
    const { counts, resources } = counted();
    const nested = resources(deep).reduce(
      (acc, b) =>
        pipe(
          acc,
          B.flatMap((total) => pipe(b, B.map(add(total)))),
        ),
      B.of<string, number>(0),
    );

    expect(await nested(sum)()).toStrictEqual(E.right(deep));
    expect(counts).toStrictEqual({ acquired: deep, released: deep });
  });

  test("map", async () => {
    const { counts, resources } = counted();
    const nested = RA.makeBy(deep, () => add(1)).reduce(
      (acc, f) => pipe(acc, B.map(f)),
      resources(1)[0],
    );

    expect(await nested(sum)()).toStrictEqual(E.right(deep + 1));
    expect(counts).toStrictEqual({ acquired: 1, released: 1 });
  });

  type Wrap = (bracket: B.Bracket<string, number>) => B.Bracket<string, number>;
  const wraps: ReadonlyArray<[string, Wrap]> = [
    ["mapError", B.mapError((e: string) => e)],
    ["orElse", B.orElse(() => B.of<string, number>(0))],
  ];

  test.each(wraps)("%s", async (_, wrap) => {
    const { counts, resources } = counted();
    const nested = RA.makeBy(deep, () => wrap).reduce(
      (acc, f) => f(acc),
      resources(1)[0],
    );

    expect(await nested(sum)()).toStrictEqual(E.right(1));
    expect(counts).toStrictEqual({ acquired: 1, released: 1 });
  });

  test("groups inside groups", async () => {
    const { counts, resources } = counted();
    const nested = resources(deep).reduce(
      (acc, b, i) =>
        pipe(
          i % 2 === 0
            ? B.sequenceArray([acc, b])
            : B.sequenceSeqArray([acc, b]),
          B.map(([total, x]) => total + x),
        ),
      B.of<string, number>(0),
    );

    expect(await nested(sum)()).toStrictEqual(E.right(deep));
    expect(counts).toStrictEqual({ acquired: deep, released: deep });
  });

  test("RA.traverse with either Applicative", async () => {
    // fp-ts copies the array at every level, so these are quadratic
    for (const [A, n] of [
      [B.ApplicativePar, 10_000],
      [B.ApplicativeSeq, 20_000],
    ] as const) {
      const { counts, resources } = counted();
      const nested = RA.traverse(A)((b: B.Bracket<string, number>) => b)(
        resources(n),
      );

      expect(await nested((rs) => sum(rs.length))()).toStrictEqual(E.right(n));
      expect(counts).toStrictEqual({ acquired: n, released: n });
    }
  });

  test("a failure at the bottom releases everything above it", async () => {
    const { counts, resources } = counted(deep - 1);
    const nested = resources(deep).reduce(
      (acc, b) => pipe(acc, B.map(add), B.ap(b)),
      B.of<string, number>(0),
    );

    expect(await nested(sum)()).toStrictEqual(E.left(`no ${String(deep - 1)}`));
    expect(counts).toStrictEqual({
      acquired: deep - 1,
      released: deep - 1,
    });
  });

  test("a defect in use rejects once everything is released", async () => {
    const { counts, resources } = counted();
    const nested = resources(deep).reduce(
      (acc, b) =>
        pipe(
          acc,
          B.flatMap((total) => pipe(b, B.map(add(total)))),
        ),
      B.of<string, number>(0),
    );

    await expect(
      nested(() => {
        throw new Error("boom");
      })(),
    ).rejects.toThrow("boom");
    expect(counts).toStrictEqual({ acquired: deep, released: deep });
  });
});

describe("the stack limit", () => {
  const saved = stack.limit;
  afterEach(() => {
    stack.limit = saved;
  });

  const shallow = pipe(B.of<string, number>(1), B.map(add(1)));

  test("shallow brackets run use right away", async () => {
    let called = false;
    const run = shallow((x) => {
      called = true;
      return sum(x);
    })();

    expect(called).toBe(true);
    expect(await run).toStrictEqual(E.right(2));
  });

  test("past it, the next bracket starts on a fresh stack", async () => {
    stack.limit = 1;
    let called = false;
    const run = shallow((x) => {
      called = true;
      return sum(x);
    })();

    expect(called).toBe(false);
    expect(await run).toStrictEqual(E.right(2));
    expect(called).toBe(true);
  });
});
