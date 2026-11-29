# constraint-tax

When you ask a chat endpoint for tool calls and strict JSON-schema output (`response_format` with `json_schema`, `strict: true`) in the same request, does it still call the tools? This repo measures that on free hosted endpoints (OpenRouter), local models (Ollama) and one closed control (Claude Haiku 5.5 through the Anthropic API). It reproduces the "constraint tax" reported for open-weight models in [arXiv:2606.25605](https://arxiv.org/abs/2606.25605), and extends it with hosted endpoints, four distinct outcomes instead of one bit, real tool execution, and confidence intervals.

## Headline result

First-turn tool invocation rate (TIR): the share of sessions whose first model turn contains a tool call. Each cell shows `rate (calls/sessions)`; small denominators mean the run was cut short (rate limits, circuit breaker) or the endpoint rejected the request.

<!-- headline:start -->
| model | arm | tools-only TIR | tools+schema TIR | +required TIR |
|---|---|---|---|---|
| inclusionai/ling-3.2-flash:free | Free OpenRouter endpoints | 50% (3/6) | - | - |
| baidu/ernie-5.5-flash-preview:free | Free OpenRouter endpoints | 100% (30/30) | 0% (0/30) | 0% (0/9) |
| liquid/lfm-3-1.7b:free | Free OpenRouter endpoints | 100% (30/30) | 0% (0/30) | 0% (0/9) |
| particle-ai/particle-1:free | Free OpenRouter endpoints | 100% (30/30) | 0% (0/30) | 0% (0/9) |
| recursive/flint-v1.0:free | Free OpenRouter endpoints | 100% (30/30) | unsupported (n=2) | unsupported (n=2) |
| nvidia/nemotron-3.5-super-vl:free | Free OpenRouter endpoints | 100% (30/30) | 0% (0/30) | 100% (30/30) |
| google/gemma-4-31b-it:free | Free OpenRouter endpoints | no data (429) | - | - |
| google/gemma-4-26b-a4b-it:free | Free OpenRouter endpoints | no data (429) | - | - |
| gemma4:26b-a4b | Local Ollama | 100% (30/30) | 0% (0/30) | 0% (0/30) |
| lfm3:1.7b | Local Ollama | 100% (30/30) | 0% (0/30) | 0% (0/30) |
| qwen3.6:35b-a3b | Local Ollama | 100% (30/30) | 0% (0/30) | 0% (0/30) |
| claude-haiku-5-5 | Claude control (Anthropic API) | 100% (30/30) | 100% (30/30) | 100% (30/30) |
<!-- headline:end -->

Full tables, confidence intervals, failure breakdown and per-session data: [`results/summary.md`](results/summary.md), [`results/cells.csv`](results/cells.csv), [`results/sessions.csv`](results/sessions.csv).

## What we found

- Silent drop is the common failure. On every free hosted endpoint we could test with `tools` + `json_schema`, and on every local model, the model skips the tool and returns schema-valid JSON with no error.
- The silently returned JSON is made up: the values never match the tool's data (see "Invented values" in the summary).
- `tool_choice: "required"` does not reliably help. One hosted endpoint honours it; others reject the request with a 400, and the local models ignore it and still drop the tool.
- The closed control (Claude Haiku 5.5, Anthropic API) calls the tool on every first turn under both constraints.
- Four endpoints could not be measured. Flint has no endpoint that advertises `tools` + `response_format` together, so OpenRouter returns 404 with `require_parameters` on. Without it, Flint silently drops the tool 15/15 (a separate probe). Both Gemma 4 free endpoints returned 429 on every day of the run. Ling's free tier was withdrawn on 2026-11-28 ("This model is unavailable for free") after 6 counted sessions.
- `answer-as-tool` restores end-to-end success almost everywhere: 299/300 sessions across Ernie, LFM, Particle, Flint, Nemotron, the three local models and Haiku (Flint 29/30). `two-phase` works wherever the endpoint supports `response_format` (210/210 across Ernie, LFM, Particle, Nemotron and the local models). It fails on Flint (0/30), where phase 2 gets the same 404. That is why `auto` falls back to `answer-as-tool`.

## The fix

[`packages/tool-schema-safe`](packages/tool-schema-safe) wraps a chat function and picks a strategy that keeps tools and schema compatible: `two-phase` (tools first, schema in a second tool-less call), `answer-as-tool` (the schema becomes the parameters of a `submit_answer` function), or `auto` (try native, fall back to `answer-as-tool` after a silent drop or a 4xx).

```ts
import { withToolsAndSchema, type ChatFn } from "tool-schema-safe";

const chat: ChatFn = async (body) => {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status });
  return res.json();
};

const r = await withToolsAndSchema(chat, {
  model: "some/model",
  messages: [{ role: "user", content: "Where is order QX-48213?" }],
  tools: [/* your tool definitions */],
  schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"], additionalProperties: false },
  executeTool: (name, args) => ({ status: "held_at_customs" }),
  strategy: "auto",
});
// r.answer, r.validated, r.toolCalls, r.strategyUsed, r.fellBack
```

See the [package README](packages/tool-schema-safe/README.md) for all options.

## Reproduce

```sh
pnpm install

export OPENROUTER_API_KEY=...    # free OpenRouter endpoints
export ANTHROPIC_API_KEY=...     # Claude control
# Local models: run Ollama with a build that supports structured output (xgrammar).
# OPENAI_BASE_URL overrides the OpenAI-compatible base URL (default: OpenRouter);
# OLLAMA_BASE_URL overrides the Ollama endpoint.

pnpm models:freeze                                   # snapshot the free model list into bench/models.json
pnpm bench --models all-free --dry-run               # print the plan and request budget, send nothing
pnpm bench --models all-free --out bench/runs/main-free.jsonl
pnpm bench --models anthropic --out bench/runs/main-anthropic.jsonl --max-usd 1
pnpm bench --models local --out bench/runs/main-local.jsonl
pnpm bench --models <id> --conditions workarounds --out bench/runs/workarounds-<name>.jsonl
pnpm report                                          # writes results/ and refreshes the table above
pnpm test && pnpm typecheck
```

Runs are resumable: an existing output file is read and finished sessions are skipped. Design notes and the paper's setup are in [`bench/README.md`](bench/README.md) and [`bench/PAPER.md`](bench/PAPER.md).

## Brain/worker demo

Can a free local model do the tool work while a stronger model only plans and checks, and what does that save? `src/demo` measures it on 10 composite tasks (6 chains of 4 to 6 tool calls, 4 "bulky" ones where a single tool returns 12k to 22k tokens of JSON that must be filtered or aggregated). Every task has a strict output schema and a deterministic gold answer computed from fake data, checked field by field.

Arms:

- `sonnet-solo`, `haiku-solo`: the Claude model gets the task, all tools and the schema, and runs a normal tool loop (tools plus native structured output; no forced `tool_choice` is ever sent).
- `worker-solo:<model>`: a local Ollama model does the whole task alone, through `withToolsAndSchema` with `answer-as-tool`.
- `brain-worker:<model>`: Sonnet plans from tool names and parameter schemas only (it never sees tool output), the local worker executes each small step and keeps the raw tool output, then Sonnet checks the structured step results and writes the final answer. It may ask for one step to be re-run, once per session.

Claude calls, tokens and cost are recorded separately from worker calls and latency. Local workers run at temperature 0; Claude arms use default sampling and thinking.

```sh
pnpm demo --arms all --reps 2 --dry-run                         # projected Claude calls and dollars, sends nothing
pnpm demo --arms worker-solo,brain-worker --reps 2              # needs a local Ollama; the brain calls still need the gate below
pnpm demo --arms all --reps 2 --max-usd 3 --yes                 # Claude arms refuse to run without BOTH flags
pnpm demo:summary                                               # writes results/demo.md, results/demo.csv and the block below
```

Default workers are `lfm3:1.7b` and `gemma4:26b-a4b` (`--arms worker-solo:<model>` or `brain-worker:<model>` for others). Output goes to `bench/demo/runs/demo.jsonl` and is resumable per `arm|task|rep`; the run stops when actual Claude spend reaches `--max-usd`. Local servers often default to a small context window; set it large enough for the bulky payloads, or the worker arms will fail on those tasks for reasons unrelated to the model.

<!-- demo:start -->
- brain-worker:gemma4:26b-a4b vs sonnet-solo: 24% of the Claude cost at 80% vs 100% accuracy.
- brain-worker:lfm3:1.7b vs sonnet-solo: 25% of the Claude cost at 60% vs 100% accuracy.
- haiku-solo alone: $0.0029/task at 100% accuracy, cheaper than every brain-worker arm (Sonnet brain).

| arm | n | accuracy (Wilson 95% CI) | mean field score | Claude $/task | Claude tokens/task | mean latency (s) | worker calls/task |
|---|---|---|---|---|---|---|---|
| sonnet-solo | 20 | 100% [84%-100%] (20/20) | 1.00 | $0.0550 | 24,836 | 7.3 | 0.0 |
| haiku-solo | 20 | 100% [84%-100%] (20/20) | 1.00 | $0.0029 | 25,304 | 7.8 | 0.0 |
| worker-solo:gemma4:26b-a4b | 20 | 85% [64%-95%] (17/20) | 0.85 | $0.0000 | 0 | 234.5 | 4.2 |
| worker-solo:lfm3:1.7b | 20 | 60% [39%-78%] (12/20) | 0.70 | $0.0000 | 0 | 306.5 | 3.5 |
| brain-worker:gemma4:26b-a4b | 20 | 80% [58%-92%] (16/20) | 0.85 | $0.0135 | 3,630 | 485.2 | 7.1 |
| brain-worker:lfm3:1.7b | 20 | 60% [39%-78%] (12/20) | 0.68 | $0.0137 | 3,664 | 428.2 | 6.0 |

Full tables: [`results/demo.md`](results/demo.md), [`results/demo.csv`](results/demo.csv).
<!-- demo:end -->

## Data policy

All prompts, tools and tool outputs are synthetic (15 fake lookup tasks in `src/tasks`, dumped to `bench/tasks.json`, and the 10 demo tasks in `src/demo`); no real user data is sent anywhere. Free endpoints may log prompts and completions, so do not point this benchmark at private data.

## Credit

The experimental design follows Li, Zhang and Lv, "Constraint Tax in Open-Weight LLMs: An Empirical Study of Tool Calling Suppression Under Structured Output Constraints", [arXiv:2606.25605](https://arxiv.org/abs/2606.25605). Their local SGLang/vLLM setup is not reproduced here; we test hosted and Ollama endpoints instead.

## License

MIT, see [LICENSE](LICENSE).
