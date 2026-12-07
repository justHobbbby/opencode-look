import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";
import type { LookSettings } from "../../look.ts";
import { makeAdapter, makeEndpoint } from "./helpers.ts";

const {
  buildReasoningPlan,
  classifyProtocol,
  resolveDirectEndpoint,
  resolveHostEndpoint,
} = (look as any).__test;

function settings(overrides: Partial<LookSettings> = {}): LookSettings {
  return {
    model: "provider/model",
    modelRef: { providerID: "provider", modelID: "model" },
    direct: false,
    reasoningEffort: "low",
    prompt: "describe",
    maxImageBytes: 1024,
    timeoutMs: 1000,
    allowUnknownProtocol: false,
    ...overrides,
  };
}

test("protocol hints classify compatible, incompatible, and unknown packages", () => {
  assert.equal(classifyProtocol("@ai-sdk/openai-compatible").kind, "compatible");
  assert.equal(classifyProtocol("deepseek").kind, "compatible");
  assert.equal(classifyProtocol("@ai-sdk/anthropic").kind, "incompatible");
  assert.equal(classifyProtocol("amazon-bedrock").kind, "incompatible");
  assert.equal(classifyProtocol("mystery-package").kind, "unknown");
});

test("protocol gate rejects incompatible providers", async () => {
  const adapter = makeAdapter(makeEndpoint({ protocolHint: "@ai-sdk/anthropic" }));
  const result = await resolveHostEndpoint(settings(), adapter, {});
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "unsupported-protocol");
  assert.match(result.text, /^look: config error: unsupported-protocol:/);
});

test("protocol gate rejects unknown providers unless allowUnknownProtocol", async () => {
  const adapter = makeAdapter(makeEndpoint({ protocolHint: "mystery-package" }));
  const rejected = await resolveHostEndpoint(settings(), adapter, {});
  assert.equal(rejected.ok, false);
  assert.equal(!rejected.ok && rejected.code, "unsupported-protocol");

  const allowed = await resolveHostEndpoint(
    settings({ allowUnknownProtocol: true }),
    adapter,
    {},
  );
  assert.equal(allowed.ok, true);
  assert.equal(allowed.ok && allowed.value.protocol, "unknown");
});

test("image gate rejects imageCapable === false only", async () => {
  const notCapable = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ imageCapable: false })),
    {},
  );
  assert.equal(notCapable.ok, false);
  assert.equal(!notCapable.ok && notCapable.code, "not-image-capable");

  const unknown = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ imageCapable: "unknown" })),
    {},
  );
  assert.equal(unknown.ok, true);
});

test("host resolver reports provider/model failures from the adapter", async () => {
  const adapter = makeAdapter(makeEndpoint(), {
    async resolve() {
      return { ok: false, code: "provider-not-found", message: "missing" };
    },
  });
  const result = await resolveHostEndpoint(settings(), adapter, {});
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "provider-not-found");
});

test("baseUrl precedence: plugin > host > env > error", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });

  const plugin = await resolveHostEndpoint(
    settings({ baseUrl: "https://plugin.example/v1", apiKey: "PLUGIN-KEY" }),
    makeAdapter(host),
    { LOOK_API_BASE_URL: "https://env.example/v1" },
  );
  assert.equal(plugin.ok && plugin.value.baseUrl, "https://plugin.example/v1");

  const hostWins = await resolveHostEndpoint(settings(), makeAdapter(host), {
    LOOK_API_BASE_URL: "https://env.example/v1",
  });
  assert.equal(hostWins.ok && hostWins.value.baseUrl, "https://host.example/v1");

  const envWins = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "" })),
    { LOOK_API_BASE_URL: "https://env.example/v1", LOOK_API_KEY: "ENV" },
  );
  assert.equal(envWins.ok && envWins.value.baseUrl, "https://env.example/v1");

  const missing = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "" })),
    {},
  );
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.code, "base-url-missing");
});

test("apiKey precedence: plugin > host credential > env", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });

  const plugin = await resolveHostEndpoint(
    settings({ apiKey: "PLUGIN-KEY" }),
    makeAdapter(host),
    { LOOK_API_KEY: "ENV-KEY" },
  );
  assert.equal(plugin.ok && plugin.value.apiKey, "PLUGIN-KEY");

  const hostWins = await resolveHostEndpoint(settings(), makeAdapter(host), {
    LOOK_API_KEY: "ENV-KEY",
  });
  assert.equal(hostWins.ok && hostWins.value.apiKey, "HOST-KEY");
  assert.equal(hostWins.ok && hostWins.value.credentialKind, "key");

  const envWins = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "https://host.example/v1", apiKey: "" })),
    { LOOK_API_KEY: "ENV-KEY" },
  );
  assert.equal(envWins.ok && envWins.value.apiKey, "ENV-KEY");
});

