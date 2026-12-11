/// <reference lib="webworker" />
// Runs the solver off the main thread so the page stays responsive.
import { solveDistance, type DistanceOptions } from './distance';
import { solve, UnreachableError, verify, type Problem } from './solve';

export interface SolveRequest {
  problem: Problem;
  /** set = "run about this far" instead of "cover every trail" */
  distance?: DistanceOptions;
}

self.onmessage = (ev: MessageEvent<SolveRequest>) => {
  try {
    const t0 = performance.now();
    const { problem, distance } = ev.data;
    if (distance) {
      const r = solveDistance(problem, distance);
      const problems = verify(r.solved, r.solution);
      self.postMessage({ ok: true, solution: r.solution, problems, ranOut: r.ranOut, ms: performance.now() - t0 });
      return;
    }
    const solution = solve(problem);
    const problems = verify(problem, solution);
    self.postMessage({ ok: true, solution, problems, ms: performance.now() - t0 });
  } catch (e) {
    if (e instanceof UnreachableError) self.postMessage({ ok: false, unreachable: e.edges, message: e.message });
    else self.postMessage({ ok: false, message: e instanceof Error ? e.message : String(e) });
  }
};
