import { pipe } from "fp-ts/lib/function";
import * as TE from "fp-ts/lib/TaskEither";
import { describe, expectTypeOf, test } from "vitest";
import * as B from "../lib/Bracket";

interface Other {
  readonly _tag: "Other";
}

declare const errBracket: B.Bracket<Error, number>;
declare const otherBracket: B.Bracket<Other, string>;
declare const other: Other;

describe("the error type", () => {
  test("is checked in both directions", () => {
    // the assertions below only mean something if the matcher tells E apart
    expectTypeOf<B.Bracket<Error, number>>().not.toEqualTypeOf<
      B.Bracket<never, number>
    >();
    expectTypeOf<B.Bracket<Error, number>>().not.toEqualTypeOf<
      B.Bracket<Error | Other, number>
    >();

    // @ts-expect-error a bracket that fails can't pass for one that can't
    const _cannotFail: B.Bracket<never, number> = errBracket;
    // @ts-expect-error nor for one that fails differently
    const _failsOther: B.Bracket<Other, number> = errBracket;
  });

  test("use lets the function fail with its own error", () => {
    expectTypeOf(
      pipe(
        errBracket,
        B.use((n) => TE.of(n + 1)),
      ),
    ).toEqualTypeOf<TE.TaskEither<Error, number>>();
    expectTypeOf(
      B.use(() => TE.left<Other, string>(other))(errBracket),
    ).toEqualTypeOf<TE.TaskEither<Error | Other, string>>();
  });

  test("ResourceOf and ErrorOf read the parameters back", () => {
    expectTypeOf<B.ResourceOf<typeof errBracket>>().toEqualTypeOf<number>();
    expectTypeOf<
      B.ResourceOf<B.Bracket<never, string>>
    >().toEqualTypeOf<string>();
    expectTypeOf<B.ErrorOf<typeof errBracket>>().toEqualTypeOf<Error>();
    expectTypeOf<B.ErrorOf<B.Bracket<Error | Other, string>>>().toEqualTypeOf<
      Error | Other
    >();
    expectTypeOf<B.ErrorOf<B.Bracket<never, string>>>().toEqualTypeOf<never>();
  });
});

describe("combinators join error types", () => {
  test("ap", () => {
    expectTypeOf(
      pipe(
        B.of((n: number) => n + 1),
        B.ap(errBracket),
      ),
    ).toEqualTypeOf<B.Bracket<Error, number>>();
    expectTypeOf(
      B.ap(errBracket)(
        null as unknown as B.Bracket<Other, (n: number) => string>,
      ),
    ).toEqualTypeOf<B.Bracket<Error | Other, string>>();
  });

  test("flatMap, in pipe and called directly", () => {
    expectTypeOf(
      pipe(
        errBracket,
        B.flatMap(() => B.of(1)),
      ),
    ).toEqualTypeOf<B.Bracket<Error, number>>();
    expectTypeOf(
      pipe(
        errBracket,
        B.flatMap(() => otherBracket),
      ),
    ).toEqualTypeOf<B.Bracket<Error | Other, string>>();
    expectTypeOf(B.flatMap(() => otherBracket)(errBracket)).toEqualTypeOf<
      B.Bracket<Error | Other, string>
    >();
    expectTypeOf(pipe(errBracket, B.flatMap(B.of))).toEqualTypeOf<
      B.Bracket<Error, number>
    >();
  });

  test("tap, data-first and data-last", () => {
    expectTypeOf(
      pipe(
        errBracket,
        B.tap(() => B.of("x")),
      ),
    ).toEqualTypeOf<B.Bracket<Error, number>>();
    expectTypeOf(B.tap((_: number) => otherBracket)(errBracket)).toEqualTypeOf<
      B.Bracket<Error | Other, number>
    >();
    expectTypeOf(B.tap(errBracket, () => otherBracket)).toEqualTypeOf<
      B.Bracket<Error | Other, number>
    >();
  });

  test("apFirst and apSecond", () => {
    expectTypeOf(B.apFirst(B.of("a"))(errBracket)).toEqualTypeOf<
      B.Bracket<Error, number>
    >();
    expectTypeOf(B.apSecondSeq(errBracket)(otherBracket)).toEqualTypeOf<
      B.Bracket<Error | Other, number>
    >();
  });

  test("sequenceT and sequenceS, whatever the order", () => {
    expectTypeOf(B.sequenceT(errBracket, B.of("a"))).toEqualTypeOf<
      B.Bracket<Error, [number, string]>
    >();
    expectTypeOf(
      B.sequenceT(B.of("a"), errBracket, otherBracket),
    ).toEqualTypeOf<B.Bracket<Error | Other, [string, number, string]>>();
    expectTypeOf(B.sequenceTSeq(B.of(1), B.of(true))).toEqualTypeOf<
      B.Bracket<never, [number, boolean]>
    >();
    expectTypeOf(
      B.sequenceS({ a: B.of(1), b: errBracket, c: otherBracket }),
    ).toEqualTypeOf<
      B.Bracket<Error | Other, { a: number; b: number; c: string }>
    >();
    expectTypeOf(B.sequenceSSeq({ a: errBracket })).toEqualTypeOf<
      B.Bracket<Error, { a: number }>
    >();
  });

  test("do notation", () => {
    expectTypeOf(
      pipe(
        B.Do,
        B.bind("x", () => errBracket),
        B.bind("y", () => B.of(1)),
        B.apS("z", otherBracket),
        B.let("w", ({ y }) => y * 2),
      ),
    ).toEqualTypeOf<
      B.Bracket<
        Error | Other,
        {
          readonly x: number;
          readonly y: number;
          readonly z: string;
          readonly w: number;
        }
      >
    >();
    expectTypeOf(
      pipe(errBracket, B.bindTo("a"), B.apSSeq("b", otherBracket)),
    ).toEqualTypeOf<
      B.Bracket<Error | Other, { readonly a: number; readonly b: string }>
    >();
  });

  test("traversals take one error type from the function", () => {
    expectTypeOf(
      pipe(
        [1, 2],
        B.traverseArray((n) => (n > 1 ? errBracket : B.of<Error, number>(n))),
      ),
    ).toEqualTypeOf<B.Bracket<Error, ReadonlyArray<number>>>();
  });

  test("error handling", () => {
    expectTypeOf(
      pipe(
        errBracket,
        B.mapError(() => "mapped" as const),
      ),
    ).toEqualTypeOf<B.Bracket<"mapped", number>>();
    expectTypeOf(
      pipe(
        errBracket,
        B.orElse(() => B.of<Other, number>(0)),
      ),
    ).toEqualTypeOf<B.Bracket<Error | Other, number>>();
    expectTypeOf(
      pipe(
        errBracket,
        B.flatMapTaskEither((n) => TE.right<Other, string>(String(n))),
      ),
    ).toEqualTypeOf<B.Bracket<Error | Other, string>>();
    expectTypeOf(
      B.BracketExit<Error, number>(TE.right(1), (_, exit) =>
        exit._tag === "Defect" ? TE.right(undefined) : TE.right(undefined),
      ),
    ).toEqualTypeOf<B.Bracket<Error, number>>();
  });
});
