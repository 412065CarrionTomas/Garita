import { fireEvent, render, screen } from '@testing-library/react';
import { adminSummaryCatalog, type LayoutItem } from '@garita/shared';
import { LayoutGrid } from './layout-grid';
import type { EditorAction } from './editor-state';

const items: LayoutItem[] = adminSummaryCatalog.defaultLayout.items.map((item) => ({
  ...item,
  hidden: false,
}));
const firstId = items[0]?.id ?? '';
const secondId = items[1]?.id ?? '';
const order = items.map((item) => item.id);

function renderEditing(dispatch = jest.fn<(action: EditorAction) => void>()) {
  const view = render(
    <LayoutGrid
      catalog={adminSummaryCatalog}
      items={items}
      aria-label="Bloques"
      renderItem={(item) => <p>Contenido {item.id}</p>}
      edit={{ dispatch, titleOf: (id) => `Bloque ${id}`, order }}
    />,
  );
  return { dispatch, ...view };
}

function moveHandle(id: string) {
  return screen.getByRole('button', { name: `Mover Bloque ${id}` });
}
function resizeHandle(id: string) {
  return screen.getByRole('button', { name: `Cambiar el tamaño de Bloque ${id}` });
}

/** Grilla en tamaño de escritorio: sin matchMedia, la prueba asume pantalla ancha. */
afterEach(() => {
  jest.restoreAllMocks();
});

describe('LayoutGrid en edición', () => {
  it('muestra un asa de mover y otra de tamaño en cada bloque, con las instrucciones', () => {
    const { container } = renderEditing();
    expect(container.querySelector('[data-editing]')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Mover / })).toHaveLength(items.length);
    expect(screen.getAllByRole('button', { name: /^Cambiar el tamaño de / })).toHaveLength(
      items.length,
    );
    expect(screen.getByText(/Enter o Espacio toma el asa/)).toBeInTheDocument();
    const cells = [...container.querySelectorAll<HTMLElement>('[data-layout-item]')].map(
      (cell) => cell.dataset.layoutItem,
    );
    expect(cells).toEqual(order);
  });

  it('con el teclado, Enter toma el bloque, las flechas lo mueven y Enter lo suelta', () => {
    const { dispatch } = renderEditing();
    const handle = moveHandle(firstId);
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(handle).toHaveAttribute('aria-pressed', 'true');
    expect(dispatch).toHaveBeenCalledWith({ type: 'gestureStart' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(dispatch).toHaveBeenCalledWith({ type: 'step', id: firstId, direction: 'right' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(dispatch).toHaveBeenCalledWith({ type: 'step', id: firstId, direction: 'up' });
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'gestureEnd' });
    expect(handle).toHaveAttribute('aria-pressed', 'false');
  });

  it('Escape durante el gesto de teclado lo cancela y perder el foco lo suelta', () => {
    const { dispatch } = renderEditing();
    const handle = moveHandle(firstId);
    fireEvent.keyDown(handle, { key: ' ' });
    fireEvent.keyDown(handle, { key: 'Escape' });
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'gestureCancel' });

    fireEvent.keyDown(handle, { key: 'Enter' });
    fireEvent.blur(handle);
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'gestureEnd' });
  });

  it('una flecha sin bloque tomado no hace nada y otra tecla tampoco', () => {
    const { dispatch } = renderEditing();
    fireEvent.keyDown(moveHandle(firstId), { key: 'ArrowLeft' });
    fireEvent.keyDown(moveHandle(firstId), { key: 'a' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('el asa de tamaño toma el bloque para cambiar su tamaño con las flechas', () => {
    const { dispatch } = renderEditing();
    const handle = resizeHandle(firstId);
    fireEvent.keyDown(handle, { key: 'Enter' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(dispatch).toHaveBeenCalledWith({ type: 'stepSize', id: firstId, direction: 'down' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(dispatch).toHaveBeenCalledWith({ type: 'stepSize', id: firstId, direction: 'left' });
  });

  it('mientras un bloque tiene el gesto, otro no puede tomarlo', () => {
    const { dispatch } = renderEditing();
    fireEvent.keyDown(moveHandle(firstId), { key: 'Enter' });
    fireEvent.keyDown(moveHandle(secondId), { key: 'Enter' });
    expect(
      dispatch.mock.calls.filter(([action]) => (action as EditorAction).type === 'gestureStart'),
    ).toHaveLength(1);
  });

  it('con el puntero, arrastrar mueve el bloque y soltar cierra el gesto', () => {
    const { dispatch, container } = renderEditing();
    const handle = moveHandle(firstId);
    fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(dispatch).toHaveBeenCalledWith({ type: 'gestureStart' });
    fireEvent.pointerMove(handle, { clientX: 70, clientY: 10, pointerId: 1 });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'move', id: firstId }));
    expect(container.querySelector('[data-drop-target]')).toBeInTheDocument();
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'gestureEnd' });
    expect(container.querySelector('[data-drop-target]')).not.toBeInTheDocument();
  });

  it('con el puntero, arrastrar la esquina cambia el tamaño y Escape lo cancela', () => {
    const { dispatch } = renderEditing();
    const handle = resizeHandle(firstId);
    fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10, pointerId: 2 });
    fireEvent.pointerMove(handle, { clientX: 40, clientY: 40, pointerId: 2 });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'resize', id: firstId }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'gestureCancel' });
  });

  it('el botón derecho no empieza un arrastre', () => {
    const { dispatch } = renderEditing();
    fireEvent.pointerDown(moveHandle(firstId), { button: 2, clientX: 0, clientY: 0, pointerId: 3 });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('LayoutGrid sin edición', () => {
  it('en una pantalla angosta apila los bloques y no ofrece editar', () => {
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });
    const dispatch = jest.fn();
    render(
      <LayoutGrid
        catalog={adminSummaryCatalog}
        items={items}
        aria-label="Bloques"
        renderItem={(item) => <p>{item.id}</p>}
        edit={{ dispatch, titleOf: (id) => id, order }}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Mover / })).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getAllByText(/^Contenido|^[a-zA-Z]+$/).length).toBeGreaterThan(0);
    Reflect.deleteProperty(window, 'matchMedia');
  });
});
