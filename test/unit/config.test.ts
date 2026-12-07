import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";

const { normalizeOptions, parseModelRef, resolveSettings } = (look as any).__test;

test("model precedence: tool arg > plugin > env", () => {
  const env = { LOOK_MODEL: "env/model" };
  const plugin = { model: "plugin/model" };

  const withBoth = resolveSettings({ path: "x.png", model: "tool/model" }, plugin, env);
  assert.equal(withBoth.ok, true);
  assert.equal(withBoth.ok && withBoth.value.model, "tool/model");

  const withPlugin = resolveSettings({ path: "x.png" }, plugin, env);
  assert.equal(withPlugin.ok, true);
  assert.equal(withPlugin.ok && withPlugin.value.model, "plugin/model");

  const envOnly = resolveSettings({ path: "x.png" }, {}, env);
  assert.equal(envOnly.ok, true);
  assert.equal(envOnly.ok && envOnly.value.model, "env/model");
});

test("model missing produces model-missing", () => {
  const result = resolveSettings({ path: "x.png" }, {}, {});
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "model-missing");
});

test("baseUrl and apiKey precedence: plugin over env", () => {
  const result = resolveSettings(
    { path: "x.png" },
    {
      model: "p/m",
      baseUrl: "https://plugin.example/v1",
      apiKey: "PLUGIN-KEY",
    },
    {
      LOOK_API_BASE_URL: "https://env.example/v1",
      LOOK_API_KEY: "ENV-KEY",
    },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.baseUrl, "https://plugin.example/v1");
  assert.equal(result.value.apiKey, "PLUGIN-KEY");
});

test("reasoningEffort precedence and default low", () => {
  const base = { model: "p/m" };
  const env = { LOOK_REASONING_EFFORT: "high" };

  const plugin = resolveSettings({ path: "x.png" }, { ...base, reasoningEffort: "max" }, env);
  assert.equal(plugin.ok && plugin.value.reasoningEffort, "max");

  const envOnly = resolveSettings({ path: "x.png" }, base, env);
  assert.equal(envOnly.ok && envOnly.value.reasoningEffort, "high");

  const fallback = resolveSettings({ path: "x.png" }, base, {});
  assert.equal(fallback.ok && fallback.value.reasoningEffort, "low");
});

test("reasoningEffort none is accepted from plugin and env", () => {
  const plugin = resolveSettings({ path: "x.png" }, { model: "p/m", reasoningEffort: "none" }, {});
  assert.equal(plugin.ok && plugin.value.reasoningEffort, "none");

  const env = resolveSettings({ path: "x.png" }, { model: "p/m" }, {
    LOOK_REASONING_EFFORT: "none",
  });
  assert.equal(env.ok && env.value.reasoningEffort, "none");
});

test("invalid reasoningEffort values are rejected with the allowed enum", () => {
  for (const value of ["medium", "minimal", "", "arbitrary"]) {
    const result = resolveSettings(
      { path: "x.png" },
      { model: "p/m", reasoningEffort: value },
      {},
    );
    assert.equal(result.ok, false, `expected ${JSON.stringify(value)} to be rejected`);
    if (result.ok) continue;
    assert.equal(result.code, "invalid-option");
    assert.match(result.message, /none\|low\|high\|max/);
  }

  const fromEnv = resolveSettings({ path: "x.png" }, { model: "p/m" }, {
    LOOK_REASONING_EFFORT: "medium",
  });
  assert.equal(fromEnv.ok, false);
  assert.match(!fromEnv.ok ? fromEnv.message : "", /none\|low\|high\|max/);
});

test("prompt precedence: arg > plugin > env > built-in", () => {
  const env = { LOOK_DEFAULT_PROMPT: "ENV PROMPT" };
  const plugin = { model: "p/m", defaultPrompt: "PLUGIN PROMPT" };

  const arg = resolveSettings({ path: "x.png", prompt: "ARG PROMPT" }, plugin, env);
  assert.equal(arg.ok && arg.value.prompt, "ARG PROMPT");

  const pluginOnly = resolveSettings({ path: "x.png" }, plugin, env);
  assert.equal(pluginOnly.ok && pluginOnly.value.prompt, "PLUGIN PROMPT");

  const envOnly = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(envOnly.ok && envOnly.value.prompt, "ENV PROMPT");

  const builtIn = resolveSettings({ path: "x.png" }, { model: "p/m" }, {});
  assert.equal(builtIn.ok, true);
  assert.match(builtIn.ok ? builtIn.value.prompt : "", /Describe this image/);
});

test("maxImageBytes and timeoutMs precedence: plugin > env > default", () => {
  const env = {
    LOOK_MAX_IMAGE_BYTES: "2048",
    LOOK_TIMEOUT_MS: "5000",
  };

  const plugin = resolveSettings(
    { path: "x.png" },
    { model: "p/m", maxImageBytes: 1024, timeoutMs: 2500 },
    env,
  );
  assert.equal(plugin.ok && plugin.value.maxImageBytes, 1024);
  assert.equal(plugin.ok && plugin.value.timeoutMs, 2500);

  const envOnly = resolveSettings({ path: "x.png" }, { model: "p/m" }, env);
  assert.equal(envOnly.ok && envOnly.value.maxImageBytes, 2048);
  assert.equal(envOnly.ok && envOnly.value.timeoutMs, 5000);

  const defaults = resolveSettings({ path: "x.png" }, { model: "p/m" }, {});
  assert.equal(defaults.ok && defaults.value.maxImageBytes, 10 * 1024 * 1024);
  assert.equal(defaults.ok && defaults.value.timeoutMs, 120000);
});

test("malformed plugin option types fail as invalid-option", () => {
  for (const options of [
    { model: 123 },
    { model: "p/m", baseUrl: 1 },
    { model: "p/m", apiKey: true },
    { model: "p/m", allowUnknownProtocol: "yes" },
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

test("mode selection: legacy env-only is direct even with a slash", () => {
  const result = resolveSettings({ path: "x.png" }, {}, { LOOK_MODEL: "vendor/wire-model" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.direct, true);
  assert.equal(result.value.modelRef, undefined);
});

test("mode selection: plugin baseUrl + bare model is direct", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "bare-vision", baseUrl: "http://127.0.0.1:11434/v1" },
    {},
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.direct, true);
});

test("mode selection: plugin bare model without baseUrl is invalid", () => {
  const result = resolveSettings({ path: "x.png" }, { model: "bare-vision" }, {});
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.code, "model-invalid");
});

test("mode selection: plugin baseUrl + provider model stays host mode", () => {
  const result = resolveSettings(
    { path: "x.png" },
    { model: "provider/model", baseUrl: "https://override.example/v1" },
    {},
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.direct, false);
  assert.deepEqual(result.ok ? result.value.modelRef : undefined, {
    providerID: "provider",
    modelID: "model",
  });
});

test("mode selection: bare tool arg is invalid unless direct mode", () => {
  const invalid = resolveSettings(
    { path: "x.png", model: "bare" },
    { model: "provider/plugin-model" },
    {},
  );
  assert.equal(invalid.ok, false);
  assert.equal(!invalid.ok && invalid.code, "model-invalid");

  const direct = resolveSettings({ path: "x.png", model: "bare" }, {}, { LOOK_MODEL: "env" });
  assert.equal(direct.ok, true);
  assert.equal(direct.ok && direct.value.direct, true);
});

test("normalizeOptions accepts an empty object and null", () => {
  assert.equal(normalizeOptions({}).ok, true);
  assert.equal(normalizeOptions(null).ok, true);
  assert.equal(normalizeOptions("bad").ok, false);
});
