import * as gs from "@hegeldev/hegel/generators";
import * as E from "fp-ts/lib/Either";
import { pipe } from "fp-ts/lib/function";
import * as RA from "fp-ts/lib/ReadonlyArray";
import * as B from "../../lib/Bracket";
import {
  acquireOn,
  type Chaos,
  type DefectShape,
  describeDefect,
  type LeafSpec,
  leafSpecs,
  raise,
  type Settled,
  type UseSpec,
} from "./support";

/**
 * Random bracket plans, how to build them with the library, and a reference
 * model of what running one must do (MM-1160).
 *
 * The model is a synchronous interpreter that says, for a plan and a `use`,
 * which resources are acquired and released, what every `BracketExit` release
 * sees, and how the run ends. It states the rules directly:
 *
 * - a resource is acquired before the ones after it in a sequence, and
 *   released after them
 * - a failed release replaces the result of `use`, unless `use` threw
 * - in parallel, the defect of `use` wins, then the first own defect by input
 *   order, then the first own Left, then the result of `use`
 * - a release sees a Right exit only if `use` returned a Right and nothing
 *   inside the resource failed
 */

// -------------------------------------------------------------------------------------
// plans
// -------------------------------------------------------------------------------------

export type ParVia =
  | "sequenceArray"
  | "traverseArray"
  | "traverseWithIndex"
  | "sequenceT"
  | "sequenceS"
  | "nestedAp";

export type SeqVia =
  | "sequenceSeqArray"
  | "traverseSeqArray"
  | "traverseSeqWithIndex"
  | "sequenceTSeq"
  | "sequenceSSeq"
  | "nestedAp";

/** What a callback does: return, or throw a defect of the given shape. */
export type Callback = "returns" | DefectShape;

export type Plan =
  | { readonly kind: "leaf"; readonly spec: LeafSpec }
  | {
      readonly kind: "par";
      readonly via: ParVia;
      readonly children: ReadonlyArray<Plan>;
    }
  | {
      readonly kind: "seq";
      readonly via: SeqVia;
      readonly children: ReadonlyArray<Plan>;
    }
  | { readonly kind: "map"; readonly callback: Callback; readonly child: Plan }
  | {
      readonly kind: "flatMap";
      readonly callback: Callback;
      readonly parent: Plan;
      readonly child: Plan;
    }
  | {
      readonly kind: "mapError";
      readonly callback: Callback;
      readonly child: Plan;
    }
  | {
      readonly kind: "orElse";
      readonly callback: Callback;
      readonly child: Plan;
      readonly fallback: Plan;
    };

export const parVias: ReadonlyArray<ParVia> = [
  "sequenceArray",
  "traverseArray",
  "traverseWithIndex",
  "sequenceT",
  "sequenceS",
  "nestedAp",
];

export const seqVias: ReadonlyArray<SeqVia> = [
  "sequenceSeqArray",
  "traverseSeqArray",
  "traverseSeqWithIndex",
  "sequenceTSeq",
  "sequenceSSeq",
  "nestedAp",
];

/** Callbacks return, and throw more often as chaos grows. */
export const callbacks = (chaos: Chaos) =>
  gs.sampledFrom<Callback>([
    ...Array<Callback>([1, 16, 5, 2][chaos]).fill("returns"),
    ...(chaos === 0
      ? []
      : (["error", "string", "object", "null", "undefined"] as const)),
  ]);

const planGenerators = new Map<string, gs.PrintableGenerator<Plan>>();

/**
 * Plans of up to `maxLeaves` leaves, nested up to `maxDepth` deep, whose
 * leaves and callbacks fail as often as `chaos` says.
 */
