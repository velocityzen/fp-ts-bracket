import * as E from "fp-ts/lib/Either";
import * as TE from "fp-ts/lib/TaskEither";
import * as B from "../lib/Bracket";

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ResourceOptions {
  /** fails the acquisition with this error */
  readonly acquireError?: string;
  /** fails the disposal with this error */
  readonly disposeError?: string;
  /** milliseconds the acquisition takes */
  readonly delay?: number;
}

/**
 * Brackets that record what happens to them, with state per call so tests
 * can't leak into each other.
 *
 * The log has `acquire <name>` when an acquisition starts, `acquired <name>`
 * or `failed <name>` when it settles, and `dispose <name>` on release.
 */
export function createResources() {
  const log: Array<string> = [];
  const open = new Set<string>();

  function resource<A>(
    name: string,
    value: A,
    options: ResourceOptions = {},
  ): B.Bracket<string, A> {
    return B.Bracket<string, A>(
      async () => {
        log.push(`acquire ${name}`);
        await sleep(options.delay ?? 0);
        if (options.acquireError !== undefined) {
          log.push(`failed ${name}`);
          return E.left(options.acquireError);
        }
        open.add(name);
        log.push(`acquired ${name}`);
        return E.right(value);
      },
      () => async () => {
        open.delete(name);
        log.push(`dispose ${name}`);
        return options.disposeError === undefined
          ? E.right(undefined)
          : E.left(options.disposeError);
      },
    );
  }

  return { log, open, resource };
}

/** Runs a bracket with a `use` that returns the resource. */
export function run<E, A>(bracket: B.Bracket<E, A>): Promise<E.Either<E, A>> {
  return bracket((a) => TE.of<E, A>(a))();
}

/**
 * Runs `bracket` against a fresh set of recorded resources and returns the
 * result and the log, so two brackets can be compared for equivalence.
 */
export async function observe<E, A>(
  build: (resources: ReturnType<typeof createResources>) => B.Bracket<E, A>,
) {
  const resources = createResources();
  const result = await run(build(resources));
  return { result, log: resources.log, open: [...resources.open] };
}
