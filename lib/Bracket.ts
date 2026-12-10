/**
 * Resources that are acquired, used and then released, whatever happens: a
 * Functor, Monad and Apply over them, run in parallel or in sequence.
 *
 * @since 1.0.0
 */
import { Applicative2 } from "fp-ts/lib/Applicative.js";
import {
  Apply2,
  apS as apS_,
  sequenceS as sequenceS_,
  sequenceT as sequenceT_,
} from "fp-ts/lib/Apply.js";
import { Chain2, bind as bind_ } from "fp-ts/lib/Chain.js";
import * as E from "fp-ts/lib/Either.js";
import {
  FromEither2,
  fromEitherK as fromEitherK_,
  fromOption as fromOption_,
  fromOptionK as fromOptionK_,
  fromPredicate as fromPredicate_,
} from "fp-ts/lib/FromEither.js";
import { FromIO2 } from "fp-ts/lib/FromIO.js";
import { FromTask2 } from "fp-ts/lib/FromTask.js";
import {
  Functor2,
  bindTo as bindTo_,
  flap as flap_,
  let as let_,
} from "fp-ts/lib/Functor.js";
import { IO } from "fp-ts/lib/IO.js";
import { Monad2 } from "fp-ts/lib/Monad.js";
import { MonadIO2 } from "fp-ts/lib/MonadIO.js";
import { MonadTask2 } from "fp-ts/lib/MonadTask.js";
import { NaturalTransformation22 } from "fp-ts/lib/NaturalTransformation.js";
import type { Predicate } from "fp-ts/lib/Predicate.js";
import { Pointed2 } from "fp-ts/lib/Pointed.js";
import * as RNEA from "fp-ts/lib/ReadonlyNonEmptyArray.js";
import type { Refinement } from "fp-ts/lib/Refinement.js";
import * as T from "fp-ts/lib/Task.js";
import * as TE from "fp-ts/lib/TaskEither.js";
import {
  asUnit as asUnit_,
  as as as_,
  tapEither as tapEither_,
  tapIO as tapIO_,
  tapTask as tapTask_,
  tap as tap_,
} from "./internal.js";
import { dual } from "./internalGenerics.js";
import { enter } from "./internalStack.js";

/**
 * The tag fp-ts's higher-kinded types use to find `Bracket`.
 *
 * @category type lambdas
 * @since 1.0.0
 */
export const URI = "Bracket";

/**
 * The type of `URI`.
 *
 * @category type lambdas
 * @since 1.0.0
 */
export type URI = typeof URI;

declare module "fp-ts/HKT" {
  interface URItoKind2<E, A> {
    readonly [URI]: Bracket<E, A>;
  }
}

/**
 * A resource of type `R` whose acquisition or release can fail with `E`.
 * Give it a `use` function and it returns a TaskEither that acquires the
 * resource, runs `use` with it and releases it.
 *
 * `E` is invariant: it types both what `use` may fail with and what the
 * result fails with, so TypeScript checks it in both directions. The
 * combinators join error types for you (`flatMap`, `ap`, `sequenceT` and the
 * rest return `Bracket<E1 | E2, …>`), and `use` lets the function add its own.
 *
 * @category model
 * @since 1.0.0
 */
export interface Bracket<E, R> {
  <T>(use: (resource: R) => TE.TaskEither<E, T>): TE.TaskEither<E, T>;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- `any` stands for every resource type */

/**
 * A supertype of every Bracket. It is structural rather than
 * `Bracket<any, any>` because `any` isn't assignable to `never`, and because
 * a Bracket-typed constraint would make `of` inside the argument infer `any`.
 */
type AnyBracket = (
  use: (resource: any) => TE.TaskEither<never, never>,
) => TE.TaskEither<unknown, unknown>;

/**
 * The resource type of a Bracket.
 *
 * @category model
 * @since 1.0.0
 */
export type ResourceOf<B extends AnyBracket> = B extends (
  use: (resource: infer R) => any,
) => any
  ? R
  : never;

/**
 * The error type of a Bracket: what acquiring or releasing it can fail with.
 *
 * @category model
 * @since 1.0.0
 */
export type ErrorOf<B extends AnyBracket> = B extends (
  use: any,
) => TE.TaskEither<never, any>
  ? never
  : B extends (use: any) => TE.TaskEither<infer E, any>
    ? E
    : never;

/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * `use` threw, or its promise rejected, with `defect`.
 *
 * @category model
 * @since 1.0.0
 */
export interface Defect {
  readonly _tag: "Defect";
  readonly defect: unknown;
}

/**
 * How `use` ended, as a `BracketExit` release sees it: the Either it returned,
 * or a `Defect` if it threw or its promise rejected.
 *
 * A release sees a Right only when `use` returned one and nothing acquired
 * inside the resource failed. For brackets combined in sequence, a failure of
 * a later resource is what the earlier ones see. In parallel, if `use` never
 * ran because another acquisition failed, a release sees that failure, or a
 * release that failed because of it; which one, when several fail, depends
 * on timing and on how the brackets nest. So the error of a Left is not
 * always the bracket's own, and it is typed `unknown`.
 *
 * @category model
 * @since 1.0.0
 */
export type Exit<E = unknown> = E.Either<E, unknown> | Defect;

/**
 * Treats a bracket that fails with `E1` as one that fails with `E1 | E2`.
 *
 * Every bracket this module builds hands the errors of `use` through
 * untouched, so widening is safe even though the type is invariant.
 */
const widen = <E, A>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any error type
  bracket: Bracket<any, A>,
) => bracket as Bracket<E, A>;

/**
 * Rejects with what was thrown, unchanged, whether it is an Error or not.
 */
const rejectWith = <A>(reason: unknown): Promise<A> =>
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passes a thrown value through
  Promise.reject(reason);

// The library's own wrappers below travel in the same Eithers as the values of
// `use`, acquisitions and releases, which can be anything. Each class keeps
// its instances in a WeakSet and tells them apart by identity, which runs none
// of the value's code and can't throw: `instanceof` runs a proxy's
// `getPrototypeOf` trap, which throws for a revoked proxy, and the bracket
// would then skip its release. A private-field check (`#brand in value`) is
// as safe, but several times slower on values of many shapes, and every
// release runs a check.

const useErrors = new WeakSet<object>();

/** An error from `use`, wrapped so that it can pass a bracket untouched. */
class UseError<E> {
  constructor(readonly error: E) {
    useErrors.add(this);
  }

  /**
   * Whether `value` is a `UseError`, without running any of its code. `E` is
   * what its error is known to be, from where it was made.
   */
  static is<E = unknown>(value: unknown): value is UseError<E> {
    return typeof value === "object" && value !== null && useErrors.has(value);
  }
}

const aborts = new WeakSet<object>();

