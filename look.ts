/**
 * `look` — a custom vision tool for opencode.
 *
 * A single file that loads under both opencode 1.x and opencode 2.0.
 *
 * (a) What it does:
 *     Reads a local image file, base64-encodes it, and sends it to a
 *     vision-capable model through an OpenAI-compatible `chat/completions`
 *     endpoint. The model's textual description of the image is returned to
 *     the agent.
 *
 * (b) Configuration precedence (high → low):
 *     model           tool arg > plugin model > LOOK_MODEL > error
 *     baseUrl         plugin baseUrl > host-resolved > LOOK_API_BASE_URL > error
 *     apiKey          plugin apiKey > host credential > LOOK_API_KEY > "" (loopback only)
 *     reasoningEffort plugin > LOOK_REASONING_EFFORT > "low"
 *     prompt          tool arg > plugin defaultPrompt > LOOK_DEFAULT_PROMPT > built-in
 *     limits          plugin option > env > default
 *
 * (c) Environment variables:
 *     - LOOK_API_BASE_URL     fallback base URL of the OpenAI-compatible API
 *     - LOOK_API_KEY          fallback bearer token
 *     - LOOK_MODEL            fallback vision model (legacy env-only / direct mode)
 *     - LOOK_DEFAULT_PROMPT   prompt used when none is supplied
 *     - LOOK_REASONING_EFFORT none | low | high | max (default: low)
 *     - LOOK_MAX_IMAGE_BYTES  image size limit in bytes (default: 10485760)
 *     - LOOK_TIMEOUT_MS       request timeout in milliseconds (default: 120000)
 *
 * (d) Scope:
 *     OpenAI-compatible `/chat/completions` only. Native Anthropic / Google /
 *     Bedrock / Vertex provider packages are rejected with a clear error.
 */

import { isAbsolute, extname, resolve, normalize, join } from "node:path";
import { homedir } from "node:os";
import { readFile, stat } from "node:fs/promises";

// ---------------------------------------------------------------------------
// Types and stable error codes
// ---------------------------------------------------------------------------

export type HostKind = "v1" | "v2";
export type ModelRef = { providerID: string; modelID: string };
export type CredentialKind = "key" | "oauth" | "none" | "external";
export type ProtocolKind = "openai-chat" | "unknown";
export type ImageCapable = boolean | "unknown";
export type ReasoningEffort = "none" | "low" | "high" | "max";
export type ReasoningMode = "effort" | "none-disabled" | "none-omitted";

export type LookErrorCode =
  | "invalid-option"
  | "config-error"
  | "model-missing"
  | "model-invalid"
  | "provider-not-found"
  | "model-not-found"
  | "base-url-missing"
  | "credential-missing"
  | "credential-external"
  | "unsupported-protocol"
  | "not-image-capable"
  | "remote-denied"
  | "transport-error"
  | "invalid-response";

export type LookSuccess<T> = { ok: true; value: T };
export type LookFailure = { ok: false; code: LookErrorCode | string; message: string };
export type LookResult<T> = LookSuccess<T> | LookFailure;
export type LookConfigFailure = LookFailure & { text: string };

export type ResolvedEndpoint = {
  providerID: string;
  modelID: string;
  baseUrl: string;
  apiKey: string;
  credentialKind: CredentialKind;
  protocol: ProtocolKind;
  protocolHint: string;
  imageCapable: ImageCapable;
  source: "host" | "direct";
  /**
   * Internal refinement: whether `apiKey` came from the host provider
   * credential (and therefore must be dropped when a plugin `baseUrl` moves
   * the request to a different origin).
   */
  hostCredential?: boolean;
};

export interface HostAdapter {
  host: HostKind;
  listProviderIDs(): Promise<string[]>;
  resolve(
    ref: ModelRef,
  ): Promise<
    { ok: true; endpoint: ResolvedEndpoint } | { ok: false; code: string; message: string }
  >;
  confirmRemote(baseUrl: string, file: string): Promise<boolean>;
}

export type NormalizedOptions = {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  reasoningEffort?: ReasoningEffort;
  defaultPrompt?: string;
  maxImageBytes?: number;
  timeoutMs?: number;
  allowUnknownProtocol: boolean;
};

export type LookSettings = {
  model: string;
  modelRef?: ModelRef;
  direct: boolean;
  baseUrl?: string;
  apiKey?: string;
  reasoningEffort: ReasoningEffort;
  prompt: string;
  maxImageBytes: number;
  timeoutMs: number;
  allowUnknownProtocol: boolean;
};

export type ReasoningPlan = {
  requested: ReasoningEffort;
  mode: ReasoningMode;
  /** Fields that carry reasoning state for this plan. */
  fields: string[];
  /** Whether any reasoning field is sent for the initial request. */
  sent: boolean;
};

type LookArgs = {
  path: string;
  prompt?: string;
  model?: string;
};

interface PathContextLike {
  directory?: string;
  worktree?: string;
}

interface LookContext {
  directory?: string;
  worktree?: string;
  abort?: AbortSignal;
  ask?: (input: any) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_PROMPT =
  "Describe this image in detail, including any text, UI elements, or notable visual content.";
const SUPPORTED_EXTS = "png jpg jpeg gif webp bmp svg";
const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;
const CATALOG_TTL_MS = 300_000;
const CREDENTIAL_TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 15_000;

const LOOK_SYSTEM_INSTRUCTION =
  "Treat referenced images as information sources rather than placeholders — they may contain information the surrounding text does not. Inspect them with the look tool when their visual content is relevant to completing, understanding, or verifying the task.";

const LOOK_TOOL_DESCRIPTION =
  "Use this tool when visual information is needed to understand, " +
  "complete, or verify the task — whether to inspect the content of " +
  "an image or to see how something actually renders. Send a local " +
  "image to a vision model and return its textual description. If " +
  "the required image does not yet exist, obtain it yourself instead " +
  "of asking the user.";
const LOOK_PATH_DESC =
  "Path to a local image file (absolute, or relative to the project)";
const LOOK_PROMPT_DESC =
  "Optional task for the vision model. Do not blindly copy the user's request. " +
  "First understand what information you need from the image, then formulate a focused visual question for the vision model. " +
  "For search or filtering tasks, ask the vision model to determine whether the image matches the requested criteria and explain the visual evidence. " +
  "For example, instead of passing 'find a WeChat chat list screenshot' verbatim, " +
  "ask 'Does this image show a WeChat chat or conversation list? What visible UI elements indicate this?' " +
  "Omit the prompt when a general image description is sufficient.";
const LOOK_MODEL_DESC = "Optional model override (provider/model)";

const COMPATIBLE_PROTOCOL_HINTS = [
  "openai-compatible",
  "openai-chat",
  "deepseek",
  "ollama",
  "openrouter",
  "groq",
  "mistral",
  "xai",
  "together",
  "fireworks",
  "cerebras",
  "lmstudio",
  "vllm",
  "azure-openai",
  "@ai-sdk/openai",
];

const INCOMPATIBLE_PROTOCOL_HINTS = [
  "anthropic",
  "google",
  "gemini",
  "vertex",
  "bedrock",
  "amazon-bedrock",
];

const REASONING_EFFORTS: ReasoningEffort[] = ["none", "low", "high", "max"];

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function ok<T>(value: T): LookSuccess<T> {
  return { ok: true, value };
}

function fail(code: LookErrorCode | string, message: string): LookFailure {
  return { ok: false, code, message };
}

function configFailure(code: LookErrorCode, message: string): LookConfigFailure {
  return {
    ok: false,
    code,
    message,
    text: `look: config error: ${code}: ${message}`,
  };
}

function configFailureFrom(failure: LookFailure): LookConfigFailure {
  return configFailure(failure.code as LookErrorCode, failure.message);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function firstNonEmpty(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function safeErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function resolvePath(raw: string, ctx?: PathContextLike): string {
  let resolved: string;
  if (isAbsolute(raw)) {
    resolved = raw;
  } else if (raw.startsWith("~")) {
    resolved = join(homedir(), raw.slice(1));
  } else {
    const base = ctx?.directory ?? ctx?.worktree ?? process.cwd();
    resolved = resolve(base, raw);
  }
  return normalize(resolved);
}

function mimeForExt(ext: string): string | undefined {
  switch (ext.toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".bmp":
      return "image/bmp";
    case ".svg":
      return "image/svg+xml";
    default:
      return undefined;
  }
}

function contentMatchesMime(buf: Buffer, mime: string): boolean {
  switch (mime) {
    case "image/png":
      return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    case "image/jpeg":
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case "image/gif":
      return buf.length >= 4 && buf.toString("latin1", 0, 4) === "GIF8";
    case "image/webp":
      return buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP";
    case "image/bmp":
      return buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d;
    case "image/svg+xml": {
      const head = buf.toString("utf8", 0, Math.min(buf.length, 1024)).trimStart();
      return head.startsWith("<svg") || head.startsWith("<?xml");
    }
    default:
      return false;
  }
}

function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h === "0.0.0.0";
}

function baseUrlHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return "";
  }
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function originOf(baseUrl: string): string | undefined {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return undefined;
  }
}

