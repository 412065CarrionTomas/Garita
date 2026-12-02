import { isReportExportPeriodAllowed } from '@garita/shared';
import { periodPresets, shiftDay } from './portal-period';

it('arma este mes, el mes anterior y tres meses exportables', () => {
  expect(periodPresets('2026-03-15')).toEqual({
    mes: { desde: '2026-03-01', hasta: '2026-03-15' },
    anterior: { desde: '2026-02-01', hasta: '2026-02-28' },
    trimestre: { desde: '2025-12-16', hasta: '2026-03-15' },
  });
});

it('con una fecha inválida termina en vez de quedarse buscando', () => {
  expect(periodPresets('no-es-fecha').trimestre).toEqual({
    desde: 'no-es-fecha',
    hasta: 'no-es-fecha',
  });
});

it('tres meses siempre se puede exportar, también entre febrero y abril', () => {
  for (let day = '2026-01-01'; day < '2027-01-01'; day = shiftDay(day, 1)) {
    const { trimestre } = periodPresets(day);
    expect(isReportExportPeriodAllowed(trimestre.desde, shiftDay(trimestre.hasta, 1))).toBe(true);
    // Y es el más largo: un día antes ya no entra.
    expect(
      isReportExportPeriodAllowed(shiftDay(trimestre.desde, -1), shiftDay(trimestre.hasta, 1)),
    ).toBe(false);
  }
});