/**
 * What the acquired brackets of a parallel group get back from `use` when it
 * never ran, because another acquisition failed, or when it threw: how the
 * group ended, for their releases to see. It is passed as a Right, so that
 * each bracket still reports its own release errors and nothing else.
 */
class Abort {
  constructor(readonly exit: Exit) {
    aborts.add(this);
  }

  /** Whether `value` is an `Abort`, without running any of its code. */
  static is(value: unknown): value is Abort {
    return typeof value === "object" && value !== null && aborts.has(value);
  }
}

/** How the result a bracket got back from `use` reads as an exit. */
const exitOf = (result: E.Either<unknown, unknown>): Exit =>
  E.isRight(result)
    ? Abort.is(result.right)
      ? result.right.exit
      : result
    : UseError.is(result.left)
      ? exitOf(E.left(result.left.error))
      : result;

/**
 * Calls `f`, turning a synchronous throw into a rejected promise. `f` builds
 * and runs a task, so a throw from either step is caught.
 */
const attempt = <A>(f: () => Promise<A>): Promise<A> => {
  try {
    return f();
  } catch (error) {
    return rejectWith(error);
  }
};

/**
 * A bracket with nothing to release, which hands what it acquired to `use`.
 * It behaves like one whose release does nothing, without running one.
 */
const acquireOnly =
  <E, R>(acquire: TE.TaskEither<E, R>): Bracket<E, R> =>
  (use) =>
  () =>
    attempt(acquire).then((acquired) =>
      E.isLeft(acquired) ? acquired : use(acquired.right)(),
    );

/**
 * Builds a Bracket from an acquisition and a release.
 *
 * Like `TE.bracket`, it releases the resource once `use` settles, and a
 * failed release replaces the result of `use`. Unlike `TE.bracket`, it
 * also releases it when `use` throws or its promise rejects, and then rejects
 * with the original error.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const log: Array<string> = []
 * const connection = (name: string) =>
 *   B.Bracket(
 *     TE.fromIO(() => {
 *       log.push(`open ${name}`)
 *       return name
 *     }),
 *     (c) =>
 *       TE.fromIO(() => {
 *         log.push(`close ${c}`)
 *       }),
 *   )
 *
 * const shout = B.use((c: string) => TE.right(c.toUpperCase()))
 *
 * void shout(connection('db'))().then((result) => {
 *   assert.deepStrictEqual(result, E.right('DB'))
 *   assert.deepStrictEqual(log, ['open db', 'close db'])
 * })
 *
 * @category constructors
 * @since 1.0.0
 */
export const Bracket = <E, R>(
  acquire: TE.TaskEither<E, R>,
  release: (resource: R) => TE.TaskEither<E, void>,
): Bracket<E, R> => BracketExit(acquire, (resource) => release(resource));

/**
 * Builds a Bracket whose release sees how `use` ended: with the Either it
 * returned, or a `Defect` if it threw or its promise rejected. That lets a
 * transaction commit or roll back, and a release that fails after `use`
 * failed return a Right to keep the error of `use`.
 *
 * Otherwise it behaves like `Bracket`: a failed release replaces the result
 * of `use`, and after a defect the TaskEither rejects with the original
 * error.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const log: Array<string> = []
 * const transaction = B.BracketExit<string, string>(TE.right('tx'), (tx, exit) =>
 *   TE.fromIO(() => {
 *     log.push(exit._tag === 'Right' ? `commit ${tx}` : `rollback ${tx}`)
 *   }),
 * )
 *
 * void transaction(() => TE.left('constraint violated'))().then((result) => {
 *   assert.deepStrictEqual(result, E.left('constraint violated'))
 *   assert.deepStrictEqual(log, ['rollback tx'])
 * })
 *
 * @category constructors
 * @since 1.0.0
 */
export const BracketExit =
  <E, R>(
    acquire: TE.TaskEither<E, R>,
    release: (resource: R, exit: Exit) => TE.TaskEither<E, void>,
  ): Bracket<E, R> =>
  <T>(use: (resource: R) => TE.TaskEither<E, T>): TE.TaskEither<E, T> =>
  () =>
    attempt(acquire).then((acquired) => {
      if (E.isLeft(acquired)) {
        return acquired;
      }

      const resource = acquired.right;

      return attempt(() => use(resource)()).then(
        (result) =>
          attempt(() => release(resource, exitOf(result))()).then((released) =>
            E.isLeft(released) ? released : result,
          ),
        (error: unknown) => {
          const rethrow = () => rejectWith<E.Either<E, T>>(error);
          const exit: Defect = { _tag: "Defect", defect: error };
          return attempt(() => release(resource, exit)()).then(
            rethrow,
            rethrow,
          );
        },
      );
    });

/**
 * Runs a function with the resource and returns a TaskEither that acquires
 * it, calls the function and releases it. The function may fail with its own
 * error type, which joins the bracket's.
 *
 * @category utils
 * @since 1.0.0
 */
export const use =
  <R, E2, T>(f: (resource: R) => TE.TaskEither<E2, T>) =>
  <E1>(bracket: Bracket<E1, R>): TE.TaskEither<E1 | E2, T> =>
    widen<E1 | E2, R>(bracket)(f);

/**
 * The `Pointed` instance, with `of`.
 *
 * @category instances
 * @since 1.0.0
 */
export const Pointed: Pointed2<URI> = {
  URI: URI,
  // calls use when the TaskEither runs, like every other bracket, so each
  // run calls it again and a throw becomes a rejection
  of: (x) => (use) => () => enter(use, x),
};

/**
 * A bracket whose resource is `x`, with nothing to acquire or release. It calls
 * `use` each time the TaskEither runs.
 *
 * @category constructors
 * @since 1.0.0
 */
export const of: <E = never, T = never>(x: T) => Bracket<E, T> = Pointed.of;

/**
 * A release that does nothing, for a resource that needs no cleanup:
 * `Bracket(acquire, noDispose)`.
 *
 * @category utils
 * @since 1.0.0
 */
export const noDispose = <E>(): TE.TaskEither<E, undefined> =>
  TE.of<E, undefined>(undefined);

/**
 * A bracket that acquires the result of an IO and has nothing to release. It
 * can't fail, so its error type defaults to `never`.
 *
 * @category conversions
 * @since 1.0.0
 */
export const fromIO = <E = never, R = never>(fa: IO<R>): Bracket<E, R> =>
  acquireOnly<E, R>(TE.fromIO(fa));

/**
 * The `FromIO` instance, with `fromIO`.
 *
 * @category instances
 * @since 1.0.0
 */
export const FromIO: FromIO2<URI> = {
  URI,
  fromIO,
};

/**
 * A bracket that acquires the result of a Task and has nothing to release. It
 * can't fail, so its error type defaults to `never`.
 *
 * @category conversions
 * @since 1.0.0
 */
