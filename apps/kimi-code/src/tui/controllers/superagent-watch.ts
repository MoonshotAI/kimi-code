import { t } from '#/i18n';

import {
  createSuperAgentClient,
  type SuperAgentClient,
  type SuperAgentTicketWire,
} from '../commands/superagent';
import type { TUIState } from '../state';
import type { SuperAgentRegion } from '../components/chrome/status-surface/regions/superagent-region';
import { notifyTerminalOnce } from '../utils/terminal-notification';

const DEFAULT_POLL_INTERVAL_MS = 30_000;

export type SuperAgentAttentionOutcome = 'answered' | 'failed' | 'dismissed' | 'displaced';

export interface SuperAgentWatchOptions {
  readonly state: TUIState;
  readonly region: SuperAgentRegion;
  readonly createClient?: () => Promise<SuperAgentClient>;
  readonly intervalMs?: number;
  /**
   * Puts a ticket's pending question in front of the person and returns whether
   * it is now on screen. `report` must be called once the prompt ends: a failed
   * or displaced prompt is offered again on the next poll, a dismissed one stays
   * quiet until the question is answered elsewhere.
   */
  readonly promptAttention?: (
    ticket: SuperAgentTicketWire,
    report: (outcome: SuperAgentAttentionOutcome) => void,
  ) => boolean;
}

function attentionKeyOf(ticket: SuperAgentTicketWire): string {
  return ticket.attention?.id ?? ticket.id;
}

export class SuperAgentWatchController {
  private readonly state: TUIState;
  private readonly region: SuperAgentRegion;
  private readonly createClient: () => Promise<SuperAgentClient>;
  private readonly intervalMs: number;
  private readonly promptAttention: SuperAgentWatchOptions['promptAttention'];
  private readonly suppressed = new Set<string>();
  private open: string | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private client: SuperAgentClient | undefined;
  private previousAttention = 0;
  private baseline = false;
  private polling = false;
  private stopped = false;
  private notifySeq = 0;

  constructor(options: SuperAgentWatchOptions) {
    this.state = options.state;
    this.region = options.region;
    this.createClient = options.createClient ?? createSuperAgentClient;
    this.intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.promptAttention = options.promptAttention;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.poll();
    }, this.intervalMs);
    this.timer.unref?.();
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.client = undefined;
    this.open = undefined;
    this.suppressed.clear();
    this.baseline = false;
    this.previousAttention = 0;
  }

  async poll(): Promise<void> {
    if (this.polling || this.stopped) return;
    this.polling = true;
    try {
      const client = await this.clientOrCreate();
      if (client === undefined || this.stopped) return;
      const status = await client.status();
      const attention = Math.max(0, status.tickets.attention);
      const working = Math.max(0, status.tickets.working);
      let tickets: readonly SuperAgentTicketWire[] = [];
      let listFailed = false;
      if (attention > 0) {
        try {
          tickets = await client.listTickets({ attentionOnly: true });
        } catch {
          listFailed = true;
        }
      }
      if (this.stopped) return;
      this.region.setStatus({ attention, working });
      this.offerPending(tickets);
      if (!this.baseline) {
        this.baseline = true;
        this.previousAttention = attention;
        return;
      }
      const previous = this.previousAttention;
      this.previousAttention = attention;
      if (attention > previous) this.notifyAttention(tickets, attention, listFailed);
    } catch {
      this.client = undefined;
    } finally {
      this.polling = false;
    }
  }

  private async clientOrCreate(): Promise<SuperAgentClient | undefined> {
    if (this.client !== undefined) return this.client;
    try {
      this.client = await this.createClient();
      return this.client;
    } catch {
      return undefined;
    }
  }

  private offerPending(tickets: readonly SuperAgentTicketWire[]): void {
    const prompt = this.promptAttention;
    if (prompt === undefined) return;
    const pending = new Set(tickets.map(attentionKeyOf));
    for (const key of this.suppressed) {
      if (!pending.has(key)) this.suppressed.delete(key);
    }
    if (this.open !== undefined) {
      if (pending.has(this.open)) return;
      this.open = undefined;
    }
    for (const ticket of tickets) {
      const key = attentionKeyOf(ticket);
      if (this.suppressed.has(key)) continue;
      const question = ticket.attention?.question;
      if (question === undefined || question.length === 0) continue;
      const shown = prompt(ticket, (outcome) => {
        this.settle(key, outcome);
      });
      if (!shown) continue;
      this.open = key;
      return;
    }
  }

  private settle(key: string, outcome: SuperAgentAttentionOutcome): void {
    if (this.open !== key) return;
    this.open = undefined;
    if (outcome === 'dismissed') this.suppressed.add(key);
  }

  private notifyAttention(
    tickets: readonly SuperAgentTicketWire[],
    attention: number,
    listFailed: boolean,
  ): void {
    if (tickets.length > 0) {
      for (const ticket of tickets) {
        notifyTerminalOnce(this.state, `superagent:attention:${attentionKeyOf(ticket)}`, {
          title: t('tui.superagent.notifyAttention'),
          body: ticket.title,
        });
      }
      return;
    }
    if (!listFailed) return;
    this.notifySeq += 1;
    notifyTerminalOnce(this.state, `superagent:attention:${attention}:${this.notifySeq}`, {
      title: t('tui.superagent.notifyAttention'),
      body: t('tui.superagent.regionAttention', { count: attention }),
    });
  }
}
