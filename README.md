# Bracket Monad for fp-ts

[![NPM Version](https://img.shields.io/npm/v/fp-ts-bracket.svg?style=flat-square)](https://www.npmjs.com/package/fp-ts-bracket)
[![NPM Downloads](https://img.shields.io/npm/dt/fp-ts-bracket.svg?style=flat-square)](https://www.npmjs.com/package/fp-ts-bracket)

[fp-ts](https://gcanti.github.io/fp-ts) instances and combinators for
brackets: resources with a way to acquire them and a way to release them.
Combine brackets in parallel or in sequence, hand them a function that uses
the resources, and every resource is released however that ends, whether it
fails, throws or rejects.

**Upgrading from 0.3?** 1.0.0 releases resources when something throws,
calls `use` from `of` on every run, starts parallel acquisitions in argument
order and joins error types. The
[upgrade guide](https://github.com/velocityzen/fp-ts-bracket/blob/main/UPGRADING.md)
lists every change and what to do about it.

## Installation

```
npm install fp-ts fp-ts-bracket
```

It needs Node.js 22 or later. `fp-ts` 2.16 or later is a peer dependency. Make sure to always have a single version of `fp-ts` installed in your project. Multiple versions are known to cause `tsc` to hang during compilation. You can check the versions currently installed using `npm ls fp-ts` (make sure there's a single version and all the others are marked as `deduped`).

Import the whole library, or the module on its own (ESM or CommonJS):

```ts
import { Bracket as B } from "fp-ts-bracket";
// or
import * as B from "fp-ts-bracket/Bracket";
```

The module path `fp-ts-bracket/Bracket` needs TypeScript's `moduleResolution`
set to `node16`, `nodenext` or `bundler`. With the older `node` setting,
import from the package root.

# Usage

A `Bracket<E, R>` is a resource of type `R`: how to acquire it and how to
release it, either of which can fail with `E`. Combine brackets, then hand the
result a function that uses the resources. You get back a `TaskEither` that
acquires them, runs the function and releases them, whatever happens.

```ts
import { open } from "node:fs/promises";
import * as E from "fp-ts/Either";
import { pipe } from "fp-ts/function";
import * as TE from "fp-ts/TaskEither";
import { Bracket as B } from "fp-ts-bracket";

const file = (path: string, flags: string) =>
  B.Bracket(
    TE.tryCatch(() => open(path, flags), E.toError),
    (handle) => TE.tryCatch(() => handle.close(), E.toError),
  );

// both files are opened at once, and both are closed however the copy ends
const copy = pipe(
  B.sequenceT(file("in.txt", "r"), file("out.txt", "w")),
  B.use(([input, output]) =>
    TE.tryCatch(async () => {
      await output.writeFile(await input.readFile());
    }, E.toError),
  ),
);

const result = await copy(); // Either<Error, void>
```

# How brackets behave

- **Nothing runs until the TaskEither does**, and every run acquires and
  releases again.
- **In parallel or in order.** `ap`, `apFirst`, `apSecond`, `apS`,
  `sequenceT`, `sequenceS`, `sequenceArray` and the `traverse*` functions
  start every acquisition at once, in argument order. Their `Seq` versions (`apFirstSeq`,
  `sequenceTSeq`, `traverseSeqArray` and so on), `flatMap` and `bind` acquire
  one after another, each inside the one before.
- **Release order.** Resources acquired one after another are released in
  reverse, the last acquired first. Resources acquired at once are released
  together, as soon as the outcome is known.
- **A failed acquisition** skips `use`. Everything acquired so far is
  released. In parallel, the other acquisitions still finish and are then
  released.
- **Errors.** A failed acquisition or release takes the place of what `use`
  returned. When several fail, the result is the error of the first one in
  argument order, both in parallel and in sequence.
- **Releases that need the outcome**, to commit or roll back a transaction
  or to keep the error of `use` over their own, come from `BracketExit`,
  whose release also gets how `use` ended. It sees a Right only when `use`
  returned one and nothing inside the resource failed: if `use` threw, it
  sees the defect, and if `use` never ran because another acquisition
  failed, it sees a failure.
- **Recovering.** `mapError` maps the bracket's own errors and leaves those
  of `use` alone. `orElse` acquires a fallback when the acquisition fails.
- **Error types join.** `flatMap`, `ap`, `sequenceT` and the rest return a
  `Bracket<E1 | E2, …>`, and `use` adds the error type of the function.
- **Throws and rejections** in `acquire`, `use`, `release` or a `map` or
  `flatMap` callback still release every resource, and then the TaskEither
  rejects with the original error. If several throw, the defect of `use` wins;
  after that, parallel combinators keep the first by argument order and
  sequential ones the innermost, as nesting does.
- **Any depth.** Brackets nested through `ap`, `flatMap`, `map`, `mapError`
  or `orElse`, even hundreds of thousands deep, keep the stack flat: past a
  fixed depth, the next one starts on a fresh microtask. For many resources,
  prefer `traverseArray` and `traverseSeqArray` over
  `RA.traverse(B.ApplicativePar)`: they make one flat group, where fp-ts nests
  one per element and copies the array at each, which is quadratic.

# Documentation

**Disclaimer**. Teaching functional programming is out of scope of this project, so the documentation assumes you already know what FP is.

**Disclaimer**. Based on [fp-ts-bootstrap](https://github.com/Avaq/fp-ts-bootstrap)

- [API reference](https://velocityzen.github.io/fp-ts-bracket/), generated
  from the source with `npm run docs` by
  [fp-ts-docs](https://github.com/velocityzen/fp-ts-docs), which also
  type-checks and runs every example.
- [Upgrading from 0.3](https://github.com/velocityzen/fp-ts-bracket/blob/main/UPGRADING.md),
  with every change in 1.0.0 and what to do about it.
- [fp-ts docs](https://gcanti.github.io/fp-ts)
- [ecosystem](https://gcanti.github.io/fp-ts/ecosystem/)

# License

The MIT License (MIT)