export const fromTask = <E = never, R = never>(fa: T.Task<R>): Bracket<E, R> =>
  acquireOnly<E, R>(TE.fromTask(fa));

/**
 * The `FromTask` instance, with `fromIO` and `fromTask`.
 *
 * @category instances
 * @since 1.0.0
 */
export const FromTask: FromTask2<URI> = {
  URI,
  fromIO,
  fromTask,
};

/**
 * Lifts a function that returns an IO into one that returns a Bracket.
 *
 * @category lifting
 * @since 1.0.0
 */
export const fromIOK =
  <A extends ReadonlyArray<unknown>, B>(f: (...a: A) => IO<B>) =>
  <E = never>(...a: A): Bracket<E, B> =>
    fromIO(f(...a));

/**
 * Lifts a function that returns a Task into one that returns a Bracket.
 *
 * @category lifting
 * @since 1.0.0
 */
export const fromTaskK =
  <A extends ReadonlyArray<unknown>, B>(f: (...a: A) => T.Task<B>) =>
  <E = never>(...a: A): Bracket<E, B> =>
    fromTask(f(...a));

/**
 * A bracket that acquires with a TaskEither and has nothing to release. A Left
 * fails the bracket without running `use`.
 *
 * @category conversions
 * @since 1.0.0
 */
export const fromTaskEither: NaturalTransformation22<TE.URI, URI> = <E, R>(
  fa: TE.TaskEither<E, R>,
) => acquireOnly<E, R>(fa);

/**
 * An alias for `fromTaskEither`: a bracket that acquires with a TaskEither and
 * has nothing to release.
 *
 * @category constructors
 * @since 1.0.0
 */
export const fromAcquire = fromTaskEither;

/**
 * Lifts a function that returns a TaskEither into one that returns a
 * Bracket with nothing to release.
 *
 * @category lifting
 * @since 1.0.0
 */
export const fromTaskEitherK =
  <A extends ReadonlyArray<unknown>, E, B>(
    f: (...a: A) => TE.TaskEither<E, B>,
  ) =>
  (...a: A): Bracket<E, B> =>
    fromTaskEither(f(...a));

/**
 * A bracket that acquires the value of a Right and has nothing to release. A
 * Left fails the bracket without running `use`.
 *
 * @category conversions
 * @since 1.0.0
 */
export const fromEither = <E, R>(fa: E.Either<E, R>): Bracket<E, R> =>
  acquireOnly<E, R>(TE.fromEither(fa));

/**
 * The `FromEither` instance, with `fromEither`.
 *
 * @category instances
 * @since 1.0.0
 */
export const FromEither: FromEither2<URI> = {
  URI,
  fromEither,
};

/**
 * Lifts a function that returns an Either into one that returns a Bracket.
 *
 * @category lifting
 * @since 1.0.0
 */
export const fromEitherK = /*#__PURE__*/ fromEitherK_(FromEither);

/**
 * A Bracket that acquires the value of a Some, or fails with `onNone()`.
 *
 * @category conversions
 * @since 1.0.0
 */
export const fromOption = /*#__PURE__*/ fromOption_(FromEither);

/**
 * Lifts a function that returns an Option into one that returns a Bracket,
 * which fails with `onNone()` for a None.
 *
 * @category lifting
 * @since 1.0.0
 */
export const fromOptionK = /*#__PURE__*/ fromOptionK_(FromEither);

/**
 * A Bracket that acquires the value if it passes the predicate, or fails
 * with `onFalse(value)`.
 *
 * @category lifting
 * @since 1.0.0
 */
export const fromPredicate = /*#__PURE__*/ fromPredicate_(FromEither);

/**
 * The `Functor` instance, with `map`.
 *
 * @category instances
 * @since 1.0.0
 */
export const Functor: Functor2<URI> = {
  URI: URI,
  // Like ap and chain, map runs what it nests only when the task runs, and
  // through enter, so that building a bracket takes no stack however deeply
  // it nests, and running it a bounded amount. Its continuation returns a
  // task too, rather than calling the next one right away.
  map:
    <E, A, B>(fa: Bracket<E, A>, f: (a: A) => B): Bracket<E, B> =>
    <T>(use: (b: B) => TE.TaskEither<E, T>) => {
      const next =
        (a: A): TE.TaskEither<E, T> =>
        () =>
          enter(use, f(a));
      return () => enter(fa, next);
    },
};

/**
 * Maps the resource with `f` before `use` gets it. The release still gets the
 * resource as it was acquired.
 *
 * @category mapping
 * @since 1.0.0
 */
export const map =
  <A, B>(f: (a: A) => B) =>
  <E>(fa: Bracket<E, A>) =>
    Functor.map(fa, f);

/**
 * Maps the value to the specified constant value.
 *
 * @category mapping
 * @since 1.0.0
 */
export const as: {
  <A>(a: A): <E, _>(self: Bracket<E, _>) => Bracket<E, A>;
  <E, A, _>(self: Bracket<E, _>, a: A): Bracket<E, A>;
} = /*#__PURE__*/ dual(2, as_(Functor));

/**
 * Applies the resource, a function, to `a`.
 *
 * @category mapping
 * @since 1.0.0
 */
export const flap = /*#__PURE__*/ flap_(Functor);

/**
 * Maps every value to the void constant value.
 *
 * @category mapping
 * @since 1.0.0
 */
export const asUnit = /*#__PURE__*/ asUnit_(Functor);

type ApFirst = <E2, B>(
  second: Bracket<E2, B>,
) => <E1, A>(first: Bracket<E1, A>) => Bracket<E1 | E2, A>;

type ApSecond = <E2, B>(
  second: Bracket<E2, B>,
) => <E1, A>(first: Bracket<E1, A>) => Bracket<E1 | E2, B>;

type ApS = <N extends string, A, E2, B>(
  name: Exclude<N, keyof A>,
  fb: Bracket<E2, B>,
) => <E1>(
  fa: Bracket<E1, A>,
) => Bracket<
  E1 | E2,
  { readonly [K in keyof A | N]: K extends keyof A ? A[K] : B }
>;

type EnforceNonEmptyRecord<R> = keyof R extends never ? never : R;

type ResourcesOf<T> = {
  -readonly [K in keyof T]: T[K] extends AnyBracket ? ResourceOf<T[K]> : never;
};

type SequenceT = <T extends ReadonlyArray<AnyBracket>>(
  ...t: T & { readonly 0: AnyBracket }
) => Bracket<ErrorOf<T[number]>, ResourcesOf<T>>;

type SequenceS = <NER extends Readonly<Record<string, AnyBracket>>>(
  r: EnforceNonEmptyRecord<NER>,
) => Bracket<ErrorOf<NER[keyof NER]>, ResourcesOf<NER>>;

