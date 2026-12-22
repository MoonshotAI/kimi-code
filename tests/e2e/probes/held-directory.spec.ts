import { expect, test } from '@playwright/test';

import { undeletedDirectory } from '../support/held-directory';

test('recognizes only a directory Windows refused to delete', () => {
  const failure = (stderr: string) => Object.assign(new Error('Command failed'), { stderr });
  expect(undeletedDirectory(failure("error: failed to delete 'D:/a b/测/1220-b21c': Permission denied\n"))).toBe('D:/a b/测/1220-b21c');
  expect(undeletedDirectory(failure("fatal: 'D:/a' contains modified or untracked files, use --force to delete it\n"))).toBeUndefined();
  expect(undeletedDirectory(new Error('git is missing'))).toBeUndefined();
});