export function plans(
  chaos: Chaos,
  { maxDepth = 5, maxLeaves = 16 } = {},
): gs.PrintableGenerator<Plan> {
  const key = `${String(chaos)}/${String(maxDepth)}/${String(maxLeaves)}`;
  const cached = planGenerators.get(key);
  if (cached !== undefined) {
    return cached;
  }

  const leaf = gs.record<Plan & { kind: "leaf" }>({
    kind: gs.just("leaf"),
    spec: leafSpecs(chaos),
  });

  const generator = gs.recursive<Plan>(
    leaf,
    (children) =>
      gs.oneOf<Plan>(
        gs.record<Plan & { kind: "par" }>({
          kind: gs.just("par"),
          via: gs.sampledFrom(parVias),
          children: gs.arrays(children, { maxSize: 5 }),
        }),
        gs.record<Plan & { kind: "seq" }>({
          kind: gs.just("seq"),
          via: gs.sampledFrom(seqVias),
          children: gs.arrays(children, { maxSize: 5 }),
        }),
        gs.record<Plan & { kind: "map" }>({
          kind: gs.just("map"),
          callback: callbacks(chaos),
          child: children,
        }),
        gs.record<Plan & { kind: "flatMap" }>({
          kind: gs.just("flatMap"),
          callback: callbacks(chaos),
          parent: children,
          child: children,
        }),
        gs.record<Plan & { kind: "mapError" }>({
          kind: gs.just("mapError"),
          callback: callbacks(chaos),
          child: children,
        }),
        gs.record<Plan & { kind: "orElse" }>({
          kind: gs.just("orElse"),
          callback: callbacks(chaos),
          child: children,
          fallback: children,
        }),
      ),
    { maxDepth, maxLeaves },
  );

  planGenerators.set(key, generator);
  return generator;
}

/** A plan whose every node has a unique name, in preorder. */
export type Node =
  | { readonly kind: "leaf"; readonly name: string; readonly spec: LeafSpec }
  | {
      readonly kind: "par";
      readonly name: string;
      readonly via: ParVia;
      readonly children: ReadonlyArray<Node>;
    }
  | {
      readonly kind: "seq";
      readonly name: string;
      readonly via: SeqVia;
      readonly children: ReadonlyArray<Node>;
    }
  | {
      readonly kind: "map";
      readonly name: string;
      readonly callback: Callback;
      readonly child: Node;
    }
  | {
      readonly kind: "flatMap";
      readonly name: string;
      readonly callback: Callback;
      readonly parent: Node;
      readonly child: Node;
    }
  | {
      readonly kind: "mapError";
      readonly name: string;
      readonly callback: Callback;
      readonly child: Node;
    }
  | {
      readonly kind: "orElse";
      readonly name: string;
      readonly callback: Callback;
      readonly child: Node;
      readonly fallback: Node;
    };

export function label(plan: Plan, prefix = "n"): Node {
  let next = 0;
  const go = (p: Plan): Node => {
    const name = `${prefix}${String(next++)}`;
    switch (p.kind) {
      case "leaf":
        return { ...p, name };
      case "par":
      case "seq":
        return { ...p, name, children: p.children.map(go) };
      case "map":
      case "mapError":
        return { ...p, name, child: go(p.child) };
      case "flatMap": {
        const parent = go(p.parent);
        return { ...p, name, parent, child: go(p.child) };
      }
      case "orElse": {
        const child = go(p.child);
        return { ...p, name, child, fallback: go(p.fallback) };
      }
    }
  };
  return go(plan);
}

// -------------------------------------------------------------------------------------
// the library
// -------------------------------------------------------------------------------------

type AnyBracket = B.Bracket<string, unknown>;
type Brackets = Array<AnyBracket>;

const call = (callback: Callback, message: string): void => {
  if (callback !== "returns") {
    raise(callback, message);
  }
};

const keyed = (brackets: Brackets): Record<string, AnyBracket> =>
  Object.fromEntries(brackets.map((b, i) => [`k${String(i)}`, b]));

const values = (record: Record<string, unknown>) =>
  Object.keys(record)
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    .map((k) => record[k]);