const apFirstWith =
  (F: Apply2<URI>): ApFirst =>
  <E2, B>(second: Bracket<E2, B>) =>
  <E1, A>(first: Bracket<E1, A>) =>
    F.ap(
      F.map(widen<E1 | E2, A>(first), (a) => (_: B) => a),
      widen<E1 | E2, B>(second),
    );

const apSecondWith =
  (F: Apply2<URI>): ApSecond =>
  <E2, B>(second: Bracket<E2, B>) =>
  <E1, A>(first: Bracket<E1, A>) =>
    F.ap(
      F.map(widen<E1 | E2, A>(first), () => (b: B) => b),
      widen<E1 | E2, B>(second),
    );

const apSWith = (F: Apply2<URI>): ApS => {
  const apSF = apS_(F);
  return <N extends string, A, E2, B>(
      name: Exclude<N, keyof A>,
      fb: Bracket<E2, B>,
    ) =>
    <E1>(fa: Bracket<E1, A>) =>
      apSF(name, widen<E1 | E2, B>(fb))(widen<E1 | E2, A>(fa));
};

// -------------------------------------------------------------------------------------
// apply in sequence
// -------------------------------------------------------------------------------------

/**
 * The `Apply` instance that acquires in sequence: `ap` acquires the function's
 * resource, then the value's inside it, and releases them in reverse.
 *
 * @category instances
 * @since 1.0.0
 */
export const ApplySeq: Apply2<URI> = {
  ...Functor,
  ap:
    <E, A, B>(fab: Bracket<E, (a: A) => B>, fa: Bracket<E, A>): Bracket<E, B> =>
    <T>(use: (b: B) => TE.TaskEither<E, T>) => {
      const next = (ab: (a: A) => B): TE.TaskEither<E, T> =>
        fa((a) => () => enter(use, ab(a)));
      return () => enter(fab, next);
    },
};

/**
 * The `Applicative` instance that acquires in sequence: `of` and the `ap` of
 * `ApplySeq`.
 *
 * @category instances
 * @since 1.0.0
 */
export const ApplicativeSeq: Applicative2<URI> = {
  ...Pointed,
  ...ApplySeq,
};

/**
 * Like `ap`, but acquires the function's resource first, then the value's,
 * and releases them in reverse.
 *
 * @category apply
 * @since 1.0.0
 */
export const apSeq =
  <E2, A>(fa: Bracket<E2, A>) =>
  <E1, B>(fab: Bracket<E1, (a: A) => B>): Bracket<E1 | E2, B> =>
    ApplySeq.ap(widen<E1 | E2, (a: A) => B>(fab), widen<E1 | E2, A>(fa));

/**
 * Acquires `first`, then `second` inside it, and keeps the resource of `first`.
 * They are released in reverse.
 *
 * @category apply
 * @since 1.0.0
 */
export const apFirstSeq: ApFirst = /*#__PURE__*/ apFirstWith(ApplySeq);

/**
 * Acquires `first`, then `second` inside it, and keeps the resource of
 * `second`. They are released in reverse.
 *
 * @category apply
 * @since 1.0.0
 */
export const apSecondSeq: ApSecond = /*#__PURE__*/ apSecondWith(ApplySeq);

/**
 * Combines brackets into one whose resource is a tuple. It acquires them one
 * after another, in argument order, and releases them in reverse.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const log: Array<string> = []
 * const resource = (name: string) =>
 *   B.Bracket(
 *     TE.fromIO(() => {
 *       log.push(`acquire ${name}`)
 *       return name
 *     }),
 *     () =>
 *       TE.fromIO(() => {
 *         log.push(`release ${name}`)
 *       }),
 *   )
 *
 * const both = B.sequenceTSeq(resource('a'), resource('b'))
 *
 * void both(([a, b]) => TE.right(a + b))().then((result) => {
 *   assert.deepStrictEqual(result, E.right('ab'))
 *   assert.deepStrictEqual(log, ['acquire a', 'acquire b', 'release b', 'release a'])
 * })
 *
 * @category sequencing
 * @since 1.0.0
 */
export const sequenceTSeq: SequenceT = /*#__PURE__*/ sequenceT_(
  ApplySeq,
) as unknown as SequenceT;

/**
 * Like `sequenceTSeq`, for a record: combines brackets into one whose resource
 * is a record with the same keys. It acquires them one after another, in key
 * order, and releases them in reverse.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const sequenceSSeq: SequenceS = /*#__PURE__*/ sequenceS_(
  ApplySeq,
) as unknown as SequenceS;

// -------------------------------------------------------------------------------------
// apply in parallel
// -------------------------------------------------------------------------------------

/**
 * Acquires every bracket at once and calls `use` once with all the resources,
 * in input order, after every acquisition has succeeded.
 *
 * Each resource is released as soon as the outcome is known: the result of
 * `use`, or the first acquisition to fail, in which case `use` never runs.
 * The result is, in this order of precedence:
 *
 * 1. the defect of `use`, if it threw or rejected, as for a single bracket
 * 2. the first defect, by input order, of an acquisition or a release
 * 3. the first Left, by input order, of an acquisition or a release; the same
 *    precedence the sequential version gets from nesting
 * 4. the result of `use`
 *
 * Every resource is released whatever happens.
 */
const allPar =
  <E, A>(brackets: ReadonlyArray<Bracket<E, A>>): Bracket<E, Array<A>> =>
  <T>(use: (resources: Array<A>) => TE.TaskEither<E, T>): TE.TaskEither<E, T> =>
  () => {
    const count = brackets.length;
    if (count === 0) {
      return enter(use, []);
    }

    const resources = new Array<A>(count);
    const acquired = new Array<boolean>(count).fill(false);
    let waiting = count;

    // What every acquired bracket's use returns: the result of use, its
    // defect if it threw, as nesting would pass it on, or, if an acquisition
    // failed, an abort that carries the failure as a Right, so that each
    // bracket still reports its own release errors and the result doesn't
    // depend on which failure came first.
    let open: (value: E.Either<E, T>) => void = () => undefined;
    let fail: (error: unknown) => void = () => undefined;
    const gate = new Promise<E.Either<E, T>>((resolve, reject) => {
      open = resolve;
      fail = reject;
    });
    // each acquired bracket handles it; nothing is left unhandled if none did
    gate.catch(() => undefined);
    const abort = (exit: Exit) => {
      open(E.right(new Abort(exit)) as E.Either<E, T>);
    };

    // what each bracket returned, and the first defect by input order
    const results = new Array<E.Either<E, T>>(count);
    let defectAt = count;
    let defect: unknown;
    let running = count;
    let done: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      done = resolve;
    });

    for (let i = 0; i < count; i++) {
      const bracket = brackets[i];
      enter(bracket, (resource: A) => () => {
        resources[i] = resource;
        acquired[i] = true;
        waiting -= 1;
        if (waiting === 0) {
          enter(use, resources).then(open, fail);
        }
        return gate;
      }).then(
        (result) => {
          if (!acquired[i]) {
            abort(result);
          }
          results[i] = result;
          running -= 1;
          if (running === 0) {
            done();
          }
        },
        (error: unknown) => {
          abort({ _tag: "Defect", defect: error });
          if (i < defectAt) {
            defectAt = i;
            defect = error;
          }
          running -= 1;
          if (running === 0) {
            done();
          }
        },
      );
    }

    // if use threw, the gate rejects with its defect, which wins
    return settled.then(() =>
      gate.then((value) => {
        if (defectAt < count) {
          return rejectWith<E.Either<E, T>>(defect);
        }

        for (let i = 0; i < count; i++) {
          // a bracket's own result: its acquisition failed, or its release
          // replaced what use returned
          const result = results[i];
          if (!acquired[i] || (result !== value && E.isLeft(result))) {
            return result;
          }
        }

        return value;
      }),
    );
  };

