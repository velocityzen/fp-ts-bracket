import * as hegel from "@hegeldev/hegel";
import type { TestCase } from "@hegeldev/hegel";
import * as gs from "@hegeldev/hegel/generators";
import { identity, pipe } from "fp-ts/lib/function";
import { describe, expect, test } from "vitest";
import * as B from "../../lib/Bracket";
import {
  type Chaos,
  drawChaos,
  exitKinds,
  type LeafSpec,
  leafSpecs,
  settle,
  sorted,
  type UseSpec,
  anyUses,
  World,
  stacks,
  useStackLimit,
} from "./support";

// MM-1158: the type-class laws, over brackets that may fail or throw. Two
// sides of a law are equal when they settle the same way, acquire and
// release the same resources, and every release sees a Right exit on one
// side exactly when it does on the other. (Which failure an aborted release
// sees can depend on grouping and timing; plans.test.ts checks it against
// the model.)

type Build = (world: World) => B.Bracket<string, string>;

const modes = [
  { name: "parallel", A: B.ApplicativePar },
  { name: "sequential", A: B.ApplicativeSeq },
] as const;

async function expectSame(left: Build, right: Build, use: UseSpec) {
  const run = async (build: Build) => {
    const world = new World();
    const settled = await settle(build(world)(world.use(use)));
    world.check();
    return { settled, log: sorted(exitKinds(world.log)) };
  };

  expect(await run(left)).toStrictEqual(await run(right));
}

/** Draws a chaos level, then leaves and a use that fail as often as it says. */
function draw(tc: TestCase) {
  const chaos: Chaos = drawChaos(tc);
  return {
    leaf: (label: string): LeafSpec => tc.draw(leafSpecs(chaos), label),
    use: (): UseSpec => tc.draw(anyUses, "use"),
  };
}

/** A resource that is a function, named after the leaf it comes from. */
const fn =
  (name: string) =>
  (x: string): string =>
    `${name}(${x})`;

const f = fn("f");
const g = fn("g");

describe.each(stacks)("nested brackets run $name", ({ limit }) => {
  useStackLimit(limit);

  describe.each(modes)("$name laws", ({ A }) => {
    test("Functor identity", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const a = d.leaf("a");
        const use = d.use();

        await expectSame(
          (w) => A.map(w.leaf("a", a), identity),
          (w) => w.leaf("a", a),
          use,
        );
      }));

    test("Functor composition", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const a = d.leaf("a");
        const use = d.use();

        await expectSame(
          (w) => A.map(w.leaf("a", a), (x) => f(g(x))),
          (w) => A.map(A.map(w.leaf("a", a), g), f),
          use,
        );
      }));

    test("Apply associativity", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const [bc, ab, a] = [d.leaf("bc"), d.leaf("ab"), d.leaf("a")];
        const use = d.use();
        const fbc = (w: World) => A.map(w.leaf("bc", bc), fn);
        const fab = (w: World) => A.map(w.leaf("ab", ab), fn);
        const fa = (w: World) => w.leaf("a", a);

        await expectSame(
          (w) =>
            A.ap(
              A.ap(
                A.map(
                  fbc(w),
                  (h) => (k: (x: string) => string) => (x: string) => h(k(x)),
                ),
                fab(w),
              ),
              fa(w),
            ),
          (w) => A.ap(fbc(w), A.ap(fab(w), fa(w))),
          use,
        );
      }));

    test("Applicative identity", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const a = d.leaf("a");
        const use = d.use();

        await expectSame(
          (w) =>
            A.ap(A.of<string, (x: string) => string>(identity), w.leaf("a", a)),
          (w) => w.leaf("a", a),
          use,
        );
      }));

    test("Applicative homomorphism", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const x = tc.draw(gs.sampledFrom(["x", "y"]), "x");
        const use = d.use();

        await expectSame(
          () => A.ap(A.of<string, (x: string) => string>(f), A.of(x)),
          () => A.of(f(x)),
          use,
        );
      }));

    test("Applicative interchange", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const u = d.leaf("u");
        const y = tc.draw(gs.sampledFrom(["x", "y"]), "y");
        const use = d.use();
        const fu = (w: World) => A.map(w.leaf("u", u), fn);

        await expectSame(
          (w) => A.ap(fu(w), A.of(y)),
          (w) =>
            A.ap(
              A.of<string, (h: (x: string) => string) => string>((h) => h(y)),
              fu(w),
            ),
          use,
        );
      }));
  });

  describe("Monad laws", () => {
    const M = B.Monad;

    test("left identity", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const k = d.leaf("k");
        const use = d.use();
        const kleisli = (w: World) => (x: string) => w.leaf(`k(${x})`, k);

        await expectSame(
          (w) => M.chain(M.of("a"), kleisli(w)),
          (w) => kleisli(w)("a"),
          use,
        );
      }));

    test("right identity", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const a = d.leaf("a");
        const use = d.use();

        await expectSame(
          (w) => M.chain(w.leaf("a", a), (x) => M.of(x)),
          (w) => w.leaf("a", a),
          use,
        );
      }));

    test("associativity", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const [a, k, h] = [d.leaf("a"), d.leaf("k"), d.leaf("h")];
        const use = d.use();
        const fk = (w: World) => (x: string) => w.leaf(`k(${x})`, k);
        const fh = (w: World) => (x: string) => w.leaf(`h(${x})`, h);

        await expectSame(
          (w) => M.chain(M.chain(w.leaf("a", a), fk(w)), fh(w)),
          (w) => M.chain(w.leaf("a", a), (x) => M.chain(fk(w)(x), fh(w))),
          use,
        );
      }));

    test("flatMap agrees with ap in sequence", () =>
      hegel.testAsync(async (tc) => {
        const d = draw(tc);
        const [ab, a] = [d.leaf("ab"), d.leaf("a")];
        const use = d.use();
        const fab = (w: World) => B.Functor.map(w.leaf("ab", ab), fn);

        await expectSame(
          (w) => B.ApplySeq.ap(fab(w), w.leaf("a", a)),
          (w) =>
            pipe(
              fab(w),
              B.flatMap((h) => B.Functor.map(w.leaf("a", a), h)),
            ),
          use,
        );
      }));
  });
});
