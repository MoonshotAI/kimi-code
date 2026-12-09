import { Readable } from 'node:stream';

function ignoreError(): void {}

export class BufferedReadable extends Readable {
  private readonly _source: Readable;
  private _ended: boolean = false;
  private _detached: boolean = false;

  constructor(source: Readable) {
    super({ highWaterMark: 128 * 1024 });
    this._source = source;
    this._source.on('data', this._onData);
    this._source.on('end', this._onEnd);
    this._source.on('close', this._onClose);
    this._source.on('error', this._onError);
  }

  get ended(): boolean {
    return this._ended || this.readableEnded;
  }

  drainAndUnref(): void {
    if (this._detached || this.destroyed) return;
    this._detached = true;
    this._source.off('data', this._onData);
    this._source.off('end', this._onEnd);
    this._source.off('close', this._onClose);
    this._source.off('error', this._onError);
    if (!this._ended) {
      this._ended = true;
      this.push(null);
    }
    if (this._source.readableEnded || this._source.destroyed) {
      this._source.destroy();
      return;
    }
    const releaseErrorGuard = (): void => {
      this._source.off('error', ignoreError);
      this._source.off('end', releaseErrorGuard);
      this._source.off('close', releaseErrorGuard);
    };
    this._source.on('error', ignoreError);
    this._source.once('end', releaseErrorGuard);
    this._source.once('close', releaseErrorGuard);
    this._source.resume();
    (this._source as { unref?: () => void }).unref?.();
  }

  override _read(): void {
    if (!this._ended && !this.destroyed) {
      this._source.resume();
    }
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this._source.off('data', this._onData);
    this._source.off('end', this._onEnd);
    this._source.off('close', this._onClose);
    this._source.off('error', this._onError);
    if (!this._detached) {
      this._source.destroy();
    }
    callback(error);
  }

  private readonly _onData = (chunk: string | Uint8Array): void => {
    if (!this.push(chunk)) {
      this._source.pause();
    }
  };

  private readonly _onEnd = (): void => {
    this._ended = true;
    this.push(null);
  };

  private readonly _onClose = (): void => {
    if (!this._ended) {
      this._ended = true;
      this.push(null);
    }
  };

  private readonly _onError = (error: Error): void => {
    this.destroy(error);
  };
}
