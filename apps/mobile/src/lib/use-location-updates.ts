import { useCallback } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { retainLocationUpdates } from './location';

/** Mantiene lista la ubicación solo con la pantalla enfocada y la app en primer plano. */
export function useLocationUpdates(): void {
  useFocusEffect(
    useCallback(() => {
      let release: (() => void) | null = null;
      const refresh = (state: AppStateStatus) => {
        if (state === 'active') release ??= retainLocationUpdates();
        else {
          release?.();
          release = null;
        }
      };
      refresh(AppState.currentState);
      const subscription = AppState.addEventListener('change', refresh);
      return () => {
        subscription.remove();
        release?.();
      };
    }, []),
  );
}
