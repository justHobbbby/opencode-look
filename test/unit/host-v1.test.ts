import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";

const { createV1Adapter, isLoopbackUrl, normalizeV1Catalog } = (look as any).__test;

function catalog(overrides: any = {}) {
  return {
    all: [
      {
        id: "ollama",
        source: "config",
        key: "HOST-SECRET-KEY",
        models: {
          vision: {
            id: "vision",
            api: {
              id: "wire-vision",
              url: "http://127.0.0.1:11434/v1",
              npm: "@ai-sdk/openai-compatible",
            },
            capabilities: { input: { image: true } },
          },
          text: {
            id: "text",
            api: {
              id: "wire-text",
              url: "http://127.0.0.1:11434/v1",
              npm: "@ai-sdk/openai-compatible",
            },
            capabilities: { input: { image: false } },
          },
        },
      },
      {
        id: "deepseek",
        source: "config",
        key: "",
        models: {
          chat: {
            id: "chat",
            api: {
              id: "deepseek-chat",
              url: "https://api.deepseek.com",
              npm: "deepseek",
            },
          },
        },
      },
      ...(overrides.extra ?? []),
    ],
    default: "ollama",
    connected: ["ollama"],
  };
}

test("v1 adapter fetches the catalog once across two resolutions", async () => {
  let calls = 0;
  const client = {
    provider: {
      async list() {
        calls++;
        return catalog();
      },
    },
  };
  const adapter = createV1Adapter({ client }, { env: {} });

  const first = await adapter.resolve({ providerID: "ollama", modelID: "vision" });
  const second = await adapter.resolve({ providerID: "ollama", modelID: "text" });

  assert.equal(calls, 1);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
});

test("v1 adapter normalizes malformed catalog entries without throwing", async () => {
  const normalized = normalizeV1Catalog({
    all: [
      null,
      { id: "" },
      {
        id: "good",
        key: "k",
        models: { ok: { id: "ok", api: { id: "ok-wire", url: "http://localhost/v1", npm: "ollama" } } },
      },
    ],
  });
  assert.deepEqual(normalized.map((p) => p.id), ["good"]);
});

test("v1 adapter reports missing provider and model", async () => {
  const client = {
    provider: {
      async list() {
        return catalog();
      },
    },
  };
  const adapter = createV1Adapter({ client }, { env: {} });

  const missingProvider = await adapter.resolve({ providerID: "nope", modelID: "m" });
  assert.equal(missingProvider.ok, false);
  assert.equal(!missingProvider.ok && missingProvider.code, "provider-not-found");

  const missingModel = await adapter.resolve({ providerID: "ollama", modelID: "nope" });
  assert.equal(missingModel.ok, false);
  assert.equal(!missingModel.ok && missingModel.code, "model-not-found");
  assert.doesNotMatch(!missingModel.ok ? missingModel.message : "", /HOST-SECRET-KEY/);
});

test("v1 adapter resolves key presence, absence, and capabilities", async () => {
  const client = {
    provider: {
      async list() {
        return catalog();
      },
    },
  };
  const adapter = createV1Adapter({ client }, { env: {} });

  const keyed = await adapter.resolve({ providerID: "ollama", modelID: "vision" });
  assert.equal(keyed.ok, true);
  if (keyed.ok) {
    assert.equal(keyed.endpoint.apiKey, "HOST-SECRET-KEY");
    assert.equal(keyed.endpoint.credentialKind, "key");
    assert.equal(keyed.endpoint.hostCredential, true);
    assert.equal(keyed.endpoint.modelID, "wire-vision");
    assert.equal(keyed.endpoint.imageCapable, true);
    assert.equal(keyed.endpoint.protocol, "openai-chat");
  }

  const noKey = await adapter.resolve({ providerID: "deepseek", modelID: "chat" });
  assert.equal(noKey.ok, true);
  if (noKey.ok) {
    assert.equal(noKey.endpoint.apiKey, "");
    assert.equal(noKey.endpoint.credentialKind, "none");
    assert.equal(noKey.endpoint.hostCredential, false);
    assert.equal(noKey.endpoint.imageCapable, "unknown");
  }
});

test("v1 adapter falls back to provider options.baseURL when model.api.url is empty", async () => {
  const client = {
    provider: {
      async list() {
        return {
          all: [
            {
              id: "custom",
              key: "",
              options: { baseURL: "https://provider-options.example/v1" },
              models: {
                vision: {
                  id: "vision",
                  api: { id: "wire-vision", url: "", npm: "openai-compatible" },
                },
              },
            },
          ],
        };
      },
    },
  };
  const adapter = createV1Adapter({ client }, { env: {} });
  const result = await adapter.resolve({ providerID: "custom", modelID: "vision" });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.endpoint.baseUrl, "https://provider-options.example/v1");
});

test("v1 adapter falls back to env/plugin key when the host has none", async () => {
  const client = {
    provider: {
      async list() {
        return catalog();
      },
    },
  };
  const fromEnv = createV1Adapter({ client }, { env: { LOOK_API_KEY: "ENV-KEY" } });
  const envResult = await fromEnv.resolve({ providerID: "deepseek", modelID: "chat" });
  assert.equal(envResult.ok && envResult.endpoint.apiKey, "ENV-KEY");
  assert.equal(envResult.ok && envResult.endpoint.hostCredential, false);

  const fromPlugin = createV1Adapter(
    { client },
    { env: { LOOK_API_KEY: "ENV-KEY" }, fallbackApiKey: "PLUGIN-KEY" },
  );
  const pluginResult = await fromPlugin.resolve({ providerID: "deepseek", modelID: "chat" });
  assert.equal(pluginResult.ok && pluginResult.endpoint.apiKey, "PLUGIN-KEY");
});

test("v1 remote confirmation preserves the ask payload and denial", async () => {
  const asks: any[] = [];
  let deny = false;
  const adapter = createV1Adapter(
    { client: {} },
    {
      env: {},
      ask: async (input) => {
        asks.push(input);
        if (deny) throw new Error("denied");
      },
    },
  );

  assert.equal(isLoopbackUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(isLoopbackUrl("https://api.example.com/v1"), false);

  const allowed = await adapter.confirmRemote("https://api.example.com/v1", "/tmp/a.png");
  assert.equal(allowed, true);
  assert.deepEqual(asks[0], {
    permission: "look",
    patterns: ["https://api.example.com/v1"],
    always: ["https://api.example.com/v1"],
    metadata: { file: "/tmp/a.png" },
  });

  deny = true;
  const denied = await adapter.confirmRemote("https://api.example.com/v1", "/tmp/a.png");
  assert.equal(denied, false);
});

test("v1 adapter listProviderIDs returns only valid ids", async () => {
  const client = {
    provider: {
      async list() {
        return catalog();
      },
    },
  };
  const adapter = createV1Adapter({ client }, { env: {} });
  assert.deepEqual(await adapter.listProviderIDs(), ["ollama", "deepseek"]);
});
