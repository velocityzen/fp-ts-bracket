// Helpers from fp-ts internals, specialised to the two-parameter kinds this
// library uses. Bracket.ts widens the error types before it calls them.
import type { Chain2 } from "fp-ts/lib/Chain.js";
import type { Either } from "fp-ts/lib/Either.js";
import { type FromEither2, fromEitherK } from "fp-ts/lib/FromEither.js";
import type { FromIO2 } from "fp-ts/lib/FromIO.js";
import type { FromTask2 } from "fp-ts/lib/FromTask.js";
import type { Functor2 } from "fp-ts/lib/Functor.js";
// types only, so the import is erased; fp-ts/lib/HKT is a folder at runtime
import type { Kind2, URIS2 } from "fp-ts/lib/HKT";
import type { IO } from "fp-ts/lib/IO.js";
import type { Task } from "fp-ts/lib/Task.js";
import { flow } from "fp-ts/lib/function.js";

/** @internal */
export const as =
  <F extends URIS2>(F: Functor2<F>) =>
  <E, A, _>(self: Kind2<F, E, _>, a: A): Kind2<F, E, A> =>
    F.map(self, () => a);

/** @internal */
export const asUnit =
  <F extends URIS2>(F: Functor2<F>) =>
  <E, _>(self: Kind2<F, E, _>): Kind2<F, E, void> =>
    F.map(self, () => undefined);

/** @internal */
export const tap =
  <M extends URIS2>(M: Chain2<M>) =>
  <E, A, _>(
    first: Kind2<M, E, A>,
    f: (a: A) => Kind2<M, E, _>,
  ): Kind2<M, E, A> =>
    M.chain(first, (a) => M.map(f(a), () => a));

/** @internal */
export const tapEither = <M extends URIS2>(F: FromEither2<M>, M: Chain2<M>) => {
  const fromEither = fromEitherK(F);
  const tapM = tap(M);
  return <E, A, B>(
    self: Kind2<M, E, A>,
    f: (a: A) => Either<E, B>,
  ): Kind2<M, E, A> => tapM(self, fromEither(f));
};

/** @internal */
export const tapIO = <M extends URIS2>(F: FromIO2<M>, M: Chain2<M>) => {
  const tapM = tap(M);
  return <E, A, B>(self: Kind2<M, E, A>, f: (a: A) => IO<B>): Kind2<M, E, A> =>
    tapM(self, flow(f, F.fromIO<B, E>));
};

/** @internal */
export const tapTask = <M extends URIS2>(F: FromTask2<M>, M: Chain2<M>) => {
  const tapM = tap(M);
  return <E, A, B>(
    self: Kind2<M, E, A>,
    f: (a: A) => Task<B>,
  ): Kind2<M, E, A> => tapM(self, flow(f, F.fromTask<B, E>));
};
