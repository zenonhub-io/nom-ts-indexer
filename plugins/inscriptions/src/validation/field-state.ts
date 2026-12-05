export type FieldState = 'absent' | 'null' | 'value';

/** Own keys only: an inherited name such as `constructor` is absent. */
export function fieldState(obj: Record<string, unknown>, key: string): FieldState {
  if (!Object.hasOwn(obj, key)) return 'absent';
  if (obj[key] === null) return 'null';
  return 'value';
}
