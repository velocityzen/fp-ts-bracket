import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as O from "fp-ts/lib/Option";
import * as T from "fp-ts/lib/Task";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, observe, run } from "./helpers";

// MM-1186: the API audited for naming, argument order and completeness
// against fp-ts's TaskEither before 1.0.0.

/** Runs `bracket`, recording whether `use` ran. */
async function runUse<E, A>(bracket: B.Bracket<E, A>) {
  let used = false;
  const result = await bracket((a) => {
    used = true;
    return TE.of<E, A>(a);
  })();
  return { result, used };
}

describe("data first or data last", () => {
  test("flatMap", async () => {
    const last = await observe(({ resource }) =>
      pipe(
        resource("a", 1),
        B.flatMap((n) => resource("b", n + 1)),
      ),
    );
    const first = await observe(({ resource }) =>
      B.flatMap(resource("a", 1), (n) => resource("b", n + 1)),
    );

    expect(first).toStrictEqual(last);
    expect(first.result).toStrictEqual(E.right(2));
  });

  test("flatMapTaskEither", async () => {
    const last = await observe(({ resource }) =>
      pipe(
        resource("a", 1),
        B.flatMapTaskEither((n) => TE.right(n + 1)),
      ),
    );
    const first = await observe(({ resource }) =>
      B.flatMapTaskEither(resource("a", 1), (n) => TE.right(n + 1)),
    );

    expect(first).toStrictEqual(last);
    expect(first.result).toStrictEqual(E.right(2));
  });

  test("mapError", async () => {
    const failing = { acquireError: "no a" };
    const last = await observe(({ resource }) =>
      pipe(
        resource("a", 1, failing),
        B.mapError((e) => `mapped ${e}`),
      ),
    );
    const first = await observe(({ resource }) =>
      B.mapError(resource("a", 1, failing), (e) => `mapped ${e}`),
    );

    expect(first).toStrictEqual(last);
    expect(first.result).toStrictEqual(E.left("mapped no a"));
  });

  test("flatMapIO, flatMapTask, flatMapEither and tapTaskEither", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      B.tapTaskEither(
        B.flatMapEither(
          B.flatMapTask(
            B.flatMapIO(resource("a", 1), (n) => () => n + 1),
            (n) => T.of(n * 10),
          ),
          (n) => E.right(n + 1),
        ),
        (n) => TE.right(n * 100),
      ),
    );

    expect(result).toStrictEqual(E.right(21));
    expect(log).toStrictEqual(["acquire a", "acquired a", "release a"]);
    expect(open.size).toBe(0);
  });
});

describe("mapping the resource through an effect", () => {
  test("flatMapIO, flatMapTask and flatMapEither run before use and release after", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1),
        B.flatMapIO((n) => () => n + 1),
        B.flatMapTask((n) => T.of(n * 10)),
        B.flatMapEither((n) => E.right<string, number>(n + 1)),
      ),
    );

    expect(result).toStrictEqual(E.right(21));
    expect(log).toStrictEqual(["acquire a", "acquired a", "release a"]);
    expect(open.size).toBe(0);
  });

  test("a Left from flatMapEither releases the resource and skips use", async () => {
    const { log, open, resource } = createResources();
    const { result, used } = await runUse(
      pipe(
        resource("a", 1),
        B.flatMapEither(() => E.left("not this one")),
      ),
    );

    expect(result).toStrictEqual(E.left("not this one"));
    expect(used).toBe(false);
    expect(log).toStrictEqual(["acquire a", "acquired a", "release a"]);
    expect(open.size).toBe(0);
  });

  test("tapTaskEither runs with the resource and keeps it", async () => {
    const { resource } = createResources();
    const seen: Array<number> = [];
    const result = await run(
      pipe(
        resource("a", 1),
        B.tapTaskEither((n) =>
          TE.fromIO(() => {
            seen.push(n);
            return "ignored";
          }),
        ),
      ),
    );

    expect(result).toStrictEqual(E.right(1));
    expect(seen).toStrictEqual([1]);
  });

  test("a Left from tapTaskEither releases the resource and skips use", async () => {
    const { log, open, resource } = createResources();
    const { result, used } = await runUse(
      pipe(
        resource("a", 1),
        B.tapTaskEither(() => TE.left("unhealthy")),
      ),
    );

    expect(result).toStrictEqual(E.left("unhealthy"));
    expect(used).toBe(false);
    expect(log).toStrictEqual(["acquire a", "acquired a", "release a"]);
    expect(open.size).toBe(0);
  });
});

