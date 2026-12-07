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

Here's a complete `opencode.json` (v2) using DeepSeek for both the agent and the vision model:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "model": "deepseek/deepseek-flash",
  "providers": {
    "deepseek": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://api.deepseek.com",
        "apiKey": "{env:DEEPSEEK_API_KEY}"
      }
    },
    "deepseek-vision": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://api.deepseek.com",
        "apiKey": "{env:DEEPSEEK_API_KEY}"
      },
      "models": {
        "deepseek-v4-flash-vision-exp": {
          "capabilities": {
            "input": ["text", "image"],
            "output": ["text"]
          }
        }
      }
    }
  },
  "plugins": [
    {
      "package": "./look",
      "options": {
        "model": "deepseek-vision/deepseek-v4-flash-vision-exp",
        "reasoningEffort": "low"
      }
    }
  ]
}
```

Set `DEEPSEEK_API_KEY` in your environment, or replace `{env:DEEPSEEK_API_KEY}` with your key. Fully quit and restart OpenCode after changing the config.

On OpenCode v1, add the `plugin` tuple instead — see [`examples/v1-plugin.json`](examples/v1-plugin.json).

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
