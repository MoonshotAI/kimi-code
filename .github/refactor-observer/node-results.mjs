// Node's test runner reports suite results as well as cases. Store only leaf outcomes.
export default async function* capture(source) {
  for await (const {type, data} of source) {
    if (!['test:pass','test:fail'].includes(type) || data.details?.type === 'suite') continue;
    const {name, file, line, column} = data;
    const state = data.skip ? 'skipped' : data.todo ? 'todo' : type === 'test:pass' ? 'passed' : 'failed';
    const reason = data.details?.error?.failureType ?? '';
    yield JSON.stringify({name, file, line, column, state, reason}) + '\n';
  }
}
