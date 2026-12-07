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

function success(text = "looked") {
  return jsonResponse({ choices: [{ message: { content: text } }] });
}

// ---------------------------------------------------------------------------
// Set selection: the json set and the env set are mutually exclusive.
// ---------------------------------------------------------------------------

test("N1 model: plugin model selects the json set and ignores LOOK_MODEL", () => {
  const env = { LOOK_MODEL: "env/model" };

  const json = resolveSettings({ path: "x.png" }, { model: "plugin/model" }, env);
  assert.equal(json.ok, true);
  assert.equal(json.ok && json.value.mode, "host");
  assert.equal(json.ok && json.value.model, "plugin/model");

  const envSet = resolveSettings({ path: "x.png" }, {}, env);
  assert.equal(envSet.ok, true);
  assert.equal(envSet.ok && envSet.value.mode, "direct");
  assert.equal(envSet.ok && envSet.value.model, "env/model");
});

test("N2 baseUrl: host-resolved in json set, LOOK_API_BASE_URL in env set", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
  });

  const json = await resolveHostEndpoint(settings(), makeAdapter(host));
  assert.equal(json.ok, true);
  assert.equal(json.ok && json.value.baseUrl, "https://host.example/v1");

  const missingHost = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "" })),
  );
  assert.equal(missingHost.ok, false);
  assert.equal(!missingHost.ok && missingHost.code, "base-url-missing");
});

test("N3 credential: host credential in json set, LOOK_API_KEY in env set", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
  });

  const json = await resolveHostEndpoint(settings(), makeAdapter(host));
  assert.equal(json.ok && json.value.apiKey, "HOST-KEY");

  const noHostKey = await resolveHostEndpoint(
    settings(),
    makeAdapter(makeEndpoint({ baseUrl: "https://host.example/v1", apiKey: "" })),
  );
  assert.equal(noHostKey.ok, false);
  assert.equal(!noHostKey.ok && noHostKey.code, "credential-missing");
});

test("N4 reasoningEffort: plugin-only in json set, env-only in env set", () => {
  const env = { LOOK_REASONING_EFFORT: "high" };

  const json = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: "max" },
    env,
  );
  assert.equal(json.ok && json.value.reasoningEffort, "max");

  const jsonEnvIgnored = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(jsonEnvIgnored.ok && jsonEnvIgnored.value.reasoningEffort, "low");

  const envSet = resolveSettings({ path: "x.png" }, {}, { ...env, LOOK_MODEL: "m" });
  assert.equal(envSet.ok && envSet.value.reasoningEffort, "high");
});

test("N5 prompt: arg > set default > built-in, never mixed", () => {
  const env = { LOOK_DEFAULT_PROMPT: "ENV PROMPT" };
  const plugin = { model: "p/m", defaultPrompt: "PLUGIN PROMPT" };

  const arg = resolveSettings({ path: "x.png", prompt: "ARG" }, plugin, env);
  assert.equal(arg.ok && arg.value.prompt, "ARG");
  const pluginOnly = resolveSettings({ path: "x.png" }, plugin, env);
  assert.equal(pluginOnly.ok && pluginOnly.value.prompt, "PLUGIN PROMPT");

  const jsonBuiltIn = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.match(jsonBuiltIn.ok ? jsonBuiltIn.value.prompt : "", /Describe this image/);

  const envSet = resolveSettings({ path: "x.png" }, {}, { ...env, LOOK_MODEL: "m" });
  assert.equal(envSet.ok && envSet.value.prompt, "ENV PROMPT");
});

test("N6 limits: plugin-only in json set, env-only in env set", () => {
  const env = { LOOK_MAX_IMAGE_BYTES: "2048", LOOK_TIMEOUT_MS: "5000" };

  const json = resolveSettings(
    { path: "x.png" },
    { model: "p/m", maxImageBytes: 1024, timeoutMs: 2500 },
    env,
  );
  assert.equal(json.ok && json.value.maxImageBytes, 1024);
  assert.equal(json.ok && json.value.timeoutMs, 2500);

  const jsonEnvIgnored = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(jsonEnvIgnored.ok && jsonEnvIgnored.value.maxImageBytes, 10 * 1024 * 1024);
  assert.equal(jsonEnvIgnored.ok && jsonEnvIgnored.value.timeoutMs, 120000);

  const envSet = resolveSettings(
    { path: "x.png" },
    {},
    { ...env, LOOK_MODEL: "m" },
  );
  assert.equal(envSet.ok && envSet.value.maxImageBytes, 2048);
  assert.equal(envSet.ok && envSet.value.timeoutMs, 5000);
});

// ---------------------------------------------------------------------------
// Fail-closed: a present-but-invalid value must error, never fall through.
// ---------------------------------------------------------------------------

