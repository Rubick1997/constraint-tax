import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CHARS_PER_TOKEN, buildPrompt, estimateTokens, loadRuns, metricsFromResponse, numCtxFor, parseAnswer, parseArgs, runBench, type Machine } from "../src/demo/hwbench.js";

describe("hwbench", () => {
  it("tok/s math from ns durations", () => {
    const m = metricsFromResponse({ prompt_eval_count: 2000, prompt_eval_duration: 4e9, eval_count: 50, eval_duration: 2e9, load_duration: 1.5e9, total_duration: 8e9 });
    expect(m.prefill_tps).toBe(500);
    expect(m.decode_tps).toBe(25);
    expect(m.ttft_s).toBeCloseTo(5.5);
    expect(m.total_s).toBe(8);
    expect(metricsFromResponse({}).prefill_tps).toBeNull();
  });
  it("num_ctx: next power of two >= size+1024, capped at 32768", () => {
    expect(numCtxFor(1000)).toBe(2048);
    expect(numCtxFor(8000)).toBe(16384);
    expect(numCtxFor(20000)).toBe(32768);
    expect(numCtxFor(31744)).toBe(32768);
    expect(numCtxFor(60000)).toBe(32768);
  });
  it("prompt size within 15% of target (3.5 chars/token) and gold matches the data", () => {
    for (const size of [1000, 8000, 20000]) {
      const { prompt, gold } = buildPrompt(size);
      expect(Math.abs(estimateTokens(prompt) / size - 1)).toBeLessThan(0.15);
      const counted = prompt.split("\n").filter((l) => l.startsWith("SKU-")).filter((l) => Number(/on_hand=(\d+)/.exec(l)![1]) < 10).length;
      expect(gold).toBe(counted);
      expect(buildPrompt(size).prompt).toBe(prompt); // deterministic
      expect(buildPrompt(size, 2).prompt).not.toBe(prompt); // reps differ, so the prompt cache cannot serve a repeat
    }
    expect(CHARS_PER_TOKEN).toBe(3.5);
  });
  it("answer parsing", () => {
    expect(parseAnswer("<think>3 4</think>\n12")).toBe(12);
    expect(parseAnswer("none")).toBeNull();
  });
  it("parseArgs derives the native base from OPENAI_BASE_URL", () => {
    expect(parseArgs([], { OPENAI_BASE_URL: "http://box:1234/v1/" }).baseUrl).toBe("http://box:1234");
    expect(parseArgs(["--sizes", "5,6", "--reps", "1", "--dry-run"], {}).sizes).toEqual([5, 6]);
    expect(parseArgs([], {}).baseUrl).toBe("http://localhost:11434");
  });
  it("runs, records, resumes and writes the report", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hw-"));
    const o = { models: ["m1", "m2"], sizes: [1000], reps: 2, dryRun: false, baseUrl: "http://x", out: path.join(dir, "h.jsonl"), md: path.join(dir, "hardware.md") };
    const calls: string[] = [];
    const f = async (url: string, init?: any) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      calls.push(`${url.replace("http://x", "")}${body.keep_alive === 0 ? ":unload:" + body.model : ""}`);
      if (url.endsWith("/api/chat")) {
        const content: string = body.messages[0].content;
        const rep = Number(/Inventory export #(\d+)/.exec(content)![1]);
        const gold = buildPrompt(1000, rep).gold;
        expect(content).toBe(buildPrompt(1000, rep).prompt);
        expect(body.options).toEqual({ num_ctx: 2048, temperature: 0, num_predict: 512 });
        expect(body.stream).toBe(false);
        return { status: 200, text: async () => JSON.stringify({ message: { content: String(gold) }, prompt_eval_count: 1000, prompt_eval_duration: 2e9, eval_count: 10, eval_duration: 1e9, load_duration: 3e9, total_duration: 6e9 }) };
      }
      if (url.endsWith("/api/ps")) return { status: 200, text: async () => JSON.stringify({ models: [{ name: "m1", size: 2e9, size_vram: 2e9 }] }) };
      return { status: 200, text: async () => "{}" };
    };
    const machine: Machine = { cpu: "Test CPU", cores: 8, totalmem_gb: 16, platform: "darwin" };
    await runBench(o, f, () => undefined, {}, machine);
    expect(loadRuns(o.out)).toHaveLength(4);
    expect(calls.indexOf("/api/generate:unload:m1")).toBeLessThan(calls.indexOf("/api/chat", calls.indexOf("/api/generate:unload:m1")));
    const n = calls.length;
    await runBench(o, f, () => undefined, {}, machine);
    expect(loadRuns(o.out)).toHaveLength(4); // resumed: nothing re-run
    expect(calls.slice(n).some((c) => c === "/api/chat")).toBe(false);
    const md = readFileSync(o.md, "utf8");
    expect(md).toContain("Machine: Test CPU");
    expect(md).toContain("500.0"); // prefill tok/s
    expect(md).toContain("2/2");
    expect(md).toContain("takes 2.0 s to read");
  });
});
