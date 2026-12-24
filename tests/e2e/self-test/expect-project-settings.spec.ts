import { expect, observedMismatch, selfTest } from '../support/scenario';

selfTest('expectProjectSettings', {
  positive: {
    'reads the settings of a new project': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.expectProjectSettings({ name: 'Atlas Reader', goal: '', threadsAtOnce: 'No limit', notifyMe: true, notifyThreads: 'When they need you' });
      },
    },
  },
  negative: {
    'fails for another goal and another limit': {
      run: async ({ product }) => {
        await product.startProject('Atlas Reader');
        await product.changeProjectSettings({ goal: 'Bring the reader to tablets.', threadsAtOnce: 2 });
        const shown = { goal: 'Bring the reader to tablets.', threadsAtOnce: 2 } as const;
        await expect(product.expectProjectSettings({ goal: 'Phones.' }, { against: shown })).rejects.toMatchObject(observedMismatch('Bring the reader to tablets.'));
        await expect(product.expectProjectSettings({ threadsAtOnce: 'No limit' }, { against: shown })).rejects.toMatchObject(observedMismatch('"threadsAtOnce":2'));
      },
    },
  },
});