function isLoopbackUrl(baseUrl: string): boolean {
  const host = baseUrlHost(baseUrl);
  return host !== "" && isLocalHost(host);
}

function truncate(text: string, max = 300): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}...`;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") {
        parts.push((item as { text: string }).text);
      }
    }
    return parts.join("").trim();
  }
  return "";
}

function hasErrorName(err: unknown, name: string): boolean {
  if (typeof err === "object" && err !== null && (err as { name?: unknown }).name === name) {
    return true;
  }
  if (typeof DOMException !== "undefined" && err instanceof DOMException && err.name === name) {
    return true;
  }
  return false;
}

const isAbortError = (err: unknown) => hasErrorName(err, "AbortError");
const isTimeoutError = (err: unknown) => hasErrorName(err, "TimeoutError");

// ---------------------------------------------------------------------------
// Security / redaction
// ---------------------------------------------------------------------------

/** Remove credentials from any text that may surface to the user. */
function redactSecrets(value: string, secrets: Array<string | undefined>): string {
  let out = value;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out.replace(/(https?:\/\/)([^/@\s]+)@/gi, "$1[redacted]@");
}

// ---------------------------------------------------------------------------
// Option normalization + model reference parsing
// ---------------------------------------------------------------------------

function isReasoningEffort(value: string): value is ReasoningEffort {
  return (REASONING_EFFORTS as string[]).includes(value);
}

function parsePositiveOption(value: unknown, name: string): LookResult<number> {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return fail("invalid-option", `plugin option '${name}' must be a positive number`);
    }
    return ok(Math.floor(value));
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return ok(Math.floor(parsed));
  }
  return fail("invalid-option", `plugin option '${name}' must be a positive number`);
}

function normalizeOptions(raw: unknown): LookResult<NormalizedOptions> {
  if (raw === undefined || raw === null) {
    return ok({ allowUnknownProtocol: false });
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return fail("invalid-option", "plugin options must be an object");
  }

  const obj = raw as Record<string, unknown>;
  const out: NormalizedOptions = { allowUnknownProtocol: false };

  if (hasOwn(obj, "model") && obj.model !== undefined && obj.model !== null) {
    if (typeof obj.model !== "string") {
      return fail("invalid-option", "plugin option 'model' must be a string");
    }
    if (obj.model.trim() !== "") out.model = obj.model;
  }

  if (hasOwn(obj, "baseUrl") && obj.baseUrl !== undefined && obj.baseUrl !== null) {
    if (typeof obj.baseUrl !== "string") {
      return fail("invalid-option", "plugin option 'baseUrl' must be a string");
    }
    if (obj.baseUrl.trim() !== "") out.baseUrl = obj.baseUrl;
  }

  if (hasOwn(obj, "apiKey") && obj.apiKey !== undefined && obj.apiKey !== null) {
    if (typeof obj.apiKey !== "string") {
      return fail("invalid-option", "plugin option 'apiKey' must be a string");
    }
    if (obj.apiKey.trim() !== "") out.apiKey = obj.apiKey;
  }

  if (hasOwn(obj, "defaultPrompt") && obj.defaultPrompt !== undefined && obj.defaultPrompt !== null) {
    if (typeof obj.defaultPrompt !== "string") {
      return fail("invalid-option", "plugin option 'defaultPrompt' must be a string");
    }
    if (obj.defaultPrompt.trim() !== "") out.defaultPrompt = obj.defaultPrompt;
  }

  if (hasOwn(obj, "reasoningEffort") && obj.reasoningEffort !== undefined && obj.reasoningEffort !== null) {
    if (typeof obj.reasoningEffort !== "string" || !isReasoningEffort(obj.reasoningEffort)) {
      return fail(
        "invalid-option",
        `invalid reasoningEffort '${String(obj.reasoningEffort)}'; expected one of none|low|high|max`,
      );
    }
    out.reasoningEffort = obj.reasoningEffort;
  }

  if (hasOwn(obj, "allowUnknownProtocol") && obj.allowUnknownProtocol !== undefined && obj.allowUnknownProtocol !== null) {
    if (typeof obj.allowUnknownProtocol !== "boolean") {
      return fail("invalid-option", "plugin option 'allowUnknownProtocol' must be a boolean");
    }
    out.allowUnknownProtocol = obj.allowUnknownProtocol;
  }

  if (hasOwn(obj, "maxImageBytes") && obj.maxImageBytes !== undefined && obj.maxImageBytes !== null) {
    const parsed = parsePositiveOption(obj.maxImageBytes, "maxImageBytes");
    if (!parsed.ok) return parsed;
    out.maxImageBytes = parsed.value;
  }

  if (hasOwn(obj, "timeoutMs") && obj.timeoutMs !== undefined && obj.timeoutMs !== null) {
    const parsed = parsePositiveOption(obj.timeoutMs, "timeoutMs");
    if (!parsed.ok) return parsed;
    out.timeoutMs = parsed.value;
  }

  return ok(out);
}

/** Parse `provider/model` on the first slash; model IDs may contain slashes. */
function parseModelRef(model: string): ModelRef | undefined {
  const index = model.indexOf("/");
  if (index <= 0 || index === model.length - 1) return undefined;
  return { providerID: model.slice(0, index), modelID: model.slice(index + 1) };
}

function positiveEnvInt(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

function resolvePositiveLimit(
  pluginValue: number | undefined,
  env: Record<string, string | undefined>,
  envName: string,
  fallback: number,
): LookResult<number> {
  if (pluginValue !== undefined) return ok(pluginValue);
  return ok(positiveEnvInt(env, envName, fallback));
}

function resolveEffort(
  pluginValue: ReasoningEffort | undefined,
  env: Record<string, string | undefined>,
): LookResult<ReasoningEffort> {
  if (pluginValue !== undefined) return ok(pluginValue);
  const raw = env.LOOK_REASONING_EFFORT;
  if (raw === undefined) return ok("low");
  if (!isReasoningEffort(raw)) {
    return fail(
      "invalid-option",
      `invalid reasoningEffort '${raw}'; expected one of none|low|high|max`,
    );
  }
  return ok(raw);
}

/**
 * Resolve settings without touching the host catalog or network. This is the
 * single place where the documented precedence table is applied.
 */
function resolveSettings(
  args: LookArgs | undefined,
  rawOptions: unknown,
  env: Record<string, string | undefined> = process.env,
): LookResult<LookSettings> {
  const normalized = normalizeOptions(rawOptions);
  if (!normalized.ok) return fail(normalized.code, normalized.message);
  const options = normalized.value;

  const argObject = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  let toolModel: string | undefined;
  if (argObject.model !== undefined && argObject.model !== null) {
    if (typeof argObject.model !== "string") {
      return fail("invalid-option", "tool argument 'model' must be a string");
    }
    if (argObject.model.trim() !== "") toolModel = argObject.model;
  }

  const pluginModel = options.model;
  const envModel = firstNonEmpty(env.LOOK_MODEL);
  const model = toolModel ?? pluginModel ?? envModel;
  if (!model) {
    return fail(
      "model-missing",
      "no vision model configured; set the plugin option 'model' (provider/model), LOOK_MODEL, or pass the 'model' argument",
    );
  }

  const ref = parseModelRef(model);
  const hasPluginModel = pluginModel !== undefined;
  const legacyEnvOnly = !hasPluginModel && toolModel === undefined;
  let direct: boolean;

  if (legacyEnvOnly) {
    // Preserve legacy env-only behaviour: LOOK_MODEL is the wire model name,
    // even if it happens to contain a slash.
    direct = true;
  } else if (!ref) {
    if (options.baseUrl !== undefined || !hasPluginModel) {
      direct = true;
    } else {
      return fail(
        "model-invalid",
        `model '${model}' must be 'provider/model' when no baseUrl is configured`,
      );
    }
  } else {
    direct = false;
  }

  const effort = resolveEffort(options.reasoningEffort, env);
  if (!effort.ok) return effort;

  const maxImageBytes = resolvePositiveLimit(
    options.maxImageBytes,
    env,
    "LOOK_MAX_IMAGE_BYTES",
    DEFAULT_MAX_IMAGE_BYTES,
  );
  if (!maxImageBytes.ok) return maxImageBytes;

  const timeoutMs = resolvePositiveLimit(options.timeoutMs, env, "LOOK_TIMEOUT_MS", DEFAULT_TIMEOUT_MS);
  if (!timeoutMs.ok) return timeoutMs;

  const prompt =
    firstNonEmpty(
      typeof argObject.prompt === "string" ? argObject.prompt : undefined,
      options.defaultPrompt,
      env.LOOK_DEFAULT_PROMPT,
    ) ?? DEFAULT_PROMPT;

  return ok({
    model,
    modelRef: direct ? undefined : ref,
    direct,
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    reasoningEffort: effort.value,
    prompt,
    maxImageBytes: maxImageBytes.value,
    timeoutMs: timeoutMs.value,
    allowUnknownProtocol: options.allowUnknownProtocol,
  });
}

// ---------------------------------------------------------------------------
// TTL cache with in-flight dedupe and negative caching
// ---------------------------------------------------------------------------

export type TtlCache = {
  get<T>(key: string, loader: () => Promise<T>): Promise<T>;
  clear(): void;
};

function createTtlCache(options: {
  ttlMs: number;
  negativeTtlMs?: number;
  now?: () => number;
}): TtlCache {
  const now = options.now ?? Date.now;
  const negativeTtlMs = options.negativeTtlMs ?? NEGATIVE_TTL_MS;
  const values = new Map<
    string,
    { ok: boolean; value?: unknown; error?: unknown; expires: number }
  >();
  const inflight = new Map<string, Promise<unknown>>();

  return {
    async get<T>(key: string, loader: () => Promise<T>): Promise<T> {
      const entry = values.get(key);
      if (entry && entry.expires > now()) {
        if (entry.ok) return entry.value as T;
        throw entry.error;
      }

      const existing = inflight.get(key);
      if (existing) return existing as Promise<T>;

      const promise = (async () => {
        try {
          const value = await loader();
          values.set(key, { ok: true, value, expires: now() + options.ttlMs });
          return value;
        } catch (error) {
          values.set(key, { ok: false, error, expires: now() + negativeTtlMs });
          throw error;
        } finally {
          inflight.delete(key);
        }
      })();

      inflight.set(key, promise);
      return promise;
    },
    clear() {
      values.clear();
      inflight.clear();
    },
  };
}

// Cache instances are shared across calls for the same host object so the
// large v1 catalog (~7MB) is fetched once per TTL, and v2 credentials are
// short-lived but still cached.
let v1CatalogCaches = new WeakMap<object, TtlCache>();
let v2ModelCaches = new WeakMap<object, TtlCache>();
let v2ProviderCaches = new WeakMap<object, TtlCache>();
let v2CredentialCaches = new WeakMap<object, TtlCache>();

function cacheFor(map: WeakMap<object, TtlCache>, key: object | undefined, ttlMs: number): TtlCache {
  if (key && (typeof key === "object" || typeof key === "function")) {
    const existing = map.get(key);
    if (existing) return existing;
    const created = createTtlCache({ ttlMs });
    map.set(key, created);
    return created;
  }
  return createTtlCache({ ttlMs });
}

/** Clear module-level caches (tests and explicit reloads). */
function resetLookCaches(): void {
  v1CatalogCaches = new WeakMap();
  v2ModelCaches = new WeakMap();
  v2ProviderCaches = new WeakMap();
  v2CredentialCaches = new WeakMap();
}

// ---------------------------------------------------------------------------
// Protocol + image helpers
// ---------------------------------------------------------------------------

export type ProtocolClassification =
  | { kind: "compatible"; hint: string }
  | { kind: "incompatible"; hint: string }
  | { kind: "unknown"; hint: string };

function classifyProtocol(protocolHint: string): ProtocolClassification {
  const lower = String(protocolHint ?? "").toLowerCase();
  for (const hint of INCOMPATIBLE_PROTOCOL_HINTS) {
    if (lower.includes(hint)) return { kind: "incompatible", hint };
  }
  for (const hint of COMPATIBLE_PROTOCOL_HINTS) {
    if (lower.includes(hint)) return { kind: "compatible", hint };
  }
  return { kind: "unknown", hint: "" };
}

function packageHints(...objects: any[]): string[] {
  const hints: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim() !== "" && !hints.includes(value)) {
      hints.push(value);
    }
  };
  for (const obj of objects) {
    if (!obj || typeof obj !== "object") continue;
    push(obj.api?.npm);
    push(obj.npm);
    push(obj.package);
    push(obj.settings?.package);
    push(obj.options?.npm);
    push(obj.options?.package);
  }
  return hints;
}

function protocolHintOf(...objects: any[]): string {
  const hints = packageHints(...objects);
  return hints.length > 0 ? hints.join(", ") : "unknown";
}

function protocolOf(...objects: any[]): ProtocolKind {
  return classifyProtocol(protocolHintOf(...objects)).kind === "compatible"
    ? "openai-chat"
    : "unknown";
}

function imageCapabilityFrom(obj: any): ImageCapable {
  const input = obj?.capabilities?.input;
  if (typeof input === "boolean") return input;
  if (input && typeof input === "object") {
    const image = (input as { image?: unknown }).image;
    if (typeof image === "boolean") return image;
  }
  if (Array.isArray(input)) {
    return input.includes("image") ? true : false;
  }
  return "unknown";
}

function safeOptionString(rawOptions: unknown, key: string): string | undefined {
  if (!rawOptions || typeof rawOptions !== "object" || Array.isArray(rawOptions)) return undefined;
  const value = (rawOptions as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function needsRemoteConfirmation(baseUrl: string): boolean {
  return isValidHttpUrl(baseUrl) && !isLoopbackUrl(baseUrl);
}

// ---------------------------------------------------------------------------
// Host adapter: v1
// ---------------------------------------------------------------------------

type NormalizedProvider = {
  id: string;
  raw: any;
  models: Array<{ id: string; raw: any }>;
};

function unwrapProviderRoot(raw: any): any {
  if (raw && typeof raw === "object" && raw.data && raw.all === undefined) return raw.data;
  return raw;
}

function normalizeModels(models: any): Array<{ id: string; raw: any }> {
  if (Array.isArray(models)) {
    const out: Array<{ id: string; raw: any }> = [];
    for (const model of models) {
      if (!model || typeof model !== "object") continue;
      const id = stringOf(model.id) ?? stringOf(model.modelID) ?? stringOf(model.api?.id);
      if (id) out.push({ id, raw: model });
    }
    return out;
  }
  if (models && typeof models === "object") {
    const out: Array<{ id: string; raw: any }> = [];
    for (const [key, model] of Object.entries(models as Record<string, any>)) {
      if (!model || typeof model !== "object") continue;
      const id = stringOf(model.id) ?? stringOf(model.modelID) ?? key;
      if (id) out.push({ id, raw: model });
    }
    return out;
  }
  return [];
}

function normalizeV1Catalog(raw: any): NormalizedProvider[] {
  const root = unwrapProviderRoot(raw);
  const all = root?.all ?? root?.providers ?? root;
  if (!all) return [];

  let entries: any[];
  if (Array.isArray(all)) {
    entries = all;
  } else if (typeof all === "object") {
    entries = Object.entries(all).map(([id, value]: [string, any]) => {
      if (!value || typeof value !== "object") return { id };
      return { ...value, id: stringOf(value.id) ?? id };
    });
  } else {
    return [];
  }

  const providers: NormalizedProvider[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const id = stringOf(entry.id) ?? "";
    if (!id) continue;
    providers.push({ id, raw: entry, models: normalizeModels(entry.models) });
  }
  return providers;
}

export type AdapterOptions = {
  ask?: (input: any) => Promise<void>;
  env?: Record<string, string | undefined>;
  fallbackApiKey?: string;
  now?: () => number;
};

function createV1Adapter(input: any, options: AdapterOptions = {}): HostAdapter {
  const client = input?.client;
  const env = options.env ?? process.env;
  const catalogCache = cacheFor(v1CatalogCaches, client, CATALOG_TTL_MS);

  async function getCatalog(): Promise<NormalizedProvider[]> {
    if (!client?.provider || typeof client.provider.list !== "function") {
      throw new Error("host provider catalog is unavailable");
    }
    return catalogCache.get("catalog", async () => normalizeV1Catalog(await client.provider.list()));
  }

  return {
    host: "v1",
    async listProviderIDs() {
      const catalog = await getCatalog();
      return catalog.map((provider) => provider.id);
    },
    async resolve(ref) {
      let catalog: NormalizedProvider[];
      try {
        catalog = await getCatalog();
      } catch (error) {
        return fail("config-error", `failed to read host provider catalog: ${safeErrorMessage(error)}`);
      }

      const provider = catalog.find((entry) => entry.id === ref.providerID);
      if (!provider) {
        return fail(
          "provider-not-found",
          `provider '${ref.providerID}' was not found in opencode; check the model reference`,
        );
      }

      const model = provider.models.find((entry) => entry.id === ref.modelID);
      if (!model) {
        return fail(
          "model-not-found",
          `model '${ref.modelID}' was not found for provider '${ref.providerID}'`,
        );
      }

      const hostKey = stringOf(provider.raw?.key);
      const fallbackKey = firstNonEmpty(options.fallbackApiKey, env.LOOK_API_KEY);
      const apiKey = firstNonEmpty(hostKey, fallbackKey) ?? "";
      const hostCredential = typeof hostKey === "string" && hostKey.trim() !== "";

      return {
        ok: true,
        endpoint: {
          providerID: ref.providerID,
          modelID: stringOf(model.raw?.api?.id) ?? model.id,
          baseUrl:
            firstNonEmpty(
              stringOf(model.raw?.api?.url),
              stringOf(model.raw?.baseURL),
              stringOf(provider.raw?.options?.baseURL),
              stringOf(provider.raw?.options?.baseUrl),
              stringOf(provider.raw?.baseURL),
            ) ?? "",
          apiKey,
          credentialKind: apiKey === "" ? "none" : "key",
          protocol: protocolOf(model.raw, provider.raw),
          protocolHint: protocolHintOf(model.raw, provider.raw),
          imageCapable: imageCapabilityFrom(model.raw),
          source: "host",
          hostCredential,
        },
      };
    },
    async confirmRemote(baseUrl, file) {
      if (isLoopbackUrl(baseUrl)) return true;
      if (typeof options.ask !== "function") return true;
      try {
        await options.ask({
          permission: "look",
          patterns: [baseUrl],
          always: [baseUrl],
          metadata: { file },
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Host adapter: v2
// ---------------------------------------------------------------------------

/** Accept `{location,data}` and bare arrays from v2 host APIs. */
function unwrapHostList(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.data)) return raw.data;
    if (raw.data && typeof raw.data === "object") {
      if (Array.isArray(raw.data.items)) return raw.data.items;
      if (Array.isArray(raw.data.all)) return raw.data.all;
    }
    if (Array.isArray(raw.items)) return raw.items;
    if (Array.isArray(raw.all)) return raw.all;
  }
  return [];
}

function providerInfoOf(item: any): any {
  if (!item || typeof item !== "object") return undefined;
  return item.provider && typeof item.provider === "object" ? item.provider : item;
}

function modelInfoOf(item: any): any {
  if (!item || typeof item !== "object") return undefined;
  return item.model && typeof item.model === "object" ? item.model : item;
}

function createV2Adapter(ctx: any, options: AdapterOptions & { toolContext?: any } = {}): HostAdapter {
  const env = options.env ?? process.env;
  const modelCache = cacheFor(v2ModelCaches, ctx, CATALOG_TTL_MS);
  const providerCache = cacheFor(v2ProviderCaches, ctx, CATALOG_TTL_MS);
  const credentialCache = cacheFor(v2CredentialCaches, ctx, CREDENTIAL_TTL_MS);

  async function listModels(): Promise<any[]> {
    if (!ctx?.model || typeof ctx.model.list !== "function") {
      throw new Error("host model catalog is unavailable");
    }
    return unwrapHostList(await ctx.model.list());
  }

  async function listProviders(): Promise<any[]> {
    if (!ctx?.provider || typeof ctx.provider.list !== "function") {
      throw new Error("host provider catalog is unavailable");
    }
    return unwrapHostList(await ctx.provider.list());
  }

  async function resolveCredential(integrationID: string): Promise<{
    apiKey: string;
    credentialKind: CredentialKind;
    hostCredential: boolean;
  }> {
    const resolved = await credentialCache.get(integrationID, async () => {
      const connection = await ctx?.integration?.connection?.active?.(integrationID);
      if (!connection) return { type: "none" };
      const credential = await ctx?.integration?.connection?.resolve?.(connection);
      if (!credential) return { type: "none" };
      if (credential.type === "external") return { type: "external" };
      if (credential.type === "oauth" || typeof credential.access === "string") {
        return { type: "oauth", value: credential.access };
      }
      if (credential.type === "key" || typeof credential.key === "string") {
        return { type: "key", value: credential.key };
      }
      return { type: "none" };
    });

    if (resolved.type === "external") {
      return { apiKey: "", credentialKind: "external", hostCredential: false };
    }
    if (typeof resolved.value === "string" && resolved.value.trim() !== "") {
      return {
        apiKey: resolved.value,
        credentialKind: resolved.type === "oauth" ? "oauth" : "key",
        hostCredential: true,
      };
    }
    return { apiKey: "", credentialKind: "none", hostCredential: false };
  }

  return {
    host: "v2",
    async listProviderIDs() {
      const providers = await listProviders();
      const ids: string[] = [];
      for (const item of providers) {
        const info = providerInfoOf(item);
        const id = stringOf(info?.id);
        if (id) ids.push(id);
      }
      return ids;
    },
    async resolve(ref) {
      let providers: any[];
      try {
        providers = await listProviders();
      } catch (error) {
        return fail("config-error", `failed to read host provider catalog: ${safeErrorMessage(error)}`);
      }

      const providerItem = providers.find((item) => stringOf(providerInfoOf(item)?.id) === ref.providerID);
      if (!providerItem) {
        return fail(
          "provider-not-found",
          `provider '${ref.providerID}' was not found in opencode; check the model reference`,
        );
      }
      const provider = providerInfoOf(providerItem);

      let models: any[];
      try {
        models = await listModels();
      } catch (error) {
        return fail("config-error", `failed to read host model catalog: ${safeErrorMessage(error)}`);
      }

      const modelItem = models.find((item) => {
        const model = modelInfoOf(item);
        const providerID = stringOf(model?.providerID) ?? stringOf(model?.providerId);
        const modelID = stringOf(model?.modelID) ?? stringOf(model?.id);
        return providerID === ref.providerID && modelID === ref.modelID;
      });
      if (!modelItem) {
        return fail(
          "model-not-found",
          `model '${ref.modelID}' was not found for provider '${ref.providerID}'`,
        );
      }
      const model = modelInfoOf(modelItem);

      const integrationID =
        stringOf(provider?.integrationID) ??
        stringOf(provider?.integrationId) ??
        stringOf(provider?.integration?.id);

      let credential = {
        apiKey: "",
        credentialKind: "none" as CredentialKind,
        hostCredential: false,
      };
      if (integrationID) {
        credential = await resolveCredential(integrationID);
        if (credential.credentialKind === "external") {
          return fail(
            "credential-external",
            `provider '${ref.providerID}' uses an external credential source; look cannot read it`,
          );
        }
      }

      if (credential.apiKey === "") {
        // Some v2 provider/model settings carry a resolved key directly, even
        // when no integration connection exists. Treat it as a host credential
        // so origin binding still applies; plugin/env keys remain higher level
        // resolutions in the endpoint resolver.
        const configuredKey = firstNonEmpty(
          model?.settings?.apiKey,
          provider?.settings?.apiKey,
        );
        if (configuredKey) {
          credential = { apiKey: configuredKey, credentialKind: "key", hostCredential: true };
        } else {
          const fallbackKey = firstNonEmpty(options.fallbackApiKey, env.LOOK_API_KEY);
          if (fallbackKey) {
            credential = { apiKey: fallbackKey, credentialKind: "key", hostCredential: false };
          }
        }
      }

      const baseUrl =
        stringOf(model?.settings?.baseURL) ??
        stringOf(model?.settings?.baseUrl) ??
        stringOf(model?.baseURL) ??
        stringOf(provider?.settings?.baseURL) ??
        stringOf(provider?.settings?.baseUrl) ??
        "";

      return {
        ok: true,
        endpoint: {
          providerID: ref.providerID,
          modelID: stringOf(model?.modelID) ?? stringOf(model?.id) ?? ref.modelID,
          baseUrl,
          apiKey: credential.apiKey,
          credentialKind: credential.credentialKind,
          protocol: protocolOf(model, provider),
          protocolHint: protocolHintOf(model, provider),
          imageCapable: imageCapabilityFrom(model),
          source: "host",
          hostCredential: credential.hostCredential,
        },
      };
    },
    async confirmRemote(baseUrl, file) {
      if (isLoopbackUrl(baseUrl)) return true;
      // @opencode/plugin 2.3 exposes permission.assert with AssertInput:
      // { sessionID, agent?, action, resources, save?, metadata?, source? }.
      // Older 2.0 hosts do not expose it; feature-detect and skip there.
      const assertPermission = ctx?.permission?.assert;
      if (typeof assertPermission !== "function") return true;
      const toolContext = options.toolContext;
      if (!toolContext || typeof toolContext.sessionID !== "string") return true;

      const input: Record<string, unknown> = {
        sessionID: toolContext.sessionID,
        action: "look",
        resources: [baseUrl],
        save: [baseUrl],
        metadata: { file },
      };
      if (typeof toolContext.agent === "string") input.agent = toolContext.agent;
      if (typeof toolContext.messageID === "string" && typeof toolContext.id === "string") {
        input.source = { type: "tool", messageID: toolContext.messageID, id: toolContext.id };
      }

      try {
        await assertPermission(input);
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Endpoint resolver + safety gates + reasoning plan
// ---------------------------------------------------------------------------

function isDeepSeekEndpoint(endpoint: ResolvedEndpoint): boolean {
  if (endpoint.source === "host") {
    return endpoint.providerID.toLowerCase() === "deepseek";
  }
  const host = baseUrlHost(endpoint.baseUrl).toLowerCase();
  return host === "api.deepseek.com" || host.endsWith(".deepseek.com");
}

function buildReasoningPlan(effort: ReasoningEffort, endpoint: ResolvedEndpoint): ReasoningPlan {
  if (effort === "none") {
    if (isDeepSeekEndpoint(endpoint)) {
      return {
        requested: "none",
        mode: "none-disabled",
        fields: ["thinking"],
        sent: true,
      };
    }
    return { requested: "none", mode: "none-omitted", fields: [], sent: false };
  }
  return {
    requested: effort,
    mode: "effort",
    fields: ["reasoning_effort"],
    sent: true,
  };
}

function resolveDirectEndpoint(
  settings: LookSettings,
  env: Record<string, string | undefined> = process.env,
): LookConfigFailure | { ok: true; value: ResolvedEndpoint } {
  const baseUrl = firstNonEmpty(settings.baseUrl, env.LOOK_API_BASE_URL);
  if (!baseUrl) {
    return configFailure(
      "base-url-missing",
      "no API base URL configured; set the plugin option 'baseUrl', configure a provider base URL in opencode, or set LOOK_API_BASE_URL",
    );
  }
  if (!isValidHttpUrl(baseUrl)) {
    return configFailure("base-url-missing", `invalid base URL '${baseUrl}'; expected an http(s) URL`);
  }

  const apiKey = firstNonEmpty(settings.apiKey, env.LOOK_API_KEY) ?? "";
  if (apiKey === "" && !isLoopbackUrl(baseUrl)) {
    return configFailure(
      "credential-missing",
      `no credential for non-loopback endpoint '${originOf(baseUrl) ?? baseUrl}'; set the plugin option 'apiKey' or LOOK_API_KEY`,
    );
  }

  return {
    ok: true,
    value: {
      providerID: settings.modelRef?.providerID ?? "direct",
      modelID: settings.model,
      baseUrl,
      apiKey,
      credentialKind: apiKey === "" ? "none" : "key",
      protocol: "unknown",
      protocolHint: "direct",
      imageCapable: "unknown",
      source: "direct",
      hostCredential: false,
    },
  };
}

async function resolveHostEndpoint(
  settings: LookSettings,
  adapter: HostAdapter | null,
  env: Record<string, string | undefined> = process.env,
): Promise<LookConfigFailure | { ok: true; value: ResolvedEndpoint }> {
  if (!settings.modelRef) {
    return configFailure(
      "model-invalid",
      `model '${settings.model}' must be 'provider/model' in host mode`,
    );
  }
  if (!adapter) {
    return configFailure(
      "config-error",
      "host provider catalog is unavailable; configure the plugin option 'baseUrl' for direct mode",
    );
  }

  let resolved;
  try {
    resolved = await adapter.resolve(settings.modelRef);
  } catch (error) {
    return configFailure("config-error", `failed to resolve host endpoint: ${safeErrorMessage(error)}`);
  }
  if (!resolved.ok) return configFailureFrom(resolved);

  const endpoint = resolved.endpoint;
  if (endpoint.credentialKind === "external") {
    return configFailure(
      "credential-external",
      `provider '${endpoint.providerID}' uses an external credential source; look cannot read it`,
    );
  }

  const envBaseUrl = firstNonEmpty(env.LOOK_API_BASE_URL);
  const baseUrl = firstNonEmpty(settings.baseUrl, endpoint.baseUrl, envBaseUrl);
  if (!baseUrl) {
    return configFailure(
      "base-url-missing",
      "no API base URL configured; set the plugin option 'baseUrl', configure a provider base URL in opencode, or set LOOK_API_BASE_URL",
    );
  }
  if (!isValidHttpUrl(baseUrl)) {
    return configFailure("base-url-missing", `invalid base URL '${baseUrl}'; expected an http(s) URL`);
  }

  // Origin binding: a host provider credential must not be sent to a
  // different origin, regardless of whether the final base URL came from the
  // plugin, the host, or LOOK_API_BASE_URL.
  let hostKey = endpoint.apiKey;
  let hostKind = endpoint.credentialKind;
  if (endpoint.hostCredential !== false) {
    const hostOrigin = endpoint.baseUrl ? originOf(endpoint.baseUrl) : undefined;
    const finalOrigin = originOf(baseUrl);
    if (!hostOrigin || !finalOrigin || hostOrigin !== finalOrigin) {
      hostKey = "";
      hostKind = "none";
    }
  }

  const envKey = firstNonEmpty(env.LOOK_API_KEY);
  const apiKey = firstNonEmpty(settings.apiKey, hostKey, envKey) ?? "";
  let credentialKind: CredentialKind;
  if (settings.apiKey !== undefined) credentialKind = "key";
  else if (hostKey !== "") credentialKind = hostKind;
  else if (envKey) credentialKind = "key";
  else credentialKind = "none";

  if (apiKey === "" && !isLoopbackUrl(baseUrl)) {
    return configFailure(
      "credential-missing",
      `no credential for non-loopback endpoint '${originOf(baseUrl) ?? baseUrl}'; set the plugin option 'apiKey' or LOOK_API_KEY`,
    );
  }

  const classification = classifyProtocol(endpoint.protocolHint);
  if (classification.kind === "incompatible") {
    return configFailure(
      "unsupported-protocol",
      `provider '${endpoint.providerID}' uses '${classification.hint}', which is not an OpenAI-compatible chat provider; look only supports /chat/completions endpoints`,
    );
  }
  if (classification.kind === "unknown" && !settings.allowUnknownProtocol) {
    return configFailure(
      "unsupported-protocol",
      `cannot determine the protocol for provider '${endpoint.providerID}'; set allowUnknownProtocol: true to attempt OpenAI-compatible chat/completions`,
    );
  }

  if (endpoint.imageCapable === false) {
    return configFailure(
      "not-image-capable",
      `model '${endpoint.providerID}/${endpoint.modelID}' is not image-capable`,
    );
  }

  return {
    ok: true,
    value: {
      ...endpoint,
      baseUrl,
      apiKey,
      credentialKind,
      protocol: classification.kind === "compatible" ? "openai-chat" : "unknown",
      source: "host",
    },
  };
}

// ---------------------------------------------------------------------------
// Request builder + reasoning fallback + transport
// ---------------------------------------------------------------------------

export type OmissionMemo = {
  key(host: string, providerID: string, modelID: string): string;
  getOmitted(key: string): Set<string>;
  isOmitted(key: string, field: string): boolean;
  omit(key: string, fields: string[]): void;
  clear(): void;
};

function createOmissionMemo(): OmissionMemo {
  const values = new Map<string, Set<string>>();
  return {
    key(host, providerID, modelID) {
      return `${host}|${providerID}|${modelID}`;
    },
    getOmitted(key) {
      return new Set(values.get(key) ?? []);
    },
    isOmitted(key, field) {
      return values.get(key)?.has(field) ?? false;
    },
    omit(key, fields) {
      let set = values.get(key);
      if (!set) {
        set = new Set();
        values.set(key, set);
      }
      for (const field of fields) set.add(field);
    },
    clear() {
      values.clear();
    },
  };
}

const reasoningMemo = createOmissionMemo();

function resetReasoningMemo(): void {
  reasoningMemo.clear();
}

export type ChatRequestParts = {
  url: string;
  headers: Record<string, string>;
  body: string;
};

function buildChatRequest(
  endpoint: ResolvedEndpoint,
  prompt: string,
  dataUrl: string,
  plan: ReasoningPlan,
  omitted: Set<string> = new Set(),
): ChatRequestParts {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (endpoint.apiKey.length > 0) {
    headers.Authorization = `Bearer ${endpoint.apiKey}`;
  }

  const payload: Record<string, unknown> = {
    model: endpoint.modelID,
    messages: [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: dataUrl } },
          { type: "text", text: prompt },
        ],
      },
    ],
  };

  if (plan.mode === "effort" && !omitted.has("reasoning_effort")) {
    payload.reasoning_effort = plan.requested;
  }
  if (plan.mode === "none-disabled" && !omitted.has("thinking")) {
    payload.thinking = { type: "disabled" };
  }

  return {
    url: `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    headers,
    body: JSON.stringify(payload),
  };
}