/**
 * @category instances
 * @since 1.0.0
 */
export const ApplyPar: Apply2<URI> = {
  ...Functor,
  ap:
    <E, A, B>(fab: Bracket<E, (a: A) => B>, fa: Bracket<E, A>): Bracket<E, B> =>
    (use) =>
      allPar<E, unknown>([fab, fa])(([f, a]) =>
        use((f as (a: A) => B)(a as A)),
      ),
};

/**
 * The `Applicative` instance that acquires in parallel: `of` and the `ap` of
 * `ApplyPar`.
 *
 * @category instances
 * @since 1.0.0
 */
export const ApplicativePar: Applicative2<URI> = { ...Pointed, ...ApplyPar };

/**
 * Applies the resource of `fab`, a function, to the resource of `fa`. Both are
 * acquired at once and released together, once the outcome is known.
 *
 * @category apply
 * @since 1.0.0
 */
export const ap =
  <E2, A>(fa: Bracket<E2, A>) =>
  <E1, B>(fab: Bracket<E1, (a: A) => B>): Bracket<E1 | E2, B> =>
    ApplyPar.ap(widen<E1 | E2, (a: A) => B>(fab), widen<E1 | E2, A>(fa));

/**
 * Acquires `first` and `second` at once and keeps the resource of `first`. Both
 * are released together, once the outcome is known.
 *
 * @category apply
 * @since 1.0.0
 */
export const apFirst: ApFirst = /*#__PURE__*/ apFirstWith(ApplyPar);

/**
 * Acquires `first` and `second` at once and keeps the resource of `second`.
 * Both are released together, once the outcome is known.
 *
 * @category apply
 * @since 1.0.0
 */
export const apSecond: ApSecond = /*#__PURE__*/ apSecondWith(ApplyPar);

/**
 * Combines brackets into one whose resource is a tuple. It acquires them all
 * at once, calls `use` once every acquisition has succeeded and then releases
 * them all. If an acquisition fails, `use` doesn't run and the ones that were
 * acquired are released. The error is the first one in argument order.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const released: Array<string> = []
 * const resource = (name: string, available: boolean) =>
 *   B.Bracket<string, string>(
 *     available ? TE.right(name) : TE.left(`${name} is busy`),
 *     () =>
 *       TE.fromIO(() => {
 *         released.push(name)
 *       }),
 *   )
 *
 * const all = B.sequenceT(resource('a', true), resource('b', false), resource('c', true))
 *
 * void all(() => TE.right('never runs'))().then((result) => {
 *   assert.deepStrictEqual(result, E.left('b is busy'))
 *   assert.deepStrictEqual(released.sort(), ['a', 'c'])
 * })
 *
 * @category sequencing
 * @since 1.0.0
 */
export const sequenceT: SequenceT = ((
  ...brackets: ReadonlyArray<Bracket<unknown, unknown>>
) => allPar(brackets)) as unknown as SequenceT;

/**
 * Like `sequenceT`, for a record: combines brackets into one whose resource is
 * a record with the same keys. It acquires them all at once and releases them
 * together. If several fail, the error is the first in key order.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const sequenceS: SequenceS = ((
  brackets: Readonly<Record<string, Bracket<unknown, unknown>>>,
): Bracket<unknown, Record<string, unknown>> => {
  const keys = Object.keys(brackets);
  const group = allPar(keys.map((key) => brackets[key]));
  return (use) =>
    group((resources) => {
      const record: Record<string, unknown> = {};
      keys.forEach((key, i) => {
        record[key] = resources[i];
      });
      return use(record);
    });
}) as unknown as SequenceS;

// -------------------------------------------------------------------------------------
// monad
// -------------------------------------------------------------------------------------

/**
 * The `Chain` instance: `chain` acquires a resource that depends on another
 * one, inside it, and releases it first.
 *
 * @category instances
 * @since 1.0.0
 */
export const Chain: Chain2<URI> = {
  ...ApplySeq,
  chain:
    <E, A, B>(fa: Bracket<E, A>, f: (a: A) => Bracket<E, B>): Bracket<E, B> =>
    <T>(use: (b: B) => TE.TaskEither<E, T>) => {
      const next = (a: A): TE.TaskEither<E, T> => f(a)(use);
      return () => enter(fa, next);
    },
};

/**
 * The `Monad` instance, with `of` and the `chain` of `Chain`.
 *
 * @category instances
 * @since 1.0.0
 */
export const Monad: Monad2<URI> = {
  ...Pointed,
  ...Chain,
};

/**
 * The `MonadIO` instance: `Monad` with `fromIO`.
 *
 * @category instances
 * @since 1.0.0
 */
export const MonadIO: MonadIO2<URI> = {
  ...Monad,
  fromIO,
};

/**
 * The `MonadTask` instance: `MonadIO` with `fromTask`.
 *
 * @category instances
 * @since 1.0.0
 */
export const MonadTask: MonadTask2<URI> = {
  ...MonadIO,
  fromTask,
};

/**
 * Acquires a resource that depends on another one. The inner resource is
 * released first.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import { pipe } from 'fp-ts/function'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const log: Array<string> = []
 * const resource = (name: string) =>
 *   B.Bracket(
 *     TE.fromIO(() => {
 *       log.push(`open ${name}`)
 *       return name
 *     }),
 *     () =>
 *       TE.fromIO(() => {
 *         log.push(`close ${name}`)
 *       }),
 *   )
 *
 * const transaction = pipe(
 *   resource('connection'),
 *   B.flatMap((connection) => resource(`transaction on ${connection}`)),
 * )
 *
 * void transaction((tx) => TE.right(tx))().then((result) => {
 *   assert.deepStrictEqual(result, E.right('transaction on connection'))
 *   assert.deepStrictEqual(log, [
 *     'open connection',
 *     'open transaction on connection',
 *     'close transaction on connection',
 *     'close connection',
 *   ])
 * })
 *
 * @category sequencing
 * @since 1.0.0
 */
