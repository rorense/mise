import { cancelTimerNotification, scheduleTimerNotification } from '@/lib/timerNotifications';
import { StepTimerProvider, useStepTimer } from '@/lib/ui/stepTimer';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('@/components/AppDialog', () => ({ AppDialog: () => null }));
jest.mock('@/lib/timerNotifications', () => ({
  ensureTimerNotificationPermission: jest.fn(async () => undefined),
  scheduleTimerNotification: jest.fn(async () => undefined),
  cancelTimerNotification: jest.fn(async () => undefined),
}));

const schedule = jest.mocked(scheduleTimerNotification);
const cancel = jest.mocked(cancelTimerNotification);

const seen = jest.fn<void, [ReturnType<typeof useStepTimer>]>();
function Probe() {
  seen(useStepTimer());
  return null;
}
const timers = () => seen.mock.lastCall![0];

let tree: ReactTestRenderer;
const startedAt = new Date('2026-01-01T12:00:00Z').getTime();

const run = (action: () => void) =>
  act(async () => {
    action();
    await jest.advanceTimersByTimeAsync(0);
  });

beforeEach(async () => {
  jest.useFakeTimers({ now: startedAt });
  jest.clearAllMocks();
  await act(async () => {
    tree = create(
      <StepTimerProvider>
        <Probe />
      </StepTimerProvider>
    );
  });
  await run(() => timers().start('s1', 'Step 1', 60));
});

afterEach(async () => {
  await run(() => timers().stop());
  act(() => tree.unmount());
  jest.useRealTimers();
});

it('hands the end time to Android as soon as the timer starts', () => {
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(schedule).toHaveBeenCalledWith('Step 1', startedAt + 60_000);
  expect(cancel).not.toHaveBeenCalled();
});

it('cancels the alert on pause and sets a later one on resume', async () => {
  await act(() => jest.advanceTimersByTimeAsync(20_000));
  expect(schedule).toHaveBeenCalledTimes(1);
  await run(() => timers().togglePause());
  expect(cancel).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  await run(() => timers().togglePause());
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(schedule).toHaveBeenLastCalledWith('Step 1', startedAt + 90_000);
});

it('cancels the alert on stop, and before a new timer replaces it', async () => {
  await run(() => timers().start('s2', 'Step 2', 120));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(schedule.mock.invocationCallOrder[1]);
  await run(() => timers().stop());
  expect(cancel).toHaveBeenCalledTimes(2);
});

it('leaves the alert alone when the timer runs out', async () => {
  await act(() => jest.advanceTimersByTimeAsync(61_000));
  expect(timers().timer).toBeNull();
  expect(cancel).not.toHaveBeenCalled();
});
