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
    mode: "host",
    model: "provider/model",
    modelRef: { providerID: "provider", modelID: "model" },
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
  const result = await resolveHostEndpoint(settings(), adapter);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "unsupported-protocol");
  assert.match(result.text, /^look: config error: unsupported-protocol:/);
});

test("protocol gate rejects unknown providers unless allowUnknownProtocol", async () => {
  const adapter = makeAdapter(makeEndpoint({ protocolHint: "mystery-package" }));
  const rejected = await resolveHostEndpoint(settings(), adapter);
  assert.equal(rejected.ok, false);
  assert.equal(!rejected.ok && rejected.code, "unsupported-protocol");

  const allowed = await resolveHostEndpoint(settings({ allowUnknownProtocol: true }), adapter);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.ok && allowed.value.protocol, "unknown");
});

test("image gate rejects imageCapable === false only", async () => {
  const notCapable = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ imageCapable: false })),
  );
  assert.equal(notCapable.ok, false);
  assert.equal(!notCapable.ok && notCapable.code, "not-image-capable");

  const unknown = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ imageCapable: "unknown" })),
  );
  assert.equal(unknown.ok, true);
});

test("host resolver reports provider/model failures from the adapter", async () => {
  const adapter = makeAdapter(makeEndpoint(), {
    async resolve() {
      return { ok: false, code: "provider-not-found", message: "missing" };
    },
  });
  const result = await resolveHostEndpoint(settings(), adapter);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "provider-not-found");
});

test("host mode uses the host-resolved base URL and credential", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
  });

  const result = await resolveHostEndpoint(settings(), makeAdapter(host));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.baseUrl, "https://host.example/v1");
  assert.equal(result.value.apiKey, "HOST-KEY");
  assert.equal(result.value.credentialKind, "key");
});

test("host mode reports missing and invalid base URLs", async () => {
  const missing = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "" })),
  );
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.code, "base-url-missing");

  const invalid = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "not a url" })),
  );
  assert.equal(invalid.ok, false);
  assert.equal(!invalid.ok && invalid.code, "base-url-missing");
});

test("loopback endpoints may omit credentials; remote endpoints may not", async () => {
  const loopback = makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1", apiKey: "" });
  const loopbackResult = await resolveHostEndpoint(settings(), makeAdapter(loopback));
  assert.equal(loopbackResult.ok, true);
  assert.equal(loopbackResult.ok && loopbackResult.value.apiKey, "");

  const remote = makeEndpoint({ baseUrl: "https://api.example.com/v1", apiKey: "" });
  const remoteResult = await resolveHostEndpoint(settings(), makeAdapter(remote));
  assert.equal(remoteResult.ok, false);
  assert.equal(!remoteResult.ok && remoteResult.code, "credential-missing");
});

test("direct mode reads only env base URL and credential", () => {
  const loopback = resolveDirectEndpoint(
    settings({ mode: "direct", model: "wire-model", modelRef: undefined }),
    { LOOK_API_BASE_URL: "http://localhost:1234/v1" },
  );
  assert.equal(loopback.ok, true);
  assert.equal(loopback.ok && loopback.value.modelID, "wire-model");
  assert.equal(loopback.ok && loopback.value.protocol, "unknown");
  assert.equal(loopback.ok && loopback.value.source, "direct");

  const missing = resolveDirectEndpoint(
    settings({ mode: "direct", model: "wire-model", modelRef: undefined }),
    {},
  );
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.code, "base-url-missing");

  const invalid = resolveDirectEndpoint(
    settings({ mode: "direct", model: "wire-model", modelRef: undefined }),
    { LOOK_API_BASE_URL: "not a url" },
  );
  assert.equal(invalid.ok, false);
  assert.equal(!invalid.ok && invalid.code, "base-url-missing");

  const remoteNoKey = resolveDirectEndpoint(
    settings({ mode: "direct", model: "wire-model", modelRef: undefined }),
    { LOOK_API_BASE_URL: "https://api.example.com/v1" },
  );
  assert.equal(remoteNoKey.ok, false);
  assert.equal(!remoteNoKey.ok && remoteNoKey.code, "credential-missing");

  const remoteKey = resolveDirectEndpoint(
    settings({ mode: "direct", model: "wire-model", modelRef: undefined }),
    { LOOK_API_BASE_URL: "https://api.example.com/v1", LOOK_API_KEY: "ENV-KEY" },
  );
  assert.equal(remoteKey.ok, true);
  assert.equal(remoteKey.ok && remoteKey.value.apiKey, "ENV-KEY");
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