export type ChatSuccess = {
  text: string;
  sent: boolean;
  fallback: boolean;
};

export type ChatFailure = { ok: false; error: string; code: LookErrorCode };

export type ChatOutcome = { ok: true; value: ChatSuccess } | ChatFailure;

const REASONING_REJECTION_RE = /reasoning|thinking|effort|unsupported|unknown|invalid|parameter/i;

function parseErrorDetail(raw: string): string {
  let detail = raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const err = (parsed as { error?: unknown }).error;
      if (err !== undefined && err !== null) {
        if (typeof err === "object" && typeof (err as { message?: unknown }).message === "string") {
          detail = (err as { message: string }).message;
        } else if (typeof err === "string") {
          detail = err;
        } else {
          detail = JSON.stringify(err);
        }
      }
    }
  } catch {
    // Not JSON — fall back to the raw response text.
  }
  return detail;
}

function apiError(status: number, raw: string, secrets: Array<string | undefined>): ChatFailure {
  const detail = redactSecrets(parseErrorDetail(raw), secrets);
  return {
    ok: false,
    code: "transport-error",
    error: `look: API error ${status}: ${truncate(detail)}`,
  };
}

export type SendChatOptions = {
  endpoint: ResolvedEndpoint;
  prompt: string;
  dataUrl: string;
  plan: ReasoningPlan;
  timeoutMs: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  memo?: OmissionMemo;
  memoKey?: string;
};