const nonEmpty = (brackets: Brackets) =>
  brackets as [AnyBracket, ...Array<AnyBracket>];

function par(via: ParVia, bs: Brackets): B.Bracket<string, unknown> {
  if (bs.length === 0 && via !== "nestedAp") {
    return B.sequenceArray(bs);
  }
  switch (via) {
    case "sequenceArray":
      return B.sequenceArray(bs);
    case "traverseArray":
      return B.traverseArray((b: AnyBracket) => b)(bs);
    case "traverseWithIndex":
      return B.traverseReadonlyArrayWithIndex((_, b: AnyBracket) => b)(bs);
    case "sequenceT":
      return B.sequenceT(...nonEmpty(bs));
    case "sequenceS":
      return pipe(B.sequenceS(keyed(bs)), B.map(values));
    case "nestedAp":
      return RA.traverse(B.ApplicativePar)((b: AnyBracket) => b)(bs);
  }
}

function seq(via: SeqVia, bs: Brackets): B.Bracket<string, unknown> {
  if (bs.length === 0 && via !== "nestedAp") {
    return B.sequenceSeqArray(bs);
  }
  switch (via) {
    case "sequenceSeqArray":
      return B.sequenceSeqArray(bs);
    case "traverseSeqArray":
      return B.traverseSeqArray((b: AnyBracket) => b)(bs);
    case "traverseSeqWithIndex":
      return B.traverseReadonlyArrayWithIndexSeq((_, b: AnyBracket) => b)(bs);
    case "sequenceTSeq":
      return B.sequenceTSeq(...nonEmpty(bs));
    case "sequenceSSeq":
      return pipe(B.sequenceSSeq(keyed(bs)), B.map(values));
    case "nestedAp":
      return RA.traverse(B.ApplicativeSeq)((b: AnyBracket) => b)(bs);
  }
}

/** Where a plan's leaves come from: a recording world. */
export interface Leaves {
  leaf(name: string, spec: LeafSpec): B.Bracket<string, string>;
}

/** Builds the plan with the library, its leaves made by `world`. */
export function build(world: Leaves, node: Node): B.Bracket<string, unknown> {
  switch (node.kind) {
    case "leaf":
      return world.leaf(node.name, node.spec);
    case "par":
      return par(
        node.via,
        node.children.map((c) => build(world, c)),
      );
    case "seq":
      return seq(
        node.via,
        node.children.map((c) => build(world, c)),
      );
    case "map":
      return pipe(
        build(world, node.child),
        B.map((value) => {
          call(node.callback, `map ${node.name}`);
          return { map: value };
        }),
      );
    case "flatMap":
      return pipe(
        build(world, node.parent),
        B.flatMap((a) => {
          call(node.callback, `flatMap ${node.name}`);
          return pipe(
            build(world, node.child),
            B.map((c) => [a, c]),
          );
        }),
      );
    case "mapError":
      return pipe(
        build(world, node.child),
        B.mapError((e: string) => {
          call(node.callback, `mapError ${node.name}`);
          return `mapped ${e}`;
        }),
      );
    case "orElse":
      return pipe(
        build(world, node.child),
        B.orElse(() => {
          call(node.callback, `orElse ${node.name}`);
          return build(world, node.fallback);
        }),
      );
  }
}

// -------------------------------------------------------------------------------------
// the model
// -------------------------------------------------------------------------------------

export type Outcome =
  | { readonly tag: "right"; readonly value: unknown }
  | { readonly tag: "left"; readonly error: string }
  | { readonly tag: "defect"; readonly defect: string }
  /**
   * What the resources of a parallel group see when `use` never ran because
   * an acquisition failed: one of `exits`, which are every failure in the
   * group, a failed acquisition or a release that failed because of it.
   * Which one a release sees depends on timing and on how the group nests.
   */
  | { readonly tag: "abort"; readonly exits: Array<Outcome> };

