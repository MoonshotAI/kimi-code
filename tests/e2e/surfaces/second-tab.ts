import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import type { Page } from '@playwright/test';

import type { DriverEvidence } from '../support/record-data';
import type { ApprovalExpectation, ApproveOptions, Frame, SecondClientDriver, ToolExpectation } from '../support/verbs';
import type { PageObserver } from './page-observer';
import { RendererSurface } from './renderer';

export class SecondTab implements SecondClientDriver {
  private readonly page: Page;
  private readonly surface: RendererSurface;

  private constructor(page: Page, surface: RendererSurface, private readonly picture?: PageObserver) {
    this.page = page;
    this.surface = surface;
  }

  static async open(
    page: Page,
    address: string,
    workspace: string,
    conversationSize: number,
    original?: RendererSurface,
    picture?: PageObserver,
  ): Promise<SecondTab> {
    const surface = new RendererSurface(page, workspace, () => Promise.resolve(page), undefined, undefined, original);
    await page.goto(address, { timeout: TIMEOUTS.server });
    await page.getByRole('status', { name: 'Connecting…' }).first().waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
    try {
      await surface.awaitConversation(conversationSize);
    } catch (cause) {
      throw new Error(`The second tab opened ${address}, but it does not show the conversation the first tab shows.\n${await surface.describe()}`, { cause });
    }
    return new SecondTab(page, surface, picture);
  }

  send(text: string): Promise<void> {
    return this.surface.send(text);
  }

  queue(text: string, evidence?: DriverEvidence): Promise<void> {
    return this.surface.queue(text, evidence);
  }

  expectApproval(expectation: ApprovalExpectation): Promise<void> {
    return this.surface.expectApproval(expectation);
  }

  approve(options?: ApproveOptions): Promise<void> {
    return this.surface.approve(options);
  }

  reject(): Promise<void> {
    return this.surface.reject();
  }

  stop(evidence?: DriverEvidence): Promise<void> {
    return this.surface.stop(evidence);
  }

  expectStopped(): Promise<void> {
    return this.surface.expectStopped();
  }

  archiveSession(title: string): Promise<void> {
    return this.surface.archiveSession(title, this.picture);
  }

  restoreSession(title: string): Promise<void> {
    return this.surface.restoreSession(title);
  }

  waitIdle(): Promise<void> {
    return this.surface.waitIdle();
  }

  expectTool(expectation: ToolExpectation): Promise<void> {
    return this.surface.expectTool(expectation);
  }

  expectReply(text: string, evidence?: DriverEvidence): Promise<void> {
    return this.surface.expectReply(text, evidence);
  }

  expectTranscript(...args: Parameters<RendererSurface['expectTranscript']>): Promise<void> {
    return this.surface.expectTranscript(...args);
  }

  async frame(): Promise<Frame> {
    return { kind: 'image', png: await this.page.screenshot({ scale: 'css', caret: 'initial', timeout: TIMEOUTS.wait }) };
  }

  describe(): Promise<string> {
    return this.surface.describe();
  }

  async close(): Promise<void> {
    if (!(await this.surface.idle())) {
      throw new Error(`The scenario ended while the second tab showed a running turn or a pending approval; end it with waitIdle() in that tab.\n${await this.surface.describe()}`);
    }
    await this.page.close();
  }
}
