import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { time, type Severity, type ShiftDetail } from './contracts';
import {
  AssignmentsSection,
  CoverageNote,
  RecordsSection,
  RejectedSection,
  RouteSection,
  Section,
  WindowsSection,
} from './detail-sections';
import { SCHEDULED, detailWith } from '@/test/supervision-fixtures';

let user: UserEvent;

beforeEach(() => {
  user = userEvent.setup();
});

const CLOSED_AT = '2030-01-02T01:30:00Z';

const guard = (firstName: string, lastName: string) => ({ firstName, lastName });
const POINTS = [
  { id: 'c1', name: 'Portón', latitude: -34, longitude: -58, registered: true },
  { id: 'c2', name: 'Patio', latitude: -34, longitude: -58, registered: false },
];

describe('Section', () => {
  let scrollIntoView: jest.Mock;
  // jsdom no trae estas APIs: se restauran tal como estaban (ausentes o no) al terminar.
  const savedScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  const savedMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

  beforeEach(() => {
    scrollIntoView = jest.fn();
    // jsdom no implementa scrollIntoView: se simula para ver qué pide el bloque al abrirse.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
  });

  afterEach(() => {
    if (savedScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', savedScroll);
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    if (savedMatchMedia) Object.defineProperty(window, 'matchMedia', savedMatchMedia);
    else Reflect.deleteProperty(window, 'matchMedia');
  });

  it('al abrirse lleva el bloque a la vista con desplazamiento suave', async () => {
    render(
      <Section title="Recorrido" count={2}>
        <p>Puntos</p>
      </Section>,
    );
    await user.click(screen.getByRole('heading', { name: 'Recorrido' }));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
  });

  it('con movimiento reducido el desplazamiento no anima', async () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as typeof window.matchMedia;
    render(
      <Section title="Recorrido">
        <p>Puntos</p>
      </Section>,
    );
    await user.click(screen.getByRole('heading', { name: 'Recorrido' }));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });
  });

  it('al cerrarse no vuelve a desplazar la pantalla', async () => {
    render(
      <Section title="Recorrido">
        <p>Puntos</p>
      </Section>,
    );
    const title = screen.getByRole('heading', { name: 'Recorrido' });
    await user.click(title);
    await user.click(title);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
});

