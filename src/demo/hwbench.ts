// Hardware micro-benchmark: what does running these models locally cost on THIS machine?
// Uses Ollama's native /api/chat (nanosecond timing fields). Usage: pnpm hwbench [--dry-run] [--models a,b] [--sizes 1000,8000] [--reps 2]
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Agent } from "undici";
import { mulberry32, inventory, INV_CATEGORIES, WAREHOUSES } from "./data.js";
import { ollamaTimeoutMs } from "../providers.js";

export const DEFAULT_MODELS = ["lfm3:1.7b", "gemma4:26b-a4b", "qwen3.6:35b-a3b"];
export const DEFAULT_SIZES = [1000, 8000, 20000];
export const DEFAULT_REPS = 2;
export const OUT_JSONL = "bench/hw/hwbench.jsonl";
export const OUT_MD = "results/hardware.md";
export const NUM_PREDICT = 512;
export const QUESTION = "How many rows above have on_hand < 10 (stock below 10)? Answer with the number only.";

/** Rough chars-per-token for this synthetic English/ID-heavy text. An estimate only: real counts come back as prompt_eval_count. */
export const CHARS_PER_TOKEN = 3.5;
export const estimateTokens = (text: string) => text.length / CHARS_PER_TOKEN;

export type FetchLike = (url: string, init?: any) => Promise<any>;

export interface Opts {
  models: string[];
  sizes: number[];
  reps: number;
  dryRun: boolean;
  baseUrl: string; // native API base, no /v1
  out: string;
  md: string;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): Opts {
  const get = (k: string) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const list = (v: string | undefined, d: string[]) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : d);
  const base = (env.OPENAI_BASE_URL ?? "http://localhost:11434/v1").replace(/\/+$/, "").replace(/\/v1$/, "");
  return {
    models: list(get("--models"), DEFAULT_MODELS),
    sizes: list(get("--sizes"), DEFAULT_SIZES.map(String)).map(Number),
    reps: Number(get("--reps") ?? DEFAULT_REPS),
    dryRun: argv.includes("--dry-run"),
    baseUrl: base,
    out: get("--out") ?? OUT_JSONL,
    md: get("--md") ?? OUT_MD,
  };
}

/** Next power of two >= size + 1024 (headroom for question + answer), floor 2048, cap 32768. */
export function numCtxFor(size: number): number {
  const need = size + 1024;
  let p = 2048;
  while (p < need && p < 32768) p *= 2;
  return Math.min(p, 32768);
}

export interface BuiltPrompt {
  prompt: string;
  gold: number;
  rows: number;
}

/** Synthetic inventory dump of about `targetTokens` tokens (by the 3.5 chars/token estimate) plus a counting question.
 *  Deterministic per (size, rep); each rep gets different data so Ollama's prompt cache cannot serve a repeat. */
export function buildPrompt(targetTokens: number, rep = 1): BuiltPrompt {
  const r = mulberry32(targetTokens * 7 + 13 + (rep - 1) * 1009);
  const base = inventory();
  const whNames = Object.values(WAREHOUSES);
  const header = `Inventory export #${rep} (synthetic test data):\n`;
  const tail = `\n\n${QUESTION}`;
  const targetChars = targetTokens * CHARS_PER_TOKEN;
  const lines: string[] = [];
  let chars = header.length + tail.length;
  let gold = 0;
  for (let i = 0; chars < targetChars; i++) {
    const t = base[i % base.length]!;
    const low = r() < 0.15;
    const onHand = low ? Math.floor(r() * 10) : 10 + Math.floor(r() * 391);
    if (onHand < 10) gold++;
    const cat = INV_CATEGORIES[Math.floor(r() * INV_CATEGORIES.length)]!;
    const line = `SKU-${String(i + 1).padStart(5, "0")} | ${t.name} | ${cat} | ${whNames[Math.floor(r() * whNames.length)]} | on_hand=${onHand} | reorder=${t.reorder_level} | cost=${t.unit_cost_usd} | ${t.supplier} | counted ${t.last_counted} | bin ${t.bin} | ${t.description}`;
    lines.push(line);
    chars += line.length + 1;
  }
  return { prompt: header + lines.join("\n") + tail, gold, rows: lines.length };
}

