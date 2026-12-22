// Checks that brackets leave nothing on the heap once they have settled,
// against the built package: `npm run bench:memory` builds it first.
//
//   npm run bench:memory -- [--filter <regex>]
//
// --filter  only pairs whose "bracket / ending" matches
//
// Every combinator runs with every way a run can end. Each pair runs in
// batches, with a full garbage collection after each one, and the table shows
// how many bytes the heap keeps per run: the slope of the heap's size over the
// batches. Whatever a run acquires, returns or throws is a new object, so one
// that is kept shows up. A pair that keeps a little more than LIMIT bytes per
// run is measured again over more batches, which shrinks noise but not a leak.
//
// It runs without V8's optimizing compilers. The code they compile can hold
// on to old values and drop them later, and that drop can hide a leak. What a
// bracket keeps doesn't depend on them.
//
// Exits with 1 if a pair leaks, and with 2 if nothing can be said: a leak
// planted on purpose went unseen, or there is no garbage collector to call.
import { setImmediate as nextTurn } from "node:timers/promises";
import { parseArgs } from "node:util";
import * as E from "fp-ts/lib/Either.js";
import * as RA from "fp-ts/lib/ReadonlyArray.js";
import * as TE from "fp-ts/lib/TaskEither.js";
import { pipe } from "fp-ts/lib/function.js";
import { Bracket as B } from "fp-ts-bracket";

const { values: args } = parseArgs({
  options: {
    filter: { type: "string" },
  },
});

const gc = globalThis.gc;
if (!gc) {
  console.error("run with --expose-gc, as `npm run bench:memory` does");
  process.exit(2);
}

/** Bytes per run. The smallest leak, one array slot per run, is 8. */
const LIMIT = 4;
const BATCHES = 8;
const RUNS = 1_000;
/**
 * How many batches a pair is measured over again. More batches, not bigger
 * ones: a WeakSet drops its entries but keeps its table, which is as big as
 * the biggest batch made it, so a bigger batch makes the jump bigger too.
 */
const RECHECK_BATCHES = 40;
/** Bytes per run that are far beyond noise, and need no second measurement. */
const OBVIOUS = 100;

// ---------------------------------------------------------------------------
// endings: how the last resource of a bracket, or its `use`, behaves, and how
// the run settles because of it

const value = () => ({ value: 1 });
const failure = () => ({ failure: 1 });

const ok = {
  acquire: () => Promise.resolve(E.right(value())),
  release: () => () => Promise.resolve(E.right(undefined)),
  use: (r) => () => Promise.resolve(E.right([r])),
  settles: "Right",
};
const left = () => Promise.resolve(E.left(failure()));
const throws = () => {
  throw failure();
};
const rejects = () => Promise.reject(failure());

const endings = {
  success: ok,
  "acquire fails": { ...ok, acquire: left, settles: "Left" },
  "acquire throws": { ...ok, acquire: throws, settles: "Defect" },
  "use fails": { ...ok, use: () => left, settles: "Left" },
  "use throws": { ...ok, use: throws, settles: "Defect" },
  "use rejects": { ...ok, use: () => rejects, settles: "Defect" },
  "release fails": { ...ok, release: () => left, settles: "Left" },
  "release throws": { ...ok, release: throws, settles: "Defect" },
};

// ---------------------------------------------------------------------------
// brackets: `good` always succeeds and `last` behaves as the ending says, so
// a group also has resources to release when its last one fails

const good = B.Bracket(ok.acquire, ok.release);
const several = (last) => [good, good, good, good, last];
// past the depth where brackets move to a fresh stack
const DEEP = 200;

const brackets = {
  Bracket: (last) => last,
  map: (last) =>
    pipe(
      last,
      B.map((r) => [r]),
    ),
  flatMap: (last) =>
    pipe(
      good,
      B.flatMap(() => last),
    ),
  flatMapTaskEither: (last) =>
    pipe(
      last,
      B.flatMapTaskEither((r) => TE.right([r])),
    ),
  mapError: (last) =>
    pipe(
      last,
      B.mapError((e) => [e]),
    ),
  orElse: (last) =>
    pipe(
      last,
      B.orElse(() => last),
    ),
  "Do, bind, apS": (last) =>
    pipe(
      B.Do,
      B.bind("a", () => good),
      B.apS("b", last),
    ),
  sequenceT: (last) => B.sequenceT(...several(last)),
  sequenceTSeq: (last) => B.sequenceTSeq(...several(last)),
  sequenceArray: (last) => B.sequenceArray(several(last)),
  sequenceSeqArray: (last) => B.sequenceSeqArray(several(last)),
  "RA.traverse(ApplicativePar)": (last) =>
    RA.traverse(B.ApplicativePar)((b) => b)(several(last)),
  "RA.traverse(ApplicativeSeq)": (last) =>
    RA.traverse(B.ApplicativeSeq)((b) => b)(several(last)),
  [`${DEEP} nested`]: (last) =>
    Array.from({ length: DEEP }).reduce(
      (acc) =>
        pipe(
          acc,
          B.map((r) => r),
        ),
      last,
    ),
};

