export function validExt(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === 'object' && !Array.isArray(value)) return true;
  return false;
}
