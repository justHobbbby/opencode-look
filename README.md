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

Then configure the model below and fully quit and restart OpenCode. On OpenCode v1, use the `plugin` tuple instead — see [`examples/v1-plugin.json`](examples/v1-plugin.json).

## Configure the model

Pick one — they're mutually exclusive.

**Config file** — set `model: "provider/model"`; `look` reads the base URL and key from that provider automatically:

```jsonc
{
  "plugins": [
    {
      "package": "./look",
      "options": {
        "model": "your-provider/your-vision-model",
        "reasoningEffort": "low", // optional
        "maxImageBytes": 10485760, // optional
        "timeoutMs": 120000, // optional
        "defaultPrompt": "Describe this image in detail.", // optional
        "allowUnknownProtocol": false // optional
      }
    }
  ]
}
```

**Environment variables** — leave `model` out and point `look` directly at any OpenAI-compatible endpoint:

```text
LOOK_MODEL=your-vision-model
LOOK_API_BASE_URL=https://your-endpoint.example.com/v1
LOOK_API_KEY=your-api-key # optional for loopback endpoints
LOOK_REASONING_EFFORT=low # optional
LOOK_MAX_IMAGE_BYTES=10485760 # optional
LOOK_TIMEOUT_MS=120000 # optional
LOOK_DEFAULT_PROMPT=Describe this image in detail. # optional
```

## Usage

```text
look(path: "screenshots/login.png")
look(path: "screenshots/login.png", prompt: "What error message is shown in this screenshot?")
```

## Limits

OpenAI-compatible `/chat/completions` endpoints only — native Anthropic / Google / Bedrock / Vertex are not supported. Supported images: png, jpg, jpeg, gif, webp, bmp, svg. One image per call.

MIT
