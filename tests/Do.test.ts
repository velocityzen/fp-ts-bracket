import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import { expectLeftEither, expectRightEither } from "jest-fp-ts-matchers";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, run } from "./helpers";

describe("do notation", () => {
  test("bind, bindTo and let build a record and release in reverse", async () => {
    const { log, open, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1),
        B.bindTo("a"),
        B.bind("b", ({ a }) => resource("b", a + 1)),
        B.let("c", ({ a, b }) => a + b),
      ),
    );

    expectRightEither(({ a, b, c }: { a: number; b: number; c: number }) => {
      expect([a, b, c]).toStrictEqual([1, 2, 3]);
    })(result);
    expect(log.slice(-2)).toStrictEqual(["dispose b", "dispose a"]);
    expect(open.size).toBe(0);
  });

  test("Do is an empty record", async () => {
    expect(await run(B.Do)).toStrictEqual(E.right({}));
  });

  test("an empty record starts a bind chain", async () => {
    const { resource } = createResources();
    const result = await run(
      pipe(
        B.of<string, object>({}),
        B.bind("a", () => resource("a", 1)),
      ),
    );

    expect(result).toStrictEqual(E.right({ a: 1 }));
  });

  test("apS acquires in parallel and apSSeq in sequence", async () => {
    const par = createResources();
    const parResult = await run(
      pipe(
        par.resource("a", 1, { delay: 10 }),
        B.bindTo("a"),
        B.apS("b", par.resource("b", 2)),
      ),
    );
    expect(parResult).toStrictEqual(E.right({ a: 1, b: 2 }));
    expect(par.log.indexOf("acquire b")).toBeLessThan(
      par.log.indexOf("acquired a"),
    );

    const seq = createResources();
    const seqResult = await run(
      pipe(
        seq.resource("a", 1, { delay: 10 }),
        B.bindTo("a"),
        B.apSSeq("b", seq.resource("b", 2)),
      ),
    );
    expect(seqResult).toStrictEqual(E.right({ a: 1, b: 2 }));
    expect(seq.log.indexOf("acquire b")).toBeGreaterThan(
      seq.log.indexOf("acquired a"),
    );
  });

  test("a failed bind releases what was bound before it", async () => {
    const { open, resource } = createResources();
    const result = await run(
      pipe(
        resource("a", 1),
        B.bindTo("a"),
        B.bind("b", () => resource("b", 2, { acquireError: "no b" })),
      ),
    );

    expectLeftEither((error: string) => {
      expect(error).toBe("no b");
    })(result);
    expect(open.size).toBe(0);
  });
});