describe('CoverageNote', () => {
  it('mientras el turno no cerró ni quedó sin cobertura no muestra nada', () => {
    const { container } = render(<CoverageNote detail={detailWith({ status: 'in_progress' })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sin cobertura y sin hora de cierre lo dice y no inventa una hora', () => {
    render(<CoverageNote detail={detailWith({ status: 'uncovered' })} />);
    expect(screen.getByText(/Sin cobertura desde hora desconocida/)).toBeInTheDocument();
    expect(screen.queryByText(/Motivo/)).not.toBeInTheDocument();
  });

  it('un cierre antes de hora sin motivo solo dice eso', () => {
    render(
      <CoverageNote
        detail={detailWith({
          status: 'closed',
          actual: {
            startedAt: SCHEDULED.startsAt,
            closedAt: CLOSED_AT,
            closedEarly: true,
            closeReason: null,
            closedBy: null,
          },
        })}
      />,
    );
    expect(screen.getByText(/Cerró a las/)).toHaveTextContent(time(CLOSED_AT));
    expect(screen.getByText('Cierre antes de hora')).toBeInTheDocument();
    expect(screen.queryByText(/Motivo/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cerró:/)).not.toBeInTheDocument();
  });

  it('un cierre a término muestra su motivo', () => {
    render(
      <CoverageNote
        detail={detailWith({
          status: 'closed',
          actual: {
            startedAt: SCHEDULED.startsAt,
            closedAt: CLOSED_AT,
            closedEarly: false,
            closeReason: 'Fin del turno',
            closedBy: null,
          },
        })}
      />,
    );
    expect(screen.getByText(/Cierre a término · Motivo: Fin del turno/)).toBeInTheDocument();
  });

  it.each([
    ['guard', 'vigilador'],
    ['admin', 'desde el panel'],
    ['system', 'automático'],
    ['otro-origen', 'otro-origen'],
  ])('quien cerró el turno "%s" se lee como "%s"', (closedBy, label) => {
    render(
      <CoverageNote
        detail={detailWith({
          status: 'closed',
          actual: {
            startedAt: SCHEDULED.startsAt,
            closedAt: CLOSED_AT,
            closedEarly: false,
            closeReason: 'Fin del turno',
            closedBy,
          },
        })}
      />,
    );
    expect(screen.getByText(/Cerró:/)).toHaveTextContent(`Cerró: ${label}`);
  });
});

describe('AssignmentsSection', () => {
  it('sin asignaciones lo dice', () => {
    render(<AssignmentsSection detail={detailWith({})} />);
    expect(screen.getByRole('heading', { name: 'Historial de asignaciones' })).toBeInTheDocument();
    expect(screen.getByText('Sin asignaciones.')).toBeInTheDocument();
  });

  it('muestra el tramo sin vigilador, la reasignación y quién lo asignó', () => {
    const assignedBy = guard('Ana', 'López');
    render(
      <AssignmentsSection
        detail={detailWith({
          assignments: [
            {
              id: 'a1',
              startsAt: SCHEDULED.startsAt,
              endsAt: '2030-01-01T23:00:00Z',
              isCurrent: false,
              result: 'replaced',
              reassignedAt: '2030-01-01T23:00:00Z',
              guard: guard('Pedro', 'Díaz'),
              assignedBy,
            },
            {
              id: 'a2',
              startsAt: '2030-01-01T23:00:00Z',
              endsAt: SCHEDULED.endsAt,
              isCurrent: true,
              result: 'scheduled',
              reassignedAt: null,
              guard: null,
              assignedBy,
            },
          ],
        })}
      />,
    );
    expect(screen.getByText(/Pedro Díaz/)).toBeInTheDocument();
    expect(screen.getByText(/Sin vigilador/)).toBeInTheDocument();
    expect(screen.getByText(/Asignó Ana López · reasignado a las/)).toBeInTheDocument();
    expect(screen.getByText('Reemplazada')).toBeInTheDocument();
    expect(screen.getByText('Vigente')).toBeInTheDocument();
    expect(screen.getByText('Programada')).toBeInTheDocument();
  });
});

describe('WindowsSection', () => {
  it('sin ventanas lo explica', () => {
    render(<WindowsSection detail={detailWith({})} />);
    expect(
      screen.getByText('Las ventanas se generan cuando empieza el turno.'),
    ).toBeInTheDocument();
  });

  // La variante del sello sale del tono del estado: éxito normal, demora late, falla fail, resto dashed.
  it.each([
    ['pending', 'Pendiente', 'dashed'],
    ['in_progress', 'En curso', 'dashed'],
    ['late', 'Atrasada', 'late'],
    ['complete', 'Completa', 'normal'],
    ['complete_late', 'Completa con demora', 'late'],
    ['incomplete', 'Incompleta', 'dashed'],
    ['not_done', 'No realizada', 'fail'],
    ['pending_sync', 'Pendiente de sincronizar', 'dashed'],
    ['in_review', 'En revisión', 'dashed'],
  ] as const)('una ventana %s se muestra como "%s" (variante %s)', (status, label, variant) => {
    render(
      <WindowsSection
        detail={detailWith({
          rounds: [{ id: 'r1', name: 'Perimetral' }],
          windows: [
            {
              id: 'w1',
              roundId: 'r1',
              windowIndex: 0,
              startsAt: SCHEDULED.startsAt,
              endsAt: SCHEDULED.endsAt,
              status,
              severityLevel: null,
              recordedCount: 0,
              expectedCount: 1,
            },
          ],
        })}
      />,
    );
    const badge = screen.getByText(label, { selector: '[data-slot="badge"]' });
    expect(badge).toHaveAttribute('data-variant', variant);
  });

  it('una ventana de una ronda que no vino en el turno usa un nombre genérico', () => {
    render(
      <WindowsSection
        detail={detailWith({
          windows: [
            {
              id: 'w1',
              roundId: 'r9',
              windowIndex: 0,
              startsAt: SCHEDULED.startsAt,
              endsAt: SCHEDULED.endsAt,
              status: 'complete',
              severityLevel: null,
              recordedCount: 1,
              expectedCount: 1,
            },
          ],
        })}
      />,
    );
    expect(screen.getByText(/Ronda · ventana 1/)).toBeInTheDocument();
  });

  it('solo las ventanas con gravedad o en revisión enlazan a su revisión', () => {
    const window = (
      id: string,
      status: 'complete' | 'in_review',
      severityLevel: Severity | null,
    ) => ({
      id,
      roundId: 'r1',
      windowIndex: 0,
      startsAt: SCHEDULED.startsAt,
      endsAt: SCHEDULED.endsAt,
      status,
      severityLevel,
      recordedCount: 1,
      expectedCount: 1,
    });
    render(
      <WindowsSection
        detail={detailWith({
          rounds: [{ id: 'r1', name: 'Perimetral' }],
          windows: [
            window('w1', 'complete', 'media'),
            window('w2', 'in_review', null),
            window('w3', 'complete', null),
          ],
        })}
      />,
    );
    expect(screen.getByText(/Gravedad media/)).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: 'Revisar ventana' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/revision/w1',
      '/revision/w2',
    ]);
  });
});