describe("filterOrElse", () => {
  test("keeps a resource that passes", async () => {
    const { log, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 2),
        B.filterOrElse(
          (n) => n % 2 === 0,
          (n) => `${String(n)} is odd`,
        ),
      ),
    );

    expect(result).toStrictEqual(E.right(2));
    expect(log).toStrictEqual(["acquire a", "acquired a", "release a"]);
  });

  test("fails with onFalse, releasing the resource and skipping use", async () => {
    const { log, open, resource } = createResources();
    const { result, used } = await runUse(
      pipe(
        resource("a", 3),
        B.filterOrElse(
          (n) => n % 2 === 0,
          (n) => `${String(n)} is odd`,
        ),
      ),
    );

    expect(result).toStrictEqual(E.left("3 is odd"));
    expect(used).toBe(false);
    expect(log).toStrictEqual(["acquire a", "acquired a", "release a"]);
    expect(open.size).toBe(0);
  });
});

describe("flatten", () => {
  test("acquires the inner bracket inside the outer one", async () => {
    const { log, open, resource } = createResources();
    const result = await run(B.flatten(resource("a", resource("b", 2))));

    expect(result).toStrictEqual(E.right(2));
    expect(log).toStrictEqual([
      "acquire a",
      "acquired a",
      "acquire b",
      "acquired b",
      "release b",
      "release a",
    ]);
    expect(open.size).toBe(0);
  });
});

describe("apSeq", () => {
  test("acquires the function first, then the value, and releases in reverse", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      pipe(
        resource("f", (n: number) => n * 2, { delay: 5 }),
        B.apSeq(resource("a", 21)),
      ),
    );

    expect(result).toStrictEqual(E.right(42));
    expect(log).toStrictEqual([
      "acquire f",
      "acquired f",
      "acquire a",
      "acquired a",
      "release a",
      "release f",
    ]);
    expect(open.size).toBe(0);
  });

  test("agrees with ApplySeq.ap", async () => {
    const piped = await observe(({ resource }) =>
      pipe(
        resource("f", (n: number) => n + 1),
        B.apSeq(resource("a", 1, { releaseError: "no a" })),
      ),
    );
    const instance = await observe(({ resource }) =>
      B.ApplySeq.ap(
        resource("f", (n: number) => n + 1),
        resource("a", 1, { releaseError: "no a" }),
      ),
    );

    expect(piped).toStrictEqual(instance);
  });
});

describe("lifting and conversions", () => {
  test("fromIOK, fromTaskK, fromEitherK and fromTaskEitherK", async () => {
    const double = (n: number) => n * 2;

    expect(
      await run(B.fromIOK((n: number) => () => double(n))(2)),
    ).toStrictEqual(E.right(4));
    expect(
      await run(B.fromTaskK((n: number) => T.of(double(n)))(3)),
    ).toStrictEqual(E.right(6));
    expect(
      await run(B.fromEitherK((n: number) => E.right(double(n)))(4)),
    ).toStrictEqual(E.right(8));
    expect(
      await run(B.fromEitherK((n: number) => E.left(`no ${String(n)}`))(4)),
    ).toStrictEqual(E.left("no 4"));
    expect(
      await run(B.fromTaskEitherK((n: number) => TE.right(double(n)))(5)),
    ).toStrictEqual(E.right(10));
  });

  test("fromOption and fromOptionK", async () => {
    const onNone = () => "none";

    expect(await run(B.fromOption(onNone)(O.some(1)))).toStrictEqual(
      E.right(1),
    );
    expect(await run(B.fromOption(onNone)(O.none))).toStrictEqual(
      E.left("none"),
    );

    const head = B.fromOptionK(onNone)((xs: ReadonlyArray<number>) =>
      xs.length > 0 ? O.some(xs[0]) : O.none,
    );
    expect(await run(head([7, 8]))).toStrictEqual(E.right(7));
    expect(await run(head([]))).toStrictEqual(E.left("none"));
  });

  test("fromPredicate", async () => {
    const positive = B.fromPredicate(
      (n: number) => n > 0,
      (n) => `${String(n)} is not positive`,
    );

    expect(await run(positive(1))).toStrictEqual(E.right(1));
    expect(await run(positive(-1))).toStrictEqual(E.left("-1 is not positive"));
  });

  test("a failed conversion skips use", async () => {
    const { result, used } = await runUse(B.fromOption(() => "none")(O.none));

    expect(result).toStrictEqual(E.left("none"));
    expect(used).toBe(false);
  });
});

describe("traversal names", () => {
  test("follow fp-ts, and the old names still work until 2.0.0", () => {
    expect(B.traverseArrayWithIndex).toBe(B.traverseReadonlyArrayWithIndex);
    expect(B.traverseSeqArrayWithIndex).toBe(
      B.traverseReadonlyArrayWithIndexSeq,
    );
    /* eslint-disable @typescript-eslint/no-deprecated -- the aliases under test */
    expect(B.traverseSeqReadonlyArrayWithIndex).toBe(
      B.traverseReadonlyArrayWithIndexSeq,
    );
    expect(B.traverseSeqReadonlyNonEmptyArrayWithIndex).toBe(
      B.traverseReadonlyNonEmptyArrayWithIndexSeq,
    );
    /* eslint-enable @typescript-eslint/no-deprecated */
  });
});