/** First integer in the answer, ignoring any <think>...</think> block. */
export function parseAnswer(content: string): number | null {
  const m = content.replace(/<think>[\s\S]*?<\/think>/g, "").match(/-?\d+/);
  return m ? Number(m[0]) : null;
}

export interface Run {
  model: string;
  size: number;
  rep: number;
  num_ctx: number;
  prompt_eval_count: number;
  eval_count: number;
  prefill_tps: number | null;
  decode_tps: number | null;
  load_s: number;
  prompt_eval_s: number;
  ttft_s: number;
  total_s: number;
  correct: boolean;
  answer: string;
  gold: number;
  mem_bytes: number | null;
  vram_bytes: number | null;
  error?: string;
}

const ns = (x: unknown) => (Number(x) || 0) / 1e9;
const rate = (count: unknown, dur: unknown) => (ns(dur) > 0 ? Number(count) / ns(dur) : null);

/** Native /api/chat response -> metrics (all durations are nanoseconds). */
export function metricsFromResponse(j: any) {
  return {
    prompt_eval_count: Number(j.prompt_eval_count) || 0,
    eval_count: Number(j.eval_count) || 0,
    prefill_tps: rate(j.prompt_eval_count, j.prompt_eval_duration),
    decode_tps: rate(j.eval_count, j.eval_duration),
    load_s: ns(j.load_duration),
    prompt_eval_s: ns(j.prompt_eval_duration),
    ttft_s: ns(j.load_duration) + ns(j.prompt_eval_duration),
    total_s: ns(j.total_duration),
  };
}

export const runKey = (model: string, size: number, rep: number) => `${model}|${size}|${rep}`;

export function loadRuns(file: string): Run[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        const o = JSON.parse(l);
        return o.model && o.size !== undefined ? [o as Run] : [];
      } catch {
        return [];
      }
    });
}

async function post(f: FetchLike, url: string, body: unknown, init: any = {}) {
  const res = await f(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...init });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep null */
  }
  return { ok: res.status >= 200 && res.status < 300, status: res.status, json, text };
}

export async function psEntry(f: FetchLike, baseUrl: string, model: string): Promise<{ size: number; size_vram: number } | null> {
  try {
    const res = await f(`${baseUrl}/api/ps`, { method: "GET" });
    const j = JSON.parse(await res.text());
    const e = (j.models ?? []).find((m: any) => m.name === model || m.model === model);
    return e ? { size: Number(e.size), size_vram: Number(e.size_vram) } : null;
  } catch {
    return null;
  }
}

export async function unloadModel(f: FetchLike, baseUrl: string, model: string, init: any = {}) {
  await post(f, `${baseUrl}/api/generate`, { model, keep_alive: 0 }, init).catch(() => undefined);
}

export async function runOne(f: FetchLike, baseUrl: string, model: string, size: number, rep: number, init: any = {}): Promise<Run> {
  const { prompt, gold } = buildPrompt(size, rep);
  const num_ctx = numCtxFor(size);
  const mk = (think: boolean) => ({
    model,
    stream: false,
    keep_alive: "5m",
    ...(think ? {} : { think: false }),
    messages: [{ role: "user", content: prompt }],
    options: { num_ctx, temperature: 0, num_predict: NUM_PREDICT },
  });
  const empty = { prompt_eval_count: 0, eval_count: 0, prefill_tps: null, decode_tps: null, load_s: 0, prompt_eval_s: 0, ttft_s: 0, total_s: 0 };
  const base = { model, size, rep, num_ctx, gold, mem_bytes: null, vram_bytes: null };
  try {
    let r = await post(f, `${baseUrl}/api/chat`, mk(false), init);
    if (!r.ok && /think/i.test(r.text)) r = await post(f, `${baseUrl}/api/chat`, mk(true), init); // model rejects the think flag
    if (!r.ok) return { ...base, ...empty, correct: false, answer: "", error: `HTTP ${r.status}: ${r.text.slice(0, 200)}` };
    const m = metricsFromResponse(r.json);
    const answer: string = r.json?.message?.content ?? "";
    const ps = await psEntry(f, baseUrl, model);
    return { ...base, ...m, correct: parseAnswer(answer) === gold, answer: answer.slice(0, 80), mem_bytes: ps?.size ?? null, vram_bytes: ps?.size_vram ?? null };
  } catch (e: any) {
    return { ...base, ...empty, correct: false, answer: "", error: `network error: ${e?.message ?? e}` };
  }
}