type Acquired =
  | {
      readonly ok: true;
      readonly value: unknown;
      /** releases with the outcome of `use`, giving the new outcome */
      readonly release: (u: Outcome) => Outcome;
    }
  | { readonly ok: false; readonly outcome: Outcome };

const right = (value: unknown): Outcome => ({ tag: "right", value });
const left = (error: string): Outcome => ({ tag: "left", error });
const defect = (shape: DefectShape, message: string): Outcome => ({
  tag: "defect",
  defect: describeDefect(shape, message),
});

const ok = (value: unknown, release: (u: Outcome) => Outcome): Acquired => ({
  ok: true,
  value,
  release,
});
const fail = (outcome: Outcome): Acquired => ({ ok: false, outcome });

/** How a release may describe `u` as its exit. */
function exitsOf(u: Outcome): Array<string> {
  switch (u.tag) {
    case "abort":
      return u.exits.flatMap(exitsOf);
    case "right":
      return ["right"];
    case "left":
      return [`left ${u.error}`];
    case "defect":
      return [`defect ${u.defect}`];
  }
}

/** The first defect, by input order, and otherwise the first Left. */
const firstFailure = (outcomes: ReadonlyArray<Outcome>): Outcome | undefined =>
  outcomes.find((o) => o.tag === "defect") ??
  outcomes.find((o) => o.tag === "left");

export interface Expected {
  readonly settled: Settled<unknown>;
  /** every acquisition, release and `use`, as the world logs them */
  readonly log: ReadonlyArray<string>;
  /** for every `BracketExit` released, the exits it may see */
  readonly exits: ReadonlyMap<string, ReadonlyArray<string>>;
}

