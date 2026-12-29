/** Narrows to a plain object. Arrays and null are also typeof 'object'. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
