# Upgrading from 0.3 to 1.0

1.0.0 keeps every export of 0.3.0, so most code compiles and runs unchanged.
What changed is behaviour:

- resources are released when something throws or rejects, not only on a
  `Left`;
- `of` and `Do` call `use` each time the TaskEither runs;
- parallel groups start their acquisitions in argument order;
- error types join instead of having to match, which changes the type
  parameters of a few functions;
- brackets nest to any depth and combine any number of resources.

Each section below says what changed, how to spot affected code and what to
write instead. The 0.3.0 and 1.0.0 results quoted come from running both
versions.

The examples use these imports and a resource that logs what happens to it:

```ts
import * as E from "fp-ts/Either";
import { pipe } from "fp-ts/function";
import * as TE from "fp-ts/TaskEither";
import { Bracket as B } from "fp-ts-bracket";

const log: Array<string> = [];

const resource = (name: string) =>
  B.Bracket(
    TE.fromIO(() => {
      log.push(`acquire ${name}`);
      return name;
    }),
    () =>
      TE.fromIO(() => {
        log.push(`release ${name}`);
      }),
  );
```

## Checklist

1. Run on Node.js 22 or later.
2. Code that closes resources itself after a throw or a rejection: leave that
   to the bracket now.
3. `of` and `Do`: `use` runs on every run, never when the TaskEither is
   built.
4. Parallel groups whose acquisitions depend on which one starts first.
5. Explicit type arguments to `flatMap`, `use`, `tap`, `sequenceT` and
   `sequenceS`.
6. Type arguments and casts that only made error types match can go.
7. Batching that kept arrays small enough not to overflow the stack can go.
8. Replace the deprecated traversal names before 2.0.0.

## Requirements

- **Node.js 22 or later.** 0.3 declared no `engines`.
- **fp-ts 2.16 or later**, as before.
- **TypeScript:** the new subpath import, `fp-ts-bracket/Bracket`, needs
  `moduleResolution` set to `node16`, `nodenext` or `bundler`. With the older
  `node` (`node10`) setting, import from the package root.

## Imports

0.3.0 had only `main` and `types`. An ESM `import` got the CommonJS build,
and Node couldn't load the ESM build at all, because its imports had no file
extensions. 1.0.0 has an `exports` map, with an ESM and a CommonJS build of
each entry point:

```ts
import { Bracket as B } from "fp-ts-bracket";
// or
import * as B from "fp-ts-bracket/Bracket";
```

Deep imports such as `fp-ts-bracket/build/cjs/Bracket` still resolve. The
type declarations now sit beside each build, so `fp-ts-bracket/build/types`
is gone: import types from the package root.

## Throws and rejections release every resource

0.3.0 was built on `TE.bracket`, which releases on a `Left` only. When
`acquire`, `use`, `release` or a `map` or `flatMap` callback threw or
rejected, the resources acquired so far stayed open. 1.0.0 releases every one
of them, then rejects with the original error:

```ts
const copy = pipe(
  B.sequenceT(resource("a"), resource("b")),
  B.use(() => () => Promise.reject(new Error("disk full"))),
);

await copy().catch((error: unknown) => error);
// 0.3.0: acquire b, acquire a, and the run rejects with "disk full"
// 1.0.0: acquire a, acquire b, release a, release b, then the same rejection
```

The same goes when an acquisition throws while others are open, in parallel
or in sequence: 0.3.0 left the acquired ones open, and 1.0.0 releases them.

A rejection stays a rejection: it doesn't turn into a `Left`. When several
things throw, the error of `use` wins; after it, parallel combinators keep
the first by argument order, and sequential ones the innermost.

**How to spot it:** a `.catch` or `try` around a run that closes resources
itself, or a release that isn't safe to run twice.

