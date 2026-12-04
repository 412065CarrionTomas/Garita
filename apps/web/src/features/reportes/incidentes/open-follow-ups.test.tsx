import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { incidentReportData } from '@/test/incident-report-fixtures';
import { OpenFollowUps } from './open-follow-ups';

const followUp = (id: string, lastAction: string | null) => ({
  id,
  type: 'intrusion' as const,
  site: { id: 'p1', name: 'Depósito' },
  severity: 'high' as const,
  openedAt: '2026-10-01T03:00:00.000Z',
  ageMs: 30 * 3_600_000,
  lastAction,
});
const withFollowUps = (
  openFollowUps: ReturnType<typeof followUp>[],
  openFollowUpsTotal = openFollowUps.length,
) =>
  incidentReportData([], new Date('2026-10-03T02:00:00Z'), {
    openFollowUps,
    openFollowUpsTotal,
    openFollowUpsByAge: { week: openFollowUpsTotal, month: 0, older: 0 },
  });

function renderFollowUps(
  report: ReturnType<typeof withFollowUps>,
  props: { predio?: string; byClient?: boolean } = {},
) {
  return render(
    <MemoryRouter>
      <OpenFollowUps report={report} byClient={props.byClient ?? false} predio={props.predio} />
    </MemoryRouter>,
  );
}

it('enlaza a la lista de abiertos, con el predio del filtro si lo hay', () => {
  renderFollowUps(withFollowUps([followUp('i1', 'Se pidió presupuesto')]), { predio: 'p1' });
  expect(screen.getByRole('link', { name: 'Ver el seguimiento →' })).toHaveAttribute(
    'href',
    '/incidentes?vista=todos&seguimiento=open&orden=fecha%3Aasc&predio=p1',
  );
});

it('con más de uno, el enlace dice cuántos son', () => {
  renderFollowUps(withFollowUps([followUp('i1', null), followUp('i2', null)], 3));
  expect(screen.getByRole('link', { name: 'Ver los 3 →' })).toBeInTheDocument();
});

it('filtrado por cliente, no promete un número que la lista no filtra', () => {
  renderFollowUps(withFollowUps([followUp('i1', null)]), { byClient: true });
  expect(screen.getByRole('link', { name: 'Ver todos los abiertos →' })).toHaveAttribute(
    'href',
    '/incidentes?vista=todos&seguimiento=open&orden=fecha%3Aasc',
  );
});

it('sin acciones todavía lo dice en la última acción', () => {
  renderFollowUps(withFollowUps([followUp('i1', null)]));
  expect(screen.getByText('Sin acciones todavía')).toBeInTheDocument();
});

it('si hay más que los que se muestran, dice cuántos son los más antiguos', () => {
  renderFollowUps(withFollowUps(Array.from({ length: 11 }, (_, i) => followUp(`i${i}`, null))));
  expect(screen.getByText('Los 10 más antiguos de 11.')).toBeInTheDocument();
});

it('sin seguimientos abiertos lo explica y no ofrece enlace', () => {
  renderFollowUps(withFollowUps([], 0));
  expect(screen.getByText(/No hay incidentes con seguimiento abierto/)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Ver/ })).not.toBeInTheDocument();
});
