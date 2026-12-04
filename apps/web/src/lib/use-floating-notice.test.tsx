import { act, renderHook } from '@testing-library/react';
import { useFloatingNotice } from './use-floating-notice';

describe('useFloatingNotice', () => {
  it('arranca sin aviso o con el inicial en tono informativo por defecto', () => {
    expect(renderHook(() => useFloatingNotice()).result.current.notice).toBeUndefined();
    expect(renderHook(() => useFloatingNotice({ text: 'Hola' })).result.current.notice).toEqual({
      text: 'Hola',
      tone: 'info',
      id: 1,
    });
  });

  it('cada aviso nuevo tiene otro id, aunque repita el texto, y puede ser de peligro', () => {
    const { result } = renderHook(() => useFloatingNotice({ text: 'Hola', tone: 'danger' }));
    expect(result.current.notice?.tone).toBe('danger');
    act(() => {
      result.current.notify('Guardado');
    });
    const first = result.current.notice;
    act(() => {
      result.current.notify('Guardado', 'danger');
    });
    expect(first).toEqual({ text: 'Guardado', tone: 'info', id: 2 });
    expect(result.current.notice).toEqual({ text: 'Guardado', tone: 'danger', id: 3 });
  });

  it('close saca el aviso', () => {
    const { result } = renderHook(() => useFloatingNotice({ text: 'Hola' }));
    act(() => {
      result.current.close();
    });
    expect(result.current.notice).toBeUndefined();
  });
});