**What to write instead:** drop that cleanup. To get a `Left` rather than a
rejection, catch inside `use` with `TE.tryCatch`. A release that needs to
know whether `use` threw, to roll back a transaction say, can come from
`BracketExit` (see [New in 1.0.0](#new-in-100)).

## `of` and `Do` call `use` on every run

In 0.3.0, `of` was `(x) => (use) => use(x)`. A bracket built from `of` or
`Do` alone, or from `map`, `let` and `bindTo` over them, called `use` and
those callbacks as soon as `use` was given, so building the TaskEither ran
them, and running it again didn't:

```ts
let runs = 0;

const counted = pipe(
  B.of(1),
  B.use((n) => {
    runs++;
    return TE.right(n);
  }),
);
// 0.3.0: runs is already 1 here. 1.0.0: 0

await counted();
await counted();
// 0.3.0: runs is still 1. 1.0.0: 2
```

1.0.0 calls `use` when the TaskEither runs, every time, as every other
bracket does. A throw in that `use` used to escape when the TaskEither was
built, and is now a rejection when it runs.

**How to spot it:** brackets built from `of` or `Do` whose `use`, `map` or
`let` callbacks have side effects, especially when the TaskEither is built
once and run more than once.

**What to write instead:** nothing, unless the code relied on running once.
Then run the TaskEither once and keep its result.

## Parallel groups acquire in argument order

```ts
await pipe(
  B.sequenceT(resource("a"), resource("b"), resource("c")),
  B.use((resources) => TE.right(resources)),
)();
// 0.3.0: acquire c, acquire b, acquire a, release c, release b, release a
// 1.0.0: acquire a, acquire b, acquire c, release a, release b, release c
```

The acquisitions still run at once, and the results keep their order,
`["a", "b", "c"]` in both. What changed is which one starts first: 0.3.0 made
one `ap` per argument, and each `ap` started its argument before the function,
so the last resource started first. In 1.0.0 the first one does, in `ap`,
`apS`, `apFirst`, `apSecond`, `sequenceT`, `sequenceS`, `sequenceArray`,
`traverseArray` and the parallel traversals with index.

**How to spot it:** parallel acquisitions whose side effects depend on each
other, such as one taking a lock or creating something another one reads.

**What to write instead:** when one resource needs another acquired first,
say so with `flatMap`, `bind` or a `Seq` combinator.

## Error types join

0.3.0 asked every bracket it combined to fail with the same error type.
1.0.0 joins them:

```ts
const connection = B.Bracket(TE.right<Error, number>(1), () =>
  TE.right(undefined),
);
const lock = B.Bracket(TE.right<"locked", string>("lock"), () =>
  TE.right(undefined),
);

// 0.3.0: type errors, as Error is not assignable to "locked"
// 1.0.0: both are Bracket<Error | "locked", …>
const both = B.sequenceT(connection, lock);
const chained = pipe(
  connection,
  B.flatMap(() => lock),
);
```

`ap`, `apFirst`, `apSecond`, `apS`, `bind`, `flatMap`, `tap` and their `Seq`
versions return `Bracket<E1 | E2, …>`. `sequenceT` and `sequenceS` return the
union of every argument's error type, and `use` adds the error type of the
function it's given.

**How to spot it:** type arguments, casts or helpers whose only job was to
give brackets the same error type. They can go.

These functions changed type parameters, so a call that spells them out no
longer compiles:

| Function                      | 0.3.0       | 1.0.0                                                    |
| ----------------------------- | ----------- | -------------------------------------------------------- |
| `flatMap`                     | `<E, A, B>` | `<A, E2, B>`, or `<E1, A, E2, B>` with the bracket first |
| `use`                         | `<E, R, T>` | `<R, E2, T>`                                             |
| `tap`, with the bracket first | `<A, E, _>` | `<E1, A, E2, _>`                                         |
| `sequenceT`, `sequenceTSeq`   | `<E, T>`    | `<T>`                                                    |
| `sequenceS`, `sequenceSSeq`   | `<E, NER>`  | `<NER>`                                                  |

**What to write instead:** leave the type arguments out, and inference gets
the joined type. `ap`, `apS`, `bind`, `apFirst`, `apSecond` and the others
keep their type parameters where they were.

`fromIO` and `fromTask` now default their error type to `never`, as `of`
does. Before, `B.fromIO(io)` with nothing to infer from was
`Bracket<unknown, A>`; now it's `Bracket<never, A>`, so combining it adds
nothing to the error type.

## Any depth, any number of resources

0.3.0 nested a stack frame per resource and per combinator, so large arrays
and long chains overflowed the stack:

```ts
const names = Array.from({ length: 10_000 }, (_, i) => String(i));

await pipe(
  names,
  B.traverseArray(resource),
  B.use((all) => TE.right(all.length)),
)();
// 0.3.0: RangeError: Maximum call stack size exceeded
// 1.0.0: Right(10000), with every resource released
```

`RA.traverse(B.ApplicativePar)` overflowed at the same size, and 100,000
chained `flatMap`s did too. In 1.0.0, brackets nested through `ap`,
`flatMap`, `map`, `mapError` or `orElse` run at any depth, and the
traversals take linear time.

**How to spot it:** code that splits arrays into batches, or caps how deep
brackets nest, to stay under the stack limit.

**What to write instead:** one `traverseArray` or `traverseSeqArray`. Prefer
them to `RA.traverse(B.ApplicativePar)`, which copies the array at each
element and is quadratic.

## Renamed

The sequential traversals with index now have the names fp-ts gives them:

| 0.3                                         | 1.0                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `traverseSeqReadonlyArrayWithIndex`         | `traverseReadonlyArrayWithIndexSeq`, or `traverseSeqArrayWithIndex` |
| `traverseSeqReadonlyNonEmptyArrayWithIndex` | `traverseReadonlyNonEmptyArrayWithIndexSeq`                         |

The old names are deprecated aliases, to be removed in 2.0.0.
`traverseArrayWithIndex` is new, a shorter name for
`traverseReadonlyArrayWithIndex`.

The second argument of `Bracket` is now called `release` in the types and the
docs, rather than `dispose`. Nothing to change there, and `noDispose` keeps
its name.

## New in 1.0.0

None of this needs changes, but some of it replaces workarounds.

- **`BracketExit`** builds a bracket whose release also gets how `use` ended:
  the Either it returned, or a `Defect` if it threw or rejected. It sees a
  `Right` only when `use` returned one and nothing inside the resource failed.

  ```ts
  interface Transaction {
    readonly commit: () => Promise<void>;
    readonly rollback: () => Promise<void>;
  }

  declare const begin: TE.TaskEither<Error, Transaction>;

  const transaction = B.BracketExit(begin, (tx, exit) =>
    TE.tryCatch(
      () => (exit._tag === "Right" ? tx.commit() : tx.rollback()),
      E.toError,
    ),
  );
  ```

- **`mapError`** maps the bracket's own acquisition and release errors, and
  leaves those of `use` alone. **`orElse`** acquires a fallback when the
  acquisition fails.
- **`flatMap`, `mapError` and `flatMapTaskEither`** take the bracket first or
  last, as `tap` and `as` already did.
- **The fp-ts `FromIO`, `FromTask` and `FromEither` helpers**, as
  `TaskEither` has them: `fromIOK`, `fromTaskK`, `fromEitherK`,
  `fromTaskEitherK`, `fromOption`, `fromOptionK`, `fromPredicate`,
  `flatMapIO`, `flatMapTask`, `flatMapEither`, `flatMapTaskEither`,
  `tapTaskEither` and `filterOrElse`. Each joins its error type with the
  bracket's.
- **`apSeq`**, the sequential `ap`, and **`flatten`**.
- **`ErrorOf<B>`**, next to `ResourceOf<B>`, which now works on every
  bracket, `Bracket<never, R>` included.

The [API reference](https://velocityzen.github.io/fp-ts-bracket/) is now
generated by [fp-ts-docs](https://github.com/velocityzen/fp-ts-docs), at the
same URLs as before.
