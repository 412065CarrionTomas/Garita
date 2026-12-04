import { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useColumnWidth } from '@/lib/use-column-width';
import { ColumnResizer } from './column-resizer';

const STORAGE_KEY = 'garita.test.ancho';

/** Contenedor de 200 px de ancho: con 50 % de inicio, cada px de mouse son 0,5 %. */
function Harness({ initial = 50 }: { initial?: number }) {
  const container = useRef<HTMLDivElement>(null);
  const column = useColumnWidth(STORAGE_KEY, initial, 20, 80);
  return (
    <div ref={container}>
      <ColumnResizer label="Ancho de lista" container={container} column={column} />
    </div>
  );
}

function separator() {
  return screen.getByRole('separator', { name: 'Ancho de lista' });
}

// Los eventos burbujean como en el navegador: React escucha en la raíz.
function pointer(type: string, init: PointerEventInit = {}) {
  return fireEvent(
    separator(),
    new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, ...init }),
  );
}

/** La barra visible es el hijo del separador: ahí cambia la clase al arrastrar. */
const bar = () => separator().firstElementChild;

beforeEach(() => {
  localStorage.clear();
  jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({ left: 0, width: 200 } as DOMRect);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('expone el ancho actual y sus límites como separador accesible', () => {
  render(<Harness />);
  expect(separator()).toHaveAttribute('aria-orientation', 'vertical');
  expect(separator()).toHaveAttribute('aria-valuemin', '20');
  expect(separator()).toHaveAttribute('aria-valuemax', '80');
  expect(separator()).toHaveAttribute('aria-valuenow', '50');
});

it('arrastra con el mouse según la posición en el contenedor y guarda al soltar', () => {
  render(<Harness />);
  pointer('pointerdown', { pointerType: 'mouse', clientX: 0 });
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '75');
  expect(bar()).toHaveClass('w-1');
  pointer('pointerup');
  expect(bar()).not.toHaveClass('w-1');
  expect(localStorage.getItem(STORAGE_KEY)).toBe('75');
});

it('ignora el botón derecho del mouse, pero no el toque', () => {
  render(<Harness />);
  pointer('pointerdown', { pointerType: 'mouse', button: 2, clientX: 0 });
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '50');

  pointer('pointerdown', { pointerType: 'touch', button: 2, clientX: 0 });
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '75');
});

it('no mueve el ancho si el mouse pasa sin arrastrar ni el contenedor tiene ancho', () => {
  render(<Harness />);
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '50');

  pointer('pointerdown', { pointerType: 'mouse', clientX: 0 });
  jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({ left: 0, width: 0 } as DOMRect);
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '50');
});

it('termina el arrastre si se cancela o se pierde la captura', () => {
  render(<Harness />);
  pointer('pointerdown', { pointerType: 'mouse', clientX: 0 });
  pointer('pointercancel');
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '50');
  expect(localStorage.getItem(STORAGE_KEY)).toBe('50');

  pointer('pointerdown', { pointerType: 'mouse', clientX: 0 });
  fireEvent(separator(), new Event('lostpointercapture', { bubbles: true }));
  pointer('pointermove', { clientX: 150 });
  expect(separator()).toHaveAttribute('aria-valuenow', '50');
});

it('mueve el ancho con flechas, Inicio y Fin, y ajusta al límite', () => {
  render(<Harness />);
  separator().focus();
  fireEvent.keyDown(separator(), { key: 'ArrowRight' });
  expect(separator()).toHaveAttribute('aria-valuenow', '52');
  expect(localStorage.getItem(STORAGE_KEY)).toBe('52');

  fireEvent.keyDown(separator(), { key: 'ArrowLeft' });
  fireEvent.keyDown(separator(), { key: 'ArrowLeft' });
  expect(separator()).toHaveAttribute('aria-valuenow', '48');

  fireEvent.keyDown(separator(), { key: 'End' });
  expect(separator()).toHaveAttribute('aria-valuenow', '80');
  fireEvent.keyDown(separator(), { key: 'Home' });
  expect(separator()).toHaveAttribute('aria-valuenow', '20');
  expect(localStorage.getItem(STORAGE_KEY)).toBe('20');
});

it('ignora las teclas que no son de ajuste', () => {
  render(<Harness />);
  fireEvent.keyDown(separator(), { key: 'a' });
  expect(separator()).toHaveAttribute('aria-valuenow', '50');
  expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
});
