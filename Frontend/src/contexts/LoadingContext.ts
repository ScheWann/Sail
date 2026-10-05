import { createContext, useContext } from 'react';

export interface LoadingContextValue {
  isLoading: boolean;
  startLoading: () => void;
  updateProgress: (progress: number, text?: string) => void;
  finishLoading: () => void;
}

export const LoadingContext = createContext<LoadingContextValue | null>(null);

export function useLoading(): LoadingContextValue {
  const context = useContext(LoadingContext);
  if (!context) {
    throw new Error('useLoading must be used within a LoadingProvider');
  }
  return context;
}
