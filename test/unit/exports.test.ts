import { test } from "node:test";
import assert from "node:assert/strict";
import * as mod from "../../look.ts";

// Regression test for opencode v1. Its legacy loader falls back to
// getLegacyPlugins(mod), which calls every runtime export as a plugin. Any
// extra named function export (for example buildChatRequest) is therefore
// invoked with no arguments during plugin load and breaks the host. Keep the
// runtime export surface to exactly `default` and `look`.
test("runtime export shape is only default and look", () => {
  assert.deepEqual(Object.keys(mod).sort(), ["default", "look"]);
  assert.equal(typeof mod.default, "function");
  assert.equal(mod.look, mod.default);
});

test("test API is attached to the exported plugin, not exported as names", () => {
  const api = (mod.default as any).__test;
  assert.equal(typeof api, "object");

  for (const name of [
    "buildChatRequest",
    "buildReasoningPlan",
    "classifyProtocol",
    "createOmissionMemo",
    "createTtlCache",
    "createV1Adapter",
    "createV1Plugin",
    "createV2Adapter",
    "createV2Plugin",
    "isDeepSeekEndpoint",
    "isLoopbackUrl",
    "isReasoningEffort",
    "normalizeOptions",
    "normalizeV1Catalog",
    "parseModelRef",
    "redactSecrets",
    "resetLookCaches",
    "resetReasoningMemo",
    "resolveDirectEndpoint",
    "resolveHostEndpoint",
    "resolveSettings",
    "runLook",
    "sendChat",
    "unwrapHostList",
  ]) {
    assert.equal(typeof api[name], "function", `${name} should be exposed`);
  }
});
