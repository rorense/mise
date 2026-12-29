import { AppDialog } from '@/components/AppDialog';
import {
  cancelTimerNotification,
  ensureTimerNotificationPermission,
  scheduleTimerNotification,
} from '@/lib/timerNotifications';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

export type StepTimer = {
  stepId: string;
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  isPaused: boolean;
  /** Null while paused; the remaining time is frozen in `remainingSeconds`. */
  endsAtMs: number | null;
};

type StepTimerCtx = {
  timer: StepTimer | null;
  start: (stepId: string, label: string, seconds: number) => void;
  togglePause: () => void;
  stop: () => void;
};

function secondsLeft(endsAtMs: number): number {
  return Math.max(0, Math.ceil((endsAtMs - Date.now()) / 1000));
}

const Ctx = createContext<StepTimerCtx | null>(null);

/**
 * One countdown for the whole app. It lives above the navigator so a timer
 * started in cooking mode keeps running (and still fires) after the user
 * leaves that screen, and the recipe screen and cooking mode show the same one.
 */
export function StepTimerProvider({ children }: { children: React.ReactNode }) {
  const [timer, setTimer] = useState<StepTimer | null>(null);
  const [doneLabel, setDoneLabel] = useState<string | null>(null);
  const askedPermissionRef = useRef(false);

  // The effect depends on endsAtMs, not the timer, so the alert and the interval
  // are not set again every second.
  const endsAtMs = timer?.endsAtMs ?? null;
  const label = timer?.label ?? '';

  useEffect(() => {
    if (endsAtMs === null) return;
    void scheduleTimerNotification(label, endsAtMs);
    const handle = setInterval(() => {
      const remainingSeconds = secondsLeft(endsAtMs);
      if (remainingSeconds === 0) {
        clearInterval(handle);
        setTimer(null);
        setDoneLabel(label);
        return;
      }
      setTimer((current) =>
        current && current.remainingSeconds !== remainingSeconds
          ? { ...current, remainingSeconds }
          : current
      );
    }, 250);
    return () => {
      clearInterval(handle);
      // Paused, stopped or replaced. A timer that ran out keeps its alert.
      if (Date.now() < endsAtMs) void cancelTimerNotification();
    };
  }, [endsAtMs, label]);

  const start = useCallback((stepId: string, nextLabel: string, seconds: number) => {
    if (!askedPermissionRef.current) {
      askedPermissionRef.current = true;
      void ensureTimerNotificationPermission();
    }
    setTimer({
      stepId,
      label: nextLabel,
      totalSeconds: seconds,
      remainingSeconds: seconds,
      isPaused: false,
      endsAtMs: Date.now() + seconds * 1000,
    });
  }, []);

  const togglePause = useCallback(() => {
    setTimer((current) => {
      if (!current) return current;
      if (current.endsAtMs === null) {
        return {
          ...current,
          isPaused: false,
          endsAtMs: Date.now() + current.remainingSeconds * 1000,
        };
      }
      return {
        ...current,
        remainingSeconds: secondsLeft(current.endsAtMs),
        isPaused: true,
        endsAtMs: null,
      };
    });
  }, []);

  const stop = useCallback(() => setTimer(null), []);

  const value = useMemo(
    () => ({ timer, start, togglePause, stop }),
    [timer, start, togglePause, stop]
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <AppDialog
        visible={doneLabel !== null}
        title="Timer done"
        message={`${doneLabel ?? ''} finished.`}
        onClose={() => setDoneLabel(null)}
      />
    </Ctx.Provider>
  );
}

export function useStepTimer(): StepTimerCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useStepTimer outside StepTimerProvider');
  return ctx;
}
