# CLI model selection and reasoning effort

ContentStudio stores independent model collections and selections for Antigravity, Codex and WorkBuddy Code. The chat controls save an application-local selection, not the vendor's global defaults. Auto sends no model or reasoning override. Existing legacy cross-provider model values are preserved but not applied; re-register the value for its correct provider if desired.

In Connection settings, register IDs from the official native CLI model selector as one model per line, optionally followed by supported effort tiers, e.g. `vendor-model-id | low,high`. The list is validated against provider-level flag ranges; register only tiers shown by the vendor for that specific model. The application does not promise account entitlement or query authenticated vendor catalog APIs without the user's involvement. The CodeBuddy 2.192.0 import contains only IDs declared in its installed CLI help; that list also does not assert account entitlement. Model/effort changes do not trigger inference. Explicit connection tests may use the selected account model and consume its quota.

| CLI version checked | Model configuration | Documentation |
| --- | --- | --- |
| AGY 1.6.7 | `--model`, `--effort` (none, low, medium, high, xhigh, max; model-dependent) | [CLI reference](https://antigravity.google/docs/cli/reference/), [effort](https://antigravity.google/docs/cli/commands/effort/) |
| Codex 0.153.4 | `--model`, per-invocation `-c model_reasoning_effort="..."` (minimal, low, medium, high, xhigh; model-dependent) | [CLI reference](https://developers.openai.com/codex/cli/reference/), [configuration](https://developers.openai.com/codex/config-reference/) |
| CodeBuddy 2.192.0 | `--model`, `--effort` (minimal, low, medium, high, xhigh, max; model-dependent) | [CLI reference](https://www.codebuddy.cn/docs/cli/cli-reference) |

Provider-level support is established by public CLI help and official documentation, not by successful authenticated inference. No new permission bypass settings are introduced.

Regression checks: from app/, run `node scripts/cli-model-options-check.mjs` and `node scripts/codebuddy-cli-check.mjs`. The latter uses a synthetic CLI and isolated browser/SQLite fixture. It checks separate provider selection, selected model/effort in real spawned fixture argv, same-origin settings update, and the chat controls. It does not call a model.
