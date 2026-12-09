import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockFetch, type FetchCall } from '../test/fetchMock';
import { customProfile, machineConfig, opcConnection, pumpProfile } from '../test/fixtures';
import type { MachineConfig } from '../types';
import { MachineEditor } from './MachineEditor';

vi.mock('../live', () => ({ subscribe: () => () => undefined, onOpenChange: () => () => undefined, lastStatus: () => null }));
const fleet = vi.hoisted(() => ({ reload: vi.fn() }));
vi.mock('../hooks/useData', async (orig) => ({
  ...(await orig<typeof import('../hooks/useData')>()),
  useFleet: () => ({ machines: [], sparks: {}, error: null, reload: fleet.reload }),
}));
// The 3D builder needs WebGL; the wizard only has to show it for the new machine.
vi.mock('../components/TwinBuilder', () => ({
  TwinBuilder: ({ config }: { config: MachineConfig }) => <div data-testid="twin-builder">twin of {config.name}</div>,
}));

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname}</p>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/machines/new" element={<MachineEditor />} />
        <Route path="/machines/:id/edit" element={<MachineEditor />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

let calls: FetchCall[];
function setup(extra: Record<string, unknown> = {}, connections = [opcConnection]) {
  calls = mockFetch({
    'GET /api/profiles': [pumpProfile, customProfile],
    'GET /api/connections': connections,
    ...extra,
  }).calls;
}
const sent = (method: string, path: string) => calls.find((c) => c.method === method && c.path === path)?.body as Record<string, unknown> | undefined;

beforeEach(() => fleet.reload.mockReset());

describe('add-machine wizard', () => {
  it('creates a pump from its profile and ends on the twin step', async () => {
    const created = machineConfig({ id: 5, name: 'M5' });
    setup({ 'POST /api/machines': created, 'GET /api/machines/5/config': created });
    renderAt('/machines/new');
    const user = userEvent.setup();

    // 1 Type
    await user.click(await screen.findByRole('button', { name: /Electric motor \+ pump/ }));
    // 2 Name & connection: the matching connection is picked already
    expect(screen.getByRole('radio', { name: /Simulator/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Next: sensors' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give the machine a name.');
    await user.type(screen.getByLabelText('Machine name *'), '5th pump');
    await user.click(screen.getByRole('button', { name: 'Next: sensors' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Name: letters, digits');
    await user.clear(screen.getByLabelText('Machine name *'));
    await user.type(screen.getByLabelText('Machine name *'), 'M5');
    await user.type(screen.getByLabelText('Location'), 'Line A');
    await user.click(screen.getByRole('button', { name: 'Next: sensors' }));

    // 3 Sensors: from the profile, with the default node prefix filled in
    expect(screen.getByRole('heading', { name: 'Sensors (2)' })).toBeInTheDocument();
    expect(screen.getAllByLabelText('NodeId').map((i) => (i as HTMLInputElement).value)).toEqual([
      'ns=1;s=M1.Temperature',
      'ns=1;s=M1.Vibration',
    ]);
    await user.click(screen.getByRole('button', { name: 'Next: review' }));

    // 4 Review
    const review = screen.getByRole('heading', { name: 'Review' }).closest('section')!;
    expect(review).toHaveTextContent('M5');
    expect(review).toHaveTextContent('Simulator · OPC UA');
    expect(review).toHaveTextContent('2 (2 used by the model, 1 with a plant limit)');
    expect(review).toHaveTextContent('Uses the shipped pump model straight away.');
    await user.click(within(review).getByRole('button', { name: 'Create machine' }));

    // 5 Digital twin
    expect(await screen.findByTestId('twin-builder')).toHaveTextContent('twin of M5');
    expect(screen.getByRole('status')).toHaveTextContent('M5 was created');
    expect(fleet.reload).toHaveBeenCalled();
    const body = sent('POST', '/api/machines')!;
    expect(body).toMatchObject({ name: 'M5', location: 'Line A', profile: 'pump', connectionId: 7, simulated: false, opcPrefix: 'M1' });
    expect((body.sensors as { key: string; sort: number }[]).map((s) => [s.key, s.sort])).toEqual([
      ['temperature', 0],
      ['vibration', 1],
    ]);
    expect(body.sensors as object[]).not.toContainEqual(expect.objectContaining({ _id: expect.anything() }));

    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/machines/5');
  });

  it('names the node prefix after the machine for a new simulated pump', async () => {
    setup({ 'POST /api/machines': machineConfig({ id: 6, name: 'M6' }) });
    renderAt('/machines/new');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Electric motor \+ pump/ }));
    await user.type(screen.getByLabelText('Machine name *'), 'M6');
    expect(screen.getByLabelText(/OPC UA node prefix/)).toHaveValue('M1');
    await user.click(screen.getByRole('checkbox', { name: /Create a new simulated pump/ }));
    // the profile's default prefix (M1, the existing pump) is cleared, so the machine name is used
    expect(screen.getByLabelText(/OPC UA node prefix/)).toHaveValue('');
    // unticking brings the default back; ticking again clears it
    await user.click(screen.getByRole('checkbox', { name: /Create a new simulated pump/ }));
    expect(screen.getByLabelText(/OPC UA node prefix/)).toHaveValue('M1');
    await user.click(screen.getByRole('checkbox', { name: /Create a new simulated pump/ }));
    await user.click(screen.getByRole('button', { name: 'Next: sensors' }));
    expect((screen.getAllByLabelText('NodeId')[0] as HTMLInputElement).value).toBe('ns=1;s=M6.Temperature');
    await user.click(screen.getByRole('button', { name: 'Next: review' }));
    expect(screen.getByText(/new simulated pump/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create machine' }));
    await screen.findByTestId('twin-builder');
    expect(sent('POST', '/api/machines')).toMatchObject({ simulated: true, opcPrefix: 'M6', wearRate: 1 });
  });

  it('creates a new connection first when none fits, and checks the sensor list', async () => {
    setup({ 'POST /api/connections': { ...opcConnection, id: 9, name: 'Custom machine connection' } }, []);
    renderAt('/machines/new');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Custom machine/ }));
    expect(screen.getByRole('radio', { name: 'New connection…' })).toBeChecked();
    await user.clear(screen.getByLabelText('Endpoint URL'));
    await user.type(screen.getByLabelText('Endpoint URL'), 'opc.tcp://10.0.0.5:4840');
    await user.selectOptions(screen.getByLabelText('Security'), 'SignAndEncrypt');
    expect(screen.getByLabelText('Security policy')).toHaveValue('Basic256Sha256');
    await user.type(screen.getByLabelText('Machine name *'), 'Press1');
    await user.click(screen.getByRole('button', { name: 'Next: sensors' }));

    await screen.findByRole('heading', { name: 'Sensors (0)' });
    expect(sent('POST', '/api/connections')).toMatchObject({
      kind: 'opcua',
      config: { endpoint: 'opc.tcp://10.0.0.5:4840', securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256' },
    });

    const next = () => user.click(screen.getByRole('button', { name: 'Next: review' }));
    await next();
    expect(screen.getByRole('alert')).toHaveTextContent('Add at least one sensor.');

    await user.click(screen.getByRole('button', { name: '+ Add sensor' }));
    const key = screen.getByLabelText('Key');
    await user.clear(key);
    await user.type(key, 'Bad Key');
    await next();
    expect(screen.getByRole('alert')).toHaveTextContent('key must be lower_case');

    await user.clear(key);
    await user.type(key, 'force');
    await user.click(screen.getByRole('button', { name: '+ Add sensor' }));
    const key2 = screen.getAllByLabelText('Key')[1];
    await user.clear(key2);
    await user.type(key2, 'force');
    await next();
    expect(screen.getByRole('alert')).toHaveTextContent('The key "force" is used twice.');

    await user.click(screen.getByRole('button', { name: 'Remove Sensor 2' }));
    await user.selectOptions(screen.getByLabelText('Limit'), '>');
    await next();
    expect(screen.getByRole('alert')).toHaveTextContent('enter the alarm value or remove the limit');

    await user.type(screen.getByLabelText('Alarm value'), '120');
    await user.click(screen.getByRole('checkbox', { name: 'Use in model' }));
    await next();
    expect(screen.getByRole('alert')).toHaveTextContent('Mark at least one analog sensor as "use in model".');

    await user.click(screen.getByRole('checkbox', { name: 'Use in model' }));
    await next();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review' })).toBeInTheDocument();
    expect(screen.getByText(/Starts in learning mode: collect ~30 min/)).toBeInTheDocument();
  });
});

describe('machine editor (edit mode)', () => {
  const existing = machineConfig({
    id: 5,
    name: 'M5',
    location: 'Bay 2',
    sensors: [
      { key: 'vibration', label: 'Vibration', unit: 'mm/s', digits: 2, kind: 'analog', address: { nodeId: 'ns=1;s=M5.Vibration' }, modelFeature: true, limitOp: null, limitValue: null, limitClear: null, twinPart: null, sort: 1 },
      { key: 'temperature', label: 'Temperature', unit: '°C', digits: 1, kind: 'analog', address: { nodeId: 'ns=1;s=M5.Temperature' }, modelFeature: true, limitOp: '>', limitValue: 80, limitClear: 75, twinPart: null, sort: 0 },
    ],
  });

  it('loads the machine, keeps its sensors and saves with PATCH', async () => {
    setup({ 'GET /api/machines/5/config': existing, 'PATCH /api/machines/5': existing });
    renderAt('/machines/5/edit');
    const user = userEvent.setup();

    const name = await screen.findByLabelText('Machine name *');
    expect(name).toHaveValue('M5');
    expect(screen.getByLabelText('Location')).toHaveValue('Bay 2');
    expect(screen.queryByText('Digital twin')).not.toBeInTheDocument(); // only 4 steps when editing
    expect(screen.queryByRole('button', { name: 'Back' })).toBeInTheDocument(); // header back button only
    expect(screen.queryByRole('checkbox', { name: /simulated pump/ })).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText('Location'));
    await user.click(screen.getByRole('button', { name: 'Next: sensors' }));
    // sorted by `sort`, not replaced by the profile's list
    expect(screen.getAllByLabelText('Key').map((i) => (i as HTMLInputElement).value)).toEqual(['temperature', 'vibration']);
    await user.click(screen.getByRole('button', { name: 'Next: review' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/machines/5/settings'));
    expect(sent('PATCH', '/api/machines/5')).toMatchObject({ name: 'M5', location: null, connectionId: 7, opcPrefix: 'M5' });
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/machines')).toBe(false);
  });

  it('shows the error when the machine cannot be loaded', async () => {
    setup({ 'GET /api/machines/5/config': { status: 404, body: { error: 'machine not found' } } });
    renderAt('/machines/5/edit');
    expect(await screen.findByRole('alert')).toHaveTextContent('machine not found');
  });
});
