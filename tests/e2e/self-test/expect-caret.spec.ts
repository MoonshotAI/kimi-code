import { expect, selfTest } from '../support/scenario';

const LINES = Array.from({ length: 16 }, (_, index) => `line ${index + 1}.`);

selfTest('expectCaret', {
  positive: {
    'finds the cursor in the middle of a row and at the end of a scrolled draft': {
      run: async ({ product }) => {
        await product.typeInComposer('One lamp');
        await product.pressInComposer('left', 4);
        await product.expectCaret({ before: 'One ', after: 'lamp' });
        await product.pressInComposer('right', 4);
        await product.typeInComposer(`s:\n${LINES.join('\n')}`);
        await product.expectCaret({ before: 'line 16.', after: '', outOfView: 'One lamps:' });
      },
    },
  },
  negative: {
    'fails when the cursor stands elsewhere or the text is still in view': {
      run: async ({ product }) => {
        await product.typeInComposer('One lamp');
        await expect(product.expectCaret({ before: 'One ', after: 'lamp' })).rejects.toThrow('but the cursor stands between "One lamp" and ""');
        await expect(product.expectCaret({ before: 'One lamp', after: '', outOfView: 'One' })).rejects.toThrow('but the box still shows it');
        await product.expectCaret({ before: 'One lamp', after: '' });
      },
    },
  },
});
