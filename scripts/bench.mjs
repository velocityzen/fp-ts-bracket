// Throughput benchmarks against the built package: `npm run bench` builds it
// first. A group's first case is its baseline, the same work written by hand
// with async functions and try/finally, and the table shows each case's
// median time and allocation per unit (a run, or a resource), and its time
// relative to that baseline.
//
//   npm run bench -- [--filter <regex>] [--quick] [--save <file>] [--compare <file>]
//
// --filter   only cases whose "group / name" matches
// --quick    fewer samples, for a fast look
// --save     write the results as JSON
// --compare  show each case's change against results saved earlier
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { parseArgs } from "node:util";
import { getHeapStatistics } from "node:v8";
import * as E from "fp-ts/lib/Either.js";
import * as RA from "fp-ts/lib/ReadonlyArray.js";
import * as TE from "fp-ts/lib/TaskEither.js";
import { pipe } from "fp-ts/lib/function.js";
import { Bracket as B } from "fp-ts-bracket";

const { values: args } = parseArgs({
  options: {
    filter: { type: "string" },
    quick: { type: "boolean", default: false },
    save: { type: "string" },
    compare: { type: "string" },
  },
});

// ---------------------------------------------------------------------------
// resources: acquiring and releasing them costs a resolved promise each, so
// what is measured is the library's own work

const acquire = TE.right(1);
const release = () => TE.right(undefined);
const resource = B.Bracket(acquire, release);
const exitResource = B.BracketExit(acquire, release);
const use = (r) => TE.right(r);

const nativeAcquire = () => Promise.resolve(1);
const nativeRelease = () => Promise.resolve(undefined);

/** a bracket that acquires and releases by hand */
async function nativeOne() {
  const r = await nativeAcquire();
  try {
    return E.right(await Promise.resolve(r));
  } finally {
    await nativeRelease(r);
  }
}

/** n resources at once, released after use whatever happens */
async function nativePar(n) {
  const settled = await Promise.allSettled(
    Array.from({ length: n }, nativeAcquire),
  );
  try {
    return E.right(settled.map((s) => s.value));
  } finally {
    await Promise.all(settled.map((s) => nativeRelease(s.value)));
  }
}

/** n resources one after another, released in reverse */
async function nativeSeq(n, i = 0, acc = []) {
  if (i === n) {
    return E.right(acc);
  }
  const r = await nativeAcquire();
  try {
    return await nativeSeq(n, i + 1, [...acc, r]);
  } finally {
    await nativeRelease(r);
  }
}

const run = (bracket) => bracket(use)();
const repeat = async (times, f) => {
  for (let i = 0; i < times; i++) {
    await f();
  }
};

const RUNS = 10_000;
const ten = Array.from({ length: 10 }, () => resource);
const big = Array.from({ length: 10_000 }, () => resource);

// ---------------------------------------------------------------------------
// cases: n is the number of units each case's timing is divided by

const groups = [
  {
    group: "one resource, per run",
    n: RUNS,
    cases: [
      ["async/try/finally", () => repeat(RUNS, nativeOne)],
      [
        "TE.bracket",
        () =>
          repeat(RUNS, () =>
            TE.bracket(acquire, (r) => TE.right(r), release)(),
          ),
      ],
      ["Bracket", () => repeat(RUNS, () => run(resource))],
      ["BracketExit", () => repeat(RUNS, () => run(exitResource))],
      ["of", () => repeat(RUNS, () => run(B.of(1)))],
      [
        "fromTaskEither",
        () => repeat(RUNS, () => run(B.fromTaskEither(acquire))),
      ],
    ],
  },
  {
    group: "ten resources in parallel, per run",
    n: RUNS / 10,
    cases: [
      [
        "Promise.allSettled/finally",
        () => repeat(RUNS / 10, () => nativePar(10)),
      ],
      [
        "sequenceArray",
        () => repeat(RUNS / 10, () => run(B.sequenceArray(ten))),
      ],
      [
        "traverseArray",
        () => repeat(RUNS / 10, () => run(B.traverseArray((b) => b)(ten))),
      ],
      ["sequenceT", () => repeat(RUNS / 10, () => run(B.sequenceT(...ten)))],
      [
        "RA.traverse(ApplicativePar), nested ap",
        () =>
          repeat(RUNS / 10, () =>
            run(RA.traverse(B.ApplicativePar)((b) => b)(ten)),
          ),
      ],
    ],
  },
  {
    group: "ten resources in sequence, per run",
    n: RUNS / 10,
    cases: [
      [
        "nested async/try/finally",
        () => repeat(RUNS / 10, () => nativeSeq(10)),
      ],
      [
        "sequenceSeqArray",
        () => repeat(RUNS / 10, () => run(B.sequenceSeqArray(ten))),
      ],
      [
        "traverseSeqArray",
        () => repeat(RUNS / 10, () => run(B.traverseSeqArray((b) => b)(ten))),
      ],
      [
        "sequenceTSeq",
        () => repeat(RUNS / 10, () => run(B.sequenceTSeq(...ten))),
      ],
      [
        "RA.traverse(ApplicativeSeq), nested ap",
        () =>
          repeat(RUNS / 10, () =>
            run(RA.traverse(B.ApplicativeSeq)((b) => b)(ten)),
          ),
      ],
      [
        "flatMap chain",
        () =>
          repeat(RUNS / 10, () =>
            run(
              ten.reduce(
                (acc, b) =>
                  pipe(
                    acc,
                    B.flatMap((xs) =>
                      pipe(
                        b,
                        B.map((x) => [...xs, x]),
                      ),
                    ),
                  ),
                B.of([]),
              ),
            ),
          ),
      ],
    ],
  },
  {
    group: "10,000 resources, per resource",
    n: big.length,
    cases: [
      ["Promise.allSettled/finally", () => nativePar(big.length)],
      ["sequenceArray", () => run(B.sequenceArray(big))],
      ["sequenceSeqArray", () => run(B.sequenceSeqArray(big))],
    ],
  },
  {
    group: "combinators on one resource, per run",
    n: RUNS,
    cases: [
      ["Bracket", () => repeat(RUNS, () => run(resource))],
      [
        "map",
        () =>
          repeat(RUNS, () =>
            run(
              pipe(
                resource,
                B.map((x) => x + 1),
              ),
            ),
          ),
      ],
      [
        "flatMap of",
        () =>
          repeat(RUNS, () =>
            run(
              pipe(
                resource,
                B.flatMap((x) => B.of(x)),
              ),
            ),
          ),
      ],
      [
        "flatMapTaskEither",
        () =>
          repeat(RUNS, () =>
            run(
              pipe(
                resource,
                B.flatMapTaskEither((x) => TE.right(x)),
              ),
            ),
          ),
      ],
      [
        "mapError",
        () =>
          repeat(RUNS, () =>
            run(
              pipe(
                resource,
                B.mapError((e) => e),
              ),
            ),
          ),
      ],
      [
        "orElse",
        () =>
          repeat(RUNS, () =>
            run(
              pipe(
                resource,
                B.orElse(() => resource),
              ),
            ),
          ),
      ],
      [
        "Do, bind, apS",
        () =>
          repeat(RUNS, () =>
            run(
              pipe(
                B.Do,
                B.bind("a", () => resource),
                B.apS("b", resource),
              ),
            ),
          ),
      ],
    ],
  },
];

