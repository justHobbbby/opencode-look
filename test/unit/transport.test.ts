import { test } from "node:test";
import assert from "node:assert/strict";
import look from "../../look.ts";
import {
  jsonResponse,
  makeAdapter,
  makeEndpoint,
  recordingFetch,
  withTempPng,
} from "./helpers.ts";

const { buildChatRequest, buildReasoningPlan, createOmissionMemo, runLook, sendChat } =
  (look as any).__test;

const DATA_URL = "data:image/png;base64,AAAA";

function success(text = "looked") {
  return jsonResponse({ choices: [{ message: { content: text } }] });
}

function reasoningError() {
  return jsonResponse(
    { error: { message: "unsupported reasoning parameter: reasoning_effort" } },
    400,
  );
}

test("low/high/max bodies send reasoning_effort and never thinking", async () => {
  for (const effort of ["low", "high", "max"] as const) {
    const { fetchImpl, calls } = recordingFetch(() => success());
    const endpoint = makeEndpoint({ providerID: "openai", source: "host" });
    const plan = buildReasoningPlan(effort, endpoint);
    const result = await sendChat({
      endpoint,
      prompt: "p",
      dataUrl: DATA_URL,
      plan,
      timeoutMs: 1000,
      fetchImpl,
      memo: createOmissionMemo(),
      memoKey: `k-${effort}`,
    });

    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.reasoning_effort, effort);
    assert.equal("thinking" in calls[0].body, false);
  }
});

test("DeepSeek none sends thinking.disabled and no reasoning_effort", async () => {
  const { fetchImpl, calls } = recordingFetch(() => success());
  const endpoint = makeEndpoint({ providerID: "deepseek", source: "host" });
  const plan = buildReasoningPlan("none", endpoint);
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan,
    timeoutMs: 1000,
    fetchImpl,
    memo: createOmissionMemo(),
    memoKey: "deepseek-none",
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.thinking, { type: "disabled" });
  assert.equal("reasoning_effort" in calls[0].body, false);
});

test("generic none sends neither reasoning_effort nor thinking", async () => {
  const { fetchImpl, calls } = recordingFetch(() => success());
  const endpoint = makeEndpoint({ providerID: "openai", source: "host" });
  const plan = buildReasoningPlan("none", endpoint);
  await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan,
    timeoutMs: 1000,
    fetchImpl,
    memo: createOmissionMemo(),
    memoKey: "generic-none",
  });

  assert.equal(calls.length, 1);
  assert.equal("reasoning_effort" in calls[0].body, false);
  assert.equal("thinking" in calls[0].body, false);
});

test("low/high/max rejection retries exactly once without reasoning_effort", async () => {
  const { fetchImpl, calls } = recordingFetch((_call, index) =>
    index === 0 ? reasoningError() : success(),
  );
  const endpoint = makeEndpoint({ providerID: "openai" });
  const plan = buildReasoningPlan("high", endpoint);
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan,
    timeoutMs: 1000,
    fetchImpl,
    memo: createOmissionMemo(),
    memoKey: "retry-effort",
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.reasoning_effort, undefined);
  assert.equal(result.ok && result.value.fallback, true);
  assert.equal(result.ok && result.value.sent, false);
});

test("DeepSeek none rejection retries exactly once without thinking", async () => {
  const { fetchImpl, calls } = recordingFetch((_call, index) =>
    index === 0 ? reasoningError() : success(),
  );
  const endpoint = makeEndpoint({ providerID: "deepseek" });
  const plan = buildReasoningPlan("none", endpoint);
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan,
    timeoutMs: 1000,
    fetchImpl,
    memo: createOmissionMemo(),
    memoKey: "retry-none-disabled",
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal("thinking" in calls[1].body, false);
  assert.equal("reasoning_effort" in calls[1].body, false);
});

test("generic none rejection does not retry", async () => {
  const { fetchImpl, calls } = recordingFetch(() => reasoningError());
  const endpoint = makeEndpoint({ providerID: "openai" });
  const plan = buildReasoningPlan("none", endpoint);
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan,
    timeoutMs: 1000,
    fetchImpl,
    memo: createOmissionMemo(),
    memoKey: "no-retry-none",
  });

  assert.equal(result.ok, false);
  assert.equal(calls.length, 1);
});

test("non-matching statuses never retry, even with a reasoning body", async () => {
  for (const status of [401, 403, 404, 429, 500]) {
    const { fetchImpl, calls } = recordingFetch(() =>
      jsonResponse({ error: { message: "reasoning unsupported" } }, status),
    );
    const endpoint = makeEndpoint({ providerID: "openai" });
    const plan = buildReasoningPlan("low", endpoint);
    const result = await sendChat({
      endpoint,
      prompt: "p",
      dataUrl: DATA_URL,
      plan,
      timeoutMs: 1000,
      fetchImpl,
      memo: createOmissionMemo(),
      memoKey: `status-${status}`,
    });
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1, `status ${status}`);
  }
});

test("400 with a non-reasoning body never retries", async () => {
  const { fetchImpl, calls } = recordingFetch(() =>
    jsonResponse({ error: { message: "bad image" } }, 400),
  );
  const endpoint = makeEndpoint();
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("low", endpoint),
    timeoutMs: 1000,
    fetchImpl,
    memo: createOmissionMemo(),
    memoKey: "non-matching-body",
  });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 1);
});

