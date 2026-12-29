'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';

import { AuthProvider } from '../lib/auth';
import { FeedbackRequestsProvider } from '../lib/feedback-requests';

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <FeedbackRequestsProvider>{children}</FeedbackRequestsProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