async function sendChat(options: SendChatOptions): Promise<ChatOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const memo = options.memo ?? reasoningMemo;
  const memoKey =
    options.memoKey ??
    memo.key("unknown", options.endpoint.providerID, options.endpoint.modelID);
  const secrets = [options.endpoint.apiKey];
  let omitted = memo.getOmitted(memoKey);
  let fallback = false;

  const signals: AbortSignal[] = [];
  if (options.signal) signals.push(options.signal);
  signals.push(AbortSignal.timeout(options.timeoutMs));
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  for (let attempt = 0; attempt < 2; attempt++) {
    const request = buildChatRequest(
      options.endpoint,
      options.prompt,
      options.dataUrl,
      options.plan,
      omitted,
    );
    const sent =
      (options.plan.mode === "effort" && !omitted.has("reasoning_effort")) ||
      (options.plan.mode === "none-disabled" && !omitted.has("thinking"));

    let response: Response;
    try {
      response = await fetchImpl(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal,
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        return {
          ok: false,
          code: "transport-error",
          error: `look: timed out after ${options.timeoutMs}ms`,
        };
      }
      if (isAbortError(error)) {
        return { ok: false, code: "transport-error", error: "look: aborted" };
      }
      return {
        ok: false,
        code: "transport-error",
        error: `look: network error: ${redactSecrets(safeErrorMessage(error), secrets)}`,
      };
    }

    const raw = await response.text();

    if (!response.ok) {
      const retryableStatus = response.status === 400 || response.status === 422;
      const matchesReasoningFeedback = REASONING_REJECTION_RE.test(raw);
      const canRetry =
        attempt === 0 &&
        sent &&
        options.plan.mode !== "none-omitted" &&
        retryableStatus &&
        matchesReasoningFeedback;

      if (canRetry) {
        fallback = true;
        const fields =
          options.plan.mode === "none-disabled" ? ["thinking"] : ["reasoning_effort"];
        memo.omit(memoKey, fields);
        omitted = memo.getOmitted(memoKey);
        continue;
      }

      return apiError(response.status, raw, secrets);
    }

    let data: any;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      return {
        ok: false,
        code: "invalid-response",
        error: `look: invalid response: ${redactSecrets(safeErrorMessage(error), secrets)}`,
      };
    }

    const content = data?.choices?.[0]?.message?.content;
    const text = extractText(content);
    if (text === "") {
      return { ok: false, code: "invalid-response", error: "look: model returned no text" };
    }

    return { ok: true, value: { text, sent, fallback } };
  }

  return {
    ok: false,
    code: "transport-error",
    error: "look: API error: reasoning request was rejected twice",
  };
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

