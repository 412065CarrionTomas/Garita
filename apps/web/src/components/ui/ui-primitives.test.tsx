import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Alert, AlertAction, AlertDescription, AlertTitle } from './alert';
import { Badge } from './badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './card';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from './popover';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from './select';
import { Separator } from './separator';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from './sheet';
import { Switch } from './switch';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from './table';

beforeAll(() => {
  // Radix (select, popover, dropdown) mide el DOM con ResizeObserver, que jsdom no trae.
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
  // Radix Select desplaza el ítem activo a la vista; jsdom no implementa scrollIntoView.
  Element.prototype.scrollIntoView = jest.fn();
});

describe('Badge', () => {
  it('muestra la variante pedida y acepta asChild para renderizar un enlace', () => {
    const { rerender } = render(<Badge variant="danger">Falla</Badge>);
    expect(screen.getByText('Falla')).toHaveAttribute('data-variant', 'danger');

    rerender(
      <Badge asChild variant="info">
        <a href="/rondas">Rondas</a>
      </Badge>,
    );
    const link = screen.getByRole('link', { name: 'Rondas' });
    expect(link).toHaveAttribute('data-slot', 'badge');
    expect(link).toHaveAttribute('data-variant', 'info');
  });
});

describe('Alert', () => {
  it('arma título, descripción y acción, y aplica la variante destructiva', () => {
    render(
      <Alert variant="destructive">
        <AlertTitle>No se pudo guardar</AlertTitle>
        <AlertDescription>Revisá los datos.</AlertDescription>
        <AlertAction>
          <button type="button">Reintentar</button>
        </AlertAction>
      </Alert>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('border-danger');
    expect(screen.getByText('No se pudo guardar')).toHaveAttribute('data-slot', 'alert-title');
    expect(screen.getByText('Revisá los datos.')).toHaveAttribute('data-slot', 'alert-description');
    expect(screen.getByRole('button', { name: 'Reintentar' }).parentElement).toHaveAttribute(
      'data-slot',
      'alert-action',
    );
  });

  it('usa el recuadro punteado en la variante neutral', () => {
    render(<Alert variant="neutral">Aviso</Alert>);
    expect(screen.getByRole('alert')).toHaveClass('border-dashed');
  });
});

describe('Card', () => {
  it('compone todas sus partes con sus data-slot', () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>Resumen</CardTitle>
          <CardDescription>Último mes</CardDescription>
          <CardAction>
            <button type="button">Exportar</button>
          </CardAction>
        </CardHeader>
        <CardContent>Cuerpo</CardContent>
        <CardFooter>Pie</CardFooter>
      </Card>,
    );
    expect(screen.getByText('Resumen')).toHaveAttribute('data-slot', 'card-title');
    expect(screen.getByText('Último mes')).toHaveAttribute('data-slot', 'card-description');
    expect(screen.getByRole('button', { name: 'Exportar' }).parentElement).toHaveAttribute(
      'data-slot',
      'card-action',
    );
    expect(screen.getByText('Cuerpo')).toHaveAttribute('data-slot', 'card-content');
    expect(screen.getByText('Pie')).toHaveAttribute('data-slot', 'card-footer');
  });
});