describe('RouteSection', () => {
  it('sin recorrido lo dice', () => {
    render(<RouteSection detail={detailWith({ points: POINTS })} />);
    expect(screen.getByText('Todavía no hay puntos registrados.')).toBeInTheDocument();
  });

  it('mide a cuántos metros del punto configurado quedó cada registro', () => {
    render(
      <RouteSection
        detail={detailWith({
          points: POINTS,
          route: [
            {
              checkpointId: 'c1',
              latitude: -34.001,
              longitude: -58,
              occurredAtDevice: SCHEDULED.startsAt,
            },
          ],
        })}
      />,
    );
    const list = screen.getByRole('list', { name: 'Puntos del recorrido' });
    expect(list).toHaveTextContent('Portón');
    expect(list).toHaveTextContent('A 111 m del punto configurado');
  });

  it('un registro de un punto que ya no está en el predio figura sin distancia', () => {
    render(
      <RouteSection
        detail={detailWith({
          points: POINTS,
          route: [
            {
              checkpointId: 'cx',
              latitude: -34,
              longitude: -58,
              occurredAtDevice: SCHEDULED.startsAt,
            },
          ],
        })}
      />,
    );
    const list = screen.getByRole('list', { name: 'Puntos del recorrido' });
    expect(within(list).getByText('Punto', { exact: false })).toBeInTheDocument();
    expect(list).toHaveTextContent('Distancia no disponible');
  });
});

/** Abre la sección: su contenido queda oculto (details cerrado) hasta que se despliega. */
async function openSection(title: string) {
  await user.click(screen.getByRole('heading', { name: title }));
}

describe('RecordsSection', () => {
  /** Sección con los filtros conectados como en la pantalla, para probarlos de punta a punta. */
  function Harness({ detail }: { detail: ShiftDetail }) {
    const [flaggedOnly, setFlaggedOnly] = useState(false);
    const [severity, setSeverity] = useState<'' | Severity>('');
    return (
      <RecordsSection
        detail={detail}
        flaggedOnly={flaggedOnly}
        severity={severity}
        onFlaggedOnly={setFlaggedOnly}
        onSeverity={setSeverity}
      />
    );
  }

  it('sin registros lo dice', async () => {
    render(<Harness detail={detailWith({ points: POINTS })} />);
    await openSection('Registros');
    expect(screen.getByText('No hay registros para este filtro.')).toBeInTheDocument();
  });

  it('un registro sin marcas se muestra como tal y "Solo marcados" lo oculta', async () => {
    render(
      <Harness
        detail={detailWith({
          points: POINTS,
          records: [
            {
              id: 'r1',
              checkpointId: 'c1',
              occurredAtDevice: SCHEDULED.startsAt,
              flags: [],
            },
            {
              id: 'r2',
              checkpointId: 'cx',
              occurredAtDevice: SCHEDULED.startsAt,
              flags: [{ id: 'f1', reason: 'Fuera de rango', severity: 'media' }],
            },
          ],
        })}
      />,
    );
    expect(screen.getByText('Sin marcas')).toBeInTheDocument();
    expect(screen.getByText('Punto', { exact: false })).toBeInTheDocument();
    await openSection('Registros');
    await user.click(screen.getByLabelText('Solo marcados'));
    expect(screen.queryByText('Sin marcas')).not.toBeInTheDocument();
    expect(screen.getByText('Fuera de rango')).toBeInTheDocument();
  });

  it('si ningún registro tiene la gravedad elegida, lo dice', async () => {
    render(
      <Harness
        detail={detailWith({
          points: POINTS,
          records: [
            {
              id: 'r1',
              checkpointId: 'c1',
              occurredAtDevice: SCHEDULED.startsAt,
              flags: [{ id: 'f1', reason: 'Fuera de rango', severity: 'leve' }],
            },
          ],
        })}
      />,
    );
    await openSection('Registros');
    await user.selectOptions(screen.getByLabelText('Gravedad'), 'grave');
    expect(screen.getByText('No hay registros para este filtro.')).toBeInTheDocument();
  });
});

describe('RejectedSection', () => {
  it('sin intentos rechazados lo dice', () => {
    render(<RejectedSection detail={detailWith({})} />);
    expect(screen.getByText('No hay intentos rechazados.')).toBeInTheDocument();
  });

  it('un intento rechazado sin resaltar muestra su motivo y no la advertencia', () => {
    render(
      <RejectedSection
        detail={detailWith({
          rejectedAttempts: [
            {
              id: 'i1',
              method: 'nfc',
              reason: 'signature',
              occurredAtDevice: SCHEDULED.startsAt,
              highlighted: false,
            },
          ],
        })}
      />,
    );
    expect(screen.getByText(/Firma inválida/)).toBeInTheDocument();
    expect(screen.getByText('NFC', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
    expect(screen.queryByText('QR de versión regenerada')).not.toBeInTheDocument();
  });
});
