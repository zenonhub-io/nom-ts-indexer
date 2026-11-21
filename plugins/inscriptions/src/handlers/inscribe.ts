import type { CollectionRow, InscriptionRow } from '../types.js';
import { fieldState } from '../validation/field-state.js';
import { fieldTypesOk } from '../validation/fields.js';
import { resolveEnvelopeAddress } from '../validation/envelope-address.js';
import { normaliseSlug, validName } from '../validation/text.js';
import { validIdFormat } from '../validation/id.js';
import { validatePayload } from '../envelope/validate.js';
import validateAddress from '../validation/address.js';
import { moveItems, replaceTraits } from '../read-model.js';
import * as collectionsRepo from '../repository/collections.js';
import * as inscriptionsRepo from '../repository/inscriptions.js';
import {
  accept,
  badUri,
  reject,
  stored,
  type HandlerContext,
  type OpInfo,
  type Outcome,
} from './common.js';

const COMMON_FIELDS = ['collection', 'id', 'updater', 'frozen', 'creator'] as const;
const PUBLIC_FIELDS = [...COMMON_FIELDS, 'name', 'image', 'ext'] as const;
const ENCRYPTED_FIELDS = ['collection', 'id', 'creator', 'enc', 'payload'] as const;

export async function handleInscribe(h: HandlerContext): Promise<Outcome> {
  const { envelope } = h;
  const info: OpInfo = { op: 'inscribe' };

  if (!fieldTypesOk(envelope, ['collection', 'id'])) return reject('invalid_field', info);
  if (fieldState(envelope, 'collection') === 'absent') return reject('missing_field', info);

  const slug = normaliseSlug(envelope.collection as string);
  if (slug === null) return reject('invalid_slug', info);
  info.collection = slug;

  const collection = await collectionsRepo.findBySlug(h.tx, slug);
  if (!collection) return reject('collection_not_found', info);

  const fields = collection.type === 'encrypted' ? ENCRYPTED_FIELDS : PUBLIC_FIELDS;
  if (!fieldTypesOk(envelope, fields)) return reject('invalid_field', info);

  return fieldState(envelope, 'id') === 'absent'
    ? create(h, info, collection)
    : update(h, info, collection);
}

async function create(
  h: HandlerContext,
  info: OpInfo,
  collection: CollectionRow,
): Promise<Outcome> {
  const { envelope, signer } = h;

  const bound = collection.type === 'bound';
  if (!bound && !fieldTypesOk(envelope, ['recipient'])) return reject('invalid_field', info);
  if (collection.frozen) return reject('collection_frozen', info);
  if (signer !== collection.updater) return reject('wrong_updater', info);

  const minted = BigInt(collection.minted);
  if (minted >= BigInt(collection.max_supply)) return reject('supply_exceeded', info);

  if (fieldState(envelope, 'creator') !== 'absent') {
    const creator = validateAddress(envelope.creator);
    if (creator === null) return reject('invalid_address', info);
    if (creator !== signer) return reject('wrong_sender', info);
  }

  const row: Partial<InscriptionRow> = {};
  if (collection.type !== 'encrypted') {
    if (fieldState(envelope, 'name') === 'absent') return reject('missing_field', info);
    if (!validName(envelope.name as string)) return reject('invalid_field', info);
    if (badUri(envelope, 'image')) return reject('invalid_uri', info);
    row.name = envelope.name as string;
    row.image = stored(envelope, 'image');
    row.ext = stored(envelope, 'ext');
  } else {
    if (fieldState(envelope, 'enc') === 'absent') return reject('missing_field', info);
    if (fieldState(envelope, 'payload') === 'absent') return reject('missing_field', info);
    if (envelope.enc !== 'box_seal') return reject('invalid_enc', info);
    if (!validatePayload(envelope.payload)) return reject('invalid_base64', info);
    row.enc = 'box_seal';
    row.payload = envelope.payload as string;
  }

  // An encrypted inscription is never updated, so it has no updater and no freeze flag
  const encrypted = collection.type === 'encrypted';
  const updater = encrypted
    ? ({ state: 'absent' } as const)
    : await resolveEnvelopeAddress(h.firstBlock, envelope, 'updater', signer, h.height);
  if (updater.state === 'rejected') return reject(updater.reason, info);
  // A bound inscription belongs to whoever holds its slot, so recipient is not read
  const recipient = bound
    ? ({ state: 'absent' } as const)
    : await resolveEnvelopeAddress(h.firstBlock, envelope, 'recipient', signer, h.height);
  if (recipient.state === 'rejected') return reject(recipient.reason, info);

  const number = minted + 1n;
  const id = `${collection.slug}-${number}`;
  const owner = bound
    ? await holderOfSlot(h, collection.slug, number)
    : recipient.state === 'value'
      ? recipient.address
      : signer;
  await inscriptionsRepo.insert(h.tx, {
    ...row,
    inscription_id: id,
    collection: collection.slug,
    number: number.toString(),
    creator: signer,
    updater: encrypted ? null : updater.state === 'value' ? updater.address : signer,
    owner,
    version: '0',
    frozen: !encrypted && envelope.frozen === true,
    inscribe_height: h.height.toString(),
    inscribe_block_hash: h.event.hash,
  });
  await collectionsRepo.incrementMinted(h.tx, collection.slug);
  if (owner !== null) await moveItems(h.tx, collection.slug, null, owner, 1);
  if (row.ext !== undefined && row.ext !== null) {
    await replaceTraits(h.tx, collection.slug, number, row.ext);
  }

  return accept({ ...info, inscriptionId: id, version: '0' });
}

