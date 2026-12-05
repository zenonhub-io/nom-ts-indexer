import type { Knex } from 'knex';
import type { InscriptionRow } from '../types.js';

export async function findById(db: Knex, id: string): Promise<InscriptionRow | undefined> {
  return db('zrc321_inscriptions').where({ inscription_id: id }).first();
}

export async function insert(db: Knex, row: Partial<InscriptionRow>): Promise<void> {
  await db('zrc321_inscriptions').insert(row);
}

export async function update(
  db: Knex,
  id: string,
  updates: Partial<InscriptionRow>,
): Promise<void> {
  await db('zrc321_inscriptions').where({ inscription_id: id }).update(updates);
}
