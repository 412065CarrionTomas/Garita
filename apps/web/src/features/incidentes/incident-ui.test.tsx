import { render, screen } from '@testing-library/react';
import { INCIDENT_CLASSIFICATION_LABELS, INCIDENT_SEVERITY_LABELS } from '@garita/shared';
import {
  ageText,
  ClassificationBadge,
  FollowUpBadge,
  RowsSkeleton,
  SeverityBadge,
  shortcutsBlocked,
} from './incident-ui';

describe('insignias de incidentes', () => {
  it.each(['pending', 'client_visible', 'internal'] as const)(
    'la clasificación %s muestra su rótulo',
    (status) => {
      render(<ClassificationBadge status={status} />);
      expect(screen.getByText(INCIDENT_CLASSIFICATION_LABELS[status])).toBeInTheDocument();
    },
  );

  it('sin gravedad muestra un guion y con gravedad, su rótulo', () => {
    const { unmount } = render(<SeverityBadge severity={null} />);
    expect(screen.getByText('—')).toBeInTheDocument();
    unmount();
    render(<SeverityBadge severity="high" />);
    expect(screen.getByText(INCIDENT_SEVERITY_LABELS.high)).toBeInTheDocument();
  });

  it('el seguimiento sin datos muestra un guion; abierto y cerrado, su estado', () => {
    const { unmount } = render(<FollowUpBadge status="none" />);
    expect(screen.getByText('—')).toBeInTheDocument();
    unmount();
    const { unmount: closeAll } = render(<FollowUpBadge status="open" />);
    expect(screen.getByText('Abierto')).toBeInTheDocument();
    closeAll();
    render(<FollowUpBadge status="closed" />);
    expect(screen.getByText('Cerrado')).toBeInTheDocument();
  });
});

describe('ageText', () => {
  it('en minutos, horas y días', () => {
    expect(ageText(40 * 60_000)).toBe('hace 40 min');
    expect(ageText(0)).toBe('hace 0 min');
    expect(ageText(-5 * 60_000)).toBe('hace 0 min');
    expect(ageText(27 * 3_600_000)).toBe('hace 27 h');
    expect(ageText(3 * 86_400_000)).toBe('hace 3 d');
  });
});

describe('RowsSkeleton', () => {
  it('anuncia la carga con su rótulo y muestra seis filas por defecto', () => {
    render(<RowsSkeleton label="Cargando incidentes" />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando incidentes');
    expect(document.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(6);
  });

  it('acepta la cantidad de filas', () => {
    render(<RowsSkeleton label="Cargando" rows={2} />);
    expect(document.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
  });
});

describe('shortcutsBlocked', () => {
  // Los nodos agregados al documento se quitan siempre, aunque falle una aserción, para no
  // contaminar el test siguiente (por ejemplo, un diálogo que bloquea los atajos).
  const attached: HTMLElement[] = [];
  afterEach(() => {
    for (const node of attached.splice(0)) node.remove();
  });
  const attach = (node: HTMLElement) => {
    document.body.append(node);
    attached.push(node);
    return node;
  };
  const keyEvent = (target: EventTarget) => {
    const event = new KeyboardEvent('keydown', { bubbles: true });
    target.dispatchEvent(event);
    return event;
  };

  it('no atiende atajos mientras se escribe en un campo', () => {
    const input = attach(document.createElement('input'));
    expect(shortcutsBlocked(keyEvent(input))).toBe(true);
  });

  it('tampoco mientras se escribe en un área de texto, un selector o un texto editable', () => {
    const area = attach(document.createElement('textarea'));
    const select = attach(document.createElement('select'));
    const editable = attach(document.createElement('div'));
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(shortcutsBlocked(keyEvent(area))).toBe(true);
    expect(shortcutsBlocked(keyEvent(select))).toBe(true);
    expect(shortcutsBlocked(keyEvent(editable))).toBe(true);
  });

  it('con un diálogo abierto no atiende atajos, y sin nada abierto sí', () => {
    const plain = attach(document.createElement('div'));
    expect(shortcutsBlocked(keyEvent(plain))).toBe(false);
    const dialog = attach(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    expect(shortcutsBlocked(keyEvent(plain))).toBe(true);
  });

  it('un evento que no sale de un elemento se evalúa solo por el diálogo', () => {
    expect(shortcutsBlocked(keyEvent(document))).toBe(false);
  });
});
