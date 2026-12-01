import { assert, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CentralDefaults, CentralNamespace, CentralState } from "./central.ts";

const decodeNamespace = Schema.decodeUnknownOption(CentralNamespace);
const decodeDefaults = Schema.decodeUnknownOption(CentralDefaults);
const decodeState = Schema.decodeUnknownOption(CentralState);

it("accepts short camelCase namespaces and refuses names that could leave the folder", () => {
  for (const name of ["defaults", "limitGroups", "a1"]) {
    assert.isTrue(Option.isSome(decodeNamespace(name)), name);
  }
  for (const name of ["", "Defaults", "_role", "../x", "a-b", "a".repeat(42)]) {
    assert.isTrue(Option.isNone(decodeNamespace(name)), name);
  }
});

it("drops an unreadable default, and settings it does not cover, and keeps the rest", () => {
  const defaults = Option.getOrThrow(
    decodeDefaults({
      usageModelAliases: { a: "b" },
      usagePriceOverrides: "not a record",
      // Clients upload a device's own favorites to a server that has none, so none is inherited.
      favorites: [{ provider: "codex", model: "gpt-5" }],
    }),
  );
  assert.deepStrictEqual(defaults, { usageModelAliases: { a: "b" } });
});

it("decodes a state with documents of any shape", () => {
  const state = Option.getOrThrow(
    decodeState({
      role: "central",
      central: null,
      lastPulledAt: null,
      lastError: null,
      documents: {
        plans: { revision: 1, updatedAt: "2026-12-01T00:00:00.000Z", value: { items: [] } },
      },
    }),
  );
  assert.deepStrictEqual(state.documents.plans?.value, { items: [] });
});
