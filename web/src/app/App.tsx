import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import { queryClient } from '@/lib/query-client';
import { AuthProvider } from '@/features/auth/AuthContext';
import { router } from './router';
import { VariantFallbackNotice } from './VariantFallbackNotice';

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <VariantFallbackNotice />
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>
  );
}
