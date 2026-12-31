import { agent, bash, edit, read, say, write } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const COMMAND = "printf 'hi\\n' > hi.txt";
const HELPER = { prompt: 'Write the greeting file', description: 'Write greeting' };

selfTest('expectApproval', {
  positive: {
    'finds a pending command with the whole command': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), say('Wrote hi.txt.'));
        await product.send('Write hi.txt with a shell command.');
        await product.expectApproval({ name: 'Bash', target: COMMAND });
        await product.approve();
        await product.waitIdle();
        await product.expectReply('Wrote hi.txt.');
        await workspace.expectFile('hi.txt', 'hi\n');
      },
    },
    'finds a pending command that carries a description': {
      run: async ({ product, model, workspace }) => {
        model.script(bash({ command: COMMAND, description: 'Write the greeting file' }), say('Wrote hi.txt.'));
        await product.send('Write hi.txt with a shell command.');
        await product.expectApproval({ name: 'Bash', target: COMMAND });
        await product.approve();
        await product.waitIdle();
        await product.expectReply('Wrote hi.txt.');
        await workspace.expectFile('hi.txt', 'hi\n');
      },
    },
    'finds a pending edit and a pending write with their paths': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'docs/b.txt': 'old\n' },
      run: async ({ product, model, workspace }) => {
        model.script(edit({ path: 'docs/b.txt', old_string: 'old', new_string: 'new' }), write({ path: 'docs/c.md', content: '# C\n' }), say('Edited and wrote.'));
        await product.send('Update docs/b.txt and add docs/c.md.');
        await product.expectApproval({ name: 'Edit', target: 'docs/b.txt' });
        await product.approve();
        await product.expectApproval({ name: 'Write', target: 'docs/c.md' });
        await product.approve();
        await product.waitIdle();
        await product.expectReply('Edited and wrote.');
        await workspace.expectFile('docs/b.txt', 'new\n');
        await workspace.expectFile('docs/c.md', '# C\n');
      },
    },
    'finds the lines an edit adds and removes before the user approves it': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'notes.txt': 'alpha\nold line\nomega\n' },
      run: async ({ product, model, workspace }) => {
        model.script(edit({ path: 'notes.txt', old_string: 'old line', new_string: 'new line one\nnew line two' }), say('Updated notes.txt.'));
        await product.send('Update notes.txt.');
        await product.expectApproval({ name: 'Edit', target: 'notes.txt', added: ['new line one', 'new line two'], removed: ['old line'] });
        await workspace.expectFile('notes.txt', 'alpha\nold line\nomega\n');
        await product.approve();
        await product.waitIdle();
        await product.expectReply('Updated notes.txt.');
        await workspace.expectFile('notes.txt', 'alpha\nnew line one\nnew line two\nomega\n');
      },
    },
    'finds which sub agent asks': {
      run: async ({ product, model, workspace }) => {
        model.script(agent(HELPER), say('The helper wrote hi.txt.'));
        model.scriptFor(HELPER.prompt, bash(COMMAND), say('Wrote hi.txt.'));
        await product.send('Let a helper write hi.txt.');
        await product.expectApproval({ name: 'Bash', target: COMMAND, from: HELPER.description });
        await product.approve();
        await product.waitIdle();
        await product.expectReply('The helper wrote hi.txt.');
        await workspace.expectFile('hi.txt', 'hi\n');
      },
    },
  },
  negative: {
    'fails when another sub agent asks': {
      run: async ({ product, model, workspace }) => {
        model.script(agent(HELPER), say('The helper left hi.txt alone.'));
        model.scriptFor(HELPER.prompt, bash(COMMAND), say('Left hi.txt alone.'));
        await product.send('Let a helper write hi.txt.');
        await expect(product.expectApproval({ name: 'Bash', target: COMMAND, from: 'Write' })).rejects.toThrow('it names "Write greeting"');
        await product.reject();
        await product.waitIdle();
        await product.expectReply('The helper left hi.txt alone.');
        await workspace.expectMissing('hi.txt');
      },
    },
    'fails when the main agent asks instead of a sub agent': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), say('Left hi.txt alone.'));
        await product.send('Write hi.txt with a shell command.');
        await expect(product.expectApproval({ name: 'Bash', target: COMMAND, from: HELPER.description })).rejects.toThrow('it names no sub agent');
        await product.reject();
        await product.waitIdle();
        await product.expectReply('Left hi.txt alone.');
        await workspace.expectMissing('hi.txt');
      },
    },
    'fails when the target is only the start of a command that carries a description': {
      run: async ({ product, model }) => {
        model.script(bash({ command: COMMAND, description: 'Write the greeting file' }), say('Left hi.txt alone.'));
        await product.send('Write hi.txt with a shell command.');
        await expect(product.expectApproval({ name: 'Bash', target: "printf 'hi\\n'" })).rejects.toThrow('does not show Bash');
        await product.reject();
        await product.waitIdle();
        await product.expectReply('Left hi.txt alone.');
      },
    },
    'fails when an edit removes the line instead of adding it': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'notes.txt': 'alpha\nold line\nomega\n' },
      run: async ({ product, model }) => {
        model.script(edit({ path: 'notes.txt', old_string: 'old line', new_string: 'new line one' }), say('Left notes.txt alone.'));
        await product.send('Update notes.txt.');
        await expect(product.expectApproval({ name: 'Edit', target: 'notes.txt', added: ['old line'] })).rejects.toThrow('"old line" as an added line');
        await expect(product.expectApproval({ name: 'Edit', target: 'notes.txt', removed: ['new line one'] })).rejects.toThrow('"new line one" as a removed line');
        await expect(product.expectApproval({ name: 'Edit', target: 'notes.txt', added: ['alpha'] })).rejects.toThrow('"alpha" as an added line');
        await product.reject();
        await product.waitIdle();
        await product.expectReply('Left notes.txt alone.');
      },
    },
    'fails when the turn ends without asking for approval': {
      workspace: { 'a.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('a.txt'), say('I read a.txt.'));
        await product.send('Read a.txt.');
        await expect(product.expectApproval({ name: 'Bash', target: 'cat a.txt' })).rejects.toThrow('found no approval');
        await product.expectReply('I read a.txt.');
      },
    },
    'fails when the approval is for another command': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), say('I did not write it.'));
        await product.send('Write hi.txt with a shell command.');
        await expect(product.expectApproval({ name: 'Bash', target: "printf 'bye\\n' > hi.txt" })).rejects.toThrow('does not show');
        await product.reject();
        await product.waitIdle();
        await product.expectTool({ name: 'Bash', target: COMMAND, status: 'rejected' });
        await workspace.expectMissing('hi.txt');
      },
    },
    'fails when only the start of the command matches': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(COMMAND), say('I did not write it.'));
        await product.send('Write hi.txt with a shell command.');
        await expect(product.expectApproval({ name: 'Bash', target: "printf 'hi\\n'" })).rejects.toThrow('does not show');
        await product.reject();
        await product.waitIdle();
        await product.expectTool({ name: 'Bash', target: COMMAND, status: 'rejected' });
        await workspace.expectMissing('hi.txt');
      },
    },
    'fails when the approval is for another tool on the same file': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'b.txt': 'old\n' },
      run: async ({ product, model }) => {
        model.script(edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }), say('I left b.txt alone.'));
        await product.send('Change old to new in b.txt.');
        await expect(product.expectApproval({ name: 'Write', target: 'b.txt' })).rejects.toThrow('does not show');
        await product.expectApproval({ name: 'Edit', target: 'b.txt' });
        await product.reject();
        await product.waitIdle();
        await product.expectTool({ name: 'Edit', target: 'b.txt', status: 'rejected' });
      },
    },
    'fails when the file only shares its name with the expected one': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'docs/b.txt': 'old\n' },
      run: async ({ product, model }) => {
        model.script(edit({ path: 'docs/b.txt', old_string: 'old', new_string: 'new' }), say('I left docs/b.txt alone.'));
        await product.send('Change old to new in docs/b.txt.');
        await expect(product.expectApproval({ name: 'Edit', target: 'b.txt' })).rejects.toThrow('does not show');
        await product.expectApproval({ name: 'Edit', target: 'docs/b.txt' });
        await product.reject();
        await product.waitIdle();
        await product.expectTool({ name: 'Edit', target: 'docs/b.txt', status: 'rejected' });
      },
    },
  },
});
