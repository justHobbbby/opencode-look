import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";
import type { LookSettings, ModelRef } from "../../look.ts";
import {
  jsonResponse,
  makeAdapter,
  makeEndpoint,
  recordingFetch,
  withTempPng,
} from "./helpers.ts";

const {
  createOmissionMemo,
  normalizeOptions,
  resolveHostEndpoint,
  resolveSettings,
  runLook,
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

function success(text = "looked") {
  return jsonResponse({ choices: [{ message: { content: text } }] });
}

// ---------------------------------------------------------------------------
// Normal precedence: one level at a time
// ---------------------------------------------------------------------------

test("N1 model precedence: tool arg > plugin > env", () => {
  const env = { LOOK_MODEL: "env/model" };
  const plugin = { model: "plugin/model" };

  const argWins = resolveSettings({ path: "x.png", model: "tool/model" }, plugin, env);
  assert.equal(argWins.ok, true);
  assert.equal(argWins.ok && argWins.value.model, "tool/model");

  const pluginWins = resolveSettings({ path: "x.png" }, plugin, env);
  assert.equal(pluginWins.ok, true);
  assert.equal(pluginWins.ok && pluginWins.value.model, "plugin/model");

  const envWins = resolveSettings({ path: "x.png" }, {}, env);
  assert.equal(envWins.ok, true);
  assert.equal(envWins.ok && envWins.value.model, "env/model");
});

test("N2 baseUrl precedence: plugin > host > env", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });
  const env = {
    LOOK_API_BASE_URL: "https://env.example/v1",
    LOOK_API_KEY: "ENV-KEY",
  };

  const pluginWins = await resolveHostEndpoint(
    settings({ baseUrl: "https://plugin.example/v1", apiKey: "PLUGIN-KEY" }),
    makeAdapter(host),
    env,
  );
  assert.equal(pluginWins.ok && pluginWins.value.baseUrl, "https://plugin.example/v1");

  const hostWins = await resolveHostEndpoint(settings(), makeAdapter(host), env);
  assert.equal(hostWins.ok && hostWins.value.baseUrl, "https://host.example/v1");

  const envWins = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "", apiKey: "", credentialKind: "none" })),
    env,
  );
  assert.equal(envWins.ok && envWins.value.baseUrl, "https://env.example/v1");
});

test("N3 apiKey precedence: plugin > host credential > env", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
    hostCredential: true,
  });
  const env = { LOOK_API_KEY: "ENV-KEY" };

  const pluginWins = await resolveHostEndpoint(
    settings({ apiKey: "PLUGIN-KEY" }),
    makeAdapter(host),
    env,
  );
  assert.equal(pluginWins.ok && pluginWins.value.apiKey, "PLUGIN-KEY");

  const hostWins = await resolveHostEndpoint(settings(), makeAdapter(host), env);
  assert.equal(hostWins.ok && hostWins.value.apiKey, "HOST-KEY");

  const envWins = await resolveHostEndpoint(
    settings(),
    makeAdapter(
      makeEndpoint({
        baseUrl: "https://host.example/v1",
        apiKey: "",
        credentialKind: "none",
        hostCredential: false,
      }),
    ),
    env,
  );
  assert.equal(envWins.ok && envWins.value.apiKey, "ENV-KEY");
});

test("N4 reasoningEffort precedence: plugin > env > default low", () => {
  const env = { LOOK_REASONING_EFFORT: "high" };

  const pluginWins = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: "max" },
    env,
  );
  assert.equal(pluginWins.ok && pluginWins.value.reasoningEffort, "max");

  const envWins = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(envWins.ok && envWins.value.reasoningEffort, "high");

  const defaultWins = resolveSettings({ path: "x.png" }, { model: "p/m" }, {});
  assert.equal(defaultWins.ok && defaultWins.value.reasoningEffort, "low");
});

test("N5 prompt precedence: arg > plugin defaultPrompt > env > built-in", () => {
  const env = { LOOK_DEFAULT_PROMPT: "ENV PROMPT" };
  const plugin = { model: "p/m", defaultPrompt: "PLUGIN PROMPT" };

  const argWins = resolveSettings({ path: "x.png", prompt: "ARG PROMPT" }, plugin, env);
  assert.equal(argWins.ok && argWins.value.prompt, "ARG PROMPT");

  const pluginWins = resolveSettings({ path: "x.png" }, plugin, env);
  assert.equal(pluginWins.ok && pluginWins.value.prompt, "PLUGIN PROMPT");

  const envWins = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(envWins.ok && envWins.value.prompt, "ENV PROMPT");

  const builtIn = resolveSettings({ path: "x.png" }, { model: "p/m" }, {});
  assert.match(builtIn.ok ? builtIn.value.prompt : "", /^Describe this image/);
});

