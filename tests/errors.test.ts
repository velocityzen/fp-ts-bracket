import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, run } from "./helpers";

describe("BracketExit", () => {
  const recorded = () => {
    const exits: Array<B.Exit> = [];
    const bracket = B.BracketExit<string, number>(TE.right(1), (_, exit) => {
      exits.push(exit);
      return TE.right(undefined);
    });
    return { exits, bracket };
  };

  test("release sees the result of use", async () => {
    const { exits, bracket } = recorded();

    expect(await bracket((n) => TE.right(n + 1))()).toStrictEqual(E.right(2));
    expect(exits).toStrictEqual([E.right(2)]);
  });

  test("release sees the error of use", async () => {
    const { exits, bracket } = recorded();

    expect(await bracket(() => TE.left("no"))()).toStrictEqual(E.left("no"));
    expect(exits).toStrictEqual([E.left("no")]);
  });

  test("release sees a defect when use throws, and the defect is kept", async () => {
    const { exits, bracket } = recorded();
    const boom = new Error("boom");

    await expect(
      bracket(() => {
        throw boom;
      })(),
    ).rejects.toBe(boom);
    expect(exits).toStrictEqual([{ _tag: "Defect", defect: boom }]);
  });

  test("a failed release replaces the result of use", async () => {
    const bracket = B.BracketExit<string, number>(TE.right(1), () =>
      TE.left("no release"),
    );

    expect(await run(bracket)).toStrictEqual(E.left("no release"));
  });

  test("a release can keep the error of use over its own", async () => {
    const bracket = B.BracketExit<string, number>(TE.right(1), (_, exit) =>
      exit._tag === "Left" ? TE.right(undefined) : TE.left("no release"),
    );

    expect(await bracket(() => TE.left("no use"))()).toStrictEqual(
      E.left("no use"),
    );
  });

  // Regressions for MM-1171, found by the widened Hegel inputs.
  test("in parallel, release sees a defect when use throws", async () => {
    const { exits, bracket } = recorded();
    const boom = new Error("boom");

    await expect(
      B.sequenceArray([bracket, B.of<string, number>(2)])(() => {
        throw boom;
      })(),
    ).rejects.toBe(boom);
    expect(exits).toStrictEqual([{ _tag: "Defect", defect: boom }]);
  });

  test("in parallel, release sees why use never ran", async () => {
    const { exits, bracket } = recorded();
    const failing = B.Bracket<string, number>(TE.left("no"), () =>
      TE.right(undefined),
    );

    expect(await run(B.sequenceArray([bracket, failing]))).toStrictEqual(
      E.left("no"),
    );
    expect(exits).toStrictEqual([E.left("no")]);
  });

  test("nested in sequence inside a parallel group, release sees the defect of use", async () => {
    const { exits, bracket } = recorded();
    const boom = new Error("boom");
    const inner = B.Bracket<string, number>(TE.right(2), () =>
      TE.left("no release"),
    );

    await expect(
      B.sequenceArray([B.sequenceSeqArray([bracket, inner])])(() => {
        throw boom;
      })(),
    ).rejects.toBe(boom);
    expect(exits).toStrictEqual([{ _tag: "Defect", defect: boom }]);
  });

  test("inside mapError, release sees the error of use", async () => {
    const { exits, bracket } = recorded();

    expect(
      await pipe(
        bracket,
        B.mapError((e) => `mapped ${e}`),
      )(() => TE.left("no use"))(),
    ).toStrictEqual(E.left("no use"));
    expect(exits).toStrictEqual([E.left("no use")]);
  });

  test("a failed acquisition skips use and release", async () => {
    let released = false;
    const bracket = B.BracketExit<string, number>(TE.left("no"), () => {
      released = true;
      return TE.right(undefined);
    });

    expect(await run(bracket)).toStrictEqual(E.left("no"));
    expect(released).toBe(false);
  });
});

