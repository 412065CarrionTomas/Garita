import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { compareValues } from '@/lib/compare-values';
import { DataTable, type DataColumn, type DataSort } from './data-table';

interface Row {
  id: string;
  name: string;
  count: number | null;
  date: string;
}
const rows: Row[] = [
  { id: 'a', name: 'Ñandú', count: 10, date: '2026-11-03' },
  { id: 'b', name: 'abeja', count: null, date: '2026-11-01' },
  { id: 'c', name: 'Zorro', count: 2, date: '2026-11-02' },
];
const columns: DataColumn<Row>[] = [
  { id: 'name', header: 'Nombre', value: (r) => r.name },
  { id: 'count', header: 'Cantidad', type: 'number', value: (r) => r.count, align: 'right' },
  { id: 'date', header: 'Fecha', type: 'date', value: (r) => r.date },
];
const firstColumn = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
const headers = () => screen.getAllByRole('columnheader').map((th) => th.textContent);

it('compara por tipo y deja los vacíos al final', () => {
  expect(compareValues(2, 10, 'number')).toBeLessThan(0);
  expect(compareValues('item 2', 'item 10')).toBeLessThan(0);
  expect(compareValues('abeja', 'Ñandú')).toBeLessThan(0);
  expect(compareValues('2026-01-02', '2025-12-31', 'date')).toBeGreaterThan(0);
  expect(compareValues(null, 1, 'number')).toBeGreaterThan(0);
  // NaN y fechas inválidas cuentan como vacías: no rompen el orden.
  expect(compareValues(Number.NaN, 1, 'number')).toBeGreaterThan(0);
  expect(compareValues('no es fecha', '2026-01-01', 'date')).toBeGreaterThan(0);
});

it('al pasar a sortable={false} deja de aplicar el orden elegido', async () => {
  const user = userEvent.setup();
  const table = (sortable: boolean) => (
    <DataTable
      label="Animales"
      rows={rows}
      columns={columns}
      getRowId={(r) => r.id}
      sortable={sortable}
    />
  );
  const { rerender } = render(table(true));
  await user.click(screen.getByRole('button', { name: /Nombre/ }));
  expect(firstColumn()).toEqual(['abeja', 'Ñandú', 'Zorro']);
  rerender(table(false));
  expect(firstColumn()).toEqual(['Ñandú', 'abeja', 'Zorro']);
  expect(screen.getByRole('columnheader', { name: /Nombre/ })).not.toHaveAttribute('aria-sort');
});

it('sin orden en listas paginadas, y respeta el ancho de columnas que aparecen después', async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <DataTable
      label="Animales"
      rows={rows}
      columns={columns}
      getRowId={(r) => r.id}
      sortable={false}
    />,
  );
  await user.click(screen.getByRole('button', { name: /Cantidad/ }));
  expect(screen.getByRole('columnheader', { name: /Cantidad/ })).not.toHaveAttribute('aria-sort');
  expect(firstColumn()).toEqual(['Ñandú', 'abeja', 'Zorro']);
  rerender(
    <DataTable
      label="Animales"
      rows={rows}
      columns={[...columns, { id: 'actions', header: 'Acciones', hideHeader: true, width: 56 }]}
      getRowId={(r) => r.id}
    />,
  );
  expect(screen.getByRole('separator', { name: 'Ancho de Acciones' })).toHaveAttribute(
    'aria-valuenow',
    '56',
  );
});

it('ordena al hacer clic: ascendente, descendente y sin orden', async () => {
  const user = userEvent.setup();
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  const count = screen.getByRole('button', { name: /Cantidad/ });
  await user.click(count);
  expect(screen.getByRole('columnheader', { name: /Cantidad/ })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  // Fila con cantidad vacía al final también en descendente.
  const counts = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[1]?.textContent);
  expect(counts()).toEqual(['2', '10', '']);
  await user.click(count);
  expect(counts()).toEqual(['10', '2', '']);
  await user.click(count);
  expect(firstColumn()).toEqual(['Ñandú', 'abeja', 'Zorro']);
  await user.click(screen.getByRole('button', { name: /Nombre/ }));
  expect(firstColumn()).toEqual(['abeja', 'Ñandú', 'Zorro']);
});

