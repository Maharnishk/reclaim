# RECLAIM Performance Benchmark Report

## Methodology

Benchmarks are executed reproducibly via:

```bash
npm run benchmark
```

which runs [`scripts/benchmark.ts`](../scripts/benchmark.ts) against freshly created disposable Git repositories and SQLite databases in the OS temp directory. All measurements capture real wall-clock latency (`perf_hooks.performance.now()`) and Node.js memory usage (`process.memoryUsage()`).

## Environment

- **OS:** Windows 11 (`win32`, `x64`, `10.0.26300`)
- **CPU:** 32 logical cores
- **Node.js:** `v22.19.0`
- **Git:** `2.51.0.windows.1`
- **SQLite:** Built-in `node:sqlite` (`DatabaseSync`, schema V7)

## Baseline vs. After Optimization

Optimization applied in Phase 5.6: `RankingService.rankTask()` now prefetches `inspectWorkspace(task.workspacePath)` once per synchronous ranking pass and passes it to `RecoveryService.preview(checkpointId, options, prefetchedWorkspace)`, using `path.relative()` for Windows separator-safe root matching. Standalone `RecoveryService.preview()` and `RestorationService.restore()` continue to re-inspect live workspace state fresh on every call. Zero security or integrity checks were removed.

| Operation | Iterations | Baseline Median (ms) | Baseline p95 (ms) | After Median (ms) | After p95 (ms) | Change |
|---|---:|---:|---:|---:|---:|---:|
| `git-subprocess (--version)` | 15 | 51.23 | 63.29 | 48.41 | 57.38 | — |
| `db-init (disk SQLite V7)` | 10 | 7.16 | 8.40 | 7.51 | 9.13 | — |
| `event-ingestion (run.started)` | 1 | 238.53 | 238.53 | 220.26 | 220.26 | — |
| `event-deduplication (duplicate receipt)` | 20 | 0.05 | 0.19 | 0.04 | 0.16 | — |
| `validation-query (small, 5 files)` | 20 | 0.02 | 0.16 | 0.02 | 0.18 | — |
| `validation-query (medium, 50 files)` | 20 | 0.01 | 0.06 | 0.02 | 0.06 | — |
| `checkpoint-capture (small, 5 files)` | 5 | 1200.19 | 1314.71 | 1243.07 | 1271.62 | — |
| `checkpoint-capture (medium, 50 files)` | 10 | 1265.30 | 1386.01 | 1320.06 | 1523.60 | — |
| `ranking (small, 5 checkpoints)` | 5 | 1925.34 | 2012.51 | **1190.28** | 1333.74 | **-38%** |
| `recommendation (small, 5 checkpoints)` | 5 | 1932.15 | 2106.55 | **1152.82** | 1200.73 | **-40%** |
| `worktree-restore (small, 5 files)` | 1 | 2843.63 | 2843.63 | **2000.02** | 2000.02 | **-30%** |
| `ranking (medium, 10 checkpoints)` | 5 | 4051.95 | 4227.86 | **2044.15** | 2094.89 | **-50%** |
| `recommendation (medium, 10 checkpoints)` | 5 | 4262.17 | 4370.74 | **1998.30** | 2039.49 | **-53%** |
| `worktree-restore (medium, 50 files)` | 1 | 5471.63 | 5471.63 | **2760.44** | 2760.44 | **-50%** |

## Memory Usage

- **Baseline run:** RSS 68.93 MB → 69.82 MB, Heap used 11.86 MB
- **After run:** RSS 68.59 MB → 69.19 MB, Heap used 10.31 MB

## Primary Bottleneck Analysis

1. **Windows Git subprocess spawn overhead (~48–54 ms per invocation)** dominates >95% of wall-clock latency for checkpoint capture, ranking, recommendation, and worktree restoration. Repository file count (5 vs. 50 files) had minimal effect (~1,243 ms vs. ~1,320 ms for capture).
2. **SQLite operations are negligible** (db-init ~7.5 ms, event deduplication ~0.04 ms, validation query ~0.02 ms).
3. **Full test suite duration on Windows (~393s at baseline)** is driven by the same Git subprocess overhead plus repeated `tsx` CLI subprocess spawns in subprocess integration tests. Running tests with `--maxWorkers=2 --testTimeout=30000` avoids timeouts under parallel Windows process creation.
4. **Remaining future optimization candidates** (not changed in Phase 5.6 to keep changes minimal and safe):
   - Combining `compareCommits` (`--name-status` + `--numstat`) or batching checkpoint ref verification via `git for-each-ref` during `rankTask()` for very large histories (100+ checkpoints).
   - Running subprocess CLI tests against compiled `dist/` instead of `tsx` startup per test.
