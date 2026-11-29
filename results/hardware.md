# Local hardware cost

Machine: Apple M2 Max, 12 cores, 34 GB RAM, darwin 27.0.0 arm64

Measured with Ollama's native `/api/chat` (`stream:false`, temperature 0, `num_predict` 512). Each rep uses different data, so no run is served from the prompt cache. Prompt is a synthetic inventory dump plus a counting question. Prefill and decode tok/s come from Ollama's own nanosecond counters; TTFT = load + prompt eval (medians over reps; the first call per model includes a cold model load).

## lfm3:1.7b

| target tokens | prompt tokens | prefill tok/s | decode tok/s | TTFT s (median) | correct | memory GB (RAM / VRAM) |
|---|---|---|---|---|---|---|
| 1000 | 1344 | 2559.0 | 151.1 | 1.0 | 0/2 | 1.7 / 1.7 |
| 8000 | 10654 | 2876.9 | 143.5 | 3.7 | 0/2 | 1.9 / 1.9 |
| 20000 | 26496 | 2489.3 | 133.7 | 10.6 | 0/2 | 2.3 / 2.3 |

A 26496-token tool result takes 10.6 s to read on this machine (lfm3:1.7b, prefill only).

## gemma4:26b-a4b

| target tokens | prompt tokens | prefill tok/s | decode tok/s | TTFT s (median) | correct | memory GB (RAM / VRAM) |
|---|---|---|---|---|---|---|
| 1000 | 1596 | 719.5 | 6.1 | 5.8 | 0/2 | 16.5 / 16.5 |
| 8000 | 12599 | 823.9 | 14.0 | 15.3 | 0/2 | 17.1 / 17.1 |
| 20000 | 31390 | 733.2 | 6.7 | 42.8 | 0/2 | 17.7 / 17.7 |

A 31390-token tool result takes 42.8 s to read on this machine (gemma4:26b-a4b, prefill only; cold model load 6.7 s).

## qwen3.6:35b-a3b

| target tokens | prompt tokens | prefill tok/s | decode tok/s | TTFT s (median) | correct | memory GB (RAM / VRAM) |
|---|---|---|---|---|---|---|
| 1000 | 1559 | 107.4 | 2.0 | 18.5 | 1/2 | 23.3 / 23.3 |
| 8000 | 12320 | 295.1 | 10.9 | 52.0 | 1/2 | 23.5 / 23.5 |
| 20000 | 30670 | 261.3 | 0.5 | 121.3 | 0/2 | 23.5 / 23.5 |

A 30670-token tool result takes 121.2 s to read on this machine (qwen3.6:35b-a3b, prefill only; cold model load 7.9 s).

## Reference notes (not measured here)

- Prefill speed scales mainly with GPU compute (and, for long prompts, attention cost); decode speed scales with memory bandwidth, since each generated token streams the active weights through memory.
- Weights alone need roughly their file size in RAM (as reported by `ollama list`): lfm3 1.7b about 1.7 GB, gemma4 26b-a4b about 16 GB, qwen3.6 35b-a3b about 23 GB. The KV cache for a 20k-token context adds to that.
- TODO: speeds on other hardware (older laptops, 16 GB machines, discrete GPUs, cloud GPUs) are not measured in this repo; fill in only with real runs.