// ---------------------------------------------------------------------------
// harness

const tagOf = (result) => result._tag;
const defect = () => "Defect";

/** The heap's size once everything that can be collected is. */
async function heapUsed() {
  // let pending callbacks finish and drop what they hold
  await nextTurn();
  gc();
  return process.memoryUsage().heapUsed;
}

/**
 * The median of the slopes between every two points, which one jump of the
 * heap, from a table that grows for example, moves less than it moves a mean.
 */
function slope(sizes) {
  const slopes = [];
  for (let i = 0; i < sizes.length; i++) {
    for (let j = i + 1; j < sizes.length; j++) {
      slopes.push((sizes[j] - sizes[i]) / (j - i));
    }
  }
  slopes.sort((a, b) => a - b);
  return slopes[Math.floor(slopes.length / 2)];
}

/** How many bytes the heap keeps per call of `run`. */
async function keptPerRun(run, batches) {
  // allocated up front, so that measuring doesn't grow the heap
  const sizes = new Float64Array(batches);
  // the first batches fill V8's caches
  for (let batch = -2; batch < batches; batch++) {
    for (let i = 0; i < RUNS; i++) {
      await run();
    }
    const size = await heapUsed();
    if (batch >= 0) {
      sizes[batch] = size;
    }
  }
  return slope(sizes) / RUNS;
}

/**
 * `keptPerRun`, measured again if it is over the limit but could be noise. A
 * big leak is not, and many batches of it could fill the heap.
 */
async function check(run) {
  const kept = await keptPerRun(run, BATCHES);
  return kept > LIMIT && kept < OBVIOUS
    ? keptPerRun(run, RECHECK_BATCHES)
    : kept;
}

// A check that can't fail shows nothing, so first it has to find the smallest
// leak there is: one number per run, in an array that is never emptied.
const leaked = [];
const control = await check(async () => {
  leaked.push(1);
});
if (control <= LIMIT) {
  console.error(
    `a planted leak of 8 B per run measured ${control.toFixed(1)} B: ` +
      "this check can't be trusted here",
  );
  process.exit(2);
}
leaked.length = 0;

const filter = args.filter ? new RegExp(args.filter, "i") : undefined;
const nameWidth = Math.max(...Object.keys(brackets).map((s) => s.length));
const columns = Object.keys(endings);
// adding 0 turns -0 into 0
const show = (bytes) => (Math.round(bytes * 10) / 10 + 0).toFixed(1);
const cell = (s, i) => String(s).padStart(columns[i].length + 2);

console.log(
  `bytes kept per run, limit ${LIMIT} ` +
    `(planted leak of 8: ${control.toFixed(1)})\n`,
);
console.log(" ".repeat(nameWidth) + columns.map(cell).join(""));

let measured = 0;
const leaks = [];
for (const [name, build] of Object.entries(brackets)) {
  const cells = [];
  for (const [ending, { acquire, release, use, settles }] of Object.entries(
    endings,
  )) {
    const pair = `${name} / ${ending}`;
    if (filter && !filter.test(pair)) {
      cells.push("");
      continue;
    }

    // built anew on every run, like a bracket made inside a function
    const run = () =>
      build(B.Bracket(acquire, release))(use)().then(tagOf, defect);

    const settled = await run();
    if (settled !== settles) {
      throw new Error(`${pair} settled as ${settled}, expected ${settles}`);
    }

    const kept = await check(run);
    measured += 1;
    cells.push(show(kept));
    if (kept > LIMIT) {
      leaks.push(`${pair}: ${kept.toFixed(1)} B per run`);
    }
  }
  if (cells.some((c) => c !== "")) {
    console.log(name.padEnd(nameWidth) + cells.map(cell).join(""));
  }
}

if (measured === 0) {
  console.error(`\nno pair matches ${args.filter}`);
  process.exit(2);
}
if (leaks.length > 0) {
  console.error(
    `\n${leaks.length} of ${measured} pairs leak:\n  ${leaks.join("\n  ")}`,
  );
  process.exit(1);
}
console.log(`\nno leaks in ${measured} pairs`);
