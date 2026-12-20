import { relative } from 'node:path';

import { slash, titleId } from './inventory.mjs';
import { openLog } from './record.mjs';

export function identity(test) {
  const [, project, path] = test.titlePath();
  return { project, file: path.replaceAll('\\', '/'), id: titleId(test.title) };
}

export default class PlaywrightReceipt {
  save = openLog('playwright');
  errors = 0;

  onBegin(config, suite) {
    this.root = config.rootDir;
    this.save(() => ({ expected: suite.allTests().map(test => ({ ...identity(test), names: test.titlePath().slice(3), location: slash(relative(this.root, test.location.file)) })) }));
  }

  onTestEnd(test, result) {
    this.save(() => ({
      ...identity(test), status: result.status, retry: result.retry, repeat: test.repeatEachIndex,
      finished: Date.now(), duration: result.duration,
    }));
  }

  onError() {
    this.errors++;
  }

  onEnd(result) {
    this.save(() => ({ ended: Date.now(), reason: result.status, errors: this.errors }));
  }
}