export interface Machine {
  cpu: string;
  cores: number;
  totalmem_gb: number;
  platform: string;
  brand?: string;
  hw_memsize_gb?: number;
}

export function machineInfo(): Machine {
  const m: Machine = { cpu: os.cpus()[0]?.model ?? "unknown", cores: os.cpus().length, totalmem_gb: os.totalmem() / 1e9, platform: `${os.platform()} ${os.release()} ${os.arch()}` };
  if (os.platform() === "darwin") {
    const sysctl = (k: string) => {
      try {
        return execFileSync("sysctl", ["-n", k], { encoding: "utf8", timeout: 5000 }).trim();
      } catch {
        return undefined;
      }
    };
    m.brand = sysctl("machdep.cpu.brand_string");
    const mem = Number(sysctl("hw.memsize"));
    if (Number.isFinite(mem) && mem > 0) m.hw_memsize_gb = mem / 1e9;
  }
  return m;
}

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
};

const fmt = (x: number | null, d = 1) => (x === null ? "n/a" : x.toFixed(d));

export function machineLine(m: Machine): string {
  const mem = m.hw_memsize_gb ?? m.totalmem_gb;
  return `${m.brand ?? m.cpu}, ${m.cores} cores, ${mem.toFixed(0)} GB RAM, ${m.platform}`;
}

export function renderReport(runs: Run[], machine: Machine, models: string[], sizes: number[]): string {
  const out: string[] = ["# Local hardware cost", "", `Machine: ${machineLine(machine)}`, "", "Measured with Ollama's native `/api/chat` (`stream:false`, temperature 0, `num_predict` " + NUM_PREDICT + "). Each rep uses different data, so no run is served from the prompt cache. Prompt is a synthetic inventory dump plus a counting question. Prefill and decode tok/s come from Ollama's own nanosecond counters; TTFT = load + prompt eval (medians over reps; the first call per model includes a cold model load).", ""];
  for (const model of models) {
    const mine = runs.filter((r) => r.model === model && !r.error);
    out.push(`## ${model}`, "", "| target tokens | prompt tokens | prefill tok/s | decode tok/s | TTFT s (median) | correct | memory GB (RAM / VRAM) |", "|---|---|---|---|---|---|---|");
    for (const size of sizes) {
      const rs = mine.filter((r) => r.size === size);
      if (!rs.length) {
        out.push(`| ${size} | n/a | n/a | n/a | n/a | 0/0 | n/a |`);
        continue;
      }
      const mem = median(rs.filter((r) => r.mem_bytes !== null).map((r) => r.mem_bytes! / 1e9));
      const vram = median(rs.filter((r) => r.vram_bytes !== null).map((r) => r.vram_bytes! / 1e9));
      out.push(
        `| ${size} | ${fmt(median(rs.map((r) => r.prompt_eval_count)), 0)} | ${fmt(median(rs.flatMap((r) => (r.prefill_tps === null ? [] : [r.prefill_tps]))))} | ${fmt(median(rs.flatMap((r) => (r.decode_tps === null ? [] : [r.decode_tps]))))} | ${fmt(median(rs.map((r) => r.ttft_s)))} | ${rs.filter((r) => r.correct).length}/${rs.length} | ${fmt(mem, 1)} / ${fmt(vram, 1)} |`,
      );
    }
    const cold = mine.filter((r) => r.load_s > 1).map((r) => r.load_s);
    const biggest = Math.max(...sizes);
    const big = mine.filter((r) => r.size === biggest);
    const secs = median(big.map((r) => r.prompt_eval_s));
    const toks = median(big.map((r) => r.prompt_eval_count));
    out.push("", secs !== null && toks !== null ? `A ${fmt(toks, 0)}-token tool result takes ${fmt(secs)} s to read on this machine (${model}, prefill only${cold.length ? `; cold model load ${fmt(Math.max(...cold))} s` : ""}).` : `No successful ${biggest}-token run for ${model} yet.`, "");
  }
  const errs = runs.filter((r) => r.error);
  if (errs.length) out.push("## Failed runs", "", ...errs.map((r) => `- ${runKey(r.model, r.size, r.rep)}: ${r.error}`), "");
  out.push(
    "## Reference notes (not measured here)",
    "",
    "- Prefill speed scales mainly with GPU compute (and, for long prompts, attention cost); decode speed scales with memory bandwidth, since each generated token streams the active weights through memory.",
    "- Weights alone need roughly their file size in RAM (as reported by `ollama list`): lfm3 1.7b about 1.7 GB, gemma4 26b-a4b about 16 GB, qwen3.6 35b-a3b about 23 GB. The KV cache for a 20k-token context adds to that.",
    "- TODO: speeds on other hardware (older laptops, 16 GB machines, discrete GPUs, cloud GPUs) are not measured in this repo; fill in only with real runs.",
    "",
  );
  return out.join("\n");
}