it('mueve una columna con Alt+flechas y lo anuncia', async () => {
  const user = userEvent.setup();
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  screen.getByRole('button', { name: /Fecha/ }).focus();
  await user.keyboard('{Alt>}{ArrowLeft}{ArrowLeft}{/Alt}');
  expect(headers()[0]).toMatch(/Fecha/);
  expect(firstColumn()).toEqual(['2026-11-03', '2026-11-01', '2026-11-02']);
  expect(screen.getByRole('status')).toHaveTextContent('Fecha: columna 1 de 3');
});

it('ensancha una columna con el teclado', async () => {
  const user = userEvent.setup();
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  const handle = screen.getByRole('separator', { name: 'Ancho de Nombre' });
  handle.focus();
  await user.keyboard('{ArrowRight}');
  expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(48);
});

it('con orden de afuera avisa el clic y muestra el orden sin reordenar las filas', async () => {
  const user = userEvent.setup();
  const onSortChange = jest.fn();
  const { rerender } = render(
    <DataTable
      label="Animales"
      rows={rows}
      getRowId={(r) => r.id}
      columns={columns}
      sort={null}
      onSortChange={onSortChange}
    />,
  );
  await user.click(screen.getByRole('button', { name: /Nombre/ }));
  expect(onSortChange).toHaveBeenLastCalledWith({ id: 'name', dir: 'asc' });
  // La API ya mandó las filas en orden: la tabla no las toca.
  expect(firstColumn()).toEqual(['Ñandú', 'abeja', 'Zorro']);
  rerender(
    <DataTable
      label="Animales"
      rows={rows}
      getRowId={(r) => r.id}
      columns={columns}
      sort={{ id: 'name', dir: 'asc' }}
      onSortChange={onSortChange}
    />,
  );
  expect(screen.getByRole('columnheader', { name: 'Nombre' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await user.click(screen.getByRole('button', { name: /Nombre/ }));
  expect(onSortChange).toHaveBeenLastCalledWith({ id: 'name', dir: 'desc' });
});

it('pagina las filas después de ordenarlas todas', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: String(i), n: i }));
  render(
    <DataTable
      label="Números"
      paginated="números"
      rows={rows}
      getRowId={(row) => row.id}
      columns={[{ id: 'n', header: 'Número', type: 'number', value: (row) => row.n }]}
    />,
  );
  expect(screen.getAllByRole('row')).toHaveLength(11);
  expect(screen.queryByRole('cell', { name: '11' })).not.toBeInTheDocument();
  const header = screen.getByRole('button', { name: /Número/ });
  await userEvent.click(header);
  await userEvent.click(header);
  // De mayor a menor sobre las doce, no sobre las diez que se veían.
  expect(screen.getByRole('cell', { name: '11' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Página 2' }));
  expect(screen.getAllByRole('row')).toHaveLength(3);
});

it('abre con 10 por página y muestra el paginador solo si hay más de 10 filas', () => {
  const table = (count: number) => (
    <DataTable
      label="Números"
      paginated="números"
      rows={Array.from({ length: count }, (_, i) => ({ id: String(i), n: i }))}
      getRowId={(row) => row.id}
      columns={[{ id: 'n', header: 'Número', type: 'number', value: (row) => row.n }]}
    />
  );
  const { rerender } = render(table(11));
  // Encabezado + 10 filas.
  expect(screen.getAllByRole('row')).toHaveLength(11);
  expect(screen.getByLabelText('Por página')).toHaveValue('10');
  rerender(table(10));
  expect(screen.queryByRole('navigation', { name: 'Páginas de números' })).not.toBeInTheDocument();
});

const numbers = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: String(i), n: i }));
const numberColumn: DataColumn<{ id: string; n: number }> = {
  id: 'n',
  header: 'Número',
  type: 'number',
  value: (row) => row.n,
};

