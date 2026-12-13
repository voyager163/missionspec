import process from 'node:process';

export class SimulatedCrashError extends Error {
  public readonly point: string;
  constructor(point: string) {
    super(`Simulated process crash at fault-injection point "${point}"`);
    this.name = 'SimulatedCrashError';
    this.point = point;
  }
}

export interface FaultBarrier {
  reached: Promise<void>;
  release: () => void;
}

class FaultInjectionRegistry {
  private crashPoints = new Map<string, number>(); // point -> remaining triggers
  private barriers = new Map<string, { onReach: () => void; waitRelease: Promise<void> }>();

  private isTestMode(): boolean {
    return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  }

  public armCrash(point: string, times = 1): void {
    if (!this.isTestMode()) return;
    this.crashPoints.set(point, times);
  }

  public armBarrier(point: string): FaultBarrier {
    let onReach!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((res) => {
      onReach = res;
    });
    const waitRelease = new Promise<void>((res) => {
      release = res;
    });
    if (this.isTestMode()) {
      this.barriers.set(point, { onReach, waitRelease });
    }
    return { reached, release };
  }

  public clearAll(): void {
    this.crashPoints.clear();
    this.barriers.clear();
  }

  public async hit(point: string): Promise<void> {
    if (!this.isTestMode()) return;

    const barrier = this.barriers.get(point);
    if (barrier) {
      this.barriers.delete(point);
      barrier.onReach();
      await barrier.waitRelease;
    }

    const remaining = this.crashPoints.get(point);
    if (remaining !== undefined && remaining > 0) {
      if (remaining <= 1) {
        this.crashPoints.delete(point);
      } else {
        this.crashPoints.set(point, remaining - 1);
      }
      throw new SimulatedCrashError(point);
    }
  }

  public hitSync(point: string): void {
    if (!this.isTestMode()) return;
    const remaining = this.crashPoints.get(point);
    if (remaining !== undefined && remaining > 0) {
      if (remaining <= 1) {
        this.crashPoints.delete(point);
      } else {
        this.crashPoints.set(point, remaining - 1);
      }
      throw new SimulatedCrashError(point);
    }
  }
}

export const faultInjector = new FaultInjectionRegistry();