test("origin binding drops a host credential when plugin baseUrl changes origin", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });

  const different = await resolveHostEndpoint(
    settings({ baseUrl: "https://other.example/v1" }),
    makeAdapter(host),
    { LOOK_API_KEY: "ENV-KEY" },
  );
  assert.equal(different.ok, true);
  assert.equal(different.ok && different.value.apiKey, "ENV-KEY");

  const denied = await resolveHostEndpoint(
    settings({ baseUrl: "https://other.example/v1" }),
    makeAdapter(host),
    {},
  );
  assert.equal(denied.ok, false);
  assert.equal(!denied.ok && denied.code, "credential-missing");

  const pluginKey = await resolveHostEndpoint(
    settings({ baseUrl: "https://other.example/v1", apiKey: "PLUGIN-KEY" }),
    makeAdapter(host),
    {},
  );
  assert.equal(pluginKey.ok && pluginKey.value.apiKey, "PLUGIN-KEY");

  const sameOrigin = await resolveHostEndpoint(
    settings({ baseUrl: "https://host.example/v1/" }),
    makeAdapter(host),
    {},
  );
  assert.equal(sameOrigin.ok && sameOrigin.value.apiKey, "HOST-KEY");
});

test("loopback endpoints may omit credentials; remote endpoints may not", async () => {
  const loopback = makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1", apiKey: "" });
  const loopbackResult = await resolveHostEndpoint(settings(), makeAdapter(loopback), {});
  assert.equal(loopbackResult.ok, true);
  assert.equal(loopbackResult.ok && loopbackResult.value.apiKey, "");

  const remote = makeEndpoint({ baseUrl: "https://api.example.com/v1", apiKey: "" });
  const remoteResult = await resolveHostEndpoint(settings(), makeAdapter(remote), {});
  assert.equal(remoteResult.ok, false);
  assert.equal(!remoteResult.ok && remoteResult.code, "credential-missing");
});

test("direct mode uses plugin/env base URL, protocol unknown, and credentials", () => {
  const loopback = resolveDirectEndpoint(
    settings({ direct: true, model: "wire-model", modelRef: undefined, baseUrl: "http://localhost:1234/v1" }),
    {},
  );
  assert.equal(loopback.ok, true);
  assert.equal(loopback.ok && loopback.value.modelID, "wire-model");
  assert.equal(loopback.ok && loopback.value.protocol, "unknown");
  assert.equal(loopback.ok && loopback.value.source, "direct");

  const envBase = resolveDirectEndpoint(
    settings({ direct: true, model: "wire-model", modelRef: undefined }),
    { LOOK_API_BASE_URL: "http://127.0.0.1:11434/v1" },
  );
  assert.equal(envBase.ok, true);

  const missing = resolveDirectEndpoint(
    settings({ direct: true, model: "wire-model", modelRef: undefined }),
    {},
  );
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.code, "base-url-missing");

  const remoteNoKey = resolveDirectEndpoint(
    settings({ direct: true, model: "wire-model", modelRef: undefined, baseUrl: "https://api.example.com/v1" }),
    {},
  );
  assert.equal(remoteNoKey.ok, false);
  assert.equal(!remoteNoKey.ok && remoteNoKey.code, "credential-missing");

  const remoteKey = resolveDirectEndpoint(
    settings({
      direct: true,
      model: "wire-model",
      modelRef: undefined,
      baseUrl: "https://api.example.com/v1",
      apiKey: "PLUGIN-KEY",
    }),
    {},
  );
  assert.equal(remoteKey.ok && remoteKey.value.apiKey, "PLUGIN-KEY");
});

test("DeepSeek none uses thinking.disabled in host mode", () => {
  const endpoint = makeEndpoint({
    providerID: "deepseek",
    source: "host",
    baseUrl: "https://custom.example/v1",
  });
  const plan = buildReasoningPlan("none", endpoint);
  assert.equal(plan.mode, "none-disabled");
  assert.deepEqual(plan.fields, ["thinking"]);
  assert.equal(plan.sent, true);
});

