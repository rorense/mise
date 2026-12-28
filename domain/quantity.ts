const FRACTION_CHARACTERS: Record<string, string> = {
  '½': '1/2',
  '⅓': '1/3',
  '⅔': '2/3',
  '¼': '1/4',
  '¾': '3/4',
  '⅛': '1/8',
  '⅜': '3/8',
  '⅝': '5/8',
  '⅞': '7/8',
};

/** Turns "1½" into "1 1/2". */
export function spellOutFractions(text: string): string {
  return text
    .replace(/[½⅓⅔¼¾⅛⅜⅝⅞]/g, (character) => ` ${FRACTION_CHARACTERS[character]}`)
    .replace(/⁄/g, '/');
}

/** Reads the amount a value starts with: 2, "1.5", "1/2 cup", "1 ½ tsp". */
export function parseQuantityValue(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw !== 'string') return null;
  const value = spellOutFractions(raw).trim();
  // Also "1-1/2 cups" and "2 and 1/4 cups".
  const fraction = value.match(/^(?:(\d+)(?:[\s-]+|\s+and\s+))?(\d+)\s*\/\s*(\d+)/);
  if (fraction) {
    const [, whole = '0', numerator, denominator] = fraction;
    if (Number(denominator) === 0) return null;
    return Number(whole) + Number(numerator) / Number(denominator);
  }
  const decimal = value.match(/^(?:\d+(?:\.\d+)?|\.\d+)/);
  return decimal ? Number(decimal[0]) : null;
}
