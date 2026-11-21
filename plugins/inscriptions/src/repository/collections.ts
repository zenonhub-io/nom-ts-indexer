import type { Knex } from 'knex';
import type { CollectionRow } from '../types.js';

export async function findBySlug(db: Knex, slug: string): Promise<CollectionRow | undefined> {
  return db('zrc321_collections').where({ slug }).first();
}

export async function insert(db: Knex, row: Partial<CollectionRow>): Promise<void> {
  await db('zrc321_collections').insert(row);
}

export async function update(
  db: Knex,
  slug: string,
  updates: Partial<CollectionRow>,
): Promise<void> {
  await db('zrc321_collections').where({ slug }).update(updates);
}

export async function incrementMinted(db: Knex, slug: string): Promise<void> {
  await db('zrc321_collections').where({ slug }).increment('minted', 1);
}

export async function findByTokenStandard(
  db: Knex,
  tokenStandard: string,
): Promise<CollectionRow | undefined> {
  return db('zrc321_collections').where({ token_standard: tokenStandard }).first();
}

/** Token standard and slug of every bound collection. */
export async function boundTokens(db: Knex): Promise<{ token_standard: string; slug: string }[]> {
  return db('zrc321_collections').whereNotNull('token_standard').select('token_standard', 'slug');
}
