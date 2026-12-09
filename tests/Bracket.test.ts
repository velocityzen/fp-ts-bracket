import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as T from "fp-ts/lib/Task";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, expectTypeOf, test } from "vitest";
import * as B from "../lib/Bracket";
import { Bracket as BracketNamespace } from "../lib/index";
import { createResources, run } from "./helpers";

describe("Bracket", () => {
  test("acquires, uses and disposes in that order", async () => {
    const { log, open, resource } = createResources();
    const result = await resource(
      "a",
      1,
    )((n) => {
      log.push(`use ${n}`);
      return TE.of(n + 1);
    })();

    expect(result).toStrictEqual(E.right(2));
    expect(log).toStrictEqual([
      "acquire a",
      "acquired a",
      "use 1",
      "dispose a",
    ]);
    expect(open.size).toBe(0);
  });

  test("a failed acquisition skips use and dispose", async () => {
    const { log, resource } = createResources();
    let used = false;
    const result = await resource("a", 1, { acquireError: "no a" })(() => {
      used = true;
      return TE.of(0);
    })();

    expect(result).toStrictEqual(E.left("no a"));
    expect(used).toBe(false);
    expect(log).toStrictEqual(["acquire a", "failed a"]);
  });

  test("a failed use still disposes", async () => {
    const { log, open, resource } = createResources();
    const result = await resource("a", 1)(() => TE.left("use failed"))();

    expect(result).toStrictEqual(E.left("use failed"));
    expect(log).toContain("dispose a");
    expect(open.size).toBe(0);
  });

  test("a failed dispose replaces the use result", async () => {
    const { resource } = createResources();
    const failing = resource("a", 1, { disposeError: "no dispose" });

    expect(await failing((n) => TE.of(n))()).toStrictEqual(
      E.left("no dispose"),
    );
    expect(await failing(() => TE.left("use failed"))()).toStrictEqual(
      E.left("no dispose"),
    );
  });

  test("every run of the TaskEither acquires and disposes again", async () => {
    const { log, resource } = createResources();
    const te = resource("a", 1)((n) => TE.of(n));

    await te();
    await te();

    expect(log.filter((line) => line === "acquired a")).toHaveLength(2);
    expect(log.filter((line) => line === "dispose a")).toHaveLength(2);
  });

  test("use applies a function to a bracket", async () => {
    const { resource } = createResources();
    const result = await pipe(
      resource("a", 1),
      B.use((n) => TE.of(n * 10)),
    )();

    expect(result).toStrictEqual(E.right(10));
  });

  test("of holds a value without acquiring anything", async () => {
    expect(await run(B.of(42))).toStrictEqual(E.right(42));
  });

  test.each([
    ["of", () => B.of<string, number>(1)],
    [
      "Do",
      () =>
        pipe(
          B.Do,
          B.let("n", () => 1),
          B.map(({ n }) => n),
        ),
    ],
    [
      "map over of",
      () =>
        pipe(
          B.of<string, number>(0),
          B.map((n) => n + 1),
        ),
    ],
    [
      "flatMap over of",
      () =>
        pipe(
          B.of<string, number>(0),
          B.flatMap((n) => B.of(n + 1)),
        ),
    ],
  ])("%s calls use when the TaskEither runs, every time", async (_, build) => {
    let calls = 0;
    // a use that can't fail fits brackets whatever their error type
    const task = build()((n: number) => {
      calls += 1;
      return TE.of<never, number>(n);
    });

    expect(calls).toBe(0);
    expect(await task()).toStrictEqual(E.right(1));
    expect(await task()).toStrictEqual(E.right(1));
    expect(calls).toBe(2);
  });

  test("of turns a throw in use into a rejection", async () => {
    const task = B.of(1)(() => {
      throw new Error("boom");
    });

    await expect(task()).rejects.toThrow("boom");
  });

  test("noDispose succeeds with undefined", async () => {
    expect(await B.noDispose()()).toStrictEqual(E.right(undefined));
  });

  test("the namespace export is the module", () => {
    expect(BracketNamespace.of).toBe(B.of);
    expect(BracketNamespace.Bracket).toBe(B.Bracket);
  });
});

describe("conversions", () => {
  test("fromIO", async () => {
    let calls = 0;
    const bracket = B.fromIO(() => ++calls);

    expect(calls).toBe(0);
    expect(await run(bracket)).toStrictEqual(E.right(1));
    expect(await run(B.FromIO.fromIO(() => "io"))).toStrictEqual(E.right("io"));
  });

  test("fromTask", async () => {
    expect(await run(B.fromTask(T.of("task")))).toStrictEqual(E.right("task"));
    expect(await run(B.FromTask.fromTask(T.of(1)))).toStrictEqual(E.right(1));
  });

  test("fromEither", async () => {
    expect(await run(B.fromEither(E.right(1)))).toStrictEqual(E.right(1));
    expect(await run(B.fromEither(E.left("nope")))).toStrictEqual(
      E.left("nope"),
    );
    expect(await run(B.FromEither.fromEither(E.right(2)))).toStrictEqual(
      E.right(2),
    );
  });

  test("fromTaskEither and fromAcquire", async () => {
    expect(B.fromAcquire).toBe(B.fromTaskEither);
    expect(await run(B.fromTaskEither(TE.of(1)))).toStrictEqual(E.right(1));

    let used = false;
    const result = await B.fromTaskEither(TE.left("nope"))(() => {
      used = true;
      return TE.of(0);
    })();

    expect(result).toStrictEqual(E.left("nope"));
    expect(used).toBe(false);
  });
});

describe("instances", () => {
  test("every instance carries the URI", () => {
    for (const instance of [
      B.Pointed,
      B.Functor,
      B.ApplySeq,
      B.ApplicativeSeq,
      B.ApplyPar,
      B.ApplicativePar,
      B.Chain,
      B.Monad,
      B.MonadIO,
      B.MonadTask,
      B.FromIO,
      B.FromTask,
      B.FromEither,
    ]) {
      expect(instance.URI).toBe(B.URI);
    }
  });

  test("Monad sequences acquisitions with chain", async () => {
    const { log, resource } = createResources();
    const result = await run(
      B.Monad.chain(resource("a", 1), (n) => resource("b", n + 1)),
    );

    expect(result).toStrictEqual(E.right(2));
    expect(log).toStrictEqual([
      "acquire a",
      "acquired a",
      "acquire b",
      "acquired b",
      "dispose b",
      "dispose a",
    ]);
  });

  test("MonadTask lifts tasks and IO", async () => {
    expect(await run(B.MonadTask.fromTask(T.of(1)))).toStrictEqual(E.right(1));
    expect(await run(B.MonadIO.fromIO(() => 2))).toStrictEqual(E.right(2));
  });
});

describe("types", () => {
  test("ResourceOf extracts the resource type", () => {
    const { resource } = createResources();
    const _bracket = resource("a", { id: 1 });

    expectTypeOf<B.ResourceOf<typeof _bracket>>().toEqualTypeOf<{
      id: number;
    }>();
    expectTypeOf<
      B.ResourceOf<B.Bracket<never, string>>
    >().toEqualTypeOf<string>();
  });
});