/** What running `root` must do on run number `run`, counted from 0. */
export function interpret(root: Node, use: UseSpec, run = 0): Expected {
  const log: Array<string> = [];
  // what each BracketExit release saw; read at the end, once every abort
  // knows all the failures of its group
  const seen = new Map<string, Outcome>();

  const acquire = (node: Node): Acquired => {
    switch (node.kind) {
      case "leaf": {
        const { name, spec } = node;
        if (spec.kind === "of") {
          return ok(name, (u) => u);
        }
        const outcome = acquireOn(spec, run);
        log.push(`acquire ${name}`);
        if (outcome === "left") {
          return fail(left(`acquire ${name}`));
        }
        if (outcome !== "right") {
          return fail(defect(spec.defect, `acquire ${name}`));
        }
        log.push(`acquired ${name}`);
        if (spec.kind === "acquireOnly") {
          return ok(name, (u) => u);
        }

        return ok(name, (u) => {
          if (spec.kind === "exit") {
            seen.set(name, u);
          }
          log.push(`release ${name}`);
          if (u.tag === "defect") {
            return u;
          }
          switch (spec.release) {
            case "throw":
            case "reject":
              return defect(spec.defect, `release ${name}`);
            case "left":
              return left(`release ${name}`);
            default:
              return u;
          }
        });
      }

      case "par": {
        const results = node.children.map(acquire);
        const acquired = results.filter((r) => r.ok);

        if (acquired.length === results.length) {
          return ok(
            acquired.map((r) => r.value),
            (u) => {
              if (u.tag === "defect") {
                // the defect of use passes through every release, and wins
                for (const r of acquired) {
                  r.release(u);
                }
                return u;
              }
              const own = acquired
                .map((r) => r.release(u))
                .filter((o) => o !== u);
              return firstFailure(own) ?? u;
            },
          );
        }

        const failures = results.flatMap((r) => (r.ok ? [] : [r.outcome]));
        const abort: Outcome = { tag: "abort", exits: [...failures] };
        const own = results
          .map((r) => (r.ok ? r.release(abort) : r.outcome))
          .filter((o) => o !== abort);
        abort.exits.push(...own.filter((o) => !failures.includes(o)));
        const failure = firstFailure(own);
        if (failure === undefined) {
          throw new Error("a failed child is always among them");
        }
        return fail(failure);
      }

      case "seq": {
        const releases: Array<(u: Outcome) => Outcome> = [];
        const acquiredValues: Array<unknown> = [];
        const releaseAll = (u: Outcome) =>
          releases.reduceRight((outcome, release) => release(outcome), u);

        for (const child of node.children) {
          const r = acquire(child);
          if (!r.ok) {
            return fail(releaseAll(r.outcome));
          }
          releases.push(r.release);
          acquiredValues.push(r.value);
        }
        return ok(acquiredValues, releaseAll);
      }

      case "map": {
        const r = acquire(node.child);
        if (!r.ok) {
          return r;
        }
        if (node.callback !== "returns") {
          return fail(r.release(defect(node.callback, `map ${node.name}`)));
        }
        return ok({ map: r.value }, r.release);
      }

      case "flatMap": {
        const p = acquire(node.parent);
        if (!p.ok) {
          return p;
        }
        if (node.callback !== "returns") {
          return fail(p.release(defect(node.callback, `flatMap ${node.name}`)));
        }
        const c = acquire(node.child);
        if (!c.ok) {
          return fail(p.release(c.outcome));
        }
        return ok([p.value, c.value], (u) => p.release(c.release(u)));
      }

      case "mapError": {
        const callback = node.callback;
        const mapLeft = (o: Outcome): Outcome =>
          o.tag !== "left"
            ? o
            : callback === "returns"
              ? left(`mapped ${o.error}`)
              : defect(callback, `mapError ${node.name}`);

        const r = acquire(node.child);
        if (!r.ok) {
          return fail(mapLeft(r.outcome));
        }
        return ok(r.value, (u) => {
          const released = r.release(u);
          return released === u ? u : mapLeft(released);
        });
      }

      case "orElse": {
        const r = acquire(node.child);
        if (r.ok || r.outcome.tag !== "left") {
          return r;
        }
        if (node.callback !== "returns") {
          return fail(defect(node.callback, `orElse ${node.name}`));
        }
        return acquire(node.fallback);
      }
    }
  };

  const root_ = acquire(root);
  let outcome: Outcome;
  if (!root_.ok) {
    outcome = root_.outcome;
  } else {
    log.push("use");
    const u =
      use.outcome === "right"
        ? right(root_.value)
        : use.outcome === "left"
          ? left("use")
          : defect(use.defect, "use");
    outcome = root_.release(u);
  }

  const exits = new Map(
    [...seen].map(([name, u]) => [name, exitsOf(u)] as const),
  );
  return { settled: settledOf(outcome), log, exits };
}

function settledOf(outcome: Outcome): Settled<unknown> {
  switch (outcome.tag) {
    case "right":
      return { tag: "resolved", value: E.right(outcome.value) };
    case "left":
      return { tag: "resolved", value: E.left(outcome.error) };
    case "defect":
      return { tag: "rejected", defect: outcome.defect };
    case "abort":
      throw new Error("an abort never ends a run");
  }
}

/**
 * How the exits in `log` differ from what the model allows: every
 * `BracketExit` it released, and only those, saw one of its allowed exits.
 */
export function exitMismatches(
  log: ReadonlyArray<string>,
  exits: Expected["exits"],
): Array<string> {
  const seen = log
    .filter((line) => line.startsWith("exit "))
    .map((line) => {
      const [, name, ...rest] = line.split(" ");
      return [name, rest.join(" ")] as const;
    });
  const mismatches: Array<string> = [];

  const names = seen.map(([name]) => name);
  for (const name of exits.keys()) {
    if (!names.includes(name)) {
      mismatches.push(`${name} saw no exit`);
    }
  }
  for (const [name, exit] of seen) {
    const allowed = exits.get(name);
    if (allowed === undefined) {
      mismatches.push(`${name} saw ${exit}, and shouldn't have been released`);
    } else if (!allowed.includes(exit)) {
      mismatches.push(`${name} saw ${exit}, not ${allowed.join(" or ")}`);
    }
  }
  if (new Set(names).size !== names.length) {
    mismatches.push(`a release saw two exits: ${names.join(", ")}`);
  }
  return mismatches;
}

