export type FieldType = 'string' | 'boolean' | 'max' | 'object';

const FIELD_TYPES: Readonly<Record<string, FieldType>> = {
  p: 'string',
  op: 'string',
  slug: 'string',
  collection: 'string',
  id: 'string',
  name: 'string',
  description: 'string',
  image: 'string',
  url: 'string',
  type: 'string',
  updater: 'string',
  recipient: 'string',
  creator: 'string',
  token_standard: 'string',
  enc: 'string',
  payload: 'string',
  frozen: 'boolean',
  max: 'max',
  ext: 'object',
};

const NULLABLE = new Set(['description', 'image', 'url', 'ext']);

/**
 * True when `value` has the type the protocol gives `key`. Only
 * `description`, `image`, `url` and `ext` accept `null`. A key outside the
 * table has no type and passes.
 */
export function fieldTypeOk(key: string, value: unknown): boolean {
  if (!Object.hasOwn(FIELD_TYPES, key)) return true;
  if (value === null) return NULLABLE.has(key);

  switch (FIELD_TYPES[key]) {
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return typeof value === 'object' && !Array.isArray(value);
    case 'max':
      return (
        (typeof value === 'number' && Number.isInteger(value)) ||
        (typeof value === 'string' && /^[1-9][0-9]*$/.test(value))
      );
  }
}

/** True when every present key in `keys` has its protocol type. */
export function fieldTypesOk(envelope: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => !Object.hasOwn(envelope, key) || fieldTypeOk(key, envelope[key]));
}
