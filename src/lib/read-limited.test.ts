import { expect, it } from "vitest";
import { readLimited } from "@/lib/read-limited";

it("stops at the limit whatever length was declared, and reads what fits", async () => {
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({ pull: (c) => (sent++, c.enqueue(new Uint8Array(1_000))) });
  expect(await readLimited(new Response(endless), 10_000)).toBeNull();
  expect(sent).toBeLessThan(20);
  expect(String(await readLimited(new Response("zażółć"), 10))).toBe("zażółć");
  expect(await readLimited(new Response("zażółć"), 9)).toBeNull();
  expect(await readLimited(new Response(null), 1)).toHaveLength(0);
});
