import { act, renderHook } from '@testing-library/react';
import { useSearchDraft } from './use-search-draft';

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('useSearchDraft', () => {
  it('aplica lo escrito 300 ms después de dejar de tipear, sin espacios sobrantes', () => {
    const onApply = jest.fn();
    const { result } = renderHook(() => useSearchDraft('', onApply));
    act(() => {
      result.current[1]('  robo ');
    });
    act(() => {
      jest.advanceTimersByTime(299);
    });
    expect(onApply).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(onApply).toHaveBeenCalledWith('robo');
  });

  it('no vuelve a aplicar lo que ya está aplicado y no aplica si se sale antes', () => {
    const onApply = jest.fn();
    const { result, unmount } = renderHook(() => useSearchDraft('robo', onApply));
    act(() => {
      result.current[1]('robo ');
    });
    act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(onApply).not.toHaveBeenCalled();
    act(() => {
      result.current[1]('incendio');
    });
    unmount();
    act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(onApply).not.toHaveBeenCalled();
  });

  it('sigue al término aplicado cuando cambia desde afuera, pero no pisa lo que se está escribiendo', () => {
    const onApply = jest.fn();
    const { result, rerender } = renderHook(
      ({ applied }: { applied: string }) => useSearchDraft(applied, onApply),
      { initialProps: { applied: '' } },
    );
    act(() => {
      result.current[1]('robo ');
    });
    // Lo aplicado llega igual a lo escrito sin el espacio final: no debe pisar lo que se tipea.
    rerender({ applied: 'robo' });
    expect(result.current[0]).toBe('robo ');

    rerender({ applied: '' });
    expect(result.current[0]).toBe('');
  });
});
