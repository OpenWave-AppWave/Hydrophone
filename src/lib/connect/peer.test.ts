import { expect, it } from "vitest";
import { peerSettings } from "./peer";

it("gives our https address, and test settings only away from one", () => {
  expect(peerSettings({ BETTER_AUTH_URL: "https://crm.example.com" })).toEqual({ testHosts: [], own: "https://crm.example.com" });
  expect(peerSettings({ BETTER_AUTH_URL: "http://localhost:3003" })).toEqual({ testHosts: [], own: null });
  expect(peerSettings({ BETTER_AUTH_URL: "http://localhost:3003", OCEAN_TEST_HOSTS: "fake-ai, mailocean", OCEAN_TEST_BASE_URL: "http://web:3000" })).toEqual({ testHosts: ["fake-ai", "mailocean"], own: "http://web:3000" });
  for (const env of [{ OCEAN_TEST_HOSTS: "x" }, { OCEAN_TEST_BASE_URL: "http://x" }]) expect(() => peerSettings({ BETTER_AUTH_URL: "https://crm.example.com", ...env })).toThrow();
});
