import { getClientApi } from '../client/api';
import { useKimiWebClient } from '../client/useKimiWebClient';
import { authStore } from '../stores/auth';
import { configStore } from '../stores/config';
import { useWarningActions } from './useWarningActions';

export function useProviderRegistryActions() {
  const client = useKimiWebClient();

  async function deleteProviderRegistry(id: string): Promise<boolean> {
    try {
      await getClientApi().deleteProviderRegistry(id);
    } catch (err) {
      useWarningActions().pushOperationFailure('deleteProviderRegistry', err);
      return false;
    }
    await Promise.all([client.loadProviders(), client.loadModels(), configStore().loadConfig()]);
    await authStore().checkAuth();
    return true;
  }

  return { deleteProviderRegistry };
}
