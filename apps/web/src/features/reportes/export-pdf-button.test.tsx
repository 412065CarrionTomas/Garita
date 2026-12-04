import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiDownload } from '@/lib/api-client';
import { ExportPdfButton } from './export-pdf-button';

jest.mock('@/lib/api-client', () => ({ apiDownload: jest.fn() }));
const filters = { desde: '2026-08-01', hasta: '2026-11-01', predio: 'predio-1' };
const createObjectURL = jest.fn(() => 'blob:pdf-local');
const revokeObjectURL = jest.fn();
const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
beforeEach(() => {
  jest.mocked(apiDownload).mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});
afterEach(() => {
  jest.restoreAllMocks();
  restoreUrlMethod('createObjectURL', originalCreate);
  restoreUrlMethod('revokeObjectURL', originalRevoke);
});
function restoreUrlMethod(
  name: 'createObjectURL' | 'revokeObjectURL',
  descriptor?: PropertyDescriptor,
) {
  if (descriptor) Object.defineProperty(URL, name, descriptor);
  else Reflect.deleteProperty(URL, name);
}

it('descarga con los filtros vigentes al activar con teclado y anuncia la generación', async () => {
  const user = userEvent.setup();
  let complete: (blob: Blob) => void = () => {
    throw new Error('Descarga no iniciada');
  };
  jest.mocked(apiDownload).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  render(<ExportPdfButton endpoint="/reportes/rondas/pdf" filters={filters} />);
  await user.tab();
  expect(screen.getByRole('button', { name: 'Exportar a PDF' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('status')).toHaveTextContent('Generando el PDF…');
  expect(screen.getByRole('button')).toBeDisabled();
  expect(apiDownload).toHaveBeenCalledWith(
    '/reportes/rondas/pdf?desde=2026-08-01&hasta=2026-11-01&predio=predio-1',
  );
  complete(new Blob(['pdf'], { type: 'application/pdf' }));
  await waitFor(() => {
    expect(screen.getByRole('status')).toHaveTextContent('El PDF está listo');
  });
  expect(click).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:pdf-local');
  expect(screen.getByRole('button')).toBeEnabled();
});
it('rechaza seis meses antes de llamar a la API', async () => {
  const user = userEvent.setup();
  render(
    <ExportPdfButton
      endpoint="/portal/reporte/pdf"
      filters={{ ...filters, desde: '2026-05-01' }}
    />,
  );
  await user.click(screen.getByRole('button'));
  expect(screen.getByRole('alert')).toHaveTextContent(
    'El período máximo para exportar es de 3 meses',
  );
  expect(apiDownload).not.toHaveBeenCalled();
});
it.each([
  ['/reportes/rondas/pdf', 'garita-cumplimiento-2026-08-01-2026-11-01.pdf'],
  ['/reportes/incidentes/pdf', 'garita-incidentes-2026-08-01-2026-11-01.pdf'],
  ['/portal/reporte/pdf', 'garita-portal-2026-08-01-2026-11-01.pdf'],
] as const)('el archivo de %s se baja como %s', async (endpoint, fileName) => {
  const user = userEvent.setup();
  const downloads: string[] = [];
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  jest.mocked(apiDownload).mockResolvedValue(new Blob(['pdf']));
  render(<ExportPdfButton endpoint={endpoint} filters={filters} />);
  await user.click(screen.getByRole('button'));
  await waitFor(() => {
    expect(downloads).toEqual([fileName]);
  });
});
it('sin fechas no valida el período y pide el PDF con los filtros que haya', async () => {
  const user = userEvent.setup();
  jest.mocked(apiDownload).mockResolvedValue(new Blob(['pdf']));
  const downloads: string[] = [];
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  render(<ExportPdfButton endpoint="/reportes/incidentes/pdf" filters={{ predio: 'predio-1' }} />);
  await user.click(screen.getByRole('button'));
  await waitFor(() => {
    expect(screen.getByRole('status')).toHaveTextContent('El PDF está listo');
  });
  expect(apiDownload).toHaveBeenCalledWith('/reportes/incidentes/pdf?predio=predio-1');
  expect(downloads).toEqual(['garita-incidentes.pdf']);
});
it('informa el error y permite reintentar sin crear enlaces', async () => {
  const user = userEvent.setup();
  jest.mocked(apiDownload).mockRejectedValue(new Error('offline'));
  render(<ExportPdfButton endpoint="/reportes/incidentes/pdf" filters={filters} />);
  await user.click(screen.getByRole('button'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/No pudimos generar el PDF/);
  expect(screen.getByRole('button', { name: 'Exportar a PDF' })).toBeEnabled();
  expect(createObjectURL).not.toHaveBeenCalled();
});
