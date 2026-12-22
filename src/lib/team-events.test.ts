import { expect, it } from "vitest";
import { ACCOUNT_EVENT_TYPES } from "@/db/schema";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";

it("every event of the team history has a name in both languages", () => {
  for (const { team } of [pl, en]) expect(Object.keys(team.events.types).sort()).toEqual([...ACCOUNT_EVENT_TYPES].sort());
});