it('reordena columnas arrastrando el encabezado y no acepta soltar sobre sí misma', () => {
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  const dataTransfer = { setData: jest.fn(), effectAllowed: 'none' };
  const fecha = screen.getByRole('columnheader', { name: 'Fecha' });
  const nombre = screen.getByRole('columnheader', { name: 'Nombre' });
  fireEvent.dragStart(fecha, { dataTransfer });
  expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'date');
  expect(fecha).toHaveClass('opacity-50');
  expect(nombre).toHaveClass('cursor-copy');
  // Sobre sí misma no se acepta el soltar; sobre otra columna sí (preventDefault => false).
  expect(fireEvent.dragOver(fecha)).toBe(true);
  expect(fireEvent.dragOver(nombre)).toBe(false);
  fireEvent.drop(nombre);
  expect(headers()[0]).toMatch(/Fecha/);
  expect(screen.getByRole('columnheader', { name: 'Fecha' })).not.toHaveClass('opacity-50');
});

it('ignora soltar algo que no se arrastró desde la tabla y el fin del arrastre limpia el estado', () => {
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  const before = headers();
  fireEvent.drop(screen.getByRole('columnheader', { name: 'Fecha' }));
  expect(headers()).toEqual(before);

  const fecha = screen.getByRole('columnheader', { name: 'Fecha' });
  fireEvent.dragStart(fecha, { dataTransfer: { setData: jest.fn(), effectAllowed: 'none' } });
  fireEvent.dragEnd(fecha);
  expect(fecha).not.toHaveClass('opacity-50');
});

it('no arrastra una columna mientras se la está ensanchando', () => {
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  fireEvent.pointerDown(screen.getByRole('separator', { name: 'Ancho de Nombre' }), {
    pointerType: 'mouse',
    button: 0,
    pointerId: 1,
    clientX: 0,
  });
  const started = fireEvent.dragStart(screen.getByRole('columnheader', { name: 'Nombre' }), {
    dataTransfer: { setData: jest.fn(), effectAllowed: 'none' },
  });
  expect(started).toBe(false);
  expect(screen.getByRole('columnheader', { name: 'Nombre' })).not.toHaveClass('opacity-50');
});

it('con Alt+flechas mueve la columna sin salirse de los bordes; sin Alt no mueve', async () => {
  const user = userEvent.setup();
  render(<DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />);
  screen.getByRole('button', { name: /Nombre/ }).focus();
  await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
  expect(headers()[0]).toMatch(/Nombre/);
  expect(screen.getByRole('status')).toHaveTextContent('Nombre: columna 1 de 3');
  await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
  await user.keyboard('{ArrowRight}');
  expect(headers()[0]).toMatch(/Nombre/);
  expect(headers()[1]).toMatch(/Cantidad/);
});

it('una columna sin valor no se ordena y avisa que solo se puede mover', async () => {
  const user = userEvent.setup();
  render(
    <DataTable
      label="Animales"
      rows={rows}
      getRowId={(r) => r.id}
      columns={[...columns, { id: 'ver', header: 'Ver', cell: (r) => `ver ${r.id}` }]}
    />,
  );
  const ver = screen.getByRole('button', { name: 'Ver' });
  expect(ver).toHaveAttribute('title', 'Ver. Arrastrá o usá Alt+←/→ para moverla.');
  await user.click(ver);
  expect(screen.getByRole('columnheader', { name: 'Ver' })).not.toHaveAttribute('aria-sort');
  expect(firstColumn()).toEqual(['Ñandú', 'abeja', 'Zorro']);
});

