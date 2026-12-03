import { useNetworkGuard } from '@moonshot-ai/testkit/bun';

Reflect.deleteProperty(process.env, 'KIMI_CODE_DEBUG');

useNetworkGuard();
