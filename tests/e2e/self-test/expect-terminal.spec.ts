import { expect, selfTest } from '../support/scenario';

selfTest('expectTerminal', {
  positive: {
    'finds a line a command printed': {
      run: async ({ product }) => {
        await product.runInTerminal('echo shown-in-the-terminal');
        await product.expectTerminal('shown-in-the-terminal');
      },
    },
  },
  negative: {
    'fails with no terminal panel, for a line nothing printed, and for the line that only holds the command': {
      run: async ({ product }) => {
        await expect(product.expectTerminal('shown-in-the-terminal')).rejects.toThrow('expectTerminal() needs an open terminal panel');
        await product.runInTerminal('echo shown-in-the-terminal');
        await product.expectTerminal('shown-in-the-terminal');
        await expect(product.expectTerminal('never-printed')).rejects.toMatchObject({
          message: expect.stringContaining('expectTerminal() found no line "never-printed" in the terminal panel'),
          lines: expect.arrayContaining(['shown-in-the-terminal']),
        });
        await expect(product.expectTerminal('echo shown-in-the-terminal')).rejects.toMatchObject({
          message: expect.stringContaining('expectTerminal() found no line "echo shown-in-the-terminal"'),
          lines: expect.arrayContaining(['shown-in-the-terminal']),
        });
      },
    },
  },
});
