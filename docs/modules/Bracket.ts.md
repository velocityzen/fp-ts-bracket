---
title: Bracket.ts
nav_order: 1
parent: Modules
---

## Bracket overview

Resources that are acquired, used and then released, whatever happens: a
Functor, Monad and Apply over them, run in parallel or in sequence.

Added in v1.0.0

---

<h2 class="text-delta">Table of contents</h2>

- [apply](#apply)
  - [ap](#ap)
  - [apFirst](#apfirst)
  - [apFirstSeq](#apfirstseq)
  - [apSecond](#apsecond)
  - [apSecondSeq](#apsecondseq)
- [combinators](#combinators)
  - [tap](#tap)
  - [tapEither](#tapeither)
  - [tapIO](#tapio)
  - [tapTask](#taptask)
- [constructors](#constructors)
  - [Bracket](#bracket)
  - [BracketExit](#bracketexit)
  - [fromAcquire](#fromacquire)
  - [of](#of)
- [conversions](#conversions)
  - [fromEither](#fromeither)
  - [fromIO](#fromio)
  - [fromTask](#fromtask)
  - [fromTaskEither](#fromtaskeither)
- [do notation](#do-notation)
  - [Do](#do)
  - [apS](#aps)
  - [apSSeq](#apsseq)
  - [bind](#bind)
  - [bindTo](#bindto)
  - [let](#let)
- [error handling](#error-handling)
  - [mapError](#maperror)
  - [orElse](#orelse)
- [instances](#instances)
  - [ApplicativePar](#applicativepar)
  - [ApplicativeSeq](#applicativeseq)
  - [ApplyPar](#applypar)
  - [ApplySeq](#applyseq)
  - [Chain](#chain)
  - [FromEither](#fromeither)
  - [FromIO](#fromio)
  - [FromTask](#fromtask)
  - [Functor](#functor)
  - [Monad](#monad)
  - [MonadIO](#monadio)
  - [MonadTask](#monadtask)
  - [Pointed](#pointed)
- [mapping](#mapping)
  - [as](#as)
  - [asUnit](#asunit)
  - [flap](#flap)
  - [map](#map)
- [model](#model)
  - [Bracket (interface)](#bracket-interface)
  - [Defect (interface)](#defect-interface)
  - [ErrorOf (type alias)](#errorof-type-alias)
  - [Exit (type alias)](#exit-type-alias)
  - [ResourceOf (type alias)](#resourceof-type-alias)
- [sequencing](#sequencing)
  - [flatMap](#flatmap)
  - [flatMapTaskEither](#flatmaptaskeither)
  - [sequenceS](#sequences)
  - [sequenceSSeq](#sequencesseq)
  - [sequenceT](#sequencet)
  - [sequenceTSeq](#sequencetseq)
- [traversing](#traversing)
  - [sequenceArray](#sequencearray)
  - [sequenceSeqArray](#sequenceseqarray)
  - [traverseArray](#traversearray)
  - [traverseReadonlyArrayWithIndex](#traversereadonlyarraywithindex)
  - [traverseReadonlyNonEmptyArrayWithIndex](#traversereadonlynonemptyarraywithindex)
  - [traverseSeqArray](#traverseseqarray)
  - [traverseSeqReadonlyArrayWithIndex](#traverseseqreadonlyarraywithindex)
  - [traverseSeqReadonlyNonEmptyArrayWithIndex](#traverseseqreadonlynonemptyarraywithindex)
- [type lambdas](#type-lambdas)
  - [URI](#uri)
  - [URI (type alias)](#uri-type-alias)
- [utils](#utils)
  - [noDispose](#nodispose)
  - [use](#use)

---

# apply

## ap

**Signature**

```ts
export declare const ap: <E2, A>(fa: Bracket<E2, A>) => <E1, B>(fab: Bracket<E1, (a: A) => B>) => Bracket<E2 | E1, B>
```

Added in v1.0.0

## apFirst

**Signature**

```ts
export declare const apFirst: ApFirst
```

Added in v1.0.0

## apFirstSeq

**Signature**

```ts
export declare const apFirstSeq: ApFirst
```

Added in v1.0.0

## apSecond

**Signature**

```ts
export declare const apSecond: ApSecond
```

Added in v1.0.0

## apSecondSeq

**Signature**

```ts
export declare const apSecondSeq: ApSecond
```

Added in v1.0.0

# combinators

## tap

Composes computations in sequence, using the return value of one computation to determine the next computation and
keeping only the result of the first.

**Signature**

```ts
export declare const tap: {
  <E1, A, E2, _>(self: Bracket<E1, A>, f: (a: A) => Bracket<E2, _>): Bracket<E1 | E2, A>
  <A, E2, _>(f: (a: A) => Bracket<E2, _>): <E1>(self: Bracket<E1, A>) => Bracket<E2 | E1, A>
}
```

Added in v1.0.0

## tapEither

**Signature**

```ts
export declare const tapEither: {
  <A, E2, _>(f: (a: A) => E.Either<E2, _>): <E1>(self: Bracket<E1, A>) => Bracket<E2 | E1, A>
  <E1, A, E2, _>(self: Bracket<E1, A>, f: (a: A) => E.Either<E2, _>): Bracket<E1 | E2, A>
}
```

Added in v1.0.0

## tapIO

**Signature**

```ts
export declare const tapIO: {
  <A, _>(f: (a: A) => IO<_>): <E>(self: Bracket<E, A>) => Bracket<E, A>
  <E, A, _>(self: Bracket<E, A>, f: (a: A) => IO<_>): Bracket<E, A>
}
```

Added in v1.0.0

## tapTask

**Signature**

```ts
export declare const tapTask: {
  <A, _>(f: (a: A) => T.Task<_>): <E>(self: Bracket<E, A>) => Bracket<E, A>
  <E, A, _>(self: Bracket<E, A>, f: (a: A) => T.Task<_>): Bracket<E, A>
}
```

Added in v1.0.0

# constructors

## Bracket

Builds a Bracket from an acquisition and a disposal.

Like `TE.bracket`, it disposes the resource once `use` settles, and a
failed disposal replaces the result of `use`. Unlike `TE.bracket`, it
also disposes when `use` throws or its promise rejects, and then rejects
with the original error.

**Signature**

```ts
export declare const Bracket: <E, R>(
  acquire: TE.TaskEither<E, R>,
  dispose: (resource: R) => TE.TaskEither<E, void>
) => Bracket<E, R>
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import * as TE from 'fp-ts/TaskEither'

const log: Array<string> = []
const connection = (name: string) =>
  B.Bracket(
    TE.fromIO(() => {
      log.push(`open ${name}`)
      return name
    }),
    (c) =>
      TE.fromIO(() => {
        log.push(`close ${c}`)
      })
  )

const shout = B.use((c: string) => TE.right(c.toUpperCase()))

void shout(connection('db'))().then((result) => {
  assert.deepStrictEqual(result, E.right('DB'))
  assert.deepStrictEqual(log, ['open db', 'close db'])
})
```

Added in v1.0.0

## BracketExit

Builds a Bracket whose release sees how `use` ended: with the Either it
returned, or a `Defect` if it threw or its promise rejected. That lets a
transaction commit or roll back, and a release that fails after `use`
failed return a Right to keep the error of `use`.

Otherwise it behaves like `Bracket`: a failed release replaces the result
of `use`, and after a defect the TaskEither rejects with the original
error.

**Signature**

```ts
export declare const BracketExit: <E, R>(
  acquire: TE.TaskEither<E, R>,
  release: (resource: R, exit: Exit) => TE.TaskEither<E, void>
) => Bracket<E, R>
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import * as TE from 'fp-ts/TaskEither'

const log: Array<string> = []
const transaction = B.BracketExit<string, string>(TE.right('tx'), (tx, exit) =>
  TE.fromIO(() => {
    log.push(exit._tag === 'Right' ? `commit ${tx}` : `rollback ${tx}`)
  })
)

void transaction(() => TE.left('constraint violated'))().then((result) => {
  assert.deepStrictEqual(result, E.left('constraint violated'))
  assert.deepStrictEqual(log, ['rollback tx'])
})
```

Added in v0.4.0

## fromAcquire

alias for fromTaskEither

**Signature**

```ts
export declare const fromAcquire: NaturalTransformation22<'TaskEither', 'Bracket'>
```

Added in v1.0.0

## of

**Signature**

```ts
export declare const of: <E = never, T = never>(x: T) => Bracket<E, T>
```

Added in v1.0.0

# conversions

## fromEither

**Signature**

```ts
export declare const fromEither: <E, R>(fa: E.Either<E, R>) => Bracket<E, R>
```

Added in v1.0.0

## fromIO

**Signature**

```ts
export declare const fromIO: <E, R>(fa: IO<R>) => Bracket<E, R>
```

Added in v1.0.0

## fromTask

**Signature**

```ts
export declare const fromTask: <E, R>(fa: T.Task<R>) => Bracket<E, R>
```

Added in v1.0.0

## fromTaskEither

**Signature**

```ts
export declare const fromTaskEither: NaturalTransformation22<'TaskEither', 'Bracket'>
```

Added in v1.0.0

# do notation

## Do

**Signature**

```ts
export declare const Do: Bracket<never, {}>
```

Added in v1.0.0

## apS

**Signature**

```ts
export declare const apS: ApS
```

Added in v1.0.0

## apSSeq

**Signature**

```ts
export declare const apSSeq: ApS
```

Added in v1.0.0

## bind

**Signature**

```ts
export declare const bind: <N extends string, A, E2, B>(
  name: Exclude<N, keyof A>,
  f: (a: A) => Bracket<E2, B>
) => <E1>(ma: Bracket<E1, A>) => Bracket<E2 | E1, { readonly [K in N | keyof A]: K extends keyof A ? A[K] : B }>
```

Added in v1.0.0

## bindTo

**Signature**

```ts
export declare const bindTo: <N>(name: N) => <E, A>(fa: Bracket<E, A>) => Bracket<E, { readonly [K in N]: A }>
```

Added in v1.0.0

## let

**Signature**

```ts
export declare const let: <N, A, B>(
  name: Exclude<N, keyof A>,
  f: (a: A) => B
) => <E>(fa: Bracket<E, A>) => Bracket<E, { readonly [K in N | keyof A]: K extends keyof A ? A[K] : B }>
```

Added in v1.0.0

# error handling

## mapError

Maps the errors of the bracket's own acquisitions and releases. Errors
from `use` already have the new type, and pass through untouched.

**Signature**

```ts
export declare const mapError: <E, G>(f: (e: E) => G) => <A>(fa: Bracket<E, A>) => Bracket<G, A>
```

Added in v0.4.0

## orElse

Acquires `onLeft(e)` instead when the bracket fails with `e` before `use`
runs: when its acquisition fails, or for brackets combined in parallel or
in sequence, when any of theirs does. Once `use` has run, nothing is
acquired again, so a release that fails still fails with `E1`.

**Signature**

```ts
export declare const orElse: <E1, E2, A>(
  onLeft: (e: E1) => Bracket<E2, A>
) => (fa: Bracket<E1, A>) => Bracket<E1 | E2, A>
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import { pipe } from 'fp-ts/function'
import * as TE from 'fp-ts/TaskEither'

const connect = (host: string) =>
  B.Bracket<string, string>(host === 'primary' ? TE.left('primary is down') : TE.right(host), () => TE.right(undefined))

const connection = pipe(
  connect('primary'),
  B.orElse(() => connect('replica'))
)

void connection((host) => TE.right(`connected to ${host}`))().then((result) => {
  assert.deepStrictEqual(result, E.right('connected to replica'))
})
```

Added in v0.4.0

# instances

## ApplicativePar

**Signature**

```ts
export declare const ApplicativePar: Applicative2<'Bracket'>
```

Added in v1.0.0

## ApplicativeSeq

Runs computations sequentially.

**Signature**

```ts
export declare const ApplicativeSeq: Applicative2<'Bracket'>
```

Added in v1.0.0

## ApplyPar

**Signature**

```ts
export declare const ApplyPar: Apply2<'Bracket'>
```

Added in v1.0.0

## ApplySeq

**Signature**

```ts
export declare const ApplySeq: Apply2<'Bracket'>
```

Added in v1.0.0

## Chain

**Signature**

```ts
export declare const Chain: Chain2<'Bracket'>
```

Added in v1.0.0

## FromEither

**Signature**

```ts
export declare const FromEither: FromEither2<'Bracket'>
```

Added in v1.0.0

## FromIO

**Signature**

```ts
export declare const FromIO: FromIO2<'Bracket'>
```

Added in v1.0.0

## FromTask

**Signature**

```ts
export declare const FromTask: FromTask2<'Bracket'>
```

Added in v1.0.0

## Functor

**Signature**

```ts
export declare const Functor: Functor2<'Bracket'>
```

Added in v1.0.0

## Monad

**Signature**

```ts
export declare const Monad: Monad2<'Bracket'>
```

Added in v1.0.0

## MonadIO

**Signature**

```ts
export declare const MonadIO: MonadIO2<'Bracket'>
```

Added in v1.0.0

## MonadTask

**Signature**

```ts
export declare const MonadTask: MonadTask2<'Bracket'>
```

Added in v1.0.0

## Pointed

**Signature**

```ts
export declare const Pointed: Pointed2<'Bracket'>
```

Added in v1.0.0

# mapping

## as

Maps the value to the specified constant value.

**Signature**

```ts
export declare const as: {
  <A>(a: A): <E, _>(self: Bracket<E, _>) => Bracket<E, A>
  <E, A, _>(self: Bracket<E, _>, a: A): Bracket<E, A>
}
```

Added in v1.0.0

## asUnit

Maps every value to the void constant value.

**Signature**

```ts
export declare const asUnit: <E, _>(self: Bracket<E, _>) => Bracket<E, void>
```

Added in v1.0.0

## flap

**Signature**

```ts
export declare const flap: <A>(a: A) => <E, B>(fab: Bracket<E, (a: A) => B>) => Bracket<E, B>
```

Added in v1.0.0

## map

**Signature**

```ts
export declare const map: <A, B>(f: (a: A) => B) => <E>(fa: Bracket<E, A>) => Bracket<E, B>
```

Added in v1.0.0

# model

## Bracket (interface)

A resource of type `R` whose acquisition or disposal can fail with `E`.
Give it a `use` function and it returns a TaskEither that acquires the
resource, runs `use` with it and disposes it.

`E` is invariant: it types both what `use` may fail with and what the
result fails with, so TypeScript checks it in both directions. The
combinators join error types for you (`flatMap`, `ap`, `sequenceT` and the
rest return `Bracket<E1 | E2, …>`), and `use` lets the function add its own.

**Signature**

```ts
export interface Bracket<E, R> {
  <T>(use: (resource: R) => TE.TaskEither<E, T>): TE.TaskEither<E, T>
}
```

Added in v1.0.0

## Defect (interface)

`use` threw, or its promise rejected, with `defect`.

**Signature**

```ts
export interface Defect {
  readonly _tag: 'Defect'
  readonly defect: unknown
}
```

Added in v0.4.0

## ErrorOf (type alias)

The error type of a Bracket: what acquiring or disposing it can fail with.

**Signature**

```ts
export type ErrorOf<B extends AnyBracket> = B extends (use: any) => TE.TaskEither<never, any>
  ? never
  : B extends (use: any) => TE.TaskEither<infer E, any>
  ? E
  : never
```

Added in v0.4.0

## Exit (type alias)

How `use` ended, as a `BracketExit` release sees it: the Either it returned,
or a `Defect` if it threw or its promise rejected.

A release sees a Right only when `use` returned one and nothing acquired
inside the resource failed. For brackets combined in sequence, a failure of
a later resource is what the earlier ones see. In parallel, if `use` never
ran because another acquisition failed, a release sees that failure, or a
release that failed because of it; which one, when several fail, depends
on timing and on how the brackets nest. So the error of a Left is not
always the bracket's own, and it is typed `unknown`.

**Signature**

```ts
export type Exit<E = unknown> = E.Either<E, unknown> | Defect
```

Added in v0.4.0

## ResourceOf (type alias)

The resource type of a Bracket.

**Signature**

```ts
export type ResourceOf<B extends AnyBracket> = B extends (use: (resource: infer R) => any) => any ? R : never
```

Added in v1.0.0

# sequencing

## flatMap

Acquires a resource that depends on another one. The inner resource is
released first.

**Signature**

```ts
export declare const flatMap: <A, E2, B>(f: (a: A) => Bracket<E2, B>) => <E1>(ma: Bracket<E1, A>) => Bracket<E2 | E1, B>
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import { pipe } from 'fp-ts/function'
import * as TE from 'fp-ts/TaskEither'

const log: Array<string> = []
const resource = (name: string) =>
  B.Bracket(
    TE.fromIO(() => {
      log.push(`open ${name}`)
      return name
    }),
    () =>
      TE.fromIO(() => {
        log.push(`close ${name}`)
      })
  )

const transaction = pipe(
  resource('connection'),
  B.flatMap((connection) => resource(`transaction on ${connection}`))
)

void transaction((tx) => TE.right(tx))().then((result) => {
  assert.deepStrictEqual(result, E.right('transaction on connection'))
  assert.deepStrictEqual(log, [
    'open connection',
    'open transaction on connection',
    'close transaction on connection',
    'close connection',
  ])
})
```

Added in v1.0.0

## flatMapTaskEither

Maps the resource through a TaskEither, which runs after the acquisition
and before `use`.

**Signature**

```ts
export declare const flatMapTaskEither: <A, E2, B>(
  f: (a: A) => TE.TaskEither<E2, B>
) => <E1>(ma: Bracket<E1, A>) => Bracket<E2 | E1, B>
```

Added in v0.4.0

## sequenceS

**Signature**

```ts
export declare const sequenceS: SequenceS
```

Added in v1.0.0

## sequenceSSeq

**Signature**

```ts
export declare const sequenceSSeq: SequenceS
```

Added in v1.0.0

## sequenceT

Combines brackets into one whose resource is a tuple. It acquires them all
at once, calls `use` once every acquisition has succeeded and then releases
them all. If an acquisition fails, `use` doesn't run and the ones that were
acquired are released. The error is the first one in argument order.

**Signature**

```ts
export declare const sequenceT: SequenceT
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import * as TE from 'fp-ts/TaskEither'

const released: Array<string> = []
const resource = (name: string, available: boolean) =>
  B.Bracket<string, string>(available ? TE.right(name) : TE.left(`${name} is busy`), () =>
    TE.fromIO(() => {
      released.push(name)
    })
  )

const all = B.sequenceT(resource('a', true), resource('b', false), resource('c', true))

void all(() => TE.right('never runs'))().then((result) => {
  assert.deepStrictEqual(result, E.left('b is busy'))
  assert.deepStrictEqual(released.sort(), ['a', 'c'])
})
```

Added in v1.0.0

## sequenceTSeq

Combines brackets into one whose resource is a tuple. It acquires them one
after another, in argument order, and releases them in reverse.

**Signature**

```ts
export declare const sequenceTSeq: SequenceT
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import * as TE from 'fp-ts/TaskEither'

const log: Array<string> = []
const resource = (name: string) =>
  B.Bracket(
    TE.fromIO(() => {
      log.push(`acquire ${name}`)
      return name
    }),
    () =>
      TE.fromIO(() => {
        log.push(`release ${name}`)
      })
  )

const both = B.sequenceTSeq(resource('a'), resource('b'))

void both(([a, b]) => TE.right(a + b))().then((result) => {
  assert.deepStrictEqual(result, E.right('ab'))
  assert.deepStrictEqual(log, ['acquire a', 'acquire b', 'release b', 'release a'])
})
```

Added in v1.0.0

# traversing

## sequenceArray

Equivalent to `ReadonlyArray#sequence(ApplicativePar)`.

**Signature**

```ts
export declare const sequenceArray: <E, A>(as: readonly Bracket<E, A>[]) => Bracket<E, readonly A[]>
```

Added in v1.0.0

## sequenceSeqArray

Equivalent to `ReadonlyArray#sequence(ApplicativeSeq)`.

**Signature**

```ts
export declare const sequenceSeqArray: <E, A>(as: readonly Bracket<E, A>[]) => Bracket<E, readonly A[]>
```

Added in v1.0.0

## traverseArray

Acquires a resource for every element at once and calls `use` with all of
them, in input order. Equivalent to `ReadonlyArray#traverse(ApplicativePar)`.

**Signature**

```ts
export declare const traverseArray: <A, E, B>(
  f: (a: A) => Bracket<E, B>
) => (as: readonly A[]) => Bracket<E, readonly B[]>
```

**Example**

```ts
import { Bracket as B } from 'fp-ts-bracket'
import * as E from 'fp-ts/Either'
import { pipe } from 'fp-ts/function'
import * as TE from 'fp-ts/TaskEither'

const open: Set<number> = new Set()
const port = (n: number) =>
  B.Bracket(
    TE.fromIO(() => {
      open.add(n)
      return n
    }),
    () =>
      TE.fromIO(() => {
        open.delete(n)
      })
  )

const ports = pipe([8080, 8081, 8082], B.traverseArray(port))

void ports((ns) => TE.right(ns.length))().then((result) => {
  assert.deepStrictEqual(result, E.right(3))
  assert.deepStrictEqual(open.size, 0)
})
```

Added in v1.0.0

## traverseReadonlyArrayWithIndex

Acquires every bracket at once and calls `use` with all the resources, in
input order. Equivalent to `ReadonlyArray#traverseWithIndex(ApplicativePar)`.

**Signature**

```ts
export declare const traverseReadonlyArrayWithIndex: <A, E, B>(
  f: (index: number, a: A) => Bracket<E, B>
) => (as: readonly A[]) => Bracket<E, readonly B[]>
```

Added in v1.0.0

## traverseReadonlyNonEmptyArrayWithIndex

Acquires every bracket at once and calls `use` with all the resources, in
input order. Equivalent to `ReadonlyNonEmptyArray#traverseWithIndex(ApplicativePar)`.

**Signature**

```ts
export declare const traverseReadonlyNonEmptyArrayWithIndex: <A, E, B>(
  f: (index: number, a: A) => Bracket<E, B>
) => (as: RNEA.ReadonlyNonEmptyArray<A>) => Bracket<E, RNEA.ReadonlyNonEmptyArray<B>>
```

Added in v1.0.0

## traverseSeqArray

Equivalent to `ReadonlyArray#traverse(ApplicativeSeq)`.

**Signature**

```ts
export declare const traverseSeqArray: <A, E, B>(
  f: (a: A) => Bracket<E, B>
) => (as: readonly A[]) => Bracket<E, readonly B[]>
```

Added in v1.0.0

## traverseSeqReadonlyArrayWithIndex

Acquires the brackets one after another, in input order, and releases them
in reverse. Equivalent to `ReadonlyArray#traverseWithIndex(ApplicativeSeq)`.

**Signature**

```ts
export declare const traverseSeqReadonlyArrayWithIndex: <A, E, B>(
  f: (index: number, a: A) => Bracket<E, B>
) => (as: readonly A[]) => Bracket<E, readonly B[]>
```

Added in v1.0.0

## traverseSeqReadonlyNonEmptyArrayWithIndex

Acquires the brackets one after another, in input order, and releases them
in reverse. Equivalent to `ReadonlyNonEmptyArray#traverseWithIndex(ApplicativeSeq)`.

**Signature**

```ts
export declare const traverseSeqReadonlyNonEmptyArrayWithIndex: <A, E, B>(
  f: (index: number, a: A) => Bracket<E, B>
) => (as: RNEA.ReadonlyNonEmptyArray<A>) => Bracket<E, RNEA.ReadonlyNonEmptyArray<B>>
```

Added in v1.0.0

# type lambdas

## URI

**Signature**

```ts
export declare const URI: 'Bracket'
```

Added in v1.0.0

## URI (type alias)

**Signature**

```ts
export type URI = typeof URI
```

Added in v1.0.0

# utils

## noDispose

**Signature**

```ts
export declare const noDispose: <E>() => TE.TaskEither<E, undefined>
```

Added in v1.0.0

## use

Runs a function with the resource and returns a TaskEither that acquires
it, calls the function and releases it. The function may fail with its own
error type, which joins the bracket's.

**Signature**

```ts
export declare const use: <R, E2, T>(
  f: (resource: R) => TE.TaskEither<E2, T>
) => <E1>(bracket: Bracket<E1, R>) => TE.TaskEither<E2 | E1, T>
```

Added in v1.0.0
