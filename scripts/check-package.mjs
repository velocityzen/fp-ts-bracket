// Loads every public entry point of the built package the way a consumer
// would: through the exports map, with Node's own ESM and CommonJS loaders.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const entries = [
  "fp-ts-bracket",
  "fp-ts-bracket/Bracket",
  "fp-ts-bracket/build/cjs/Bracket",
];

for (const entry of entries) {
  const esm = await import(entry);
  const cjs = require(entry);
  if (Object.keys(esm).length === 0 || Object.keys(cjs).length === 0) {
    throw new Error(`${entry} loaded with no exports`);
  }
}

// a bracket through each build, end to end: acquire, use, dispose
for (const { Bracket: B } of [
  await import("fp-ts-bracket"),
  require("fp-ts-bracket"),
]) {
  const log = [];
  const resource = (name) =>
    B.Bracket(
      async () => {
        log.push(`acquire ${name}`);
        return { _tag: "Right", right: name };
      },
      () => async () => {
        log.push(`dispose ${name}`);
        return { _tag: "Right", right: undefined };
      },
    );

  const result = await B.sequenceTSeq(
    resource("a"),
    resource("b"),
  )(([a, b]) => async () => ({ _tag: "Right", right: a + b }))();

  const expected = ["acquire a", "acquire b", "dispose b", "dispose a"];
  if (
    result._tag !== "Right" ||
    result.right !== "ab" ||
    JSON.stringify(log) !== JSON.stringify(expected)
  ) {
    throw new Error(`unexpected run ${JSON.stringify({ result, log })}`);
  }
}

console.log(`loaded ${entries.length} entry points with import and require`);
