import { useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import GlobalLoadingOverlay from '../components/GlobalLoadingOverlay';
import { LoadingContext } from './LoadingContext';

/** Delay that keeps 100% on screen before the overlay hides. */
const FINISH_DELAY_MS = 300;

export function LoadingProvider({ children }: { children: ReactNode }) {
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
    setTimeout(() => {
      setIsLoading(false);
      setProgress(0);
      setLoadingText('');
    }, FINISH_DELAY_MS);
  }, []);

  // Progress lives outside the value, so its updates re-render only the overlay.
  const value = useMemo(
    () => ({ isLoading, startLoading, updateProgress, finishLoading }),
    [isLoading, startLoading, updateProgress, finishLoading],
  );

  return (
    <LoadingContext.Provider value={value}>
      {children}
      {isLoading && <GlobalLoadingOverlay progress={progress} loadingText={loadingText} />}
    </LoadingContext.Provider>
  );
}
