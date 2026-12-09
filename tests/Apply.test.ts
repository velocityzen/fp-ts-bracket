import * as E from "fp-ts/lib/Either";
import { identity, pipe } from "fp-ts/lib/function";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, observe, run } from "./helpers";

const double = (n: number) => n * 2;
const increment = (n: number) => n + 1;

const modes = [
  {
    name: "parallel",
    Applicative: B.ApplicativePar,
    sequenceT: B.sequenceT,
    sequenceS: B.sequenceS,
    apFirst: B.apFirst,
    apSecond: B.apSecond,
  },
  {
    name: "sequential",
    Applicative: B.ApplicativeSeq,
    sequenceT: B.sequenceTSeq,
    sequenceS: B.sequenceSSeq,
    apFirst: B.apFirstSeq,
    apSecond: B.apSecondSeq,
  },
] as const;

/** Parallel runs may interleave differently, so compare them as multisets. */
const sameRun = (
  a: Awaited<ReturnType<typeof observe>>,
  b: Awaited<ReturnType<typeof observe>>,
) => {
  expect(a.result).toStrictEqual(b.result);
  expect([...a.log].sort()).toStrictEqual([...b.log].sort());
  expect(a.open).toStrictEqual(b.open);
};

describe.each(modes)("$name Apply", (mode) => {
  const { Applicative: F } = mode;

  test("ap applies the function to the value and releases both", async () => {
    const { open, resource } = createResources();
    const result = await run(F.ap(resource("f", double), resource("a", 21)));

    expect(result).toStrictEqual(E.right(42));
    expect(open.size).toBe(0);
  });

  test("sequenceT collects a tuple", async () => {
    const { log, open, resource } = createResources();
    let used: unknown;
    const result = await mode.sequenceT(
      resource("a", 1),
      resource("b", "two"),
      resource("c", true),
    )((tuple) => {
      used = tuple;
      return TE.of("done");
    })();

    expect(result).toStrictEqual(E.right("done"));
    expect(used).toStrictEqual([1, "two", true]);
    expect(log.filter((line) => line.startsWith("dispose"))).toHaveLength(3);
    expect(open.size).toBe(0);
  });

  test("sequenceS collects a record", async () => {
    const { resource } = createResources();
    const result = await run(
      mode.sequenceS({ a: resource("a", 1), b: resource("b", "two") }),
    );

    expect(result).toStrictEqual(E.right({ a: 1, b: "two" }));
  });

  test("apFirst and apSecond keep one side and hold both", async () => {
    const { log, resource } = createResources();

    expect(
      await run(pipe(resource("a", 1), mode.apFirst(resource("b", 2)))),
    ).toStrictEqual(E.right(1));
    expect(
      await run(pipe(resource("a", 1), mode.apSecond(resource("b", 2)))),
    ).toStrictEqual(E.right(2));
    expect(log.filter((line) => line === "dispose b")).toHaveLength(2);
  });

  test.each([
    ["first", { a: "no a" }, "no a"],
    ["second", { b: "no b" }, "no b"],
    ["both", { a: "no a", b: "no b" }, "no a"],
  ] as const)(
    "a failed %s acquisition skips use and releases the rest",
    async (_, errors, expected) => {
      const { open, resource } = createResources();
      let used = false;
      const result = await mode.sequenceT(
        resource("a", 1, {
          acquireError: "a" in errors ? errors.a : undefined,
        }),
        resource("b", 2, {
          acquireError: "b" in errors ? errors.b : undefined,
        }),
      )(() => {
        used = true;
        return TE.of(0);
      })();

      expect(result).toStrictEqual(E.left(expected));
      expect(used).toBe(false);
      expect(open.size).toBe(0);
    },
  );

  test("a failed use releases every resource", async () => {
    const { open, resource } = createResources();
    const result = await mode.sequenceT(
      resource("a", 1),
      resource("b", 2),
    )(() => TE.left("use failed"))();

    expect(result).toStrictEqual(E.left("use failed"));
    expect(open.size).toBe(0);
  });

  test.each(["a", "b"])(
    "a failed dispose of %s fails the result and still releases the other",
    async (failing) => {
      const { open, resource } = createResources();
      const result = await run(
        mode.sequenceT(
          resource("a", 1, {
            disposeError: failing === "a" ? "dispose a" : undefined,
          }),
          resource("b", 2, {
            disposeError: failing === "b" ? "dispose b" : undefined,
          }),
        ),
      );

      expect(result).toStrictEqual(E.left(`dispose ${failing}`));
      expect(open.size).toBe(0);
    },
  );

  describe("Applicative laws", () => {
    const of = <A>(a: A) => F.of<string, A>(a);

    test("identity", async () => {
      sameRun(
        await observe(({ resource }) =>
          F.ap(
            of((n: number) => identity(n)),
            resource("v", 3),
          ),
        ),
        await observe(({ resource }) => resource("v", 3)),
      );
    });

    test("homomorphism", async () => {
      sameRun(
        await observe(() => F.ap(of(double), of(4))),
        await observe(() => of(double(4))),
      );
    });

    test("interchange", async () => {
      sameRun(
        await observe(({ resource }) => F.ap(resource("u", double), of(5))),
        await observe(({ resource }) =>
          F.ap(
            of((f: (n: number) => number) => f(5)),
            resource("u", double),
          ),
        ),
      );
    });

    test("composition", async () => {
      const compose =
        (f: (n: number) => number) =>
        (g: (n: number) => number) =>
        (x: number) =>
          f(g(x));

      sameRun(
        await observe(({ resource }) =>
          F.ap(
            F.ap(
              F.map(resource("u", double), compose),
              resource("v", increment),
            ),
            resource("w", 10),
          ),
        ),
        await observe(({ resource }) =>
          F.ap(
            resource("u", double),
            F.ap(resource("v", increment), resource("w", 10)),
          ),
        ),
      );
    });
  });
});

describe("parallel and sequential acquisition", () => {
  test("ApplicativePar starts every acquisition before any finishes", async () => {
    const { log, resource } = createResources();
    await run(
      B.sequenceT(resource("slow", 1, { delay: 20 }), resource("fast", 2)),
    );

    const starts = log.flatMap((line, i) =>
      line.startsWith("acquire ") ? [i] : [],
    );
    const firstDone = log.findIndex((line) => line.startsWith("acquired"));
    expect(starts).toHaveLength(2);
    expect(Math.max(...starts)).toBeLessThan(firstDone);
  });

  test("ApplicativeSeq acquires in order and releases in reverse", async () => {
    const { log, resource } = createResources();
    await run(
      B.sequenceTSeq(resource("slow", 1, { delay: 20 }), resource("fast", 2)),
    );

    expect(log).toStrictEqual([
      "acquire slow",
      "acquired slow",
      "acquire fast",
      "acquired fast",
      "dispose fast",
      "dispose slow",
    ]);
  });

  test("a failed parallel acquisition still releases the one that succeeded later", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      B.sequenceT(
        resource("a", 1, { acquireError: "no a" }),
        resource("b", 2, { delay: 10 }),
      ),
    );

    expect(result).toStrictEqual(E.left("no a"));
    expect(log).toContain("acquired b");
    expect(log).toContain("dispose b");
    expect(open.size).toBe(0);
  });

  test("ap is the data-last ApplyPar.ap", async () => {
    const { resource } = createResources();
    const result = await run(
      pipe(B.of<string, (n: number) => number>(double), B.ap(resource("a", 4))),
    );

    expect(result).toStrictEqual(E.right(8));
  });
});