test("N6 maxImageBytes/timeoutMs precedence: plugin > env > default", () => {
  const env = {
    LOOK_MAX_IMAGE_BYTES: "2048",
    LOOK_TIMEOUT_MS: "5000",
  };

  const pluginWins = resolveSettings(
    { path: "x.png" },
    { model: "p/m", maxImageBytes: 1024, timeoutMs: 2500 },
    env,
  );
  assert.equal(pluginWins.ok && pluginWins.value.maxImageBytes, 1024);
  assert.equal(pluginWins.ok && pluginWins.value.timeoutMs, 2500);

  const envWins = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(envWins.ok && envWins.value.maxImageBytes, 2048);
  assert.equal(envWins.ok && envWins.value.timeoutMs, 5000);

  const defaults = resolveSettings({ path: "x.png" }, { model: "p/m" }, {});
  assert.equal(defaults.ok && defaults.value.maxImageBytes, 10 * 1024 * 1024);
  assert.equal(defaults.ok && defaults.value.timeoutMs, 120000);
});

// ---------------------------------------------------------------------------
// Fail-closed: a present-but-invalid high-priority value must error, never
// silently fall through to a valid lower-priority value.
// ---------------------------------------------------------------------------

test("A1 plugin model the host cannot resolve does not fall back to env model", async () => {
  await withTempPng(async (file) => {
    const env = { LOOK_MODEL: "real/model" };
    const resolved = resolveSettings(
      { path: file },
      { model: "ghost/nope" },
      env,
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.value.model, "ghost/nope");
    assert.deepEqual(resolved.value.modelRef, {
      providerID: "ghost",
      modelID: "nope",
    });

    const requested: ModelRef[] = [];
    const adapter = makeAdapter(makeEndpoint(), {
      async resolve(ref) {
        requested.push(ref);
        return { ok: false, code: "provider-not-found", message: "missing" };
      },
    });

    const endpoint = await resolveHostEndpoint(resolved.value, adapter, env);
    assert.equal(endpoint.ok, false);
    assert.equal(!endpoint.ok && endpoint.code, "provider-not-found");

    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook({ path: file }, {}, { model: "ghost/nope" }, {
      host: adapter,
      fetchImpl,
      env,
      memo: createOmissionMemo(),
    });

    assert.equal(requested.length, 2);
    for (const ref of requested) {
      assert.deepEqual(ref, { providerID: "ghost", modelID: "nope" });
    }
    assert.match(String(run), /^look: config error: provider-not-found:/);
    assert.equal(calls.length, 0);
  });
});

test("A2 host model-not-found is surfaced without falling back or fetching", async () => {
  await withTempPng(async (file) => {
    const adapter = makeAdapter(makeEndpoint(), {
      async resolve() {
        return { ok: false, code: "model-not-found", message: "no such model" };
      },
    });

    const resolved = resolveSettings(
      { path: file },
      { model: "known/missing-model" },
      {},
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;

    const endpoint = await resolveHostEndpoint(resolved.value, adapter, {});
    assert.equal(endpoint.ok, false);
    assert.equal(!endpoint.ok && endpoint.code, "model-not-found");
    assert.match(!endpoint.ok ? endpoint.text : "", /^look: config error: model-not-found:/);

    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook({ path: file }, {}, { model: "known/missing-model" }, {
      host: adapter,
      fetchImpl,
      env: {},
      memo: createOmissionMemo(),
    });
    assert.match(String(run), /^look: config error: model-not-found:/);
    assert.equal(calls.length, 0);
  });
});

test("A3 bare plugin model without baseUrl is model-invalid even when env model is valid", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "foo" },
    { LOOK_MODEL: "real/model" },
  );
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "model-invalid");
});

test("A4 invalid plugin baseUrl is not replaced by env base URL", async () => {
  await withTempPng(async (file) => {
    const env = {
      LOOK_MODEL: "real/model",
      LOOK_API_BASE_URL: "http://127.0.0.1:9/v1",
    };
    const resolved = resolveSettings(
      { path: file },
      { baseUrl: "not a url" },
      env,
    );
    assert.equal(resolved.ok, true);
    assert.equal(resolved.ok && resolved.value.direct, true);

    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook({ path: file }, {}, { baseUrl: "not a url" }, {
      host: null,
      fetchImpl,
      env,
      memo: createOmissionMemo(),
    });
    assert.match(String(run), /^look: config error: base-url-missing:/);
    assert.equal(calls.length, 0);
  });
});