describe('Table', () => {
  it('renderiza el pie y el título de la tabla', () => {
    render(
      <Table>
        <TableCaption>Turnos de octubre</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Predio</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>Depósito</TableCell>
          </TableRow>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Total: 1</TableCell>
          </TableRow>
        </TableFooter>
      </Table>,
    );
    expect(screen.getByText('Turnos de octubre')).toHaveAttribute('data-slot', 'table-caption');
    expect(screen.getByText('Total: 1')).toHaveAttribute('data-slot', 'table-cell');
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
});

describe('Separator', () => {
  it('es decorativo por defecto y expone role separator si no lo es', () => {
    const { rerender } = render(<Separator />);
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();

    rerender(<Separator decorative={false} orientation="vertical" />);
    expect(screen.getByRole('separator')).toHaveAttribute('aria-orientation', 'vertical');
  });
});

describe('Switch', () => {
  it('cambia de estado al tocarlo y usa el tamaño sm', async () => {
    const user = userEvent.setup();
    const onCheckedChange = jest.fn();
    render(<Switch size="sm" aria-label="Avisos" onCheckedChange={onCheckedChange} />);
    const toggle = screen.getByRole('switch', { name: 'Avisos' });
    expect(toggle).toHaveAttribute('data-size', 'sm');
    await user.click(toggle);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});

describe('Popover', () => {
  it('abre el contenido desde el disparador y lo cierra con su botón', async () => {
    const user = userEvent.setup();
    render(
      <Popover>
        <PopoverTrigger asChild>
          <button type="button">Filtros</button>
        </PopoverTrigger>
        <PopoverContent>
          <p>Opciones avanzadas</p>
          <PopoverClose asChild>
            <button type="button">Listo</button>
          </PopoverClose>
        </PopoverContent>
      </Popover>,
    );
    await user.click(screen.getByRole('button', { name: 'Filtros' }));
    expect(screen.getByText('Opciones avanzadas')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.queryByText('Opciones avanzadas')).not.toBeInTheDocument();
  });
});

describe('Select', () => {
  it('muestra el valor elegido y permite elegir otra opción', async () => {
    const user = userEvent.setup();
    const onValueChange = jest.fn();
    render(
      <Select defaultValue="a" onValueChange={onValueChange}>
        <SelectTrigger aria-label="Orden" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>Campos</SelectLabel>
            <SelectItem value="a">Nombre</SelectItem>
            <SelectSeparator />
            <SelectItem value="b">Fecha</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>,
    );
    const trigger = screen.getByRole('combobox', { name: 'Orden' });
    expect(trigger).toHaveAttribute('data-size', 'sm');
    expect(trigger).toHaveTextContent('Nombre');
    await user.click(trigger);
    expect(await screen.findByText('Campos')).toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: 'Fecha' }));
    expect(onValueChange).toHaveBeenCalledWith('b');
  });
});

describe('Sheet', () => {
  it('muestra encabezado, pie, título y descripción en el lado pedido', () => {
    render(
      <Sheet open>
        <SheetContent side="left">
          <SheetHeader>
            <SheetTitle>Detalle</SheetTitle>
            <SheetDescription>Datos del turno</SheetDescription>
          </SheetHeader>
          <SheetFooter>Pie de hoja</SheetFooter>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.getByRole('dialog')).toHaveAttribute('data-side', 'left');
    expect(screen.getByRole('heading', { name: 'Detalle' })).toBeInTheDocument();
    expect(screen.getByText('Datos del turno')).toBeInTheDocument();
    expect(screen.getByText('Pie de hoja')).toHaveAttribute('data-slot', 'sheet-footer');
  });

  it('cierra con el botón Cerrar por defecto', async () => {
    const user = userEvent.setup();
    const onOpenChange = jest.fn();
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>Detalle</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    await user.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('oculta el botón Cerrar y permite un cierre propio con SheetClose', async () => {
    const user = userEvent.setup();
    const onOpenChange = jest.fn();
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent showCloseButton={false}>
          <SheetTitle>Detalle</SheetTitle>
          <SheetClose asChild>
            <button type="button">Volver</button>
          </SheetClose>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.queryByRole('button', { name: 'Cerrar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Volver' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('DropdownMenu', () => {
  it('arma grupos, etiquetas, ítems con atajo, casillas, opciones de radio y submenús', async () => {
    const user = userEvent.setup();
    const onCheckedChange = jest.fn();
    const onAction = jest.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger asChild>
          <button type="button">Acciones</button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent>
            <DropdownMenuGroup>
              <DropdownMenuLabel>Predio</DropdownMenuLabel>
              <DropdownMenuItem onSelect={onAction}>
                Editar
                <DropdownMenuShortcut>Ctrl+E</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked onCheckedChange={onCheckedChange}>
              Mostrar inactivos
            </DropdownMenuCheckboxItem>
            <DropdownMenuRadioGroup value="norte">
              <DropdownMenuRadioItem value="norte">Norte</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="sur">Sur</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSub open>
              <DropdownMenuSubTrigger>Más</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem>Exportar CSV</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>,
    );
    expect(screen.getByText('Predio')).toBeInTheDocument();
    expect(screen.getByText('Ctrl+E')).toHaveAttribute('data-slot', 'dropdown-menu-shortcut');
    expect(screen.getByRole('menuitemradio', { name: 'Norte' })).toBeChecked();
    expect(screen.getByRole('menuitemradio', { name: 'Sur' })).not.toBeChecked();
    expect(screen.getByRole('menuitem', { name: 'Exportar CSV' })).toBeInTheDocument();

    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Mostrar inactivos' }));
    expect(onCheckedChange).toHaveBeenCalledWith(false);
    await user.click(screen.getByRole('menuitem', { name: /Editar/ }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
