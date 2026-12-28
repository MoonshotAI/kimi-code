import { expect, selfTest } from '../support/scenario';

selfTest('pressInComposer', {
  positive: {
    'moves the cursor and deletes in front of it': {
      run: async ({ product }) => {
        await product.typeInComposer('Red crate\nBlue crate');
        await product.pressInComposer('left', 6);
        await product.expectCaret({ before: 'Blue', after: ' crate' });
        await product.pressInComposer('up');
        await product.expectCaret({ before: 'Red ', after: 'crate' });
        await product.pressInComposer('backspace');
        await product.pressInComposer('right', 5);
        await product.expectCaret({ before: 'Redcrate', after: '' });
        await product.pressInComposer('down');
        await product.expectComposer('Redcrate\nBlue crate');
      },
    },
  },
  negative: {
    'fails when the key changes nothing': {
      run: async ({ product }) => {
        await expect(product.pressInComposer('left')).rejects.toThrow('pressed left (1 of 1), but the cursor stands between "" and ""');
        await expect(product.pressInComposer('left', 0)).rejects.toThrow('at least once');
        await product.typeInComposer('Still typing.');
        await product.expectComposer('Still typing.');
      },
    },
  },
});
