import type { CollectionRow, CollectionType } from '../types.js';
import { fieldState } from '../validation/field-state.js';
import { fieldTypesOk } from '../validation/fields.js';
import { resolveEnvelopeAddress } from '../validation/envelope-address.js';
import { normaliseSlug, validName } from '../validation/text.js';
import { parseTokenStandard } from '../validation/token-standard.js';
import { parseMax } from '../validation/numeric.js';
import { BOUND_SUPPLY_CAP } from '../constants.js';
import { replayHistory } from '../retroactive.js';
import validateAddress from '../validation/address.js';
import * as collectionsRepo from '../repository/collections.js';
import {
  accept,
  badUri,
  reject,
  stored,
  type HandlerContext,
  type OpInfo,
  type Outcome,
} from './common.js';

const FIELDS = [
  'slug',
  'name',
  'description',
  'image',
  'url',
  'type',
  'updater',
  'frozen',
  'creator',
  'ext',
] as const;

const TYPES: readonly string[] = ['public', 'encrypted', 'bound'];

export async function handleCollection(h: HandlerContext): Promise<Outcome> {
  const { envelope } = h;
  const info: OpInfo = { op: 'collection' };

  if (!fieldTypesOk(envelope, FIELDS)) return reject('invalid_field', info);
  if (fieldState(envelope, 'slug') === 'absent') return reject('missing_field', info);

  const slug = normaliseSlug(envelope.slug as string);
  if (slug === null) return reject('invalid_slug', info);
  info.collection = slug;

  const existing = await collectionsRepo.findBySlug(h.tx, slug);
  return existing ? update(h, info, existing) : create(h, info, slug);
}

async function create(h: HandlerContext, info: OpInfo, slug: string): Promise<Outcome> {
  const { envelope, signer } = h;

  if (fieldState(envelope, 'name') === 'absent') return reject('missing_field', info);
  const name = envelope.name as string;
  if (!validName(name)) return reject('invalid_field', info);

  if (fieldState(envelope, 'type') === 'absent') return reject('missing_field', info);
  const type = envelope.type as string;
  if (!TYPES.includes(type)) return reject('invalid_op', info);

  let max: bigint;
  let tokenStandard: string | null = null;
  if (type === 'bound') {
    const token = await resolveBoundToken(h, info);
    if ('outcome' in token) return token.outcome;
    max = token.totalSupply;
    tokenStandard = token.standard;
  } else {
    if (fieldState(envelope, 'max') === 'absent') return reject('missing_field', info);
    const parsed = parseMax(envelope.max);
    if (parsed === null) return reject('invalid_field', info);
    max = parsed;
  }

  if (fieldState(envelope, 'creator') !== 'absent') {
    const creator = validateAddress(envelope.creator);
    if (creator === null) return reject('invalid_address', info);
    if (creator !== signer) return reject('wrong_sender', info);
  }

  if (badUri(envelope, 'image') || badUri(envelope, 'url')) return reject('invalid_uri', info);

  const updater = await resolveEnvelopeAddress(h.firstBlock, envelope, 'updater', signer, h.height);
  if (updater.state === 'rejected') return reject(updater.reason, info);

  const row: Partial<CollectionRow> = {
    slug,
    name,
    description: stored(envelope, 'description'),
    image: stored(envelope, 'image'),
    url: stored(envelope, 'url'),
    type: type as CollectionType,
    creator: signer,
    updater: updater.state === 'value' ? updater.address : signer,
    max_supply: max.toString(),
    minted: '0',
    token_standard: tokenStandard,
    frozen: envelope.frozen === true,
    ext: stored(envelope, 'ext'),
    deploy_height: h.height.toString(),
    deploy_block_hash: h.event.hash,
  };
  await collectionsRepo.insert(h.tx, row);

  if (tokenStandard !== null) {
    await replayHistory(h.tx, slug, max, h.tokenHistory(tokenStandard, h.event.accountBlockId));
    h.registerBound(tokenStandard, slug);
  }
  return accept(info);
}

