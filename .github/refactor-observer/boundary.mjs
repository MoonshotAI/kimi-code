import { appendFileSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.E2E_CODE_COVERAGE_DIR;
const list = () => readdirSync(dir).filter(name => /^coverage-.+\.json$/.test(name));

export default class Boundary {
  active = null;
  index = 0;

  onTestBegin(test) {
    if (this.active || list().length) throw new Error('Unassigned coverage before a test');
    this.active = test.id;
  }

  onTestEnd(test, result) {
    if (test.id !== this.active) throw new Error('Unexpected test boundary');
    this.active = null;
    const slot = String(this.index++);
    const batch = join(dir, slot);
    mkdirSync(batch);
    for (const name of list()) renameSync(join(dir, name), join(batch, name));
    const row = { id: test.id, file: test.parent.title, title: test.title, project: test.parent.project().name,
      slot, status: result.status, ms: result.duration };
    appendFileSync(join(dir, 'order.jsonl'), JSON.stringify(row) + '\n');
  }
}