async function update(
  h: HandlerContext,
  info: OpInfo,
  collection: CollectionRow,
): Promise<Outcome> {
  const { envelope, signer } = h;

  const parsed = validIdFormat(envelope.id as string, collection.slug);
  if (!parsed) return reject('bad_id_format', info);

  const id = `${parsed.slug}-${parsed.number}`;
  info.inscriptionId = id;
  const inscription = await inscriptionsRepo.findById(h.tx, id);
  if (!inscription) return reject('id_not_found', info);
  if (collection.type === 'encrypted') return reject('encrypted_immutable', info);
  if (inscription.frozen) return reject('frozen', info);
  if (signer !== inscription.updater) return reject('wrong_updater', info);

  if (fieldState(envelope, 'creator') !== 'absent') {
    const creator = validateAddress(envelope.creator);
    if (creator === null) return reject('invalid_address', info);
    if (creator !== inscription.creator) return reject('immutable_field_changed', info);
  }

  const changes: Partial<InscriptionRow> = {};
  if (fieldState(envelope, 'name') !== 'absent') {
    if (!validName(envelope.name as string)) return reject('invalid_field', info);
    changes.name = envelope.name as string;
  }
  if (badUri(envelope, 'image')) return reject('invalid_uri', info);
  for (const key of ['image', 'ext'] as const) {
    if (fieldState(envelope, key) !== 'absent') changes[key] = stored(envelope, key);
  }

  const updater = await resolveEnvelopeAddress(h.firstBlock, envelope, 'updater', signer, h.height);
  if (updater.state === 'rejected') return reject(updater.reason, info);
  if (updater.state === 'value') changes.updater = updater.address;
  if (envelope.frozen === true) changes.frozen = true;

  const version = (BigInt(inscription.version) + 1n).toString();
  await inscriptionsRepo.update(h.tx, id, {
    ...changes,
    version,
    updated_height: h.height.toString(),
    updated_block_hash: h.event.hash,
  });
  if (fieldState(envelope, 'ext') !== 'absent') {
    await replaceTraits(h.tx, collection.slug, parsed.number, changes.ext ?? null);
  }
  return accept({ ...info, version });
}

/** The current holder of a bound collection's slot, or `null` when the slot does not exist yet. */
async function holderOfSlot(h: HandlerContext, slug: string, slot: bigint): Promise<string | null> {
  const holding = await h
    .tx('zrc321_bound_holdings')
    .where({ collection: slug, slot_id: slot.toString() })
    .select('owner')
    .first();
  return holding ? holding.owner : null;
}
