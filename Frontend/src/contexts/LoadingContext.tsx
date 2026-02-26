import { createContext, useContext, useState, useCallback } from 'react';
import type { ReactNode } from 'react';
import GlobalLoadingOverlay from '../components/GlobalLoadingOverlay';

interface LoadingContextType {
  isLoading: boolean;
  progress: number;
  loadingText: string;
  startLoading: () => void;
  updateProgress: (progress: number, text?: string) => void;
  finishLoading: () => void;
}

const LoadingContext = createContext<LoadingContextType | null>(null);

export const useLoading = () => {
  const context = useContext(LoadingContext);
  if (!context) {
    throw new Error('useLoading must be used within a LoadingProvider');
  }
  return context;
};

interface LoadingProviderProps {
  children: ReactNode;
}

export const LoadingProvider = ({ children }: LoadingProviderProps) => {
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [loadingText, setLoadingText] = useState('');

  const startLoading = useCallback(() => {
    setIsLoading(true);
    setProgress(0);
    setLoadingText('Initializing...');
  }, []);

  const updateProgress = useCallback((newProgress: number, text?: string) => {
    setProgress(newProgress);
    if (text) {
      setLoadingText(text);
    }
  }, []);

  const finishLoading = useCallback(() => {
    setProgress(100);
    setLoadingText('Ready!');
    // Small delay to show 100% before hiding
    setTimeout(() => {
      setIsLoading(false);
      setProgress(0);
      setLoadingText('');
    }, 300);
  }, []);

  return (
    <LoadingContext.Provider
      value={{
        isLoading,
        progress,
        loadingText,
        startLoading,
        updateProgress,
        finishLoading,
      }}
    >
      {children}
      {isLoading && (
        <GlobalLoadingOverlay progress={progress} loadingText={loadingText} />
      )}
    </LoadingContext.Provider>
  );
};

export default LoadingContext;
