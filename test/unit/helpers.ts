import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostAdapter, ResolvedEndpoint } from "../../look.ts";

export const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

export async function withTempPng<T>(fn: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "opencode-look-test-"));
  const file = join(dir, "test.png");
  await writeFile(file, PNG_BYTES);
  try {
    return await fn(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export type RecordedCall = {
  url: string;
  init: RequestInit;
  body: any;
};

export function recordingFetch(
  handler: (call: RecordedCall, index: number) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: any, init: any) => {
    const call: RecordedCall = {
      url: String(input),
      init,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export function makeEndpoint(overrides: Partial<ResolvedEndpoint> = {}): ResolvedEndpoint {
  return {
    providerID: "test-provider",
    modelID: "test-model",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiKey: "",
    credentialKind: "none",
    protocol: "openai-chat",
    protocolHint: "openai-compatible",
    imageCapable: true,
    source: "host",
    hostCredential: false,
    ...overrides,
  };
}

export function makeAdapter(
  endpoint: ResolvedEndpoint,
  overrides: Partial<HostAdapter> = {},
): HostAdapter {
  return {
    host: "v1",
    async listProviderIDs() {
      return [endpoint.providerID];
    },
    async resolve() {
      return { ok: true, endpoint };
    },
    async confirmRemote() {
      return true;
    },
    ...overrides,
  };
}

export function fakeZod(): any {
  const chain = () => {
    const api: any = {
      min() {
        return api;
      },
      optional() {
        return api;
      },
      describe() {
        return api;
      },
    };
    return api;
  };
  return { string: () => chain() };
}

export function fakeSchema(): any {
  return {
    Struct: (shape: any) => ({ shape }),
    String: { annotate: () => ({ type: "string" }) },
    optional: (schema: any) => schema,
  };
}