// -------------------------------------------------------------------------------------
// ordering
// -------------------------------------------------------------------------------------

function leavesOf(node: Node): Set<string> {
  switch (node.kind) {
    case "leaf":
      return new Set([node.name]);
    case "par":
    case "seq":
      return new Set(node.children.flatMap((c) => [...leavesOf(c)]));
    case "map":
    case "mapError":
      return leavesOf(node.child);
    case "flatMap":
      return new Set([...leavesOf(node.parent), ...leavesOf(node.child)]);
    case "orElse":
      return new Set([...leavesOf(node.child), ...leavesOf(node.fallback)]);
  }
}

interface Event {
  readonly verb: string;
  readonly name: string;
  readonly at: number;
}

const eventsOf = (log: ReadonlyArray<string>): Array<Event> =>
  log.flatMap((line, at) => {
    const [verb, name] = line.split(" ");
    return verb === "acquire" || verb === "acquired" || verb === "release"
      ? [{ verb, name, at }]
      : [];
  });

/**
 * The ordering rules the log must follow, as a list of broken ones:
 *
 * - in a sequence, and from a flatMap's parent to its child, each resource
 *   is acquired before the next one starts, and stays open until the next
 *   one is released
 * - orElse acquires its fallback only after the bracket it replaces has
 *   released everything
 * - `use` runs at most once, after every acquisition
 */
export function orderingViolations(
  root: Node,
  log: ReadonlyArray<string>,
): Array<string> {
  const events = eventsOf(log);
  const violations: Array<string> = [];

  const span = (names: Set<string>) => {
    const mine = events.filter((e) => names.has(e.name));
    return mine.length === 0
      ? undefined
      : { start: mine[0].at, end: mine[mine.length - 1].at, events: mine };
  };

  const nested = (outer: Node, inner: Node) => {
    const o = span(leavesOf(outer));
    const i = span(leavesOf(inner));
    if (o === undefined || i === undefined) {
      return;
    }
    for (const e of o.events) {
      if (e.verb !== "release" && e.at > i.start) {
        violations.push(`${e.verb} ${e.name} after ${inner.name} started`);
      }
      if (e.verb === "release" && e.at > i.start && e.at < i.end) {
        violations.push(`release ${e.name} while ${inner.name} was open`);
      }
    }
  };

  const walk = (node: Node): void => {
    switch (node.kind) {
      case "leaf":
        return;
      case "par":
        node.children.forEach(walk);
        return;
      case "seq":
        node.children.forEach((outer, i) => {
          for (const inner of node.children.slice(i + 1)) {
            nested(outer, inner);
          }
        });
        node.children.forEach(walk);
        return;
      case "map":
      case "mapError":
        walk(node.child);
        return;
      case "flatMap":
        nested(node.parent, node.child);
        walk(node.parent);
        walk(node.child);
        return;
      case "orElse": {
        const c = span(leavesOf(node.child));
        const f = span(leavesOf(node.fallback));
        if (c !== undefined && f !== undefined && c.end > f.start) {
          violations.push(`${node.name} acquired its fallback too early`);
        }
        walk(node.child);
        walk(node.fallback);
        return;
      }
    }
  };
  walk(root);

  const uses = log.flatMap((line, at) => (line === "use" ? [at] : []));
  if (uses.length > 1) {
    violations.push(`use ran ${String(uses.length)} times`);
  }
  if (uses.length === 1) {
    for (const e of events) {
      if (e.verb !== "release" && e.at > uses[0]) {
        violations.push(`${e.verb} ${e.name} after use`);
      }
    }
  }

  return violations;
}
