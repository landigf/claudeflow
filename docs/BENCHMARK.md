# Historical case study: ClaudeFlow and raw Claude CLI

This April 12, 2026 development run compared three tasks once each. The original notes identify Claude Opus 4.6 and a Max subscription. The saved [result JSON](../traces/benchmark-2026-04-12.json) records timing, usage summaries and outcome labels; it is not a complete independently graded evaluation.

For a reproducible, credential-free measurement of the current framework, see the [local orchestration benchmark](../benchmarks/README.md).

## What was recorded

| Task | Raw/single-step elapsed | ClaudeFlow elapsed | Recorded raw cost field | Recorded flow cost field |
|---|---:|---:|---:|---:|
| Simple code question | 8.144 s | 21.822 s | $0.0946 | $0.0945 |
| Structured code review | 48.066 s | 85.832 s | $0.1801 | $0.3379 |
| Find, fix and verify | 180.008 s (timeout) | 192.369 s | unavailable | $0.7159 |

Cost fields are reported CLI estimates, not verified marginal subscription charges. The timeout's zero cost/token fields indicate missing observations, not a free run.

The code-review record reports 23 structured issues; these were not independently adjudicated as correct or distinct. The improvement record says verification passed; that summary alone is not an independent assessment of fix correctness.

## Why this is not a superiority benchmark

- There was one observation per task, with no repeated seeds, randomization or uncertainty estimate.
- Task B changes a single prompt into three focused prompts and uses a rough formatting-based count for the raw response. Counting output items does not measure review quality.
- Task C gives a single-step attempt one 180-second budget while the multi-step workflow can consume a separate budget per step and retry. The script runs variants against the same mutable checkout, so repository state may differ.
- CLI startup, service latency, model state and runtime behavior are mixed into the observed duration; the 13.7-second difference on Task A cannot be attributed to framework overhead.
- The script's `winner` fields are simple heuristics. They should not be read as an established ranking or a reliability guarantee.

The useful engineering distinction is explicit workflow structure: schemas, named steps, retries and inspectable execution. These features can be verified from code and tests without claiming improved model quality.

## Historical reproduction script

[`examples/benchmark-comparison.ts`](../examples/benchmark-comparison.ts) preserves the original method. It requires an authenticated Claude CLI and model access, may incur usage, and Task C modifies source files. Use a disposable checkout. It has not been rerun for the September 2026 portfolio refresh.

A future model evaluation should use isolated identical task snapshots, matched total budgets, repeated runs and independent task-success criteria, and report all failed or timed-out attempts.
