import type { Knex } from 'knex';
import type { IndexedAccountBlockEvent } from '../../../../src/plugins/types.js';
import type { RejectReason, Zrc321Envelope } from '../types.js';
import type { FirstBlockLookup } from '../validation/envelope-address.js';
import type { HistoryRow, IssueCall } from '../chain.js';
import { fieldState } from '../validation/field-state.js';
import { validUri } from '../validation/uri.js';

export interface HandlerContext {
  tx: Knex.Transaction;
  event: IndexedAccountBlockEvent;
  envelope: Zrc321Envelope;
  signer: string;
  height: bigint;
  firstBlock: FirstBlockLookup;
  issueCall: (tokenStandard: string) => Promise<IssueCall | null>;
  tokenHistory: (tokenStandard: string, upToBlockId: number) => AsyncIterable<HistoryRow>;
  /** Called with a newly registered bound token; takes effect after the commit. */
  registerBound: (tokenStandard: string, slug: string) => void;
}

export type OpName = 'collection' | 'inscribe' | 'transfer';

export interface OpInfo {
  op?: OpName;
  collection?: string;
  inscriptionId?: string;
  version?: string;
}

export type Outcome =
  | ({ status: 'accepted' } & OpInfo)
  | ({ status: 'rejected'; reason: RejectReason } & OpInfo);

export function accept(info: OpInfo): Outcome {
  return { status: 'accepted', ...info };
}

export function reject(reason: RejectReason, info: OpInfo): Outcome {
  return { status: 'rejected', reason, ...info };
}

/**
 * True when the key is present with a value that is not a valid URI.
 * `null` clears the field and is valid.
 */
export function badUri(envelope: Zrc321Envelope, key: 'image' | 'url'): boolean {
  return fieldState(envelope, key) === 'value' && !validUri(envelope[key]);
}

/** Stored form of a nullable field: absent and `null` store SQL NULL. */
export function stored<T>(envelope: Zrc321Envelope, key: string): T | null {
  return fieldState(envelope, key) === 'value' ? (envelope[key] as T) : null;
}