it('con orden de afuera, desde descendente vuelve a sin orden y al cambiar de columna pide asc', async () => {
  const user = userEvent.setup();
  const onSortChange = jest.fn();
  const table = (sort: DataSort) => (
    <DataTable
      label="Animales"
      rows={rows}
      getRowId={(r) => r.id}
      columns={columns}
      sort={sort}
      onSortChange={onSortChange}
    />
  );
  render(table({ id: 'name', dir: 'desc' }));
  await user.click(screen.getByRole('button', { name: /Nombre/ }));
  expect(onSortChange).toHaveBeenLastCalledWith(null);
  await user.click(screen.getByRole('button', { name: /Cantidad/ }));
  expect(onSortChange).toHaveBeenLastCalledWith({ id: 'count', dir: 'asc' });
});

it('si la columna ordenada deja de existir, muestra las filas como llegaron', async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <DataTable label="Animales" rows={rows} columns={columns} getRowId={(r) => r.id} />,
  );
  await user.click(screen.getByRole('button', { name: /Nombre/ }));
  expect(firstColumn()).toEqual(['abeja', 'Ñandú', 'Zorro']);
  rerender(
    <DataTable
      label="Animales"
      rows={rows}
      getRowId={(r) => r.id}
      columns={columns.filter((c) => c.id !== 'name')}
    />,
  );
  expect(firstColumn()).toEqual(['10', '', '2']);
});

it('muestra los valores Date en formato argentino', () => {
  const day = new Date(2026, 10, 3);
  render(
    <DataTable
      label="Fechas"
      rows={[{ id: 'a' }]}
      getRowId={(r) => r.id}
      columns={[{ id: 'dia', header: 'Día', value: () => day }]}
    />,
  );
  expect(screen.getByText(day.toLocaleDateString('es-AR'))).toBeInTheDocument();
});

describe('texto cortado', () => {
  // jsdom no calcula el layout: se simula una celda que no entra (o que sí entra).
  const setLayout = (scrollWidth: number) => {
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get: () => scrollWidth,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 100,
    });
  };
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  });
  const addressColumns: DataColumn<{ id: string }>[] = [
    {
      id: 'dir',
      header: 'Dirección',
      cell: () => (
        <span className="truncate" title="Dirección propia">
          Calle 1
        </span>
      ),
    },
  ];

  it('pone el texto completo como título solo donde está cortado, y lo quita al dejar de estarlo', () => {
    setLayout(300);
    render(
      <DataTable
        label="Puntos"
        rows={[{ id: 'a' }]}
        getRowId={(r) => r.id}
        columns={addressColumns}
      />,
    );
    const cell = screen.getByRole('cell');
    Object.defineProperty(cell, 'innerText', { configurable: true, value: 'Calle 1\nCiudad' });
    fireEvent.mouseEnter(cell);
    expect(cell).toHaveAttribute('title', 'Calle 1\nCiudad');
    // El título propio del contenido no se toca.
    expect(screen.getByText('Calle 1')).toHaveAttribute('title', 'Dirección propia');

    setLayout(50);
    fireEvent.mouseEnter(cell);
    expect(cell).not.toHaveAttribute('title');
  });

  it('sin innerText (jsdom) usa el texto de la celda', () => {
    setLayout(300);
    render(
      <DataTable
        label="Puntos"
        rows={[{ id: 'a' }]}
        getRowId={(r) => r.id}
        columns={addressColumns}
      />,
    );
    fireEvent.mouseEnter(screen.getByRole('cell'));
    expect(screen.getByRole('cell')).toHaveAttribute('title', 'Calle 1');
  });
});

