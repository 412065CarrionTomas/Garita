import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { computePanicReport } from '@garita/shared';
import { PanicStrip } from './panic-strip';

const period = { desde: '2026-10-01', hasta: '2026-11-01', timezone: 'UTC' };
const withPeriod = (data: ReturnType<typeof computePanicReport>) => ({
  ...data,
  ...period,
  previous: { total: 0, falseAlarmProportion: null },
});

const report = withPeriod(
  computePanicReport([
    { outcome: 'false_alarm', channel: 'sms' },
    { outcome: 'false_alarm', channel: 'internet' },
    { outcome: null, channel: 'sms' },
    { outcome: 'test', channel: 'internet' },
  ]),
);

it('cada resultado y canal muestra su cantidad y su parte, y abre su detalle', async () => {
  const user = userEvent.setup();
  const onSelect = jest.fn();
  render(<PanicStrip report={report} onSelect={onSelect} />);
  expect(screen.getByRole('heading', { name: 'Alertas de pánico (4)' })).toBeInTheDocument();
  const falseAlarm = screen.getByRole('button', { name: 'Falsa alarma: 2. Ver detalle' });
  expect(falseAlarm).toHaveTextContent('50 %');
  await user.click(falseAlarm);
  expect(onSelect).toHaveBeenLastCalledWith('Falsa alarma', { resultado: 'false_alarm' });
  await user.click(screen.getByRole('button', { name: 'Por SMS: 2. Ver detalle' }));
  expect(onSelect).toHaveBeenLastCalledWith('Canal SMS', { canal: 'sms' });
  await user.click(screen.getByRole('button', { name: 'Por internet: 2. Ver detalle' }));
  expect(onSelect).toHaveBeenLastCalledWith('Canal Internet', { canal: 'internet' });
});

it('un resultado sin casos se muestra en cero y no se puede abrir', () => {
  render(<PanicStrip report={report} onSelect={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Emergencia real: 0. Ver detalle' })).toBeDisabled();
});

it('sin alertas en el período lo dice, sin franja de cifras ni botones', () => {
  render(<PanicStrip report={withPeriod(computePanicReport([]))} onSelect={jest.fn()} />);
  expect(screen.getByText('Sin alertas en el período.')).toBeInTheDocument();
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
