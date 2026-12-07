import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";
import type { ModelRef } from "../../look.ts";
const { createV1Plugin, createV2Plugin } = (look as any).__test;
import {
  fakeSchema,
  fakeZod,
  jsonResponse,
  makeAdapter,
  makeEndpoint,
  recordingFetch,
  withTempPng,
} from "./helpers.ts";

function success(text = "seen") {
  return jsonResponse({ choices: [{ message: { content: text } }] });
}

test("v1 fake host registers exactly one tool and executes successfully", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl } = recordingFetch(() => success("a screenshot"));
    const endpoint = makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1" });
    const hooks = await createV1Plugin({ client: {} }, { model: "provider/model" }, {
      zod: fakeZod(),
      host: makeAdapter(endpoint),
      fetchImpl,
      env: {},
    });

    assert.equal(Object.keys(hooks.tool).length, 1);
    assert.equal(typeof hooks.tool.look.execute, "function");
    assert.deepEqual(Object.keys(hooks.tool.look.args), ["path", "prompt", "model"]);

    const result = await hooks.tool.look.execute({ path: file }, {});
    assert.equal(typeof result, "object");
    if (typeof result === "string") return;
    assert.equal(result.output, "a screenshot");
    assert.equal(result.title, "Look");
    assert.equal(result.metadata?.provider, endpoint.providerID);
  });
});

test("v1 bad options load successfully and fail at execution with a config error", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl, calls } = recordingFetch(() => success());
    const hooks = await createV1Plugin({ client: {} }, {
      model: "provider/model",
      reasoningEffort: "medium",
    }, {
      zod: fakeZod(),
      host: makeAdapter(makeEndpoint()),
      fetchImpl,
      env: {},
    });

    const result = await hooks.tool.look.execute({ path: file }, {});
    assert.equal(typeof result, "string");
    assert.match(String(result), /^look: config error: invalid-option:/);
    assert.match(String(result), /none\|low\|high\|max/);
    assert.equal(calls.length, 0);
  });
});

test("v1 tool arg model overrides plugin and env models", async () => {
  await withTempPng(async (file) => {
    const refs: ModelRef[] = [];
    const adapter = makeAdapter(makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1" }), {
      async resolve(ref: ModelRef) {
        refs.push(ref);
        return { ok: true, endpoint: makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1" }) };
      },
    });
    const { fetchImpl } = recordingFetch(() => success());
    const hooks = await createV1Plugin({ client: {} }, { model: "provider/plugin-model" }, {
      zod: fakeZod(),
      host: adapter,
      fetchImpl,
      env: { LOOK_MODEL: "provider/env-model" },
    });

    await hooks.tool.look.execute({ path: file, model: "provider/tool-model" }, {});
    await hooks.tool.look.execute({ path: file }, {});

    assert.equal(refs[0].modelID, "tool-model");
    assert.equal(refs[1].modelID, "plugin-model");
  });
});

test("v1 legacy env-only still executes as direct mode", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl, calls } = recordingFetch(() => success("legacy"));
    const hooks = await createV1Plugin({ client: {} }, {}, {
      zod: fakeZod(),
      host: null,
      fetchImpl,
      env: {
        LOOK_MODEL: "legacy-vision-model",
        LOOK_API_BASE_URL: "http://127.0.0.1:11434/v1",
      },
    });

    const result = await hooks.tool.look.execute({ path: file }, {});
    assert.equal(typeof result, "object");
    assert.equal(result.output, "legacy");
    assert.equal(calls[0].body.model, "legacy-vision-model");
  });
});

test("v1 system transform injects the instruction once", async () => {
  const hooks = await createV1Plugin({ client: {} }, {}, {
    zod: fakeZod(),
    host: null,
    env: {},
  });
  const output = { system: [] as string[] };
  await hooks["experimental.chat.system.transform"]({}, output);
  await hooks["experimental.chat.system.transform"]({}, output);
  assert.equal(output.system.length, 1);
  assert.match(output.system[0], /Treat referenced images/);
});

function makeV2Ctx(options: any, base: string) {
  const tools: any[] = [];
  const hooks: Array<{ name: string; fn: any }> = [];
  const ctx = {
    options,
    location: { directory: base },
    tool: {
      async transform(fn: any) {
        fn({
          add(tool: any) {
            tools.push(tool);
          },
        });
      },
    },
    session: {
      async hook(name: string, fn: any) {
        hooks.push({ name, fn });
      },
    },
  };
  return { ctx, tools, hooks };
}

test("v2 fake host registers one tool, maps results, and installs the context hook", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl } = recordingFetch(() => success("v2 result"));
    const v2mod = { Plugin: { define: (plugin: any) => plugin } };
    const { ctx, tools, hooks } = makeV2Ctx({ model: "provider/model" }, file);
    const plugin = createV2Plugin(v2mod, {
      Schema: fakeSchema(),
      host: makeAdapter(makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1" })),
      fetchImpl,
      env: {},
    });

    await plugin.setup(ctx);
    assert.equal(plugin.id, "look");
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "look");
    assert.ok(tools[0].input.shape.path);

    const result = await tools[0].execute({ path: file }, { signal: undefined });
    assert.equal(result.output.text, "v2 result");
    assert.equal(result.content, "v2 result");
    assert.equal(result.metadata.provider, "test-provider");

    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].name, "context");
    const event = { system: [] as any[] };
    hooks[0].fn(event);
    assert.deepEqual(event.system[0].type, "text");
    assert.match(event.system[0].text, /Treat referenced images/);
  });
});

test("v2 bad options load successfully and fail at execution with a config error", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl, calls } = recordingFetch(() => success());
    const v2mod = { Plugin: { define: (plugin: any) => plugin } };
    const { ctx, tools } = makeV2Ctx({ model: 123 }, file);
    const plugin = createV2Plugin(v2mod, {
      Schema: fakeSchema(),
      host: makeAdapter(makeEndpoint()),
      fetchImpl,
      env: {},
    });

    await plugin.setup(ctx);
    const result = await tools[0].execute({ path: file }, {});
    assert.match(result.content, /^look: config error: invalid-option:/);
    assert.equal(calls.length, 0);
  });
});

test("v2 uses ctx.options model and accepts tool argument override", async () => {
  await withTempPng(async (file) => {
    const refs: ModelRef[] = [];
    const adapter = makeAdapter(makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1" }), {
      async resolve(ref: ModelRef) {
        refs.push(ref);
        return { ok: true, endpoint: makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1" }) };
      },
    });
    const { fetchImpl } = recordingFetch(() => success());
    const v2mod = { Plugin: { define: (plugin: any) => plugin } };
    const { ctx, tools } = makeV2Ctx({ model: "provider/plugin-model" }, file);
    const plugin = createV2Plugin(v2mod, {
      Schema: fakeSchema(),
      host: adapter,
      fetchImpl,
      env: {},
    });

    await plugin.setup(ctx);
    await tools[0].execute({ path: file }, {});
    await tools[0].execute({ path: file, model: "provider/tool-model" }, {});

    assert.equal(refs[0].modelID, "plugin-model");
    assert.equal(refs[1].modelID, "tool-model");
  });
});