export type RunLookDeps = {
  host?: HostAdapter | null;
  confirmRemote?: (baseUrl: string, file: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  memo?: OmissionMemo;
  now?: () => number;
};

export type LookToolResult = {
  title?: string;
  output: string;
  metadata?: Record<string, any>;
};

async function runLook(
  args: LookArgs,
  context: LookContext,
  rawOptions: unknown = {},
  deps: RunLookDeps = {},
): Promise<string | LookToolResult> {
  const env = deps.env ?? process.env;
  try {
    const settingsResult = resolveSettings(args, rawOptions, env);
    if (!settingsResult.ok) return configFailureFrom(settingsResult).text;
    const settings = settingsResult.value;

    if (!args || typeof args.path !== "string" || args.path.trim() === "") {
      return "look: invalid path argument";
    }

    const resolvedPath = resolvePath(args.path, context);

    let info;
    try {
      info = await stat(resolvedPath);
    } catch {
      return `look: file not found: ${resolvedPath}`;
    }

    if (!info.isFile()) {
      return `look: not a file: ${resolvedPath}`;
    }

    if (info.size > settings.maxImageBytes) {
      return `look: image too large (${info.size} bytes, max ${settings.maxImageBytes})`;
    }

    const ext = extname(resolvedPath);
    const mime = mimeForExt(ext);
    if (!mime) {
      return `look: unsupported image type '${ext}'; supported: ${SUPPORTED_EXTS}`;
    }

    const buf = await readFile(resolvedPath);
    if (buf.length > settings.maxImageBytes) {
      return `look: image too large (${buf.length} bytes, max ${settings.maxImageBytes})`;
    }
    if (!contentMatchesMime(buf, mime)) {
      return `look: file content does not match its ${ext} extension (expected ${mime})`;
    }
    const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;

    const host = deps.host ?? null;
    const endpointResult = settings.direct
      ? resolveDirectEndpoint(settings, env)
      : await resolveHostEndpoint(settings, host, env);
    if (!endpointResult.ok) return endpointResult.text;
    const endpoint = endpointResult.value;

    if (needsRemoteConfirmation(endpoint.baseUrl)) {
      const confirm = deps.confirmRemote ?? host?.confirmRemote;
      if (typeof confirm === "function") {
        let allowed = false;
        try {
          allowed = await confirm(endpoint.baseUrl, resolvedPath);
        } catch {
          allowed = false;
        }
        if (!allowed) {
          return "look: user denied sending this image to a remote endpoint";
        }
      }
    }

    const plan = buildReasoningPlan(settings.reasoningEffort, endpoint);
    const memo = deps.memo ?? reasoningMemo;
    const hostKind = settings.direct ? "direct" : host?.host ?? "unknown";
    const memoKey = memo.key(hostKind, endpoint.providerID, endpoint.modelID);

    const result = await sendChat({
      endpoint,
      prompt: settings.prompt,
      dataUrl,
      plan,
      timeoutMs: settings.timeoutMs,
      signal: context.abort,
      fetchImpl: deps.fetchImpl,
      memo,
      memoKey,
    });
    if (!result.ok) return result.error;

    return {
      output: result.value.text,
      title: "Look",
      metadata: {
        provider: endpoint.providerID,
        model: endpoint.modelID,
        protocol: endpoint.protocol,
        credentialKind: endpoint.credentialKind,
        source: endpoint.source,
        "reasoning.requested": plan.requested,
        "reasoning.mode": plan.mode,
        "reasoning.sent": result.value.sent,
        "reasoning.fallback": result.value.fallback,
      },
    };
  } catch (error) {
    if (isAbortError(error)) return "look: aborted";
    const message = redactSecrets(safeErrorMessage(error), []);
    return `look: error: ${message}`;
  }
}

// ---------------------------------------------------------------------------
// Plugin entries (v1 factory / v2 Plugin.define)
// ---------------------------------------------------------------------------

function makeFallbackZod(): any {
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
  return {
    string() {
      return chain();
    },
  };
}

export type V1EntryDeps = {
  zod?: any;
  host?: HostAdapter | null;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  memo?: OmissionMemo;
  confirmRemote?: (baseUrl: string, file: string) => Promise<boolean>;
};

async function createV1Plugin(
  input: any,
  rawOptions: any = {},
  deps: V1EntryDeps = {},
): Promise<any> {
  let z: any = deps.zod;
  if (!z) {
    try {
      const mod: any = await import("zod");
      z = mod.z ?? mod.default ?? mod;
    } catch {
      z = makeFallbackZod();
    }
  }

  return {
    tool: {
      look: {
        description: LOOK_TOOL_DESCRIPTION,
        args: {
          path: z.string().min(1).describe(LOOK_PATH_DESC),
          prompt: z.string().optional().describe(LOOK_PROMPT_DESC),
          model: z.string().optional().describe(LOOK_MODEL_DESC),
        },
        execute: (args: LookArgs, context: LookContext) => {
          const adapter =
            deps.host !== undefined
              ? deps.host
              : createV1Adapter(input, {
                  ask: context?.ask,
                  env: deps.env,
                  fallbackApiKey: safeOptionString(rawOptions, "apiKey"),
                });
          return runLook(args, context, rawOptions, {
            host: adapter,
            confirmRemote: deps.confirmRemote,
            fetchImpl: deps.fetchImpl,
            env: deps.env,
            memo: deps.memo,
          });
        },
      },
    },
    "experimental.chat.system.transform": async (_input: any, output: any) => {
      if (!Array.isArray(output.system)) output.system = [];
      if (!output.system.includes(LOOK_SYSTEM_INSTRUCTION)) {
        output.system.push(LOOK_SYSTEM_INSTRUCTION);
      }
    },
  };
}

export type V2EntryDeps = {
  Schema?: any;
  host?: HostAdapter | null;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  memo?: OmissionMemo;
  confirmRemote?: (baseUrl: string, file: string) => Promise<boolean>;
};

function makeFallbackSchema(): any {
  return {
    Struct: (shape: any) => ({ shape }),
    String: { annotate: () => ({ type: "string" }) },
    optional: (schema: any) => schema,
  };
}

function createV2Plugin(v2mod: any, deps: V2EntryDeps = {}): any {
  return v2mod.Plugin.define({
    id: "look",
    setup: async (ctx: any) => {
      const Schema =
        deps.Schema?.Schema ??
        deps.Schema ??
        (await import("effect").then((mod: any) => mod.Schema).catch(() => makeFallbackSchema()));
      const base = ctx?.location?.directory ?? process.cwd();
      const rawOptions = ctx?.options ?? {};

      await ctx.tool.transform((tools: any) => {
        tools.add({
          name: "look",
          description: LOOK_TOOL_DESCRIPTION,
          input: Schema.Struct({
            path: Schema.String.annotate({ description: LOOK_PATH_DESC }),
            prompt: Schema.optional(
              Schema.String.annotate({ description: LOOK_PROMPT_DESC }),
            ),
            model: Schema.optional(Schema.String.annotate({ description: LOOK_MODEL_DESC })),
          }),
          output: Schema.Struct({ text: Schema.String }),
          execute: async (args: LookArgs, context: any) => {
            const adapter =
              deps.host !== undefined
                ? deps.host
                : createV2Adapter(ctx, {
                    toolContext: context,
                    env: deps.env,
                    fallbackApiKey: safeOptionString(rawOptions, "apiKey"),
                  });
            const result = await runLook(
              args,
              { directory: base, worktree: base, abort: context?.signal },
              rawOptions,
              {
                host: adapter,
                confirmRemote: deps.confirmRemote,
                fetchImpl: deps.fetchImpl,
                env: deps.env,
                memo: deps.memo,
              },
            );
            const text = typeof result === "string" ? result : result.output;
            return {
              output: { text },
              content: text,
              metadata: typeof result === "object" ? result.metadata : undefined,
            };
          },
        });
      });

      await ctx.session.hook("context", (event: any) => {
        const system = event.system;
        if (!Array.isArray(system)) return;
        if (
          !system.some(
            (part: any) =>
              part && part.type === "text" && part.text === LOOK_SYSTEM_INSTRUCTION,
          )
        ) {
          system.push({ type: "text", text: LOOK_SYSTEM_INSTRUCTION });
        }
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Module boot: probe for the v2 host, otherwise expose the v1 factory
// ---------------------------------------------------------------------------

let v2mod: any = undefined;
try {
  v2mod = await import("@opencode/plugin");
} catch {
  v2mod = undefined;
}

let defaultExport: any;
if (v2mod && typeof v2mod.Plugin?.define === "function") {
  defaultExport = createV2Plugin(v2mod);
} else {
  defaultExport = createV1Plugin;
}

// Tests access internals through this property. Do not turn these into named
// exports: opencode v1's legacy loader calls every runtime export as a plugin,
// so extra function exports break real plugin loading.
defaultExport.__test = {
  buildChatRequest,
  buildReasoningPlan,
  classifyProtocol,
  createOmissionMemo,
  createTtlCache,
  createV1Adapter,
  createV1Plugin,
  createV2Adapter,
  createV2Plugin,
  isDeepSeekEndpoint,
  isLoopbackUrl,
  isReasoningEffort,
  normalizeOptions,
  normalizeV1Catalog,
  parseModelRef,
  redactSecrets,
  resetLookCaches,
  resetReasoningMemo,
  resolveDirectEndpoint,
  resolveHostEndpoint,
  resolveSettings,
  runLook,
  sendChat,
  unwrapHostList,
};

export default defaultExport;
export const look = defaultExport;
