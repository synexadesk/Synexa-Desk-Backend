import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { env } from '../../config/env';
import { SlaClockService } from '../sla/sla-clock.service';
import { AutoResolveService } from '../tickets/auto-resolve.service';
import { RetentionService } from './retention.service';

/**
 * Things that happen by themselves, every TIMER_SECONDS (default 60):
 *   1. SLA: late targets → "missed" + a notification
 *   2. Auto-resolve: quiet tickets → solved
 *   3. Once a day: finished chats past the store's retention → deleted (retention.service.ts)
 * (The email check has its own timer: webhooks/email-poller.service.ts.)
 * A simple timer for now; with BullMQ these become repeating jobs.
 */
@Injectable()
export class TimersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Timers');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly sla: SlaClockService,
    private readonly autoResolve: AutoResolveService,
    private readonly retention: RetentionService,
  ) {}

  onModuleInit() {
    if (env.timerSeconds > 0) this.timer = setInterval(() => this.runAll(), env.timerSeconds * 1000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async runAll() {
    if (this.running) return; // the last round is still busy
    this.running = true;
    await this.run('SLA check', () => this.sla.markMissed());
    await this.run('Auto-resolve', () => this.autoResolve.run());
    await this.run('Chat retention', () => this.retention.runDaily());
    this.running = false;
  }

  // One job; a failure (e.g. the database can't be reached for a moment) is logged and tried again next round
  private async run(name: string, job: () => Promise<unknown>) {
    try {
      await job();
    } catch (e) {
      this.log.warn(`${name} skipped: ${e instanceof Error ? e.message.split('\n').filter(Boolean).pop() : String(e)}`);
    }
  }
}