test("A5 host mode: invalid plugin baseUrl is not replaced by host/env base URL", async () => {
  await withTempPng(async (file) => {
    const host = makeEndpoint({
      baseUrl: "https://host.example/v1",
      apiKey: "HOST-KEY",
      credentialKind: "key",
      hostCredential: true,
    });
    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook(
      { path: file },
      {},
      { model: "p/m", baseUrl: "not a url" },
      {
        host: makeAdapter(host),
        fetchImpl,
        env: {
          LOOK_API_BASE_URL: "http://127.0.0.1:9/v1",
          LOOK_API_KEY: "ENV-KEY",
        },
        memo: createOmissionMemo(),
      },
    );
    assert.match(String(run), /^look: config error: base-url-missing:/);
    assert.equal(calls.length, 0);
  });
});

test("A6 invalid plugin reasoningEffort is not replaced by env reasoning effort", async () => {
  await withTempPng(async (file) => {
    const env = { LOOK_REASONING_EFFORT: "high" };
    const resolved = resolveSettings(
      { path: file },
      { model: "p/m", reasoningEffort: "medium" },
      env,
    );
    assert.equal(resolved.ok, false);
    assert.equal(!resolved.ok && resolved.code, "invalid-option");

    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook(
      { path: file },
      {},
      { model: "p/m", reasoningEffort: "medium" },
      {
        host: null,
        fetchImpl,
        env,
        memo: createOmissionMemo(),
      },
    );
    assert.match(String(run), /^look: config error: invalid-option:/);
    assert.equal(calls.length, 0);
  });
});

test("A7 invalid plugin maxImageBytes is not replaced by env max image bytes", () => {
  for (const value of [0, -1, "abc"]) {
    const result = resolveSettings(
      { path: "x.png" },
      { model: "p/m", maxImageBytes: value },
      { LOOK_MAX_IMAGE_BYTES: "2048" },
    );
    assert.equal(result.ok, false, `expected maxImageBytes=${JSON.stringify(value)} to fail`);
    assert.equal(!result.ok && result.code, "invalid-option");
  }
});

test("A8 invalid plugin timeoutMs is not replaced by env timeout", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "p/m", timeoutMs: 0 },
    { LOOK_TIMEOUT_MS: "5000" },
  );
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "invalid-option");
});

test("A9 tool arg model wins over plugin model even when it later fails", () => {
  const result = resolveSettings(
    { path: "x.png", model: "ghost/x" },
    { model: "plugin/valid" },
    {},
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.model, "ghost/x");
  assert.deepEqual(result.ok ? result.value.modelRef : undefined, {
    providerID: "ghost",
    modelID: "x",
  });
});

test("A10 malformed plugin option types fail closed as invalid-option", () => {
  const malformed = [
    { model: 123 },
    { baseUrl: 1 },
    { apiKey: true },
    { allowUnknownProtocol: "yes" },
    { defaultPrompt: 5 },
    { reasoningEffort: 3 },
    { maxImageBytes: true },
    { timeoutMs: {} },
  ];

  for (const options of malformed) {
    const result = normalizeOptions(options);
    assert.equal(
      result.ok,
      false,
      `expected ${JSON.stringify(options)} to be rejected`,
    );
    assert.equal(!result.ok && result.code, "invalid-option");
  }
});