describe("mapError", () => {
  test("maps a failed acquisition", async () => {
    const { resource } = createResources();
    const bracket = pipe(
      resource("a", 1, { acquireError: "no a" }),
      B.mapError((e) => e.length),
    );

    expect(await run(bracket)).toStrictEqual(E.left(4));
  });

  test("maps a failed release", async () => {
    const { resource } = createResources();
    const bracket = pipe(
      resource("a", 1, { disposeError: "no dispose" }),
      B.mapError((e) => `mapped ${e}`),
    );

    expect(await run(bracket)).toStrictEqual(E.left("mapped no dispose"));
  });

  test("leaves the errors of use alone", async () => {
    const { open, resource } = createResources();
    let mapped = 0;
    const bracket = pipe(
      resource("a", 1),
      B.mapError((e: string) => {
        mapped += 1;
        return e.length;
      }),
    );

    expect(await bracket(() => TE.left(42))()).toStrictEqual(E.left(42));
    expect(mapped).toBe(0);
    expect(open.size).toBe(0);
  });

  test("composes", async () => {
    const { resource } = createResources();
    const bracket = pipe(
      resource("a", 1, { acquireError: "no" }),
      B.mapError((e) => e.length),
      B.mapError((n) => n * 10),
    );

    expect(await run(bracket)).toStrictEqual(E.left(20));
    expect(
      await pipe(
        resource("b", 1),
        B.mapError((e) => e.length),
        B.mapError((n) => n * 10),
      )(() => TE.left(7))(),
    ).toStrictEqual(E.left(7));
  });

  test("passes a use error through parallel brackets", async () => {
    const { open, resource } = createResources();
    const bracket = pipe(
      B.sequenceT(resource("a", 1), resource("b", 2)),
      B.mapError((e) => e.length),
    );

    expect(await bracket(() => TE.left(99))()).toStrictEqual(E.left(99));
    expect(open.size).toBe(0);
  });
});

describe("orElse", () => {
  test("acquires the fallback when the acquisition fails", async () => {
    const { log, open, resource } = createResources();
    const bracket = pipe(
      resource("primary", "p", { acquireError: "down" }),
      B.orElse((e) => resource(`replica after ${e}`, "r")),
    );

    expect(await run(bracket)).toStrictEqual(E.right("r"));
    expect(log).toStrictEqual([
      "acquire primary",
      "failed primary",
      "acquire replica after down",
      "acquired replica after down",
      "dispose replica after down",
    ]);
    expect(open.size).toBe(0);
  });

  test("doesn't fall back when use fails", async () => {
    const { log, resource } = createResources();
    const bracket = pipe(
      resource("primary", "p"),
      B.orElse(() => resource("replica", "r")),
    );

    expect(await bracket(() => TE.left("no use"))()).toStrictEqual(
      E.left("no use"),
    );
    expect(log.some((line) => line.includes("replica"))).toBe(false);
  });

  test("doesn't fall back when the release fails after use", async () => {
    const { log, resource } = createResources();
    let uses = 0;
    const bracket = pipe(
      resource("primary", "p", { disposeError: "no dispose" }),
      B.orElse(() => resource("replica", "r")),
    );

    const result = await bracket((value) => {
      uses += 1;
      return TE.right(value);
    })();

    expect(result).toStrictEqual(E.left("no dispose"));
    expect(uses).toBe(1);
    expect(log.some((line) => line.includes("replica"))).toBe(false);
  });

  test("falls back for a combined bracket, after releasing what it acquired", async () => {
    const { open, resource } = createResources();
    const bracket = pipe(
      B.sequenceT(resource("a", 1), resource("b", 2, { acquireError: "no b" })),
      B.orElse(() => B.of<string, [number, number]>([0, 0])),
    );

    expect(await run(bracket)).toStrictEqual(E.right([0, 0]));
    expect(open.size).toBe(0);
  });

  test("fails with the fallback's error when it fails too", async () => {
    const { resource } = createResources();
    const bracket = pipe(
      resource("primary", "p", { acquireError: "down" }),
      B.orElse(() => resource("replica", "r", { acquireError: "also down" })),
    );

    expect(await run(bracket)).toStrictEqual(E.left("also down"));
  });
});

describe("flatMapTaskEither", () => {
  test("maps the resource through a TaskEither before use", async () => {
    const { log, resource } = createResources();
    const bracket = pipe(
      resource("a", 2),
      B.flatMapTaskEither((n) =>
        TE.fromIO(() => {
          log.push("map");
          return n * 10;
        }),
      ),
    );

    expect(await run(bracket)).toStrictEqual(E.right(20));
    expect(log).toStrictEqual(["acquire a", "acquired a", "map", "dispose a"]);
  });

  test("a failed TaskEither skips use and releases the resource", async () => {
    const { open, resource } = createResources();
    let used = false;
    const bracket = pipe(
      resource("a", 2),
      B.flatMapTaskEither(() => TE.left(404)),
    );

    const result = await bracket(() => {
      used = true;
      return TE.right(0);
    })();

    expect(result).toStrictEqual(E.left(404));
    expect(used).toBe(false);
    expect(open.size).toBe(0);
  });
});
