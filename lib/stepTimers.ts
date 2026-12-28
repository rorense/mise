import { parseQuantityValue, spellOutFractions } from '@/domain/quantity';

export type StepTimerPreset = {
  key: string;
  label: string;
  seconds: number;
};

export type StepDuration = {
  /** Equal to `max` unless the text gives a range, such as "10-15 min". */
  min: number;
  max: number;
  unit: 'h' | 'm' | 's';
};

const SECONDS_PER_UNIT = { h: 3600, m: 60, s: 1 };

// 10, 1.5, .5, 1/2, 1 1/2 and "1 and 1/2".
const AMOUNT = String.raw`(?:\d+(?:\.\d+|\/\d+|(?:\s+|-|\s+and\s+)\d+\/\d+)?|\.\d+)`;
const DURATION_RE = new RegExp(
  String.raw`(${AMOUNT})(?:\s*(?:[-–—]|to)\s*(${AMOUNT}))?\s*(h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b`,
  'g'
);

/** Every length of time a step mentions, in its own unit. */
export function findDurations(instruction: string): StepDuration[] {
  const durations: StepDuration[] = [];
  for (const match of spellOutFractions(instruction.toLowerCase()).matchAll(DURATION_RE)) {
    const max = parseQuantityValue(match[2] ?? match[1]);
    const min = parseQuantityValue(match[1]);
    if (!min || !max) continue;
    durations.push({ min, max, unit: match[3][0] as StepDuration['unit'] });
  }
  return durations;
}

/** "45s", "90m", or "1h 30m" when the text says 1.5 hours. */
function timerLabel(amount: number, unit: StepDuration['unit']): string {
  const whole = Math.floor(amount);
  const rest = Math.round((amount - whole) * 60);
  if (unit === 's' || rest === 0) return `${Math.round(amount)}${unit}`;
  const restLabel = `${rest}${unit === 'h' ? 'm' : 's'}`;
  return whole > 0 ? `${whole}${unit} ${restLabel}` : restLabel;
}

/** A range starts its timer at the longer time. */
export function extractStepTimerPresets(instruction: string): StepTimerPreset[] {
  const presets = new Map<number, StepTimerPreset>();
  for (const { max, unit } of findDurations(instruction)) {
    const seconds = Math.round(max * SECONDS_PER_UNIT[unit]);
    if (seconds > 0 && !presets.has(seconds)) {
      presets.set(seconds, { key: String(seconds), label: timerLabel(max, unit), seconds });
    }
  }
  return [...presets.values()].slice(0, 3);
}

export function formatTimerRemaining(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