type BoundToken = { standard: string; totalSupply: bigint } | { outcome: Outcome };

/**
 * Check that the signer may register a bound collection for `token_standard`.
 * Everything comes from the token's IssueToken call and its receive, which
 * are immutable, so the answer does not depend on when the op is replayed.
 */
async function resolveBoundToken(h: HandlerContext, info: OpInfo): Promise<BoundToken> {
  const { envelope } = h;
  const refuse = (reason: Parameters<typeof reject>[0]): BoundToken => ({
    outcome: reject(reason, info),
  });

  if (fieldState(envelope, 'max') !== 'absent') return refuse('invalid_field');
  if (!fieldTypesOk(envelope, ['token_standard'])) return refuse('invalid_field');
  if (fieldState(envelope, 'token_standard') === 'absent') return refuse('missing_field');

  const standard = parseTokenStandard(envelope.token_standard);
  if (standard === null) return refuse('invalid_field');
  if (await collectionsRepo.findByTokenStandard(h.tx, standard))
    return refuse('token_already_bound');

  const issue = await h.issueCall(standard);
  const eligible =
    issue !== null &&
    issue.receiveStatus === 1 &&
    issue.receiveMomentumHeight !== null &&
    issue.receiveMomentumHeight < h.height &&
    issue.decimals === 0 &&
    !issue.isMintable &&
    issue.totalSupply > 0n;
  if (!eligible) return refuse('token_not_eligible');
  if (issue.issuer !== h.signer) return refuse('not_token_issuer');
  if (issue.totalSupply > BOUND_SUPPLY_CAP) return refuse('bound_supply_too_large');

  return { standard, totalSupply: issue.totalSupply };
}

async function update(h: HandlerContext, info: OpInfo, existing: CollectionRow): Promise<Outcome> {
  const { envelope, signer } = h;

  if (existing.frozen) return reject('collection_frozen', info);
  if (signer !== existing.updater) return reject('wrong_updater', info);

  if (fieldState(envelope, 'type') !== 'absent' && envelope.type !== existing.type) {
    return reject('immutable_field_changed', info);
  }
  if (fieldState(envelope, 'name') !== 'absent' && envelope.name !== existing.name) {
    return reject('immutable_field_changed', info);
  }
  if (existing.type === 'bound') {
    if (!fieldTypesOk(envelope, ['token_standard'])) return reject('invalid_field', info);
    if (fieldState(envelope, 'token_standard') !== 'absent') {
      const standard = parseTokenStandard(envelope.token_standard);
      if (standard === null) return reject('invalid_field', info);
      if (standard !== existing.token_standard) return reject('immutable_field_changed', info);
    }
  } else if (fieldState(envelope, 'max') !== 'absent') {
    const max = parseMax(envelope.max);
    if (max === null) return reject('invalid_field', info);
    if (max.toString() !== existing.max_supply) return reject('immutable_field_changed', info);
  }
  if (fieldState(envelope, 'creator') !== 'absent') {
    const creator = validateAddress(envelope.creator);
    if (creator === null) return reject('invalid_address', info);
    if (creator !== existing.creator) return reject('immutable_field_changed', info);
  }

  if (badUri(envelope, 'image') || badUri(envelope, 'url')) return reject('invalid_uri', info);

  const updater = await resolveEnvelopeAddress(h.firstBlock, envelope, 'updater', signer, h.height);
  if (updater.state === 'rejected') return reject(updater.reason, info);

  const changes: Partial<CollectionRow> = {
    updated_height: h.height.toString(),
    updated_block_hash: h.event.hash,
  };
  for (const key of ['description', 'image', 'url', 'ext'] as const) {
    if (fieldState(envelope, key) !== 'absent') changes[key] = stored(envelope, key);
  }
  if (updater.state === 'value') changes.updater = updater.address;
  if (envelope.frozen === true) changes.frozen = true;

  await collectionsRepo.update(h.tx, existing.slug, changes);
  return accept(info);
}
