import { useEffect, useEffectEvent, useState } from 'react';

/**
 * Texto de un buscador que se aplica al dejar de tipear (300 ms). Sigue a lo aplicado si cambia por
 * fuera (atrás/adelante, limpiar filtros) sin borrar el espacio de quien sigue escribiendo.
 */
export function useSearchDraft(applied: string, onApply: (term: string) => void) {
  const [input, setInput] = useState(applied);
  const [shown, setShown] = useState(applied);
  if (shown !== applied) {
    setShown(applied);
    if (applied !== input.trim()) setInput(applied);
  }
  const apply = useEffectEvent(onApply);
  useEffect(() => {
    const term = input.trim();
    if (term === applied) return;
    const timer = setTimeout(() => {
      apply(term);
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [input, applied]);
  return [input, setInput] as const;
}
