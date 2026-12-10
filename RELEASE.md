fp-ts-bracket 1.0.1 fixes a resource leak: a bracket skipped its release when
a value passing through it was a proxy that throws when inspected, such as a
revoked proxy. Nothing else changes, and upgrading from 1.0.0 needs no code
changes. If none of your values are proxies, 1.0.0 never leaked for you.

## Fixes

- **Every resource is released, whatever values pass through.** In 1.0.0, if
  `use` returned a revoked proxy, as a Left or a Right, the bracket rejected
  with a `TypeError` ("Cannot perform 'getPrototypeOf' on a proxy that has
  been revoked") and never released its resource. In a parallel group, such
  as `sequenceArray` or `sequenceT`, every resource stayed open. Brackets
  combined in sequence, such as `sequenceSeqArray`, `flatMap` or `Do`,
  skipped releases the same way when `use`, a later acquisition or a later
  release failed with such a value. `mapError` rejected too, instead of
  mapping such an error or passing it through from `use`. Any proxy whose
  `getPrototypeOf` trap throws had the same effect.

  Now the library tells its own internal values apart from yours without
  running any of your code. These values come back to you untouched, and
  every resource is released. The benchmarks show no measurable cost.

**Full changelog:**
https://github.com/velocityzen/fp-ts-bracket/compare/1.0.0...1.0.1