export function planLines(o: Opts): string[] {
  const l = [`hwbench plan: ${o.models.length} models x ${o.sizes.length} sizes x ${o.reps} reps = ${o.models.length * o.sizes.length * o.reps} calls`, `ollama: ${o.baseUrl}`, `output: ${o.out} , ${o.md}`];
  for (const m of o.models)
    for (const s of o.sizes) {
      const p = buildPrompt(s);
      l.push(`  ${m} size=${s} num_ctx=${numCtxFor(s)} prompt~${Math.round(estimateTokens(p.prompt))} tok (${p.rows} rows) gold=${p.gold} reps=${o.reps}`);
    }
  return l;
}

export async function runBench(o: Opts, f: FetchLike, log: (s: string) => void = console.log, init: any = {}, machine: Machine = machineInfo()): Promise<Run[]> {
  mkdirSync(path.dirname(o.out), { recursive: true });
  mkdirSync(path.dirname(o.md), { recursive: true });
  const done = new Set(loadRuns(o.out).map((r) => runKey(r.model, r.size, r.rep)));
  for (let mi = 0; mi < o.models.length; mi++) {
    const model = o.models[mi]!;
    for (const size of o.sizes)
      for (let rep = 1; rep <= o.reps; rep++) {
        if (done.has(runKey(model, size, rep))) {
          log(`skip (done) ${runKey(model, size, rep)}`);
          continue;
        }
        log(`run ${runKey(model, size, rep)} ...`);
        const run = await runOne(f, o.baseUrl, model, size, rep, init);
        appendFileSync(o.out, JSON.stringify(run) + "\n");
        log(run.error ? `  error: ${run.error}` : `  prompt=${run.prompt_eval_count} prefill=${fmt(run.prefill_tps)} tok/s decode=${fmt(run.decode_tps)} tok/s ttft=${fmt(run.ttft_s)} s correct=${run.correct}`);
      }
    await unloadModel(f, o.baseUrl, model, init); // clean memory numbers for the next model
  }
  const all = loadRuns(o.out);
  writeFileSync(o.md, renderReport(all, machine, o.models, o.sizes));
  log(`wrote ${o.md}`);
  return all;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.dryRun) {
    console.log([...planLines(o), "machine: " + machineLine(machineInfo()), "(dry run: no calls made)"].join("\n"));
    return;
  }
  const t = ollamaTimeoutMs();
  const dispatcher = new Agent({ headersTimeout: t, bodyTimeout: t });
  await runBench(o, (url, init) => fetch(url, init), console.log, { dispatcher, signal: undefined });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
