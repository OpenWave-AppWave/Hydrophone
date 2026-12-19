import { vi } from "vitest";

/**
 * A stand-in for `db` in unit tests of code whose queries are not the subject: every query builder call chains, and
 * awaiting it gives `rows()` (default none). `transaction` runs its callback with the same stand-in.
 */
export function fakeDb(rows: () => unknown[] = () => []) {
  const calls: string[] = [];
  const chain: unknown = new Proxy(function () {}, {
    get(_, prop) {
      if (prop === "then") return (resolve: (value: unknown) => void) => resolve(rows());
      if (prop === "transaction") return vi.fn(async (work: (tx: unknown) => unknown) => work(chain));
      calls.push(String(prop));
      return chain;
    },
    apply: () => chain,
  });
  return { db: chain, calls, withoutQueryValues: <T>(work: Promise<T>) => work };
}