it('ensancha y angosta con el mouse y el teclado, sin bajar del mínimo ni tocar otra columna', () => {
  render(
    <DataTable
      label="Animales"
      rows={rows}
      getRowId={(r) => r.id}
      columns={[...columns, { id: 'fija', header: 'Fija', width: 120, value: (r) => r.id }]}
    />,
  );
  const fija = screen.getByRole('separator', { name: 'Ancho de Fija' });
  const nombre = screen.getByRole('separator', { name: 'Ancho de Nombre' });
  const cantidad = screen.getByRole('separator', { name: 'Ancho de Cantidad' });
  expect(fija).toHaveAttribute('aria-valuenow', '120');

  fireEvent.pointerDown(fija, { pointerType: 'mouse', button: 0, pointerId: 1, clientX: 100 });
  fireEvent.pointerMove(fija, { clientX: 130 });
  expect(fija).toHaveAttribute('aria-valuenow', '150');
  // Mover el puntero sobre otra columna no la ensancha.
  fireEvent.pointerMove(cantidad, { clientX: 400 });
  expect(cantidad).not.toHaveAttribute('aria-valuenow');
  fireEvent.pointerUp(fija);
  fireEvent.pointerMove(fija, { clientX: 0 });
  expect(fija).toHaveAttribute('aria-valuenow', '150');

  // Clic derecho no empieza el arrastre; la cancelación y la pérdida de captura lo terminan.
  fireEvent.pointerDown(nombre, { pointerType: 'mouse', button: 2, pointerId: 1, clientX: 0 });
  fireEvent.pointerMove(nombre, { clientX: 30 });
  expect(nombre).not.toHaveAttribute('aria-valuenow');
  fireEvent.pointerDown(nombre, { pointerType: 'mouse', button: 0, pointerId: 1, clientX: 0 });
  fireEvent.pointerMove(nombre, { clientX: 30 });
  expect(nombre).toHaveAttribute('aria-valuenow', '78');
  fireEvent.pointerCancel(nombre);
  fireEvent.pointerMove(nombre, { clientX: 60 });
  expect(nombre).toHaveAttribute('aria-valuenow', '78');
  fireEvent.pointerDown(nombre, { pointerType: 'mouse', button: 0, pointerId: 1, clientX: 0 });
  fireEvent.lostPointerCapture(nombre);
  fireEvent.pointerMove(nombre, { clientX: 60 });
  expect(nombre).toHaveAttribute('aria-valuenow', '78');

  fija.focus();
  fireEvent.keyDown(fija, { key: 'ArrowLeft' });
  expect(fija).toHaveAttribute('aria-valuenow', '134');
  expect(fireEvent.keyDown(fija, { key: 'a' })).toBe(true);
  expect(fija).toHaveAttribute('aria-valuenow', '134');
  fireEvent.keyDown(nombre, { key: 'ArrowLeft' });
  expect(nombre).toHaveAttribute('aria-valuenow', '62');
  // No baja del mínimo de 48 px.
  fireEvent.keyDown(nombre, { key: 'ArrowLeft' });
  expect(nombre).toHaveAttribute('aria-valuenow', '48');
});

it('al cambiar el tamaño de página vuelve a la primera', async () => {
  const user = userEvent.setup();
  render(
    <DataTable
      label="Números"
      paginated="números"
      rows={numbers(30)}
      getRowId={(r) => r.id}
      columns={[numberColumn]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Página 3' }));
  // Encabezado + las 10 filas de la página 3.
  expect(screen.getAllByRole('row')).toHaveLength(11);
  await user.selectOptions(screen.getByLabelText('Por página'), '20');
  expect(screen.getAllByRole('row')).toHaveLength(21);
  expect(screen.getByRole('button', { name: 'Página 1' })).toHaveAttribute('aria-current', 'page');
});

it('si quedan menos filas, muestra la última página que existe', async () => {
  const user = userEvent.setup();
  const table = (count: number) => (
    <DataTable
      label="Números"
      paginated="números"
      rows={numbers(count)}
      getRowId={(r) => r.id}
      columns={[numberColumn]}
    />
  );
  const { rerender } = render(table(25));
  await user.click(screen.getByRole('button', { name: 'Página 3' }));
  expect(screen.getAllByRole('row')).toHaveLength(6);
  rerender(table(12));
  // Con 12 filas la página 3 no existe: se ven las dos últimas.
  expect(screen.getAllByRole('row')).toHaveLength(3);
  expect(screen.getByRole('button', { name: 'Página 2' })).toHaveAttribute('aria-current', 'page');
});