test("omission memoization is per endpoint and per field", async () => {
  const memo = createOmissionMemo();
  const memoKey = memo.key("v1", "deepseek", "m");

  // First effort request is rejected and memoizes reasoning_effort.
  const first = recordingFetch((_call, index) => (index === 0 ? reasoningError() : success()));
  const endpoint = makeEndpoint({ providerID: "deepseek" });
  await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("max", endpoint),
    timeoutMs: 1000,
    fetchImpl: first.fetchImpl,
    memo,
    memoKey,
  });
  assert.equal(first.calls.length, 2);

  // A later effort request omits it from the start.
  const second = recordingFetch(() => success());
  const secondResult = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("max", endpoint),
    timeoutMs: 1000,
    fetchImpl: second.fetchImpl,
    memo,
    memoKey,
  });
  assert.equal(second.calls.length, 1);
  assert.equal(second.calls[0].body.reasoning_effort, undefined);
  assert.equal(secondResult.ok && secondResult.value.sent, false);

  // Field-specific: the deepseek none plan still sends thinking.
  const third = recordingFetch(() => success());
  await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("none", endpoint),
    timeoutMs: 1000,
    fetchImpl: third.fetchImpl,
    memo,
    memoKey,
  });
  assert.deepEqual(third.calls[0].body.thinking, { type: "disabled" });
});

test("buildChatRequest includes auth only when a key exists", () => {
  const withKey = buildChatRequest(
    makeEndpoint({ baseUrl: "https://api.example.com/v1", apiKey: "KEY" }),
    "p",
    DATA_URL,
    buildReasoningPlan("low", makeEndpoint()),
    new Set(),
  );
  assert.equal(withKey.headers.Authorization, "Bearer KEY");
  assert.equal(withKey.url, "https://api.example.com/v1/chat/completions");

  const withoutKey = buildChatRequest(
    makeEndpoint({ baseUrl: "http://127.0.0.1:1234/v1", apiKey: "" }),
    "p",
    DATA_URL,
    buildReasoningPlan("low", makeEndpoint()),
    new Set(),
  );
  assert.equal("Authorization" in withoutKey.headers, false);
});

test("credentials are redacted from transport errors", async () => {
  const endpoint = makeEndpoint({ apiKey: "SECRET-KEY" });
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("low", endpoint),
    timeoutMs: 1000,
    fetchImpl: (async () => {
      throw new Error("network failed with SECRET-KEY");
    }) as typeof fetch,
    memo: createOmissionMemo(),
    memoKey: "redact",
  });

  assert.equal(result.ok, false);
  assert.doesNotMatch(!result.ok ? result.error : "", /SECRET-KEY/);
  assert.match(!result.ok ? result.error : "", /\[redacted\]/);
});

test("remote denial prevents any fetch", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl, calls } = recordingFetch(() => success());
    const endpoint = makeEndpoint({
      baseUrl: "https://remote.example/v1",
      apiKey: "K",
      source: "direct",
    });
    const result = await runLook(
      { path: file },
      {},
      {},
      {
        host: null,
        fetchImpl,
        env: {
          LOOK_MODEL: "bare-model",
          LOOK_API_BASE_URL: endpoint.baseUrl,
          LOOK_API_KEY: "K",
        },
        confirmRemote: async () => false,
        memo: createOmissionMemo(),
      },
    );

    assert.equal(result, "look: user denied sending this image to a remote endpoint");
    assert.equal(calls.length, 0);
  });
});

test("metadata only exposes safe endpoint and reasoning fields", async () => {
  await withTempPng(async (file) => {
    const { fetchImpl } = recordingFetch(() => success("a cat"));
    const endpoint = makeEndpoint({
      providerID: "deepseek",
      modelID: "deepseek-chat",
      baseUrl: "http://127.0.0.1:1234/v1",
      apiKey: "SECRET-KEY",
    });
    const result = await runLook(
      { path: file },
      {},
      { model: "deepseek/deepseek-chat", reasoningEffort: "high" },
      {
        host: makeAdapter(endpoint),
        fetchImpl,
        env: {},
        memo: createOmissionMemo(),
      },
    );

    assert.equal(typeof result, "object");
    if (typeof result === "string") return;
    assert.equal(result.output, "a cat");
    assert.deepEqual(Object.keys(result.metadata ?? {}).sort(), [
      "credentialKind",
      "model",
      "protocol",
      "provider",
      "reasoning.fallback",
      "reasoning.mode",
      "reasoning.requested",
      "reasoning.sent",
      "source",
    ]);
    assert.doesNotMatch(JSON.stringify(result.metadata), /SECRET-KEY/);
    assert.equal(result.metadata?.["reasoning.requested"], "high");
    assert.equal(result.metadata?.["reasoning.mode"], "effort");
  });
});

test("DeepSeek none retry memoizes only thinking, not reasoning_effort", async () => {
  const memo = createOmissionMemo();
  const memoKey = memo.key("v2", "deepseek", "deepseek-chat");

  const first = recordingFetch((_call, index) =>
    index === 0 ? reasoningError() : success(),
  );
  const endpoint = makeEndpoint({ providerID: "deepseek", source: "host" });
  await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("none", endpoint),
    timeoutMs: 1000,
    fetchImpl: first.fetchImpl,
    memo,
    memoKey,
  });
  assert.equal(first.calls.length, 2);
  assert.equal(memo.isOmitted(memoKey, "thinking"), true);
  assert.equal(memo.isOmitted(memoKey, "reasoning_effort"), false);

  const second = recordingFetch(() => success());
  const result = await sendChat({
    endpoint,
    prompt: "p",
    dataUrl: DATA_URL,
    plan: buildReasoningPlan("low", endpoint),
    timeoutMs: 1000,
    fetchImpl: second.fetchImpl,
    memo,
    memoKey,
  });
  assert.equal(second.calls.length, 1);
  assert.equal(second.calls[0].body.reasoning_effort, "low");
  assert.equal(result.ok && result.value.sent, true);
});
