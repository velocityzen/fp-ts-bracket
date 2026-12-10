import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";

/**
 * Values the library hands through without looking at them: resources, what
 * `use` returns, and what acquisitions and releases fail with. Telling its
 * own wrappers apart from them must run none of their code, so that even a
 * value that throws whenever it is inspected, such as a revoked proxy, comes
 * back to the caller and every resource is released.
 *
 * Results are compared by identity: matchers would inspect the value, and
 * throw.
 */

const revoked = <T extends object>(target: T): T => {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
};

/** A proxy whose handler throws for every trap, whatever its name. */
const trapping: object = new Proxy(
  {},
  new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("trap");
      },
    },
  ),
);

const hostile: ReadonlyArray<readonly [string, unknown]> = [
  ["a revoked proxy", revoked({})],
  ["a revoked function proxy", revoked(() => undefined)],
  ["a proxy whose every trap throws", trapping],
];

const isLeftOf = (either: { readonly _tag: string }, value: unknown) =>
  either._tag === "Left" && (either as E.Left<unknown>).left === value;

const isRightOf = (either: { readonly _tag: string }, value: unknown) =>
  either._tag === "Right" && (either as E.Right<unknown>).right === value;

/** A resource that records the exit each of its releases saw. */
const recorded = () => {
  const exits: Array<B.Exit> = [];
  const bracket = B.BracketExit<unknown, string>(TE.right("r"), (_, exit) =>
    TE.fromIO(() => {
      exits.push(exit);
    }),
  );
  return { bracket, exits };
};

const failingWith = (value: unknown) =>
  B.Bracket<unknown, string>(TE.left(value), () => TE.right(undefined));

describe.each(hostile)("%s", (_, value) => {
  test("returned by use as a Left, comes back and is what release sees", async () => {
    const { bracket, exits } = recorded();

    const result = await pipe(
      bracket,
      B.use(() => TE.left(value)),
    )();

    expect(isLeftOf(result, value)).toBe(true);
    expect(exits).toHaveLength(1);
    expect(isLeftOf(exits[0], value)).toBe(true);
  });

  test("returned by use as a Right, comes back and is what release sees", async () => {
    const { bracket, exits } = recorded();

    const result = await pipe(
      bracket,
      B.use(() => TE.right(value)),
    )();

    expect(isRightOf(result, value)).toBe(true);
    expect(exits).toHaveLength(1);
    expect(isRightOf(exits[0], value)).toBe(true);
  });

  test.each([
    [
      "sequenceSeqArray",
      (a: B.Bracket<unknown, string>, b: B.Bracket<unknown, string>) =>
        B.sequenceSeqArray([a, b]),
    ],
    [
      "sequenceArray",
      (a: B.Bracket<unknown, string>, b: B.Bracket<unknown, string>) =>
        B.sequenceArray([a, b]),
    ],
    [
      "flatMap",
      (a: B.Bracket<unknown, string>, b: B.Bracket<unknown, string>) =>
        pipe(
          a,
          B.flatMap(() => b),
        ),
    ],
  ])(
    "failing a later acquisition in %s, releases the earlier resource",
    async (_, combine) => {
      const { bracket, exits } = recorded();

      const result = await combine(
        bracket,
        failingWith(value),
      )(() => TE.right("used"))();

      expect(isLeftOf(result, value)).toBe(true);
      expect(exits).toHaveLength(1);
      expect(isLeftOf(exits[0], value)).toBe(true);
    },
  );

  test("failing a later release, releases the earlier resource", async () => {
    const { bracket, exits } = recorded();
    const failingRelease = B.Bracket<unknown, string>(TE.right("b"), () =>
      TE.left(value),
    );

    const result = await B.sequenceSeqArray([bracket, failingRelease])(() =>
      TE.right("used"),
    )();

    expect(isLeftOf(result, value)).toBe(true);
    expect(exits).toHaveLength(1);
    expect(isLeftOf(exits[0], value)).toBe(true);
  });

  test("returned by use through mapError, comes back untouched", async () => {
    const { bracket, exits } = recorded();

    const result = await pipe(
      bracket,
      B.mapError(() => "mapped"),
      B.use(() => TE.left(value)),
    )();

    expect(isLeftOf(result, value)).toBe(true);
    expect(exits).toHaveLength(1);
    expect(isLeftOf(exits[0], value)).toBe(true);
  });

  test("failing an acquisition under mapError, is mapped", async () => {
    const result = await pipe(
      failingWith(value),
      B.mapError((e) => (e === value ? "mapped" : "something else")),
      B.use(() => TE.right("used")),
    )();

    expect(result).toStrictEqual(E.left("mapped"));
  });

  test("as a resource, is handed to use and released", async () => {
    const used: Array<unknown> = [];
    const released: Array<unknown> = [];
    const bracket = B.Bracket<unknown, unknown>(TE.right(value), (r) =>
      TE.fromIO(() => {
        released.push(r);
      }),
    );

    const result = await B.sequenceSeqArray([bracket, bracket])((rs) =>
      TE.fromIO(() => {
        used.push(...rs);
        return "used";
      }),
    )();

    expect(result).toStrictEqual(E.right("used"));
    expect(used.length === 2 && used.every((r) => r === value)).toBe(true);
    expect(released.length === 2 && released.every((r) => r === value)).toBe(
      true,
    );
  });
});
