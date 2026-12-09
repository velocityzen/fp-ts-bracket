import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, run } from "./helpers";

/**
 * Defects: code that throws or a promise that rejects instead of returning a
 * Left. Brackets must still release everything they acquired, settle, and
 * reject with the original defect.
 */

const boom = new Error("boom");

const throwing = (error: unknown) => (): TE.TaskEither<string, never> => () => {
  throw error;
};

const rejecting =
  (error: unknown) => (): TE.TaskEither<string, never> => async () => {
    throw error;
  };

describe("a single bracket", () => {
  test.each([
    ["throws", throwing(boom)],
    ["rejects", rejecting(boom)],
  ])("releases the resource when use %s", async (_, use) => {
    const { log, open, resource } = createResources();

    await expect(resource("a", 1)(use)()).rejects.toBe(boom);
    expect(log).toStrictEqual(["acquire a", "acquired a", "dispose a"]);
    expect(open.size).toBe(0);
  });

  test("throws when use is called, not when the bracket is built", async () => {
    const { log, resource } = createResources();
    const use = () => {
      throw boom;
    };

    const task = resource("a", 1)(use);
    expect(log).toStrictEqual([]);
    await expect(task()).rejects.toBe(boom);
    expect(log).toContain("dispose a");
  });

  test("rejects with what use threw even if it isn't an Error", async () => {
    const { resource } = createResources();

    await expect(resource("a", 1)(throwing("text"))()).rejects.toBe("text");
  });

  test("keeps the defect of use over a failed disposal", async () => {
    const { log, resource } = createResources();
    const bracket = resource("a", 1, { disposeError: "no dispose" });

    await expect(bracket(throwing(boom))()).rejects.toBe(boom);
    expect(log).toContain("dispose a");
  });

  test.each([
    ["throws", throwing(new Error("dispose"))],
    ["rejects", rejecting(new Error("dispose"))],
  ])("keeps the defect of use when disposal %s", async (_, dispose) => {
    const bracket = B.Bracket<string, number>(TE.of(1), dispose);

    await expect(bracket(throwing(boom))()).rejects.toBe(boom);
  });

  test.each([
    ["throws", throwing(boom)],
    ["rejects", rejecting(boom)],
  ])("rejects when disposal %s after use succeeds", async (_, dispose) => {
    const bracket = B.Bracket<string, number>(TE.of(1), dispose);

    await expect(run(bracket)).rejects.toBe(boom);
  });

  test.each([
    ["throws", throwing(boom)()],
    ["rejects", rejecting(boom)()],
  ])("rejects without disposing when acquisition %s", async (_, acquire) => {
    let disposed = 0;
    const bracket = B.Bracket<string, number>(acquire, () => () => {
      disposed += 1;
      return Promise.resolve(E.right(undefined));
    });

    // a synchronous throw comes back as a rejected promise, not a throw
    const task = run(bracket);
    await expect(task).rejects.toBe(boom);
    expect(disposed).toBe(0);
  });
});

describe("mapping and chaining", () => {
  test("releases the resource when the map callback throws", async () => {
    const { open, resource } = createResources();
    const bracket = pipe(
      resource("a", 1),
      B.map((): number => {
        throw boom;
      }),
    );

    await expect(run(bracket)).rejects.toBe(boom);
    expect(open.size).toBe(0);
  });

  test("releases the outer resource when the flatMap callback throws", async () => {
    const { log, open, resource } = createResources();
    const bracket = pipe(
      resource("a", 1),
      B.flatMap((): B.Bracket<string, number> => {
        throw boom;
      }),
    );

    await expect(run(bracket)).rejects.toBe(boom);
    expect(log).toStrictEqual(["acquire a", "acquired a", "dispose a"]);
    expect(open.size).toBe(0);
  });

  test("releases both resources when use throws inside flatMap", async () => {
    const { open, resource } = createResources();
    const bracket = pipe(
      resource("a", 1),
      B.flatMap((a) => resource("b", a + 1)),
    );

    await expect(bracket(throwing(boom))()).rejects.toBe(boom);
    expect(open.size).toBe(0);
  });
});

const combinations = [
  ["sequenceT", B.sequenceT],
  ["sequenceTSeq", B.sequenceTSeq],
] as const;

describe.each(combinations)("%s", (_, sequenceT) => {
  test("releases every resource when use throws", async () => {
    const { log, open, resource } = createResources();
    const bracket = sequenceT(
      resource("a", 1),
      resource("b", 2),
      resource("c", 3),
    );

    await expect(bracket(throwing(boom))()).rejects.toBe(boom);
    expect(log.filter((line) => line.startsWith("dispose")).sort()).toEqual([
      "dispose a",
      "dispose b",
      "dispose c",
    ]);
    expect(open.size).toBe(0);
  });

  test("releases the others when one acquisition rejects", async () => {
    const { open, resource } = createResources();
    const bracket = sequenceT(
      resource("a", 1),
      B.fromTaskEither(rejecting(boom)()),
      resource("c", 3, { delay: 5 }),
    );

    await expect(run(bracket)).rejects.toBe(boom);
    expect(open.size).toBe(0);
  });

  test("releases the others when one disposal throws", async () => {
    const { open, resource } = createResources();
    const bracket = sequenceT(
      resource("a", 1),
      B.Bracket<string, number>(TE.of(2), throwing(boom)),
      resource("c", 3),
    );

    await expect(run(bracket)).rejects.toBe(boom);
    expect(open.size).toBe(0);
  });
});

test("sequenceT rejects with the first defect by input order", async () => {
  const first = new Error("first");
  const bracket = B.sequenceT(
    B.Bracket<string, number>(TE.of(1), throwing(first)),
    B.Bracket<string, number>(TE.of(2), throwing(boom)),
  );

  await expect(run(bracket)).rejects.toBe(first);
});

test("sequenceTSeq keeps the inner defect, as nested brackets do", async () => {
  const last = new Error("last");
  const bracket = B.sequenceTSeq(
    B.Bracket<string, number>(TE.of(1), throwing(boom)),
    B.Bracket<string, number>(TE.of(2), throwing(last)),
  );

  await expect(run(bracket)).rejects.toBe(last);
});

const traversals = [
  ["traverseArray", B.traverseArray],
  ["traverseSeqArray", B.traverseSeqArray],
] as const;

describe.each(traversals)("%s", (_, traverseArray) => {
  test("releases every resource when use throws", async () => {
    const { open, resource } = createResources();
    const bracket = pipe(
      ["a", "b", "c"],
      traverseArray((name) => resource(name, name)),
    );

    await expect(bracket(throwing(boom))()).rejects.toBe(boom);
    expect(open.size).toBe(0);
  });

  test("releases every resource when one acquisition throws", async () => {
    const { open, resource } = createResources();
    const bracket = pipe(
      ["a", "b", "c"],
      traverseArray((name) =>
        name === "b"
          ? B.fromTaskEither<string, string>(throwing(boom)())
          : resource(name, name),
      ),
    );

    await expect(run(bracket)).rejects.toBe(boom);
    expect(open.size).toBe(0);
  });
});