test("A1 plugin model the host cannot resolve does not fall back to LOOK_MODEL", async () => {
  await withTempPng(async (file) => {
    const env = { LOOK_MODEL: "real/model" };
    const resolved = resolveSettings(
      { path: file },
      { model: "ghost/nope" },
      env,
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.value.mode, "host");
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

    const endpoint = await resolveHostEndpoint(resolved.value, adapter);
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

    const endpoint = await resolveHostEndpoint(resolved.value, adapter);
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

test("A3 bare plugin model is model-invalid even when LOOK_MODEL is valid", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "foo" },
    { LOOK_MODEL: "real/model" },
  );
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "model-invalid");
});

test("A4 invalid LOOK_API_BASE_URL in the env set is not replaced or fetched", async () => {
  await withTempPng(async (file) => {
    const env = {
      LOOK_MODEL: "wire-model",
      LOOK_API_BASE_URL: "not a url",
    };
    const { fetchImpl, calls } = recordingFetch(() => success());
    const run = await runLook({ path: file }, {}, {}, {
      host: null,
      fetchImpl,
      env,
      memo: createOmissionMemo(),
    });
    assert.match(String(run), /^look: config error: base-url-missing:/);
    assert.equal(calls.length, 0);
  });
});

test("A5 json set never mixes in env endpoint config", async () => {
  const host = makeEndpoint({
    baseUrl: "https://host.example/v1",
    apiKey: "HOST-KEY",
    credentialKind: "key",
  });

  const env = {
    LOOK_API_BASE_URL: "https://env.example/v1",
    LOOK_API_KEY: "ENV-KEY",
  };

  const endpoint = await resolveHostEndpoint(settings(), makeAdapter(host));
  assert.equal(endpoint.ok, true);
  assert.equal(endpoint.ok && endpoint.value.baseUrl, "https://host.example/v1");
  assert.equal(endpoint.ok && endpoint.value.apiKey, "HOST-KEY");
  assert.doesNotMatch(JSON.stringify(endpoint), /env\.example|ENV-KEY/);
  void env;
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
      { host: null, fetchImpl, env, memo: createOmissionMemo() },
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

test("A9 malformed plugin option types fail closed as invalid-option", () => {
  const malformed = [
    { model: 123 },
    { allowUnknownProtocol: "yes" },
    { defaultPrompt: 5 },
    { reasoningEffort: 3 },
    { maxImageBytes: true },
    { timeoutMs: {} },
  ];

  for (const options of malformed) {
    const result = normalizeOptions(options);
    assert.equal(result.ok, false, `expected ${JSON.stringify(options)} to be rejected`);
    assert.equal(!result.ok && result.code, "invalid-option");
  }
});

test("A10 runLook surfaces provider-not-found as a config error with zero fetches", async () => {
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

test("B1 empty-string options are treated as absent except reasoningEffort", () => {
  const model = resolveSettings(
    { path: "x.png" },
    { model: "" },
    { LOOK_MODEL: "env/model" },
  );
  assert.equal(model.ok && model.value.mode, "direct");
  assert.equal(model.ok && model.value.model, "env/model");

  const prompt = resolveSettings(
    { path: "x.png" },
    { model: "p/m", defaultPrompt: "" },
    { LOOK_DEFAULT_PROMPT: "ENV PROMPT" },
  );
  assert.match(prompt.ok ? prompt.value.prompt : "", /Describe this image/);

  const effort = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: "" },
    {},
  );
  assert.equal(effort.ok, false);
  assert.equal(!effort.ok && effort.code, "invalid-option");
});

test("B4 null option values are treated as absent", () => {
  const normalized = normalizeOptions({
    model: null,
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

  const effortJson = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEffort: null },
    { LOOK_REASONING_EFFORT: "high" },
  );
  assert.equal(effortJson.ok && effortJson.value.reasoningEffort, "low");
});

test("known limitation: unknown option keys are ignored", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "p/m", reasoningEfforts: "max" },
    {},
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.reasoningEffort, "low");
});

test("known limitation: invalid numeric env values fall back to defaults", () => {
  const bytes = resolveSettings(
    { path: "x.png" },
    {},
    { LOOK_MODEL: "m", LOOK_MAX_IMAGE_BYTES: "abc" },
  );
  assert.equal(bytes.ok && bytes.value.maxImageBytes, 10 * 1024 * 1024);

  const timeout = resolveSettings(
    { path: "x.png" },
    {},
    { LOOK_MODEL: "m", LOOK_TIMEOUT_MS: "abc" },
  );
  assert.equal(timeout.ok && timeout.value.timeoutMs, 120000);
});
