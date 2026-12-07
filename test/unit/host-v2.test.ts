import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";

const { createV2Adapter, unwrapHostList } = (look as any).__test;

function model(overrides: any = {}) {
  return {
    providerID: "ollamav",
    modelID: "qwen-vl",
    settings: { baseURL: "http://127.0.0.1:11434/v1" },
    package: "@opencode/ai/providers/openai-compatible",
    capabilities: { input: { image: true } },
    ...overrides,
  };
}

function provider(overrides: any = {}) {
  return {
    id: "ollamav",
    integrationID: "integration-1",
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: "http://127.0.0.1:11434/v1" },
    ...overrides,
  };
}

function makeCtx(options: any = {}) {
  return {
    model: {
      list: async () => options.models ?? { location: { directory: "/w" }, data: [model()] },
    },
    provider: {
      list: async () =>
        options.providers ?? { location: { directory: "/w" }, data: [provider()] },
    },
    integration: {
      connection: {
        active: async (id: string) => {
          if (options.activeMissing) return undefined;
          return { type: "credential", id: `conn-${id}`, label: id, method: "key" };
        },
        resolve: async () => options.credential,
      },
    },
    permission: options.permission,
  };
}

test("v2 adapter accepts {location,data} model and provider shapes", async () => {
  const adapter = createV2Adapter(makeCtx({ credential: { type: "key", key: "KEY-1" } }));
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.endpoint.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(result.endpoint.modelID, "qwen-vl");
  assert.equal(result.endpoint.apiKey, "KEY-1");
  assert.equal(result.endpoint.credentialKind, "key");
  assert.equal(result.endpoint.imageCapable, true);
});

test("v2 adapter accepts bare-array model and provider shapes", async () => {
  const ctx = makeCtx({
    models: [model()],
    providers: [provider()],
    credential: { type: "key", key: "K" },
  });
  const adapter = createV2Adapter(ctx);
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok, true);
  assert.equal(await adapter.listProviderIDs().then((ids) => ids[0]), "ollamav");
});

test("unwrapHostList tolerates data/items/all/bare shapes", () => {
  assert.deepEqual(unwrapHostList([1, 2]), [1, 2]);
  assert.deepEqual(unwrapHostList({ location: {}, data: [1] }), [1]);
  assert.deepEqual(unwrapHostList({ data: { items: [2] } }), [2]);
  assert.deepEqual(unwrapHostList({ data: { all: [3] } }), [3]);
  assert.deepEqual(unwrapHostList({ items: [4] }), [4]);
  assert.deepEqual(unwrapHostList({ all: [5] }), [5]);
  assert.deepEqual(unwrapHostList(null), []);
});

test("v2 adapter resolves key credentials", async () => {
  const adapter = createV2Adapter(makeCtx({ credential: { type: "key", key: "KEY-A" } }));
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok && result.endpoint.apiKey, "KEY-A");
  assert.equal(result.ok && result.endpoint.credentialKind, "key");
});

test("v2 adapter resolves OAuth credentials via access token", async () => {
  const adapter = createV2Adapter(
    makeCtx({ credential: { type: "oauth", access: "ACCESS-A", refresh: "R", expires: 1 } }),
  );
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.endpoint.apiKey, "ACCESS-A");
  assert.equal(result.ok && result.endpoint.credentialKind, "oauth");
});

test("v2 adapter treats external credentials as fatal", async () => {
  const adapter = createV2Adapter(makeCtx({ credential: { type: "external" } }));
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "credential-external");
});

test("v2 adapter has no credential when integration and settings are missing", async () => {
  const ctx = makeCtx({
    providers: { data: [provider({ integrationID: undefined })] },
    models: { data: [model({ settings: { baseURL: "http://127.0.0.1:11434/v1" } })] },
    credential: undefined,
  });
  const adapter = createV2Adapter(ctx);
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.endpoint.apiKey, "");
  assert.equal(result.ok && result.endpoint.credentialKind, "none");
});

test("v2 adapter uses a host settings.apiKey when no integration key exists", async () => {
  const ctx = makeCtx({
    providers: { data: [provider({ integrationID: undefined })] },
    models: {
      data: [
        model({
          settings: {
            baseURL: "https://api.example.com/v1",
            apiKey: "HOST-SETTINGS-KEY",
          },
        }),
      ],
    },
    credential: undefined,
  });
  const adapter = createV2Adapter(ctx);
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok && result.endpoint.apiKey, "HOST-SETTINGS-KEY");
  assert.equal(result.ok && result.endpoint.credentialKind, "key");
});

test("v2 adapter has no credential when the active connection is missing", async () => {
  const adapter = createV2Adapter(makeCtx({ activeMissing: true }));
  const result = await adapter.resolve({ providerID: "ollamav", modelID: "qwen-vl" });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.endpoint.apiKey, "");
});

test("v2 adapter reports missing provider and model", async () => {
  const adapter = createV2Adapter(makeCtx({ credential: { type: "key", key: "K" } }));
  const providerResult = await adapter.resolve({ providerID: "nope", modelID: "qwen-vl" });
  assert.equal(!providerResult.ok && providerResult.code, "provider-not-found");

  const modelResult = await adapter.resolve({ providerID: "ollamav", modelID: "nope" });
  assert.equal(!modelResult.ok && modelResult.code, "model-not-found");
});

test("v2 permission assert is used when present, skipped when absent", async () => {
  const calls: any[] = [];
  const ctx = makeCtx({
    credential: { type: "key", key: "K" },
    permission: {
      assert: async (input: any) => {
        calls.push(input);
      },
    },
  });
  const adapter = createV2Adapter(ctx, {
    toolContext: {
      sessionID: "session-1",
      agent: "agent-1",
      messageID: "message-1",
      id: "call-1",
    },
  });

  assert.equal(await adapter.confirmRemote("https://api.example.com/v1", "/tmp/a.png"), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionID, "session-1");
  assert.equal(calls[0].agent, "agent-1");
  assert.equal(calls[0].action, "look");
  assert.deepEqual(calls[0].resources, ["https://api.example.com/v1"]);
  assert.deepEqual(calls[0].metadata, { file: "/tmp/a.png" });
  assert.deepEqual(calls[0].source, { type: "tool", messageID: "message-1", id: "call-1" });

  const noPermission = createV2Adapter(makeCtx({ credential: { type: "key", key: "K" } }), {
    toolContext: { sessionID: "s" },
  });
  assert.equal(
    await noPermission.confirmRemote("https://api.example.com/v1", "/tmp/a.png"),
    true,
  );
});

test("v2 permission assert throwing denies the remote send", async () => {
  const adapter = createV2Adapter(
    makeCtx({
      credential: { type: "key", key: "K" },
      permission: {
        assert: async () => {
          throw new Error("user denied");
        },
      },
    }),
    { toolContext: { sessionID: "session-1" } },
  );
  assert.equal(await adapter.confirmRemote("https://api.example.com/v1", "/tmp/a.png"), false);
});

test("v2 permission assert is skipped when sessionID is unavailable", async () => {
  let calls = 0;
  const adapter = createV2Adapter(
    makeCtx({
      credential: { type: "key", key: "K" },
      permission: {
        assert: async () => {
          calls++;
        },
      },
    }),
    { toolContext: {} },
  );
  assert.equal(await adapter.confirmRemote("https://api.example.com/v1", "/tmp/a.png"), true);
  assert.equal(calls, 0);
});
