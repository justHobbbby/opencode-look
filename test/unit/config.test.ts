import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";

const { normalizeOptions, parseModelRef, resolveSettings } = (look as any).__test;

test("json set: plugin model selects host mode and ignores env", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "plugin/model" },
    { LOOK_MODEL: "env/model" },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.mode, "host");
  assert.equal(result.value.model, "plugin/model");
  assert.deepEqual(result.value.modelRef, { providerID: "plugin", modelID: "model" });
});

test("env set: no plugin model is direct mode and uses LOOK_MODEL verbatim", () => {
  const result = resolveSettings(
    { path: "x.png" },
    {},
    { LOOK_MODEL: "vendor/wire-model" },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.mode, "direct");
  assert.equal(result.value.model, "vendor/wire-model");
  assert.equal(result.value.modelRef, undefined);
});

test("model missing produces model-missing", () => {
  const result = resolveSettings({ path: "x.png" }, {}, {});
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "model-missing");
});

test("bare plugin model is model-invalid even when env model is valid", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "bare-vision" },
    { LOOK_MODEL: "vendor/model" },
  );
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "model-invalid");
  assert.match(!result.ok ? result.message : "", /provider\/model/);
});

test("reasoningEffort: json set reads plugin only, env set reads env only", () => {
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

  const defaultEffort = resolveSettings({ path: "x.png" }, { model: "p/m" }, {});
  assert.equal(defaultEffort.ok && defaultEffort.value.reasoningEffort, "low");
});

test("invalid reasoningEffort values are rejected with the allowed enum", () => {
  for (const value of ["medium", "minimal", "", "arbitrary"]) {
    const plugin = resolveSettings(
      { path: "x.png" },
      { model: "p/m", reasoningEffort: value },
      {},
    );
    assert.equal(plugin.ok, false, `plugin ${JSON.stringify(value)}`);
    if (plugin.ok) continue;
    assert.equal(plugin.code, "invalid-option");
    assert.match(plugin.message, /none\|low\|high\|max/);
  }

  for (const value of ["medium", "", "arbitrary"]) {
    const envSet = resolveSettings(
      { path: "x.png" },
      {},
      { LOOK_MODEL: "m", LOOK_REASONING_EFFORT: value },
    );
    assert.equal(envSet.ok, false, `env ${JSON.stringify(value)}`);
    assert.match(!envSet.ok ? envSet.message : "", /none\|low\|high\|max/);
  }
});

test("prompt: arg > set default > built-in, never mixed across sets", () => {
  const env = { LOOK_DEFAULT_PROMPT: "ENV PROMPT" };
  const plugin = { model: "p/m", defaultPrompt: "PLUGIN PROMPT" };

  const arg = resolveSettings({ path: "x.png", prompt: "ARG PROMPT" }, plugin, env);
  assert.equal(arg.ok && arg.value.prompt, "ARG PROMPT");

  const pluginOnly = resolveSettings({ path: "x.png" }, plugin, env);
  assert.equal(pluginOnly.ok && pluginOnly.value.prompt, "PLUGIN PROMPT");

  const builtInFromJson = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.match(builtInFromJson.ok ? builtInFromJson.value.prompt : "", /Describe this image/);

  const envSet = resolveSettings({ path: "x.png" }, {}, { ...env, LOOK_MODEL: "m" });
  assert.equal(envSet.ok && envSet.value.prompt, "ENV PROMPT");

  const builtInFromEnv = resolveSettings(
    { path: "x.png" },
    {},
    { LOOK_MODEL: "m" },
  );
  assert.match(builtInFromEnv.ok ? builtInFromEnv.value.prompt : "", /Describe this image/);
});

test("maxImageBytes and timeoutMs: set-local plugin/env with defaults", () => {
  const env = {
    LOOK_MAX_IMAGE_BYTES: "2048",
    LOOK_TIMEOUT_MS: "5000",
  };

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

test("malformed plugin option types fail as invalid-option", () => {
  for (const options of [
    { model: 123 },
    { model: "p/m", allowUnknownProtocol: "yes" },
    { model: "p/m", defaultPrompt: 5 },
    { model: "p/m", reasoningEffort: 3 },
    { model: "p/m", maxImageBytes: -1 },
    { model: "p/m", timeoutMs: "nope" },
  ]) {
    const result = resolveSettings({ path: "x.png" }, options, {});
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.code, "invalid-option");
  }
});

test("model-ref parser splits on the first slash only", () => {
  assert.deepEqual(parseModelRef("openrouter/meta/llama-3"), {
    providerID: "openrouter",
    modelID: "meta/llama-3",
  });
  assert.equal(parseModelRef("bare-model"), undefined);
  assert.equal(parseModelRef("/model"), undefined);
  assert.equal(parseModelRef("provider/"), undefined);
});

test("normalizeOptions accepts an empty object and null", () => {
  assert.equal(normalizeOptions({}).ok, true);
  assert.equal(normalizeOptions(null).ok, true);
  assert.equal(normalizeOptions("bad").ok, false);
});
