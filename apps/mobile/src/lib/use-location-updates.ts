import { useCallback } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { retainLocationUpdates } from './location';

/** Mantiene lista la ubicación solo con la pantalla enfocada y la app en primer plano. */
export function useLocationUpdates(): void {
  useFocusEffect(
    useCallback(() => {
      let release: (() => void) | null = null;
      const refresh = () => {
        release?.();
        release = AppState.currentState === 'active' ? retainLocationUpdates() : null;
      };
      refresh();
      const subscription = AppState.addEventListener('change', refresh);
      return () => {
        subscription.remove();
        release?.();
      };
    }, []),
  );
}
