import NetInfo from '@react-native-community/netinfo';
import { readRetryDelayMs, shouldRetryRead } from '@signaldesk/domain';
import { focusManager, onlineManager, QueryClient } from '@tanstack/react-query';
import { AppState } from 'react-native';
import { ApiError } from './api';

/** Refetch when the app returns to the foreground, and pause while the phone has no network. */
export function connectQueryToDevice(): () => void {
  const appState = AppState.addEventListener('change', (status) => focusManager.setFocused(status === 'active'));
  onlineManager.setEventListener((setOnline) =>
    NetInfo.addEventListener((net) => setOnline(net.isConnected !== false)),
  );
  return () => appState.remove();
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Unreachable, failed, or asked to slow down: tried again, waiting as long as the server asked.
        retry: (count, error) => error instanceof ApiError && shouldRetryRead(count, error),
        retryDelay: (count, error) => readRetryDelayMs(count, error instanceof ApiError ? error : { status: 0 }),
        staleTime: 10_000,
      },
    },
  });
}
