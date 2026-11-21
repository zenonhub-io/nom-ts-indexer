export type CollectionType = 'public' | 'encrypted' | 'bound';
export type EncType = 'box_seal';
export type OpStatus = 'accepted' | 'rejected';

/** Advisory reasons recorded with a rejected op. Only the verdict is consensus. */
export type RejectReason =
  | 'invalid_json'
  | 'invalid_field'
  | 'invalid_slug'
  | 'invalid_op'
  | 'invalid_enc'
  | 'invalid_base64'
  | 'invalid_uri'
  | 'invalid_ext'
  | 'invalid_address'
  | 'inactive_address'
  | 'bad_id_format'
  | 'id_not_found'
  | 'missing_field'
  | 'duplicate_key'
  | 'collection_not_found'
  | 'collection_frozen'
  | 'frozen'
  | 'wrong_sender'
  | 'wrong_updater'
  | 'encrypted_immutable'
  | 'supply_exceeded'
  | 'immutable_field_changed'
  | 'token_not_eligible'
  | 'token_already_bound'
  | 'not_token_issuer'
  | 'bound_supply_too_large'
  | 'before_activation';

/** Columns that hold a bigint come back from Postgres as strings. */
export interface CollectionRow {
  seq: string;
  slug: string;
  name: string;
  description: string | null;
  image: string | null;
  url: string | null;
  type: CollectionType;
  creator: string;
  updater: string;
  max_supply: string;
  minted: string;
  token_standard: string | null;
  slot_count: string;
  frozen: boolean;
  ext: unknown;
  deploy_height: string | null;
  deploy_block_hash: string | null;
  updated_height: string | null;
  updated_block_hash: string | null;
}

export interface InscriptionRow {
  seq: string;
  inscription_id: string;
  collection: string;
  number: string;
  name: string | null;
  image: string | null;
  enc: EncType | null;
  payload: string | null;
  creator: string;
  /** `null` for an encrypted inscription, which is never updated. */
  updater: string | null;
  owner: string | null;
  version: string;
  frozen: boolean;
  ext: unknown;
  inscribe_height: string | null;
  inscribe_block_hash: string | null;
  updated_height: string | null;
  updated_block_hash: string | null;
}

export interface BoundHoldingRow {
  collection: string;
  slot_id: string;
  owner: string;
  acquired_height: string;
  acquired_block_hash: string;
}

export interface OpRow {
  seq: string;
  block_hash: string;
  momentum_height: string;
  from_address: string;
  to_address: string;
  op: string | null;
  collection: string | null;
  inscription_id: string | null;
  status: OpStatus;
  reason: RejectReason | null;
  version: string | null;
}

export interface StateRow {
  id: number;
  cursor_height: string;
  cursor_block_id: string;
  cursor_block_hash: string | null;
  protocol_version: number;
}

export interface Zrc321Envelope {
  p: string;
  op?: unknown;
  [key: string]: unknown;
}