export const flatMap: {
  <A, E2, B>(
    f: (a: A) => Bracket<E2, B>,
  ): <E1>(ma: Bracket<E1, A>) => Bracket<E1 | E2, B>;
  <E1, A, E2, B>(
    ma: Bracket<E1, A>,
    f: (a: A) => Bracket<E2, B>,
  ): Bracket<E1 | E2, B>;
} = /*#__PURE__*/ dual(
  2,
  <E1, A, E2, B>(
    ma: Bracket<E1, A>,
    f: (a: A) => Bracket<E2, B>,
  ): Bracket<E1 | E2, B> =>
    Chain.chain(widen<E1 | E2, A>(ma), (a) => widen<E1 | E2, B>(f(a))),
);

/**
 * Acquires the resource of a bracket that is itself the resource, inside it.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const flatten = <E1, E2, A>(
  mma: Bracket<E1, Bracket<E2, A>>,
): Bracket<E1 | E2, A> => flatMap(mma, (ma) => ma);

/**
 * Maps the resource through a TaskEither, which runs after the acquisition
 * and before `use`.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const flatMapTaskEither: {
  <A, E2, B>(
    f: (a: A) => TE.TaskEither<E2, B>,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E1 | E2, B>;
  <E1, A, E2, B>(
    self: Bracket<E1, A>,
    f: (a: A) => TE.TaskEither<E2, B>,
  ): Bracket<E1 | E2, B>;
} = /*#__PURE__*/ dual(
  2,
  <E1, A, E2, B>(
    self: Bracket<E1, A>,
    f: (a: A) => TE.TaskEither<E2, B>,
  ): Bracket<E1 | E2, B> => flatMap(self, (a: A) => fromTaskEither(f(a))),
);

/**
 * Maps the resource through an IO, which runs after the acquisition and
 * before `use`.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const flatMapIO: {
  <A, B>(f: (a: A) => IO<B>): <E>(self: Bracket<E, A>) => Bracket<E, B>;
  <E, A, B>(self: Bracket<E, A>, f: (a: A) => IO<B>): Bracket<E, B>;
} = /*#__PURE__*/ dual(
  2,
  <E, A, B>(self: Bracket<E, A>, f: (a: A) => IO<B>): Bracket<E, B> =>
    flatMap(self, (a: A) => fromIO<E, B>(f(a))),
);

/**
 * Maps the resource through a Task, which runs after the acquisition and
 * before `use`.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const flatMapTask: {
  <A, B>(f: (a: A) => T.Task<B>): <E>(self: Bracket<E, A>) => Bracket<E, B>;
  <E, A, B>(self: Bracket<E, A>, f: (a: A) => T.Task<B>): Bracket<E, B>;
} = /*#__PURE__*/ dual(
  2,
  <E, A, B>(self: Bracket<E, A>, f: (a: A) => T.Task<B>): Bracket<E, B> =>
    flatMap(self, (a: A) => fromTask<E, B>(f(a))),
);

/**
 * Maps the resource through an Either after the acquisition. A Left fails
 * the bracket, and releases the resource without running `use`.
 *
 * @category sequencing
 * @since 1.0.0
 */
