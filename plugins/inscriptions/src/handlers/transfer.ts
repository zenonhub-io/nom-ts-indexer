import { fieldState } from '../validation/field-state.js';
import { fieldTypesOk } from '../validation/fields.js';
import { asciiLower } from '../validation/text.js';
import { MAX_ID_LENGTH } from '../constants.js';
import { moveItems } from '../read-model.js';
import * as collectionsRepo from '../repository/collections.js';
import * as inscriptionsRepo from '../repository/inscriptions.js';
import { accept, reject, type HandlerContext, type OpInfo, type Outcome } from './common.js';

export async function handleTransfer(h: HandlerContext): Promise<Outcome> {
  const { envelope } = h;
  const info: OpInfo = { op: 'transfer' };

  if (!fieldTypesOk(envelope, ['id'])) return reject('invalid_field', info);
  if (fieldState(envelope, 'id') === 'absent') return reject('missing_field', info);

  const id = asciiLower(envelope.id as string);
  if (id.length > MAX_ID_LENGTH) return reject('bad_id_format', info);

  const inscription = await inscriptionsRepo.findById(h.tx, id);
  if (!inscription) return reject('id_not_found', info);
  info.inscriptionId = id;
  info.collection = inscription.collection;

  const collection = await collectionsRepo.findBySlug(h.tx, inscription.collection);
  if (!collection) throw new Error(`collection ${inscription.collection} is missing`);

  // Encrypted ownership is fixed at create. Bound ownership follows the token.
  if (collection.type !== 'public') return reject('invalid_op', info);
  if (h.signer !== inscription.owner) return reject('wrong_sender', info);

  await inscriptionsRepo.update(h.tx, id, { owner: h.event.toAddress });
  await moveItems(h.tx, collection.slug, inscription.owner, h.event.toAddress, 1);
  return accept(info);
}
