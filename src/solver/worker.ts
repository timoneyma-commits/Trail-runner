/// <reference lib="webworker" />
// Runs the solver off the main thread so the page stays responsive.
import { solve, UnreachableError, verify, type Problem } from './solve';

self.onmessage = (ev: MessageEvent<Problem>) => {
  try {
    const t0 = performance.now();
    const solution = solve(ev.data);
    const problems = verify(ev.data, solution);
    self.postMessage({ ok: true, solution, problems, ms: performance.now() - t0 });
  } catch (e) {
    if (e instanceof UnreachableError) self.postMessage({ ok: false, unreachable: e.edges, message: e.message });
    else self.postMessage({ ok: false, message: e instanceof Error ? e.message : String(e) });
  }
};
