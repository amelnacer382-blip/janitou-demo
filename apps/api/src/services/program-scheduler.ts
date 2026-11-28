import { addDaysIso, toIsoDate } from '../data/simple-demo.js';
import type { JanitouStore } from './store.js';

const DEFAULT_INTERVAL_MINUTES = 60;

/**
 * Periodically materializes the next 7 days of recurring orders for active
 * customers who saved a weekly program (BR-014 / BR-015).
 */
export function runProgramOrderCycle(store: Pick<JanitouStore, 'generateProgramOrders'>, now = new Date()): number {
  const today = toIsoDate(now);
  const created = store.generateProgramOrders(today, addDaysIso(today, 6));
  return created.length;
}

export function startProgramOrderScheduler(store: Pick<JanitouStore, 'generateProgramOrders'>): void {
  const intervalMinutes = Number(
    process.env.PROGRAM_SCHEDULER_INTERVAL_MINUTES ?? String(DEFAULT_INTERVAL_MINUTES)
  );
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return;

  const run = (): void => {
    try {
      const count = runProgramOrderCycle(store);
      if (count > 0) {
        console.log(`[PROGRAM] Generated ${count} recurring order(s)`);
      }
    } catch (error) {
      console.error('[PROGRAM] Scheduler failed:', error);
    }
  };

  run();
  const timer = setInterval(run, intervalMinutes * 60 * 1000);
  timer.unref();
}