test("DeepSeek none detection in direct mode uses hostname suffix", () => {
  for (const baseUrl of ["https://api.deepseek.com/v1", "https://foo.deepseek.com/v1"]) {
    const plan = buildReasoningPlan(
      "none",
      makeEndpoint({ source: "direct", baseUrl, providerID: "direct" }),
    );
    assert.equal(plan.mode, "none-disabled", baseUrl);
  }

  const deceptive = buildReasoningPlan(
    "none",
    makeEndpoint({ source: "direct", baseUrl: "https://api.deepseek.com.evil.example/v1" }),
  );
  assert.equal(deceptive.mode, "none-omitted");
});

test("non-DeepSeek none is omitted", () => {
  const plan = buildReasoningPlan(
    "none",
    makeEndpoint({ providerID: "openai", source: "host" }),
  );
  assert.equal(plan.mode, "none-omitted");
  assert.deepEqual(plan.fields, []);
  assert.equal(plan.sent, false);
});

test("low/high/max all produce effort plans", () => {
  for (const effort of ["low", "high", "max"] as const) {
    const plan = buildReasoningPlan(effort, makeEndpoint());
    assert.equal(plan.mode, "effort");
    assert.equal(plan.requested, effort);
    assert.deepEqual(plan.fields, ["reasoning_effort"]);
    assert.equal(plan.sent, true);
  }
});

test("env base URL on a different origin cannot receive the host credential", async () => {
  const host = makeEndpoint({
    baseUrl: "",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });

  const envKey = await resolveHostEndpoint(settings(), makeAdapter(host), {
    LOOK_API_BASE_URL: "https://env.example/v1",
    LOOK_API_KEY: "ENV-KEY",
  });
  assert.equal(envKey.ok, true);
  assert.equal(envKey.ok && envKey.value.baseUrl, "https://env.example/v1");
  assert.equal(envKey.ok && envKey.value.apiKey, "ENV-KEY");

  const noKey = await resolveHostEndpoint(settings(), makeAdapter(host), {
    LOOK_API_BASE_URL: "https://env.example/v1",
  });
  assert.equal(noKey.ok, false);
  assert.equal(!noKey.ok && noKey.code, "credential-missing");

  const pluginKey = await resolveHostEndpoint(
    settings({ apiKey: "PLUGIN-KEY" }),
    makeAdapter(host),
    { LOOK_API_BASE_URL: "https://env.example/v1" },
  );
  assert.equal(pluginKey.ok, true);
  assert.equal(pluginKey.ok && pluginKey.value.apiKey, "PLUGIN-KEY");
});

test("same-origin host credentials are retained across path changes", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });

  const result = await resolveHostEndpoint(settings(), makeAdapter(host), {
    LOOK_API_BASE_URL: "https://host.example/other/path",
    LOOK_API_KEY: "ENV-KEY",
  });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.apiKey, "HOST-KEY");
});

test("origin binding treats scheme and port changes as different origins", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });

  for (const baseUrl of ["http://host.example/v1", "https://host.example:8443/v1"]) {
    const result = await resolveHostEndpoint(
      settings({ baseUrl }),
      makeAdapter(host),
      { LOOK_API_KEY: "ENV-KEY" },
    );
    assert.equal(result.ok, true, baseUrl);
    assert.equal(result.ok && result.value.apiKey, "ENV-KEY", baseUrl);

    const denied = await resolveHostEndpoint(settings({ baseUrl }), makeAdapter(host), {});
    assert.equal(denied.ok, false, baseUrl);
    assert.equal(!denied.ok && denied.code, "credential-missing", baseUrl);
  }
});

test("hostCredential undefined is treated as a host credential and dropped when origin is unknown", async () => {
  const unknownOrigin = makeEndpoint({
    baseUrl: "",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: undefined,
  });

  const withEnvKey = await resolveHostEndpoint(settings(), makeAdapter(unknownOrigin), {
    LOOK_API_BASE_URL: "https://env.example/v1",
    LOOK_API_KEY: "ENV-KEY",
  });
  assert.equal(withEnvKey.ok, true);
  assert.equal(withEnvKey.ok && withEnvKey.value.apiKey, "ENV-KEY");

  const noKey = await resolveHostEndpoint(settings(), makeAdapter(unknownOrigin), {
    LOOK_API_BASE_URL: "https://env.example/v1",
  });
  assert.equal(noKey.ok, false);
  assert.equal(!noKey.ok && noKey.code, "credential-missing");
});
