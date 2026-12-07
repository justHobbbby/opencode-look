# Look

Give OpenCode a replaceable pair of eyes — send one local image to any vision model, get back text.

![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![Version: 0.3.0](https://img.shields.io/badge/version-0.3.0-blue.svg)
![OpenCode plugin](https://img.shields.io/badge/OpenCode-plugin-6f42c1)

## What it gives you

The main agent decides *when* to look and *what* to ask; `look` only does the looking. Image bytes stay out of the main agent's context, and the vision model is chosen independently — local or remote.

Typical uses:

- Read screenshots, diagrams, database schemas, or image-only documents
- Verify how something actually renders after a change
- Pick the matching image out of a batch
- Extract keyframes from a screen recording and write a bug report

`look` is an on-demand visual channel — not an automatic screenshotter, OCR pipeline, or model catalog.

## Install

From a checkout of this repository:

```bash
./scripts/install.sh
```

The default config root is `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`. Install elsewhere with `./scripts/install.sh /path/to/opencode/config`.

Then add one of the following to `opencode.json` / `opencode.jsonc`:

v1:

```json
{
  "plugin": [
    ["file:///absolute/path/to/opencode/look/index.ts", {
      "model": "ollamav/qwen2.5vl:7b"
    }]
  ]
}
```

v2:

```json
{
  "plugins": [
    {
      "package": "./look",
      "options": {
        "model": "ollamav/qwen2.5vl:7b"
      }
    }
  ]
}
```

The v1 path must be absolute — replace `/absolute/path/to/opencode` with your config root. Fully quit and restart OpenCode after changing the config.

## Configure the model

Two ways, mutually exclusive:

- Set `model: "provider/model"` in the config: `look` resolves the base URL and key from the OpenCode provider you're already signed into.
- Leave `model` out and point `look` directly at any OpenAI-compatible endpoint:

  ```text
  LOOK_MODEL=my-vision-model
  LOOK_API_BASE_URL=https://example.com/v1
  LOOK_API_KEY=sk-...
  ```

Optional plugin options: `reasoningEffort` (default `low`), `maxImageBytes`, `timeoutMs`, `defaultPrompt`, `allowUnknownProtocol`.

## Usage

```text
look(path: "screenshots/login.png")
look(path: "screenshots/login.png", prompt: "What error message is shown in this screenshot?")
```

## Limits

OpenAI-compatible `/chat/completions` endpoints only — native Anthropic / Google / Bedrock / Vertex are not supported. Supported images: png, jpg, jpeg, gif, webp, bmp, svg. One image per call.

MIT