test("A11 wrong plugin apiKey is sent and not replaced by host/env keys", async () => {
  await withTempPng(async (file) => {
    const env = { LOOK_API_KEY: "ENV-KEY" };
    const host = makeEndpoint({
      baseUrl: "http://127.0.0.1:1234/v1",
      apiKey: "HOST-KEY",
      credentialKind: "key",
      hostCredential: true,
    });

    const resolved = resolveSettings(
      { path: file },
      { model: "p/m", apiKey: "WRONG" },
      env,
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    const endpoint = await resolveHostEndpoint(resolved.value, makeAdapter(host), env);
    assert.equal(endpoint.ok && endpoint.value.apiKey, "WRONG");

    const { fetchImpl, calls } = recordingFetch(() =>
      jsonResponse({ error: { message: "unauthorized" } }, 401),
    );
    const run = await runLook(
      { path: file },
      {},
      { model: "p/m", apiKey: "WRONG" },
      {
        host: makeAdapter(host),
        fetchImpl,
        env,
        memo: createOmissionMemo(),
      },
    );

    assert.equal(calls.length, 1);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer WRONG");
    assert.match(String(run), /^look: API error 401/);
  });
});

test("A12 runLook surfaces provider-not-found as a config error with zero fetches", async () => {
  await withTempPng(async (file) => {
    const requested: ModelRef[] = [];
    const adapter = makeAdapter(makeEndpoint(), {
      async resolve(ref) {
        requested.push(ref);
        return { ok: false, code: "provider-not-found", message: "missing" };
      },
    });
    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook({ path: file }, {}, { model: "ghost/nope" }, {
      host: adapter,
      fetchImpl,
      env: { LOOK_MODEL: "real/model" },
      memo: createOmissionMemo(),
    });

    assert.equal(typeof run, "string");
    assert.match(String(run), /^look: config error: provider-not-found:/);
    assert.equal(calls.length, 0);
    assert.deepEqual(requested, [{ providerID: "ghost", modelID: "nope" }]);
  });
});

// ---------------------------------------------------------------------------
// Boundary semantics: document the current contract
// ---------------------------------------------------------------------------

test("B1 empty-string options are treated as absent except reasoningEffort", async () => {
  const model = resolveSettings(
    { path: "x.png" },
    { model: "" },
    { LOOK_MODEL: "env/model" },
  );
  assert.equal(model.ok && model.value.model, "env/model");

  const base = resolveSettings(
    { path: "x.png" },
    { model: "p/m", baseUrl: "" },
    {},
  );
  assert.equal(base.ok && base.value.baseUrl, undefined);
  const baseUrl = await resolveHostEndpoint(
    base.ok ? base.value : settings(),
    makeAdapter(
      makeEndpoint({ baseUrl: "", apiKey: "", credentialKind: "none" }),
    ),
    {
      LOOK_API_BASE_URL: "http://127.0.0.1:9/v1",
      LOOK_API_KEY: "ENV-KEY",
    },
  );
  assert.equal(baseUrl.ok && baseUrl.value.baseUrl, "http://127.0.0.1:9/v1");

  const apiKey = resolveSettings(
    { path: "x.png" },
    { model: "p/m", apiKey: "" },
    {},
  );
  assert.equal(apiKey.ok && apiKey.value.apiKey, undefined);
  const key = await resolveHostEndpoint(
    apiKey.ok ? apiKey.value : settings(),
    makeAdapter(
      makeEndpoint({
        baseUrl: "https://host.example/v1",
        apiKey: "",
        credentialKind: "none",
        hostCredential: false,
      }),
    ),
    { LOOK_API_KEY: "ENV-KEY" },
  );
  assert.equal(key.ok && key.value.apiKey, "ENV-KEY");

  const prompt = resolveSettings(
    { path: "x.png" },
    { model: "p/m", defaultPrompt: "" },
    { LOOK_DEFAULT_PROMPT: "ENV PROMPT" },
  );
  assert.equal(prompt.ok && prompt.value.prompt, "ENV PROMPT");

  const effort = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: "" },
    { LOOK_REASONING_EFFORT: "high" },
  );
  assert.equal(effort.ok, false);
  assert.equal(!effort.ok && effort.code, "invalid-option");
});

test("B4 null option values are treated as absent", async () => {
  const normalized = normalizeOptions({
    model: null,
    baseUrl: null,
    apiKey: null,
    defaultPrompt: null,
    reasoningEffort: null,
    allowUnknownProtocol: null,
    maxImageBytes: null,
    timeoutMs: null,
  });
  assert.equal(normalized.ok, true);

  const model = resolveSettings(
    { path: "x.png" },
    { model: null },
    { LOOK_MODEL: "env/model" },
  );
  assert.equal(model.ok && model.value.model, "env/model");

  const effortFromEnv = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: null },
    { LOOK_REASONING_EFFORT: "high" },
  );
  assert.equal(effortFromEnv.ok && effortFromEnv.value.reasoningEffort, "high");

  const effortDefault = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: null },
    {},
  );
  assert.equal(effortDefault.ok && effortDefault.value.reasoningEffort, "low");
});

// Current behavior, not a correctness requirement: unknown keys are silently
// ignored by normalizeOptions and never reach the precedence chain.
test("known limitation: unknown option keys are ignored (candidate for hardening)", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEfforts: "max" },
    {},
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.reasoningEffort, "low");
});

// Current behavior, not a correctness requirement: malformed numeric env
// values silently fall back to the built-in defaults instead of failing closed.
test("known limitation: invalid numeric env values fall back to defaults (candidate for hardening)", () => {
  const bytes = resolveSettings(
    { path: "x.png" },
    { model: "p/m" },
    { LOOK_MAX_IMAGE_BYTES: "abc" },
  );
  assert.equal(bytes.ok && bytes.value.maxImageBytes, 10 * 1024 * 1024);

  const timeout = resolveSettings(
    { path: "x.png" },
    { model: "p/m" },
    { LOOK_TIMEOUT_MS: "abc" },
  );
  assert.equal(timeout.ok && timeout.value.timeoutMs, 120000);
});
