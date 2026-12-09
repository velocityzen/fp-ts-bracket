import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as T from "fp-ts/lib/Task";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, observe, run } from "./helpers";

describe("flatMap", () => {
  test("acquires the dependent resource inside the first one and releases in reverse", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1),
        B.flatMap((n) => resource("b", n + 1)),
        B.flatMap((n) => resource("c", n + 1)),
      ),
    );

    expect(result).toStrictEqual(E.right(3));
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
    expect(open.size).toBe(0);
  });

  test("a failed inner acquisition releases the outer resource", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1),
        B.flatMap(() => resource("b", 2, { acquireError: "no b" })),
      ),
    );

    expect(result).toStrictEqual(E.left("no b"));
    expect(log).toContain("dispose a");
    expect(open.size).toBe(0);
  });

  test("a failed outer acquisition never calls the function", async () => {
    const { resource } = createResources();
    let called = false;
    const result = await run(
      pipe(
        resource("a", 1, { acquireError: "no a" }),
        B.flatMap((n) => {
          called = true;
          return resource("b", n);
        }),
      ),
    );

    expect(result).toStrictEqual(E.left("no a"));
    expect(called).toBe(false);
  });

  test("the outer dispose error wins over the inner one", async () => {
    const { resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1, { disposeError: "dispose a" }),
        B.flatMap(() => resource("b", 2, { disposeError: "dispose b" })),
      ),
    );

    expect(result).toStrictEqual(E.left("dispose a"));
  });
});

describe("Monad laws", () => {
  test("left identity", async () => {
    const left = await observe(({ resource }) =>
      pipe(
        B.of<string, number>(1),
        B.flatMap((n) => resource("f", n + 1)),
      ),
    );
    const right = await observe(({ resource }) => resource("f", 2));

    expect(left).toStrictEqual(right);
  });

  test("right identity", async () => {
    const left = await observe(({ resource }) =>
      pipe(
        resource("a", 1),
        B.flatMap((n) => B.of<string, number>(n)),
      ),
    );
    const right = await observe(({ resource }) => resource("a", 1));

    expect(left).toStrictEqual(right);
  });

  test("associativity", async () => {
    const left = await observe(({ resource }) =>
      pipe(
        resource("a", 1),
        B.flatMap((n) => resource("f", n * 10)),
        B.flatMap((n) => resource("g", n + 5)),
      ),
    );
    const right = await observe(({ resource }) =>
      pipe(
        resource("a", 1),
        B.flatMap((n) =>
          pipe(
            resource("f", n * 10),
            B.flatMap((m) => resource("g", m + 5)),
          ),
        ),
      ),
    );

    expect(left.result).toStrictEqual(E.right(15));
    expect(left).toStrictEqual(right);
  });
});

describe("tap", () => {
  test("keeps the first resource and holds the second until the end", async () => {
    const { log, resource } = createResources();
    const dataLast = await run(
      pipe(
        resource("a", 1),
        B.tap(() => resource("b", "ignored")),
      ),
    );

    expect(dataLast).toStrictEqual(E.right(1));
    expect(log.slice(-2)).toStrictEqual(["dispose b", "dispose a"]);

    const dataFirst = await run(
      B.tap(resource("a", 2), () => B.of<string, string>("x")),
    );
    expect(dataFirst).toStrictEqual(E.right(2));
  });

  test("a failed tap fails the whole bracket", async () => {
    const { open, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1),
        B.tap(() => resource("b", 2, { acquireError: "no b" })),
      ),
    );

    expect(result).toStrictEqual(E.left("no b"));
    expect(open.size).toBe(0);
  });

  test("tapIO runs an effect with the resource", async () => {
    const { resource } = createResources();
    const seen: Array<number> = [];
    const result = await run(
      pipe(
        resource("a", 7),
        B.tapIO((n) => () => seen.push(n)),
      ),
    );
    const dataFirst = await run(
      B.tapIO(resource("a", 8), (n) => () => seen.push(n)),
    );

    expect(result).toStrictEqual(E.right(7));
    expect(dataFirst).toStrictEqual(E.right(8));
    expect(seen).toStrictEqual([7, 8]);
  });

  test("tapTask runs a task with the resource", async () => {
    const { resource } = createResources();
    const seen: Array<number> = [];
    const result = await run(
      pipe(
        resource("a", 7),
        B.tapTask((n) => () => {
          seen.push(n);
          return Promise.resolve();
        }),
      ),
    );
    const dataFirst = await run(
      B.tapTask(resource("a", 8), (n) => T.fromIO(() => seen.push(n))),
    );

    expect(result).toStrictEqual(E.right(7));
    expect(dataFirst).toStrictEqual(E.right(8));
    expect(seen).toStrictEqual([7, 8]);
  });

  test("tapEither keeps the resource on Right and fails on Left", async () => {
    const { open, resource } = createResources();

    expect(
      await run(
        pipe(
          resource("a", 1),
          B.tapEither((n) => E.right(n * 100)),
        ),
      ),
    ).toStrictEqual(E.right(1));

    expect(
      await run(B.tapEither(resource("a", 1), () => E.left("rejected"))),
    ).toStrictEqual(E.left("rejected"));
    expect(open.size).toBe(0);
  });
});
