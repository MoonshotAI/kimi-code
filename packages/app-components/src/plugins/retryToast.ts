import { toast } from '@moonshot-ai/app-client/client';

export function showRetryToast(title: string, retryLabel: string, retry: () => Promise<void>): void {
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'danger',
    title,
    duration: 5_000,
    actions: [
      {
        label: retryLabel,
        onClick: ({ dismiss }) => {
          dismiss();
          void retry();
        },
      },
    ],
  });
}
