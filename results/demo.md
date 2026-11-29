# Brain/worker demo

120 sessions, 10 tasks, 6 arms. Local workers ran at temperature 0; Claude arms used default sampling and thinking. Claude cost is computed from returned token usage (Sonnet 5.5 $2 in / $10 out per MTok, Haiku 5.5 $0.10 / $0.50 per MTok); local worker calls are free, so their $ column is zero.

## Headline

- brain-worker:gemma4:26b-a4b vs sonnet-solo: 24% of the Claude cost at 80% vs 100% accuracy.
- brain-worker:lfm3:1.7b vs sonnet-solo: 25% of the Claude cost at 60% vs 100% accuracy.
- haiku-solo alone: $0.0029/task at 100% accuracy, cheaper than every brain-worker arm (Sonnet brain).

## All tasks

| arm | n | accuracy (Wilson 95% CI) | mean field score | Claude $/task | Claude tokens/task | mean latency (s) | worker calls/task |
|---|---|---|---|---|---|---|---|
| sonnet-solo | 20 | 100% [84%-100%] (20/20) | 1.00 | $0.0550 | 24,836 | 7.3 | 0.0 |
| haiku-solo | 20 | 100% [84%-100%] (20/20) | 1.00 | $0.0029 | 25,304 | 7.8 | 0.0 |
| worker-solo:gemma4:26b-a4b | 20 | 85% [64%-95%] (17/20) | 0.85 | $0.0000 | 0 | 234.5 | 4.2 |
| worker-solo:lfm3:1.7b | 20 | 60% [39%-78%] (12/20) | 0.70 | $0.0000 | 0 | 306.5 | 3.5 |
| brain-worker:gemma4:26b-a4b | 20 | 80% [58%-92%] (16/20) | 0.85 | $0.0135 | 3,630 | 485.2 | 7.1 |
| brain-worker:lfm3:1.7b | 20 | 60% [39%-78%] (12/20) | 0.68 | $0.0137 | 3,664 | 428.2 | 6.0 |

## Chain tasks (3-6 tool calls, small outputs)

| arm | n | accuracy (Wilson 95% CI) | mean field score | Claude $/task | Claude tokens/task | mean latency (s) | worker calls/task |
|---|---|---|---|---|---|---|---|
| sonnet-solo | 12 | 100% [76%-100%] (12/12) | 1.00 | $0.0127 | 4,971 | 5.4 | 0.0 |
| haiku-solo | 12 | 100% [76%-100%] (12/12) | 1.00 | $0.0007 | 5,030 | 5.2 | 0.0 |
| worker-solo:gemma4:26b-a4b | 12 | 100% [76%-100%] (12/12) | 1.00 | $0.0000 | 0 | 9.6 | 4.5 |
| worker-solo:lfm3:1.7b | 12 | 100% [76%-100%] (12/12) | 1.00 | $0.0000 | 0 | 6.0 | 3.0 |
| brain-worker:gemma4:26b-a4b | 12 | 100% [76%-100%] (12/12) | 1.00 | $0.0126 | 3,335 | 23.3 | 7.3 |
| brain-worker:lfm3:1.7b | 12 | 92% [65%-99%] (11/12) | 0.92 | $0.0132 | 3,408 | 21.7 | 5.4 |

## Bulky tasks (one tool returns a large payload)

| arm | n | accuracy (Wilson 95% CI) | mean field score | Claude $/task | Claude tokens/task | mean latency (s) | worker calls/task |
|---|---|---|---|---|---|---|---|
| sonnet-solo | 8 | 100% [68%-100%] (8/8) | 1.00 | $0.1183 | 54,634 | 10.0 | 0.0 |
| haiku-solo | 8 | 100% [68%-100%] (8/8) | 1.00 | $0.0063 | 55,716 | 11.6 | 0.0 |
| worker-solo:gemma4:26b-a4b | 8 | 63% [31%-86%] (5/8) | 0.63 | $0.0000 | 0 | 571.8 | 3.8 |
| worker-solo:lfm3:1.7b | 8 | 0% [0%-32%] (0/8) | 0.25 | $0.0000 | 0 | 757.1 | 4.3 |
| brain-worker:gemma4:26b-a4b | 8 | 50% [22%-78%] (4/8) | 0.63 | $0.0147 | 4,071 | 1178.0 | 6.8 |
| brain-worker:lfm3:1.7b | 8 | 13% [2%-47%] (1/8) | 0.33 | $0.0145 | 4,049 | 1037.8 | 6.8 |

## Brain-worker detail

Re-runs used: 6/40 sessions. Sessions with an error: 0.

5 of 120 sessions recorded an error (counted as incorrect).
