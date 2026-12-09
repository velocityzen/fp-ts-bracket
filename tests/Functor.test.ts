import * as E from "fp-ts/lib/Either";
import { identity, pipe } from "fp-ts/lib/function";
import { describe, expect, test } from "vitest";
import * as B from "../lib/Bracket";
import { createResources, observe, run } from "./helpers";

const double = (n: number) => n * 2;
const show = (n: number) => `#${n}`;

describe("Functor", () => {
  test("map transforms the resource", async () => {
    const { log, resource } = createResources();
    const result = await run(pipe(resource("a", 21), B.map(double)));

    expect(result).toStrictEqual(E.right(42));
    expect(log).toContain("dispose a");
  });

  test("map keeps a failed acquisition", async () => {
    const { resource } = createResources();
    const result = await run(
      pipe(resource("a", 1, { acquireError: "no a" }), B.map(double)),
    );

    expect(result).toStrictEqual(E.left("no a"));
  });

  test("identity law", async () => {
    const plain = await observe(({ resource }) => resource("a", 3));
    const mapped = await observe(({ resource }) =>
      pipe(resource("a", 3), B.map(identity)),
    );

    expect(mapped).toStrictEqual(plain);
  });

  test("composition law", async () => {
    const twice = await observe(({ resource }) =>
      pipe(resource("a", 3), B.map(double), B.map(show)),
    );
    const once = await observe(({ resource }) =>
      pipe(
        resource("a", 3),
        B.map((n) => show(double(n))),
      ),
    );

    expect(twice.result).toStrictEqual(E.right("#6"));
    expect(once).toStrictEqual(twice);
  });

  test("as replaces the resource, data-first and data-last", async () => {
    const { resource } = createResources();

    expect(await run(pipe(resource("a", 1), B.as("x")))).toStrictEqual(
      E.right("x"),
    );
    expect(await run(B.as(resource("a", 1), "y"))).toStrictEqual(E.right("y"));
  });

  test("asUnit replaces the resource with undefined", async () => {
    const { log, resource } = createResources();

    expect(await run(B.asUnit(resource("a", 1)))).toStrictEqual(
      E.right(undefined),
    );
    expect(log).toContain("dispose a");
  });

  test("flap applies a held function to a value", async () => {
    const { resource } = createResources();
    const result = await run(pipe(resource("a", double), B.flap(5)));

    expect(result).toStrictEqual(E.right(10));
  });
});
