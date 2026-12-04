import { act, renderHook } from '@testing-library/react';
import { useColumnWidth } from './use-column-width';

const KEY = 'garita.test.columna';

afterEach(() => {
  localStorage.clear();
  jest.restoreAllMocks();
});

describe('useColumnWidth', () => {
  it('usa el ancho guardado, acotado a los límites', () => {
    localStorage.setItem(KEY, '90');
    expect(renderHook(() => useColumnWidth(KEY, 40, 20, 60)).result.current.width).toBe(60);
    localStorage.setItem(KEY, '5');
    expect(renderHook(() => useColumnWidth(KEY, 40, 20, 60)).result.current.width).toBe(20);
  });

  it('sin ancho guardado, o con uno que no es número, arranca en el inicial', () => {
    expect(renderHook(() => useColumnWidth(KEY, 40, 20, 60)).result.current.width).toBe(40);
    localStorage.setItem(KEY, 'ancho');
    expect(renderHook(() => useColumnWidth(KEY, 40, 20, 60)).result.current.width).toBe(40);
  });

  it('si el almacenamiento falla al leer, arranca en el inicial', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    expect(renderHook(() => useColumnWidth(KEY, 40, 20, 60)).result.current.width).toBe(40);
  });

  it('set acota el ancho y save guarda el valor redondeado y acotado', () => {
    const { result } = renderHook(() => useColumnWidth(KEY, 40, 20, 60));
    act(() => {
      result.current.set(75);
    });
    expect(result.current.width).toBe(60);
    act(() => {
      result.current.save(33.6);
    });
    expect(localStorage.getItem(KEY)).toBe('34');
    act(() => {
      result.current.save(1);
    });
    expect(localStorage.getItem(KEY)).toBe('20');
  });

  it('si el almacenamiento falla al guardar, el ancho sigue valiendo en la visita', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cuota llena');
    });
    const { result } = renderHook(() => useColumnWidth(KEY, 40, 20, 60));
    act(() => {
      result.current.set(30);
    });
    expect(() => {
      act(() => {
        result.current.save(30);
      });
    }).not.toThrow();
    expect(result.current.width).toBe(30);
    expect(result.current.min).toBe(20);
    expect(result.current.max).toBe(60);
  });
});
