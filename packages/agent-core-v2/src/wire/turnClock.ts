export class WireTurnClock {
  nextTurnId = 0;
  private steerExpanded = false;
  private readonly skippedTurnIds = new Set<number>();
  private readonly retractableTurnIds = new Set<number>();

  cancelQueued(turnId: number): void {
    if (turnId < this.nextTurnId) return;
    this.retractableTurnIds.add(turnId);
    this.skippedTurnIds.add(turnId);
    this.advance(this.nextTurnId);
  }

  observe(turnId: number): void {
    if (turnId < this.nextTurnId) return;
    this.advance(turnId + 1);
    this.expireRetracted();
  }

  assignSteer(): number {
    this.steerExpanded = true;
    const turnId = this.nextTurnId;
    this.advance(turnId + 1);
    this.expireRetracted();
    return turnId;
  }

  assignPrompt(explicitTurnId?: number): number {
    if (explicitTurnId !== undefined && this.retractableTurnIds.delete(explicitTurnId)) {
      this.advance(explicitTurnId + 1);
      this.expireRetracted();
      return explicitTurnId;
    }
    if (explicitTurnId === undefined) {
      const turnId = this.nextTurnId;
      this.advance(turnId + 1);
      this.expireRetracted();
      return turnId;
    }
    const turnId = this.steerExpanded ? Math.max(this.nextTurnId, explicitTurnId) : explicitTurnId;
    this.advance(turnId + 1);
    this.expireRetracted();
    return turnId;
  }

  private advance(target: number): void {
    for (const turnId of this.skippedTurnIds) {
      if (turnId < target) this.skippedTurnIds.delete(turnId);
    }
    while (this.skippedTurnIds.delete(target)) target += 1;
    this.nextTurnId = Math.max(this.nextTurnId, target);
  }

  private expireRetracted(): void {
    for (const turnId of this.retractableTurnIds) {
      if (turnId < this.nextTurnId) this.retractableTurnIds.delete(turnId);
    }
  }
}