// ---------------------------------------------------------------------------
// harness

const gc = globalThis.gc ?? (() => {});
const allocated = () => getHeapStatistics().total_allocated_bytes;
const minSamples = args.quick ? 3 : 7;
const maxSamples = args.quick ? 5 : 40;
const sampleBudgetMs = args.quick ? 300 : 1_500;

function median(sorted) {
  return sorted[Math.floor(sorted.length / 2)];
}

async function measure(work, n) {
  // warm up until the JIT settles a little
  const warmupEnd = performance.now() + (args.quick ? 100 : 400);
  do {
    await work();
  } while (performance.now() < warmupEnd);

  const times = [];
  const bytes = [];
  const budgetEnd = performance.now() + sampleBudgetMs;
  while (
    times.length < minSamples ||
    (times.length < maxSamples && performance.now() < budgetEnd)
  ) {
    gc();
    const before = allocated();
    const start = performance.now();
    await work();
    times.push(((performance.now() - start) * 1e6) / n);
    bytes.push((allocated() - before) / n);
  }

  times.sort((a, b) => a - b);
  bytes.sort((a, b) => a - b);
  const q1 = times[Math.floor(times.length / 4)];
  const q3 = times[Math.floor((times.length * 3) / 4)];
  return {
    nsPerUnit: median(times),
    spread: (q3 - q1) / median(times),
    bytesPerUnit: median(bytes),
    samples: times.length,
  };
}

const filter = args.filter ? new RegExp(args.filter, "i") : undefined;
const previous = args.compare
  ? JSON.parse(readFileSync(args.compare, "utf8"))
  : {};
const results = {};

const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

const load = loadavg()[0];
const cores = availableParallelism();
if (load > cores / 2) {
  console.log(
    `(load average ${load.toFixed(0)} on ${cores} cores: expect noisy numbers)`,
  );
}
if (!globalThis.gc) {
  console.log("(run with --expose-gc for steadier numbers)");
}

for (const { group, n, cases } of groups) {
  const matches = (name) => !filter || filter.test(`${group} / ${name}`);
  if (!cases.some(([name]) => matches(name))) {
    continue;
  }
  // the baseline always runs, so the ratios have something to compare with
  const selected = cases.filter(([name], i) => i === 0 || matches(name));

  console.log(`\n${group} (n = ${n.toLocaleString("en")})`);
  let baseline;
  for (const [name, work] of selected) {
    const r = await measure(work, n);
    const key = `${group} / ${name}`;
    results[key] = r;
    baseline ??= r.nsPerUnit;

    const before = previous[key];
    const change = before
      ? `  ${lpad(
          `${r.nsPerUnit >= before.nsPerUnit ? "+" : ""}${(
            ((r.nsPerUnit - before.nsPerUnit) / before.nsPerUnit) *
            100
          ).toFixed(0)}%`,
          5,
        )} vs saved`
      : "";
    console.log(
      `  ${pad(name, 42)} ${lpad(r.nsPerUnit.toFixed(0), 8)} ns ` +
        `${lpad(`±${(r.spread * 100).toFixed(0)}%`, 5)}  ` +
        `${lpad((r.nsPerUnit / baseline).toFixed(2), 6)}x  ` +
        `${lpad(Math.round(r.bytesPerUnit), 7)} B${change}`,
    );
  }
}

if (args.save) {
  writeFileSync(args.save, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`\nsaved to ${args.save}`);
}