export const flatMapEither: {
  <A, E2, B>(
    f: (a: A) => E.Either<E2, B>,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E1 | E2, B>;
  <E1, A, E2, B>(
    self: Bracket<E1, A>,
    f: (a: A) => E.Either<E2, B>,
  ): Bracket<E1 | E2, B>;
} = /*#__PURE__*/ dual(
  2,
  <E1, A, E2, B>(
    self: Bracket<E1, A>,
    f: (a: A) => E.Either<E2, B>,
  ): Bracket<E1 | E2, B> => flatMap(self, (a: A) => fromEither(f(a))),
);

const tapChain = /*#__PURE__*/ tap_(Chain);

/**
 * Composes computations in sequence, using the return value of one computation to determine the next computation and
 * keeping only the result of the first.
 *
 * @category combinators
 * @since 1.0.0
 */
export const tap: {
  <E1, A, E2, _>(
    self: Bracket<E1, A>,
    f: (a: A) => Bracket<E2, _>,
  ): Bracket<E1 | E2, A>;
  <A, E2, _>(
    f: (a: A) => Bracket<E2, _>,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E1 | E2, A>;
} = /*#__PURE__*/ dual(
  2,
  <E1, A, E2, _>(
    self: Bracket<E1, A>,
    f: (a: A) => Bracket<E2, _>,
  ): Bracket<E1 | E2, A> =>
    tapChain(widen<E1 | E2, A>(self), (a) => widen<E1 | E2, _>(f(a))),
);

/**
 * Runs an IO with the resource after the acquisition and before `use`, and
 * keeps the resource.
 *
 * @category combinators
 * @since 1.0.0
 */
export const tapIO: {
  <A, _>(f: (a: A) => IO<_>): <E>(self: Bracket<E, A>) => Bracket<E, A>;
  <E, A, _>(self: Bracket<E, A>, f: (a: A) => IO<_>): Bracket<E, A>;
} = /*#__PURE__*/ dual(2, tapIO_(FromIO, Chain));

/**
 * Checks the resource with an Either after the acquisition, and keeps it. A
 * Left fails the bracket, and releases the resource without running `use`.
 *
 * @category combinators
 * @since 1.0.0
 */
export const tapEither: {
  <A, E2, _>(
    f: (a: A) => E.Either<E2, _>,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E2 | E1, A>;
  <E1, A, E2, _>(
    self: Bracket<E1, A>,
    f: (a: A) => E.Either<E2, _>,
  ): Bracket<E1 | E2, A>;
} = /*#__PURE__*/ dual(2, tapEither_(FromEither, Chain));

/**
 * Runs a Task with the resource after the acquisition and before `use`, and
 * keeps the resource.
 *
 * @category combinators
 * @since 1.0.0
 */
export const tapTask: {
  <A, _>(f: (a: A) => T.Task<_>): <E>(self: Bracket<E, A>) => Bracket<E, A>;
  <E, A, _>(self: Bracket<E, A>, f: (a: A) => T.Task<_>): Bracket<E, A>;
} = /*#__PURE__*/ dual(2, tapTask_(FromTask, Chain));

/**
 * Runs a TaskEither with the resource after the acquisition and before
 * `use`, and keeps the resource. A Left fails the bracket, and releases the
 * resource without running `use`.
 *
 * @category combinators
 * @since 1.0.0
 */
export const tapTaskEither: {
  <A, E2, _>(
    f: (a: A) => TE.TaskEither<E2, _>,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E1 | E2, A>;
  <E1, A, E2, _>(
    self: Bracket<E1, A>,
    f: (a: A) => TE.TaskEither<E2, _>,
  ): Bracket<E1 | E2, A>;
} = /*#__PURE__*/ dual(
  2,
  <E1, A, E2, _>(
    self: Bracket<E1, A>,
    f: (a: A) => TE.TaskEither<E2, _>,
  ): Bracket<E1 | E2, A> => tap(self, (a: A) => fromTaskEither(f(a))),
);

/**
 * Fails with `onFalse(resource)`, releasing the resource without running
 * `use`, when the resource doesn't pass the predicate. The error type joins
 * the bracket's.
 *
 * @category filtering
 * @since 1.0.0
 */
export const filterOrElse: {
  <A, B extends A, E2>(
    refinement: Refinement<A, B>,
    onFalse: (a: A) => E2,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E1 | E2, B>;
  <A, E2>(
    predicate: Predicate<A>,
    onFalse: (a: A) => E2,
  ): <E1, B extends A>(self: Bracket<E1, B>) => Bracket<E1 | E2, B>;
  <A, E2>(
    predicate: Predicate<A>,
    onFalse: (a: A) => E2,
  ): <E1>(self: Bracket<E1, A>) => Bracket<E1 | E2, A>;
} =
  <A, E2>(predicate: Predicate<A>, onFalse: (a: A) => E2) =>
  <E1>(self: Bracket<E1, A>): Bracket<E1 | E2, A> =>
    flatMapEither(self, (a: A) =>
      predicate(a) ? E.right(a) : E.left(onFalse(a)),
    );

// -------------------------------------------------------------------------------------
// error handling
// -------------------------------------------------------------------------------------

/**
 * Maps the errors of the bracket's own acquisitions and releases. Errors
 * from `use` already have the new type, and pass through untouched.
 *
 * @category error handling
 * @since 1.0.0
 */
export const mapError: {
  <E, G>(f: (e: E) => G): <A>(self: Bracket<E, A>) => Bracket<G, A>;
  <E, A, G>(self: Bracket<E, A>, f: (e: E) => G): Bracket<G, A>;
} = /*#__PURE__*/ dual(
  2,
  <E, A, G>(fa: Bracket<E, A>, f: (e: E) => G): Bracket<G, A> =>
    <T>(use: (a: A) => TE.TaskEither<G, T>): TE.TaskEither<G, T> =>
    () => {
      // use's own Either, handed back as it was so that brackets around this
      // one can tell it apart from their own errors
      let used: E.Either<G, T> | undefined;
      return enter(
        widen<E | UseError<G>, A>(fa),
        (a: A) => () =>
          enter(use, a).then((result) => {
            used = result;
            return E.isLeft(result)
              ? E.left(new UseError(result.left))
              : result;
          }),
      ).then((result) =>
        E.isRight(result)
          ? result
          : UseError.is<G>(result.left)
            ? (used ?? E.left(result.left.error))
            : E.left(f(result.left)),
      );
    },
);

/**
 * Acquires `onLeft(e)` instead when the bracket fails with `e` before `use`
 * runs: when its acquisition fails, or for brackets combined in parallel or
 * in sequence, when any of theirs does. Once `use` has run, nothing is
 * acquired again, so a release that fails still fails with `E1`.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import { pipe } from 'fp-ts/function'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const connect = (host: string) =>
 *   B.Bracket<string, string>(
 *     host === 'primary' ? TE.left('primary is down') : TE.right(host),
 *     () => TE.right(undefined),
 *   )
 *
 * const connection = pipe(
 *   connect('primary'),
 *   B.orElse(() => connect('replica')),
 * )
 *
 * void connection((host) => TE.right(`connected to ${host}`))().then((result) => {
 *   assert.deepStrictEqual(result, E.right('connected to replica'))
 * })
 *
 * @category error handling
 * @since 1.0.0
 */
export const orElse =
  <E1, E2, A>(onLeft: (e: E1) => Bracket<E2, A>) =>
  (fa: Bracket<E1, A>): Bracket<E1 | E2, A> =>
  <T>(use: (a: A) => TE.TaskEither<E1 | E2, T>): TE.TaskEither<E1 | E2, T> =>
  () => {
    let used = false;
    return enter(widen<E1 | E2, A>(fa), (a: A) => {
      used = true;
      return () => enter(use, a);
    }).then((result) =>
      E.isRight(result) || used
        ? result
        : widen<E1 | E2, A>(onLeft(result.left as E1))(use)(),
    );
  };

// -------------------------------------------------------------------------------------
// do notation
// -------------------------------------------------------------------------------------

/**
 * Starts do notation: a bracket whose resource is an empty record, with nothing
 * to acquire or release.
 *
 * @category do notation
 * @since 1.0.0
 */
export const Do = /*#__PURE__*/ of({});

const bindChain = /*#__PURE__*/ bind_(Chain);

/**
 * Adds a resource under `name`, acquired by `f` from the resources so far. It's
 * acquired after them, inside them, and released before them.
 *
 * @category do notation
 * @since 1.0.0
 */
export const bind: <N extends string, A, E2, B>(
  name: Exclude<N, keyof A>,
  f: (a: A) => Bracket<E2, B>,
) => <E1>(
  ma: Bracket<E1, A>,
) => Bracket<
  E1 | E2,
  { readonly [K in keyof A | N]: K extends keyof A ? A[K] : B }
> =
  <N extends string, A, E2, B>(
    name: Exclude<N, keyof A>,
    f: (a: A) => Bracket<E2, B>,
  ) =>
  <E1>(ma: Bracket<E1, A>) =>
    bindChain(name, (a: A) => widen<E1 | E2, B>(f(a)))(widen<E1 | E2, A>(ma));

/**
 * Starts do notation from a bracket: its resource goes under `name` in a
 * record.
 *
 * @category do notation
 * @since 1.0.0
 */
export const bindTo = /*#__PURE__*/ bindTo_(Functor);

const _let = /*#__PURE__*/ let_(Functor);
export {
  /**
   * Adds a value computed from the resources so far under `name`. Nothing is
   * acquired or released.
   *
   * @category do notation
   * @since 1.0.0
   */
  _let as let,
};

/**
 * Adds the resource of `fb` under `name`, acquired at the same time as the
 * resources so far and released together with them.
 *
 * @category do notation
 * @since 1.0.0
 */
export const apS: ApS = /*#__PURE__*/ apSWith(ApplyPar);

/**
 * Adds the resource of `fb` under `name`. It's acquired after the resources so
 * far, inside them, and released before them.
 *
 * @category do notation
 * @since 1.0.0
 */
export const apSSeq: ApS = /*#__PURE__*/ apSWith(ApplySeq);

// -------------------------------------------------------------------------------------
// array utils
// -------------------------------------------------------------------------------------

/**
 * Acquires the brackets one after another, each inside the use of the one
 * before, and calls `use` with all the resources once the last is acquired.
 * It behaves like nesting them with `ApplySeq`, so resources are released
 * in reverse order and the first error by input order wins, but each step
 * starts on a fresh microtask, so the stack stays flat however many there
 * are.
 */
const allSeq =
  <E, A>(brackets: ReadonlyArray<Bracket<E, A>>): Bracket<E, Array<A>> =>
  <T>(use: (resources: Array<A>) => TE.TaskEither<E, T>): TE.TaskEither<E, T> =>
  () => {
    const count = brackets.length;
    const resources = new Array<A>(count);

    const step = (i: number): Promise<E.Either<E, T>> =>
      i === count
        ? enter(use, resources)
        : enter(brackets[i], (resource: A) => () => {
            resources[i] = resource;
            return Promise.resolve(i + 1).then(step);
          });

    return step(0);
  };

/**
 * Types the resources of a bracket built from a non-empty array as non-empty.
 */
const nonEmpty = <E, A>(
  bracket: Bracket<E, ReadonlyArray<A>>,
): Bracket<E, RNEA.ReadonlyNonEmptyArray<A>> =>
  bracket as unknown as Bracket<E, RNEA.ReadonlyNonEmptyArray<A>>;

// In parallel

/**
 * Acquires every bracket at once and calls `use` with all the resources, in
 * input order. Equivalent to `ReadonlyNonEmptyArray#traverseWithIndex(ApplicativePar)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseReadonlyNonEmptyArrayWithIndex =
  <A, E, B>(f: (index: number, a: A) => Bracket<E, B>) =>
  (
    as: RNEA.ReadonlyNonEmptyArray<A>,
  ): Bracket<E, RNEA.ReadonlyNonEmptyArray<B>> =>
    nonEmpty(allPar(as.map((a, i) => f(i, a))));

/**
 * Acquires every bracket at once and calls `use` with all the resources, in
 * input order. Equivalent to `ReadonlyArray#traverseWithIndex(ApplicativePar)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseReadonlyArrayWithIndex =
  <A, E, B>(f: (index: number, a: A) => Bracket<E, B>) =>
  (as: ReadonlyArray<A>): Bracket<E, ReadonlyArray<B>> =>
    allPar(as.map((a, i) => f(i, a)));

/**
 * Same as [`traverseReadonlyArrayWithIndex`](#traversereadonlyarraywithindex).
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseArrayWithIndex = traverseReadonlyArrayWithIndex;

/**
 * Acquires a resource for every element at once and calls `use` with all of
 * them, in input order. Equivalent to `ReadonlyArray#traverse(ApplicativePar)`.
 *
 * @example
 * import { Bracket as B } from 'fp-ts-bracket'
 * import * as E from 'fp-ts/Either'
 * import { pipe } from 'fp-ts/function'
 * import * as TE from 'fp-ts/TaskEither'
 *
 * const open: Set<number> = new Set()
 * const port = (n: number) =>
 *   B.Bracket(
 *     TE.fromIO(() => {
 *       open.add(n)
 *       return n
 *     }),
 *     () =>
 *       TE.fromIO(() => {
 *         open.delete(n)
 *       }),
 *   )
 *
 * const ports = pipe([8080, 8081, 8082], B.traverseArray(port))
 *
 * void ports((ns) => TE.right(ns.length))().then((result) => {
 *   assert.deepStrictEqual(result, E.right(3))
 *   assert.deepStrictEqual(open.size, 0)
 * })
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseArray =
  <A, E, B>(f: (a: A) => Bracket<E, B>) =>
  (as: ReadonlyArray<A>): Bracket<E, ReadonlyArray<B>> =>
    allPar(as.map((a) => f(a)));

/**
 * Equivalent to `ReadonlyArray#sequence(ApplicativePar)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const sequenceArray = <E, A>(
  as: ReadonlyArray<Bracket<E, A>>,
): Bracket<E, ReadonlyArray<A>> => allPar(as);

// In sequence

/**
 * Acquires the brackets one after another, in input order, and releases them
 * in reverse. Equivalent to `ReadonlyNonEmptyArray#traverseWithIndex(ApplicativeSeq)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseReadonlyNonEmptyArrayWithIndexSeq =
  <A, E, B>(f: (index: number, a: A) => Bracket<E, B>) =>
  (
    as: RNEA.ReadonlyNonEmptyArray<A>,
  ): Bracket<E, RNEA.ReadonlyNonEmptyArray<B>> =>
    nonEmpty(allSeq(as.map((a, i) => f(i, a))));

/**
 * Acquires the brackets one after another, in input order, and releases them
 * in reverse. Equivalent to `ReadonlyArray#traverseWithIndex(ApplicativeSeq)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseReadonlyArrayWithIndexSeq =
  <A, E, B>(f: (index: number, a: A) => Bracket<E, B>) =>
  (as: ReadonlyArray<A>): Bracket<E, ReadonlyArray<B>> =>
    allSeq(as.map((a, i) => f(i, a)));

/**
 * Same as [`traverseReadonlyArrayWithIndexSeq`](#traversereadonlyarraywithindexseq).
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseSeqArrayWithIndex = traverseReadonlyArrayWithIndexSeq;

/**
 * Same as [`traverseReadonlyNonEmptyArrayWithIndexSeq`](#traversereadonlynonemptyarraywithindexseq).
 *
 * @deprecated Use [`traverseReadonlyNonEmptyArrayWithIndexSeq`](#traversereadonlynonemptyarraywithindexseq), the name fp-ts uses. Kept as an alias, to be removed in 2.0.0.
 * @category traversing
 * @since 1.0.0
 */
export const traverseSeqReadonlyNonEmptyArrayWithIndex =
  traverseReadonlyNonEmptyArrayWithIndexSeq;

/**
 * Same as [`traverseReadonlyArrayWithIndexSeq`](#traversereadonlyarraywithindexseq).
 *
 * @deprecated Use [`traverseReadonlyArrayWithIndexSeq`](#traversereadonlyarraywithindexseq), the name fp-ts uses. Kept as an alias, to be removed in 2.0.0.
 * @category traversing
 * @since 1.0.0
 */
export const traverseSeqReadonlyArrayWithIndex =
  traverseReadonlyArrayWithIndexSeq;

/**
 * Equivalent to `ReadonlyArray#traverse(ApplicativeSeq)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const traverseSeqArray =
  <A, E, B>(f: (a: A) => Bracket<E, B>) =>
  (as: ReadonlyArray<A>): Bracket<E, ReadonlyArray<B>> =>
    allSeq(as.map((a) => f(a)));

/**
 * Equivalent to `ReadonlyArray#sequence(ApplicativeSeq)`.
 *
 * @category traversing
 * @since 1.0.0
 */
export const sequenceSeqArray = <E, A>(
  as: ReadonlyArray<Bracket<E, A>>,
): Bracket<E, ReadonlyArray<A>> => allSeq(as);
