import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NativeSelect, NativeSelectOption } from './native-select';

const originalCss = globalThis.CSS;
afterEach(() => {
  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: originalCss });
});

function renderSelect(open: boolean, ownPicker = true) {
  // Sin base-select tampoco hay `:open`: el caso de navegadores viejos.
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { supports: () => ownPicker },
  });
  const onChange = jest.fn();
  const onKeyDown = jest.fn();
  render(
    <NativeSelect aria-label="Predio" defaultValue="" onChange={onChange} onKeyDown={onKeyDown}>
      <NativeSelectOption value="">Todos</NativeSelectOption>
      <NativeSelectOption value="p">Planta</NativeSelectOption>
    </NativeSelect>,
  );
  const select = screen.getByLabelText<HTMLSelectElement>('Predio');
  const showPicker = jest.fn();
  select.showPicker = showPicker;
  // jsdom no conoce `:open`.
  jest.spyOn(select, 'matches').mockReturnValue(open);
  return { select, showPicker, onChange, onKeyDown };
}

it('cerrado, una letra abre la lista en vez de elegir', () => {
  const { select, showPicker, onChange, onKeyDown } = renderSelect(false);
  // `fireEvent` devuelve false si se canceló: el navegador no llega a elegir.
  expect(fireEvent.keyDown(select, { key: 'p' })).toBe(false);
  expect(showPicker).toHaveBeenCalledTimes(1);
  expect(onKeyDown).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
  expect(select).toHaveValue('');
});

it('abierto, deja que el navegador resalte', () => {
  const { select, showPicker } = renderSelect(true);
  expect(fireEvent.keyDown(select, { key: 'p' })).toBe(true);
  expect(showPicker).not.toHaveBeenCalled();
});

it('no interfiere con atajos, flechas ni con la elección', async () => {
  const { select, showPicker, onChange } = renderSelect(false);
  expect(fireEvent.keyDown(select, { key: 'p', ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(select, { key: 'ArrowDown' })).toBe(true);
  expect(showPicker).not.toHaveBeenCalled();
  await userEvent.selectOptions(select, 'p');
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(select).toHaveValue('p');
});

it('sin base-select, una letra abre la lista del sistema y la siguiente solo resalta', () => {
  const { select, showPicker, onChange } = renderSelect(false, false);
  expect(fireEvent.keyDown(select, { key: 'p' })).toBe(false);
  expect(showPicker).toHaveBeenCalledTimes(1);
  // Con la lista abierta, la letra es del navegador, que solo resalta.
  expect(fireEvent.keyDown(select, { key: 'l' })).toBe(true);
  expect(showPicker).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
  expect(select).toHaveValue('');
  // Al salir se olvida: la próxima letra vuelve a abrir en vez de elegir.
  fireEvent.blur(select);
  expect(fireEvent.keyDown(select, { key: 'p' })).toBe(false);
  expect(showPicker).toHaveBeenCalledTimes(2);
  // Cerrarla con Escape (sin `change` ni `blur`) también: la letra siguiente no elige.
  fireEvent.keyDown(select, { key: 'Escape' });
  expect(fireEvent.keyDown(select, { key: 'p' })).toBe(false);
  expect(showPicker).toHaveBeenCalledTimes(3);
  // Y Enter sobre la misma opción, que tampoco avisa.
  fireEvent.keyDown(select, { key: 'Enter' });
  expect(fireEvent.keyDown(select, { key: 'p' })).toBe(false);
  expect(showPicker).toHaveBeenCalledTimes(4);
});
