# Look

Give OpenCode a replaceable pair of eyes — send one image to any vision model, get back text.

![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![Version: 0.2.1](https://img.shields.io/badge/version-0.2.1-blue.svg)
![OpenCode plugin](https://img.shields.io/badge/OpenCode-plugin-6f42c1)

![Look demo](https://github.com/user-attachments/assets/d1b57d30-3c76-4119-966b-90c6d2fbee5f)

## What it is

`look` is a single-file [OpenCode](https://opencode.ai/) plugin that adds an explicit vision tool: the agent sends one local image and a focused question to a configurable vision model and receives only a text observation.

Image bytes stay out of the main agent context, and the vision model is chosen independently of the primary agent. The model can be local or remote and can be overridden per call.

## Why decoupled

The primary agent decides *when* to look and *what* to ask. `look` owns only the visual channel:

```text
Brain: Primary Agent
  reason, plan, decide when to look
  continue from the returned observation

Eyes: Look
  send local image + focused question
  return text observation

Hands: Read / Write
  inspect and change the project
```

This makes a compact set of visual tasks practical:

- Watch a screen recording: extract keyframes with `ffmpeg`, then inspect them with `look` to write a UI bug report.
- Read a screenshot, diagram, chart, or database schema that exists only as an image.
- Verify how something actually renders before or after a change.
- Pick the right image among many by asking `look` whether each candidate matches the criteria.
- Extract text or UI details the surrounding text does not contain.

`look` is an agent-controlled visual perception channel — not an automatic image interceptor, OCR pipeline, model catalog, or replacement for a native multimodal model.

## Install

From a checkout of this repository:

```bash
./scripts/install.sh
```

The default config root is `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`. To install somewhere else:

```bash
./scripts/install.sh /path/to/opencode/config
```

The installer creates a directory package:

```text
<config-root>/
└── look/
    ├── index.ts
    └── package.json
```

`index.ts` is a copy of the repository's `look.ts`. The package lives under `look/`, not under `plugins/`, so OpenCode does not auto-discover it a second time. Your host configuration points at `look/index.ts` explicitly and passes plugin options.

The installer is idempotent:

- Existing `look/index.ts` and `look/package.json` files are backed up with a timestamp suffix.
- A legacy auto-discovered `plugins/look.ts` is renamed to `plugins/look.ts.disabled-<timestamp>` so OpenCode stops loading it.
- No user files are deleted.
- `opencode.json` / `opencode.jsonc` is **not** edited automatically, because v1 and v2 use different shapes. The installer prints the correct snippets.

## Configuration

Plugins are loaded at startup. Fully quit and restart OpenCode after changing the configuration.

### v1

v1 uses the `plugin` array with a plugin tuple. The first element is a `file://` URL to the installed `index.ts`; the second element contains this plugin's options.

```json
{
  "plugin": [
    ["file:///absolute/path/to/opencode/look/index.ts", {
      "model": "deepseek/deepseek-flash",
      "reasoningEffort": "low"
    }]
  ]
}
```

The path must be absolute. Replace `/absolute/path/to/opencode` with the actual config root.

A complete example is in [`examples/v1-plugin.json`](examples/v1-plugin.json).

### v2

v2 uses the `plugins` array with a directory package entry:

```json
{
  "plugins": [
    {
      "package": "./look",
      "options": {
        "model": "ollamav/qwen2.5vl:7b",
        "reasoningEffort": "low"
      }
    }
  ]
}
```

`./look` is relative to the config file. v2 requires a **directory package** so the entry can carry `options`.

> **Warning:** a lone auto-discovered `plugins/look.ts` receives no plugin options. It cannot be the primary v2 configuration and it must not remain alongside the directory package, or it may load twice.

A complete example is in [`examples/v2-plugins.json`](examples/v2-plugins.json).

### Options

| Option | Required | Description | Default |
|---|---|---|---|
| `model` | Yes in host mode | Vision model as `provider/model`. The model ID after the first `/` may contain `/`. | — |
| `reasoningEffort` | No | `none` \| `low` \| `high` \| `max` | `low` |
| `baseUrl` | No | Override the host provider base URL. Can also select direct mode with a bare model string. | Host-resolved |
| `apiKey` | No | Override the host credential. | Host credential |
| `defaultPrompt` | No | Prompt used when the tool call has no `prompt` argument. | Built-in prompt |
| `maxImageBytes` | No | Maximum image size in bytes. | `10485760` (10 MiB) |
| `timeoutMs` | No | Request timeout in milliseconds. | `120000` (2 min) |
| `allowUnknownProtocol` | No | Allow a provider whose package cannot be classified as OpenAI-compatible. | `false` |

The tool call itself also accepts optional `model` and `prompt` arguments.

### Precedence

| Setting | Precedence (high → low) |
|---|---|
| `model` | tool arg `model` > plugin `model` > `LOOK_MODEL` > error |
| `baseUrl` | plugin `baseUrl` > host-resolved > `LOOK_API_BASE_URL` > error |
| `apiKey` | plugin `apiKey` > host credential > `LOOK_API_KEY` > `""` (loopback only) |
| `reasoningEffort` | plugin > `LOOK_REASONING_EFFORT` > `"low"` |
| `prompt` | tool arg `prompt` > plugin `defaultPrompt` > `LOOK_DEFAULT_PROMPT` > built-in |
| `maxImageBytes` / `timeoutMs` | plugin option > env > default |

In short: explicit configuration wins over host-resolved values, which win over environment fallbacks, which win over defaults.

### Reasoning semantics

`low`, `high`, and `max` send a top-level `reasoning_effort` field.

`none` is backend-aware:

- **DeepSeek** (`providerID === "deepseek"` in host mode, or a direct base URL on `api.deepseek.com` / `*.deepseek.com`) sends `{"thinking":{"type":"disabled"}}`. This is the guaranteed-off path.
- **Any other OpenAI-compatible backend** sends neither `reasoning_effort` nor `thinking`. This is best-effort: the backend's own default reasoning behavior may still apply. Metadata reports `none-omitted`.

The default is `low`. Metadata reports the effective mode as `effort`, `none-disabled`, or `none-omitted`.

If an endpoint rejects `reasoning_effort` or `thinking` with HTTP 400/422 and an error body that looks reasoning-related, `look` retries exactly once without that field. The omission is memoized per host/provider/model and per field. It does not retry on authentication, not-found, rate-limit, server, timeout, or abort errors.

### What `look` reads from OpenCode

In host mode, `look` resolves only:

- the provider base URL / path,
- the credential,
- the wire model ID,
- the protocol package name (for safety gates),
- `capabilities.input.image` (for safety gates).

It never reads the host's variants or reasoning settings. `reasoningEffort` is owned entirely by this plugin.

The effective `model` selects the mode:

- A `provider/model` reference uses host mode and resolves the model through the host catalog.
- A bare model string is direct mode only for legacy env-only configuration (`LOOK_MODEL` with no plugin `model`) or when the plugin `baseUrl` is set.
- A bare tool arg is invalid unless direct mode applies.

There is no automatic inheritance of the current agent's model.

### Supported protocols

`look` supports OpenAI-compatible `/chat/completions` endpoints only. Examples include DeepSeek, OpenRouter, Ollama, OpenAI chat, and custom compatible servers.

Native Anthropic, Google/Gemini, Bedrock, and Vertex provider packages are **unsupported** and are refused with an actionable error. If a provider's package cannot be classified, `look` refuses unless `allowUnknownProtocol: true` is set.

A model whose host capabilities report `input.image === false` is refused. `true` or unknown attempts the request.

### Environment fallbacks

These variables are fallbacks, not the primary configuration path. Values set in plugin options win.

| Variable | Purpose | Default |
|---|---|---|
| `LOOK_MODEL` | Vision model fallback. With no plugin `model`, legacy env-only mode treats the whole value as the wire model. | — |
| `LOOK_API_BASE_URL` | Fallback OpenAI-compatible API base URL. | — |
| `LOOK_API_KEY` | Fallback bearer token. | empty |
| `LOOK_REASONING_EFFORT` | `none` \| `low` \| `high` \| `max`. | `low` |
| `LOOK_DEFAULT_PROMPT` | Prompt used when no argument or plugin default is supplied. | built-in |
| `LOOK_MAX_IMAGE_BYTES` | Maximum image size in bytes. | `10485760` |
| `LOOK_TIMEOUT_MS` | Request timeout in milliseconds. | `120000` |

## Security

- `look` reads a local image, Base64-encodes it into a `data:` URL, and posts it to the configured endpoint. It does not persist the image itself.
- **Origin binding:** if a plugin `baseUrl` or `LOOK_API_BASE_URL` moves the request to a different origin, the host provider credential is not sent. A plugin `apiKey` or `LOOK_API_KEY` can be used instead. Scheme and port changes count as different origins.
- Remote confirmation differs by host:
  - **v1** uses the host's `ask` mechanism with the `look` permission and the endpoint as the pattern.
  - **OpenCode 2.0.27** has no `permission.assert`; `look` feature-detects it and skips the v2 confirmation there. Hosts that expose the stable `permission.assert` API use it.
- Loopback endpoints such as `localhost` and `127.0.0.1` do not trigger remote confirmation.
- API keys are never logged and are redacted from user-facing transport errors.
- Do not send sensitive screenshots, private documents, or design drafts to a remote API unless you trust the endpoint. The image bytes leave your machine and reach that third party.

### Metadata

The tool result metadata exposes safe diagnostic fields:

- `provider`, `model`, `protocol`, `credentialKind`, `source`
- `reasoning.requested`, `reasoning.mode`, `reasoning.sent`, `reasoning.fallback`

It does **not** include credentials, image data, or host reasoning state. This replaces the older metadata shape that exposed only mime type and byte count.

## Troubleshooting

Configuration failures are returned at tool execution time as:

```text
look: config error: <code>: <message>
```

Common codes:

| Code | Meaning |
|---|---|
| `model-missing` | No model was supplied by tool arg, plugin options, or `LOOK_MODEL`. |
| `model-invalid` | A bare model was used where `provider/model` is required. |
| `provider-not-found` | The provider ID is not in the host catalog. |
| `model-not-found` | The model ID is not available for that provider. |
| `base-url-missing` | No plugin, host, or environment base URL was available. |
| `credential-missing` | A non-loopback endpoint has no plugin, host, or environment credential. |
| `credential-external` | The host provider uses an external credential source that `look` cannot read. |
| `unsupported-protocol` | The provider is native Anthropic/Google/Bedrock/Vertex or cannot be classified as OpenAI-compatible. |
| `not-image-capable` | The selected model reports that it cannot accept images. |
| `invalid-option` | A plugin option has the wrong type or an invalid value. |

An invalid `reasoningEffort` is rejected unless it is exactly `none`, `low`, `high`, or `max`; the error message includes the allowed values.

Other failures keep the existing actionable forms for missing files, unsupported image types, mismatched magic bytes, oversized images, timeouts, aborts, network errors, and API errors.

## Migration from `plugins/look.ts`

Older setups copied `look.ts` into `<config-root>/plugins/look.ts` and configured only environment variables. To migrate:

1. Run `./scripts/install.sh [config-root]`. It archives an existing `plugins/look.ts` to a non-`.ts` name and installs the directory package.
2. Update the host configuration using the v1 or v2 snippet above.
3. Make sure only one copy is active. Do not keep an auto-discovered `plugins/look.ts` alongside `<config-root>/look/index.ts`.
4. Fully quit and restart OpenCode. Plugins load at startup and are not hot-reloaded.

Legacy env-only behavior still works for direct mode, but explicit plugin options are now the primary configuration path.

## Usage

Basic call:

```text
look(path: "screenshots/login.png")
```

Ask a focused question:

```text
look(
  path: "screenshots/login.png",
  prompt: "What error message is shown in this screenshot?"
)
```

Override the model for one call:

```text
look(
  path: "screenshots/login.png",
  model: "openrouter/some-vision-model"
)
```

The prompt is the agent's focused visual subtask, not a copy of the user's request.

### Don't skip referenced images

Text-only agents often skip past images embedded in pages, documents, or API responses, treating them as decorative placeholders even when they carry information the text does not. `look` treats referenced images as potential information sources: when an image's visual content matters to the task, the agent should obtain it and inspect it with `look` instead of skipping it.

## With and without `look`

**Prompt:** find the desk-setup photo among a folder of screenshots and answer — *which is on the left, the laptop or the monitor?* and *is the laptop on a stand?*

**Target image:**

<img width="1695" height="978" alt="Screenshot From 2026-09-05 21-07-54" src="https://github.com/user-attachments/assets/f3fade50-823b-4dad-b817-f6175b4181e7" />

### Without `look`

<img width="2202" alt="Screenshot From 2026-09-06 01-17-07" src="https://github.com/user-attachments/assets/d798d768-1236-4464-8ed7-125f458ffc14" />

*(the agent cannot see the image and admits it)*

### With `look`

<img width="2202" alt="Screenshot From 2026-09-06 01-17-01" src="https://github.com/user-attachments/assets/280274c5-515d-4837-bb9f-ebd22aa434e4" />

*(the agent inspects it with `look` and answers correctly)*

## Composing with other tools

`look` is a small primitive: it inspects one local image. It is meant to be composed with other tools, so the primary agent decides when visual information is needed and how to produce the image.

A user can merely mention that a screen recording exists:

```text
There's a screen recording of mine in recordings/.
```

The plugin has no video support, but the agent can locate the file, extract keyframes with `ffmpeg`, and inspect the resulting images with `look`. The same pattern applies to other formats: render PDF pages or export frames from a design file to images, then inspect them.

This is not a built-in feature and not magic. Look adds no video, PDF, or OCR handling; the capability emerges from the agent orchestrating existing tools and using `look` as its visual channel.

## Supported images

`look` accepts these local file extensions and verifies each file's magic bytes before sending:

- PNG
- JPG / JPEG
- GIF
- WebP
- BMP
- SVG

Downstream API support can be narrower. PNG, JPEG, WebP, and GIF are widely supported by OpenAI-compatible vision endpoints; BMP and SVG are provider-dependent.

## Limitations and non-goals

- No automatic inheritance of the current agent's model.
- No native Anthropic, Google/Gemini, Bedrock, or Vertex protocol support.
- `none` reasoning is guaranteed off only on DeepSeek; on other backends it is best-effort and the backend default may still think.
- No built-in video, PDF, or OCR processing.
- One local image per tool call.
- No hot reload: restart OpenCode after changing the plugin or its options.

## Requirements

- OpenCode with a compatible plugin runtime.
- A vision-capable model.
- An OpenAI-compatible `/chat/completions` endpoint.

Tested with local Ollama and online vision endpoints, covering screenshot inspection, focused visual questions, text/UI extraction, post-change verification, and error handling.

## Disclaimer

This project is an independent community project and is not affiliated with, endorsed by, or sponsored by the OpenCode team.

## License

MIT
