// How combining n resources scales with n, against the built package:
// `npm run bench:scaling` builds it first. Each size is 10 times the one
// before, so for a linear operation each row takes about 10 times as long.
// A size that fails, say by overflowing the stack, shows the error instead.
import * as RA from "fp-ts/lib/ReadonlyArray.js";
import * as TE from "fp-ts/lib/TaskEither.js";
import { pipe } from "fp-ts/lib/function.js";
import { Bracket as B } from "fp-ts-bracket";

const resource = B.Bracket(TE.right(1), () => TE.right(undefined));
const use = (rs) => TE.right(rs);

async function median(run, times = 5) {
  const ms = [];
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    const result = await run();
    ms.push(performance.now() - start);
    if (result._tag !== "Right") {
      throw new Error(`failed: ${JSON.stringify(result)}`);
    }
  }
  ms.sort((a, b) => a - b);
  return ms[Math.floor(times / 2)];
}

async function table(title, sizes, build) {
  console.log(`\n${title}`);
  let previous;
  for (const n of sizes) {
    const brackets = Array.from({ length: n }, () => resource);
    let line;
    try {
      const ms = await median(() => build(brackets)(use)());
      const ratio =
        previous === undefined ? "" : `  x${(ms / previous).toFixed(1)}`;
      line = `${ms.toFixed(1).padStart(8)} ms${ratio}`;
      previous = ms;
    } catch (error) {
      line = `   fails: ${error instanceof Error ? error.message : String(error)}`;
      previous = undefined;
    }
    console.log(`  n = ${String(n).padStart(7)}  ${line}`);
  }
}

const sizes = [1_000, 10_000, 100_000];

// a sum, so that each level holds one number rather than a growing array
const add = (n) => (x) => n + x;

await table("sequenceArray", sizes, B.sequenceArray);
await table("sequenceSeqArray", sizes, B.sequenceSeqArray);
await table("nested ap, in parallel", sizes, (brackets) =>
  brackets.reduce(
    (acc, b) => B.ApplyPar.ap(B.Functor.map(acc, add), b),
    B.of(0),
  ),
);
await table("nested ap, in sequence", sizes, (brackets) =>
  brackets.reduce(
    (acc, b) => B.ApplySeq.ap(B.Functor.map(acc, add), b),
    B.of(0),
  ),
);
await table("flatMap chain", sizes, (brackets) =>
  brackets.reduce(
    (acc, b) =>
      pipe(
        acc,
        B.flatMap((sum) => pipe(b, B.map(add(sum)))),
      ),
    B.of(0),
  ),
);
await table("map chain", sizes, (brackets) =>
  brackets.reduce((acc) => pipe(acc, B.map(add(1))), resource),
);

// fp-ts's RA.traverse appends to a copy of the array at every level, which
// is quadratic in time, and a parallel bracket keeps every level's array
// until it releases, which is quadratic in memory: 100,000 would need 40 GB.
// traverseArray and traverseSeqArray are linear.
const smaller = [1_000, 10_000, 20_000];
await table(
  "RA.traverse(ApplicativePar)",
  smaller,
  RA.traverse(B.ApplicativePar)((b) => b),
);
await table(
  "RA.traverse(ApplicativeSeq)",
  smaller,
  RA.traverse(B.ApplicativeSeq)((b) => b),
);
