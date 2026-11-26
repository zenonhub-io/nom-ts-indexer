import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Knex } from 'knex';
import { AccountBlock, Hash, Momentum, TOKEN_ADDRESS, TokenContract } from 'znn-typescript-sdk';
import type {
  IndexedAccountBlockEvent,
  IndexedMomentumEvent,
} from '../../../../src/plugins/types.js';
import { insertAccountBlock } from '../../../../src/actions/indexer/insert-account-block.js';
import { insertMomentum } from '../../../../src/actions/indexer/insert-momentum.js';
import { syncContractMethods } from '../../../../src/database/contract-methods.js';
import { seedGenesisAccounts } from '../../../../src/database/seeders/genesis/accounts-seeder.js';
import { ztsFromHash } from '../../../../src/helpers/zts-from-hash.js';
import { accountRegistry } from '../../../../src/services/registries/account-registry.js';
import { contractRegistry } from '../../../../src/services/registries/contract-registry.js';
import { tokenRegistry } from '../../../../src/services/registries/token-registry.js';
import { resetPlugin } from '../../src/reset.js';

const require = createRequire(import.meta.url);
const migrations = [require('../../migrations/20261126000001_balances_init.cjs')] as {
  up(knex: Knex): Promise<void>;
}[];

export const ZNN = 'zts1znnxxxxxxxxxxxxx9z4ulx';
export const QSR = 'zts1qsrxxxxxxxxxxxxxmrhjll';
export const TOKEN_CONTRACT = TOKEN_ADDRESS.toString();
export const ALICE = 'z1qrrj2jrdy7w9q43760ur9c23a0lz5sa5mhc6tw';
export const BOB = 'z1qzu7lpzeav0qv0jsxd85vf8k9vnpc0vgf4493y';
export const CAROL = 'z1qqcam4ycu0ta8333hx38r5j2z3ry9jjfxkc7t5';
export const DAVE = 'z1qpeet8dcjg0m6x6m3tg437wnc42aa2nez2fzth';

const ZERO_ADDRESS = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f';
const ZERO_HASH = '0'.repeat(64);

const USER_SEND = 2;
const USER_RECEIVE = 3;
const CONTRACT_SEND = 4;
const CONTRACT_RECEIVE = 5;

/** 2022-01-01T00:00:00Z, the first scripted UTC day. */
export const DAY_1 = 1640995200;
export const DAY_2 = DAY_1 + 86400;
export const DAY_3 = DAY_2 + 86400;

export const hashOf = (label: string): string => createHash('sha256').update(label).digest('hex');

export async function createPluginTables(db: Knex): Promise<void> {
  const exists = await db.raw("SELECT to_regclass('balances_daily') AS name");
  if (exists.rows[0].name !== null) return;
  for (const migration of migrations) await migration.up(db);
}

/** Empty the core rows the harness writes, the plugin's tables and the core caches. */
export async function clearAll(db: Knex): Promise<void> {
  await db.raw(
    'TRUNCATE nom_account_block_data, nom_account_blocks, nom_momentums, nom_tokens, nom_accounts RESTART IDENTITY CASCADE',
  );
  await db('indexer_plugin_state').delete();
  await db('indexer_state').delete();
  await resetPlugin(db);
  accountRegistry.clear();
  tokenRegistry.clear();
}

/**
 * Write what the core holds before momentum 2: the contract methods, the
 * ZNN and QSR tokens, and the genesis balances through the core seeder.
 * The seeder reads `src/database/knex.js`, which the calling test mocks.
 */
export async function seedCore(db: Knex): Promise<void> {
  await syncContractMethods(db);
  const [owner] = await db('nom_accounts')
    .insert({ address: ZERO_ADDRESS })
    .onConflict('address')
    .merge()
    .returning('id');
  for (const [standard, symbol] of [
    [ZNN, 'ZNN'],
    [QSR, 'QSR'],
  ]) {
    await db('nom_tokens').insert({
      name: symbol,
      symbol,
      domain: 'zenon.network',
      decimals: 8,
      owner_id: owner.id,
      token_standard: standard,
    });
  }
  await seedGenesisAccounts();
  await contractRegistry.load();
}

export interface ScriptedBlock {
  /** Names the block, so a receive can pair with it and the hash is stable. */
  label: string;
  type: number;
  from: string;
  to: string;
  token?: string;
  amount?: string;
  data?: Buffer;
  /** The label of the send a receive pairs with. */
  pairs?: string;
}

export interface ScriptedMomentum {
  momentum: IndexedMomentumEvent;
  events: IndexedAccountBlockEvent[];
}

/** Inserts momentums and blocks through the core's insert actions, as the indexer does. */
export class ScriptedChain {
  private readonly chainHeights = new Map<string, number>();

  constructor(private readonly db: Knex) {}

  async momentum(
    height: number,
    timestamp: number,
    blocks: ScriptedBlock[],
  ): Promise<ScriptedMomentum> {
    const hash = hashOf(`momentum ${height}`);
    return this.db.transaction(async (tx) => {
      const momentum = await insertMomentum(
        tx,
        Momentum.fromJson({
          version: 1,
          chainIdentifier: 69,
          hash,
          previousHash: ZERO_HASH,
          height,
          timestamp,
          data: '',
          content: [],
          changesHash: ZERO_HASH,
          publicKey: '',
          signature: '',
          producer: ZERO_ADDRESS,
        } as never),
      );
      const events: IndexedAccountBlockEvent[] = [];
      for (const block of blocks) {
        const event = await insertAccountBlock(
          tx,
          this.accountBlock(block, hash, height, timestamp),
          momentum,
        );
        if (event) events.push(event);
      }
      return { momentum, events };
    });
  }

  private accountBlock(
    block: ScriptedBlock,
    momentumHash: string,
    momentumHeight: number,
    timestamp: number,
  ): AccountBlock {
    const height = (this.chainHeights.get(block.from) ?? 0) + 1;
    this.chainHeights.set(block.from, height);
    const standard = block.token ?? ZNN;
    const result = AccountBlock.fromJson({
      version: 1,
      chainIdentifier: 69,
      blockType: block.type,
      hash: hashOf(block.label),
      previousHash: ZERO_HASH,
      height,
      momentumAcknowledged: { hash: momentumHash, height: momentumHeight },
      address: block.from,
      toAddress: block.to,
      amount: block.amount ?? '0',
      tokenStandard: standard,
      fromBlockHash: ZERO_HASH,
      data: block.data && block.data.length > 0 ? block.data.toString('base64') : null,
      fusedPlasma: 0,
      difficulty: 0,
      nonce: '',
      publicKey: null,
      signature: null,
      token: {
        name: 'Token',
        symbol: 'TKN',
        domain: 'zenon.network',
        totalSupply: '0',
        maxSupply: '0',
        decimals: 8,
        owner: ZERO_ADDRESS,
        tokenStandard: standard,
        isBurnable: true,
        isMintable: true,
        isUtility: false,
      },
      descendantBlocks: [],
      basePlasma: 0,
      usedPlasma: 0,
      changesHash: ZERO_HASH,
      confirmationDetail: {
        numConfirmations: 1,
        momentumHeight,
        momentumHash,
        momentumTimestamp: timestamp,
      },
      pairedAccountBlock: null,
    } as never);
    if (block.pairs) {
      result.pairedAccountBlock = { hash: Hash.parse(hashOf(block.pairs)) } as never;
    }
    return result;
  }
}

/** The 8-byte status a contract receive carries: 1 succeeded, 2 failed. */
const status = (code: number): Buffer => {
  const data = Buffer.alloc(8);
  data.writeBigUInt64BE(BigInt(code));
  return data;
};

const call = (name: string, values: unknown[]): Buffer =>
  Buffer.from(TokenContract.encodeCall(name, values).replace(/^0x/, ''), 'hex');

export const ISSUED_SUPPLY = '5000';
export const MINTED = '700';
export const BURNED = '200';

/** The token the scripted IssueToken creates. */
export const ISSUED_TOKEN = ztsFromHash(hashOf('issue'));

/**
 * The scripted chain over three UTC days, momentums 2 to 12: a send and
 * its receive, a zero-amount send, an IssueToken call, a Mint, a failed
 * call with its refund, a Burn, and two changes to one pair on one day.
 */
export async function scriptChain(db: Knex): Promise<ScriptedMomentum[]> {
  const chain = new ScriptedChain(db);
  const send = (label: string, from: string, to: string, amount: string, token = ZNN) =>
    ({ label, type: USER_SEND, from, to, token, amount }) satisfies ScriptedBlock;
  const receive = (label: string, account: string, pairs: string, type = USER_RECEIVE) =>
    ({ label, type, from: account, to: account, pairs }) satisfies ScriptedBlock;
  const ownerOfContract = TOKEN_CONTRACT;

  return [
    // Day 1: A pays B twice, so A's ZNN holds one row for the day
    await chain.momentum(2, DAY_1 + 10, [send('pay 1', ALICE, BOB, '100')]),
    await chain.momentum(3, DAY_1 + 20, [
      receive('receive pay 1', BOB, 'pay 1'),
      send('message', BOB, ALICE, '0'),
      send('pay 2', ALICE, BOB, '30'),
    ]),
    // Day 2: IssueToken, Mint and a failed call
    await chain.momentum(4, DAY_2 + 10, [
      receive('receive pay 2', BOB, 'pay 2'),
      receive('receive message', ALICE, 'message'),
      {
        label: 'issue',
        type: USER_SEND,
        from: ALICE,
        to: ownerOfContract,
        token: ZNN,
        amount: '100',
        data: call('IssueToken', [
          'Scripted',
          'SCR',
          'zenon.network',
          ISSUED_SUPPLY,
          '10000',
          8,
          true,
          true,
          false,
        ]),
      },
    ]),
    await chain.momentum(5, DAY_2 + 20, [
      {
        label: 'receive issue',
        type: CONTRACT_RECEIVE,
        from: ownerOfContract,
        to: ownerOfContract,
        pairs: 'issue',
        data: status(1),
      },
      {
        label: 'issued supply',
        type: CONTRACT_SEND,
        from: ownerOfContract,
        to: ALICE,
        token: ISSUED_TOKEN,
        amount: ISSUED_SUPPLY,
      },
    ]),
    await chain.momentum(6, DAY_2 + 30, [
      receive('receive issued supply', ALICE, 'issued supply'),
      {
        label: 'mint',
        type: USER_SEND,
        from: ALICE,
        to: ownerOfContract,
        token: ZNN,
        amount: '0',
        data: call('Mint', [ISSUED_TOKEN, MINTED, DAVE]),
      },
    ]),
    await chain.momentum(7, DAY_2 + 40, [
      {
        label: 'receive mint',
        type: CONTRACT_RECEIVE,
        from: ownerOfContract,
        to: ownerOfContract,
        pairs: 'mint',
        data: status(1),
      },
      {
        label: 'minted supply',
        type: CONTRACT_SEND,
        from: ownerOfContract,
        to: DAVE,
        token: ISSUED_TOKEN,
        amount: MINTED,
      },
    ]),
    await chain.momentum(8, DAY_2 + 50, [
      receive('receive minted supply', DAVE, 'minted supply'),
      {
        label: 'failed call',
        type: USER_SEND,
        from: BOB,
        to: ownerOfContract,
        token: ZNN,
        amount: '50',
        data: call('Burn', []),
      },
    ]),
    await chain.momentum(9, DAY_2 + 60, [
      {
        label: 'receive failed call',
        type: CONTRACT_RECEIVE,
        from: ownerOfContract,
        to: ownerOfContract,
        pairs: 'failed call',
        data: status(2),
      },
      {
        label: 'refund',
        type: CONTRACT_SEND,
        from: ownerOfContract,
        to: BOB,
        token: ZNN,
        amount: '50',
      },
    ]),
    await chain.momentum(10, DAY_2 + 70, [receive('receive refund', BOB, 'refund')]),
    // Day 3: a Burn and a plain payment to a genesis account
    await chain.momentum(11, DAY_3 + 10, [
      {
        label: 'burn',
        type: USER_SEND,
        from: DAVE,
        to: ownerOfContract,
        token: ISSUED_TOKEN,
        amount: BURNED,
        data: call('Burn', []),
      },
      send('pay 3', ALICE, CAROL, '10'),
    ]),
    await chain.momentum(12, DAY_3 + 20, [
      {
        label: 'receive burn',
        type: CONTRACT_RECEIVE,
        from: ownerOfContract,
        to: ownerOfContract,
        pairs: 'burn',
        data: status(1),
      },
      receive('receive pay 3', CAROL, 'pay 3'),
    ]),
  ];
}

/** The last momentum height `scriptChain` writes. */
export const CHAIN_HEIGHT = 12;

/** Mark the core as indexed through `height`, as the indexer does after a momentum. */
export async function setIndexedHeight(db: Knex, height: number): Promise<void> {
  await db('indexer_state').delete();
  await db('indexer_state').insert({ last_indexed_momentum: height, updated_at: new Date() });
}

export interface SnapshotRow {
  address: string;
  token_standard: string;
  day: string;
  balance: string;
}

export interface Snapshot {
  days: SnapshotRow[];
  state: Record<string, unknown>;
}

/** Every `balances_daily` row with address and token standard, in byte order, plus the state row. */
export async function snapshot(db: Knex): Promise<Snapshot> {
  const { rows } = await db.raw(`
    SELECT acc.address, tok.token_standard, to_char(d.day, 'YYYY-MM-DD') AS day, d.balance::text AS balance
    FROM balances_daily d
    JOIN nom_accounts acc ON acc.id = d.account_id
    JOIN nom_tokens tok ON tok.id = d.token_id
    ORDER BY acc.address COLLATE "C", tok.token_standard COLLATE "C", d.day
  `);
  return { days: rows, state: await db('balances_state').where({ id: 1 }).first() };
}

export interface ExpectedRow {
  account: string;
  token: string;
  day: string;
  balance: string;
}

/** The rows `scriptChain` and `genesis.json` must produce, written by hand from the chain's rules. */
export const EXPECTED_ROWS: ExpectedRow[] = [
  // Genesis: the repeated address holds its last ZNN entry and keeps the QSR of its first
  { account: ALICE, token: ZNN, day: '2021-11-24', balance: '1000' },
  { account: ALICE, token: QSR, day: '2021-11-24', balance: '500' },
  { account: BOB, token: ZNN, day: '2021-11-24', balance: '200' },
  { account: CAROL, token: ZNN, day: '2021-11-24', balance: '7' },
  { account: CAROL, token: QSR, day: '2021-11-24', balance: '9' },
  // Day 1: two sends of one pair make one row
  { account: ALICE, token: ZNN, day: '2022-01-01', balance: '870' },
  { account: BOB, token: ZNN, day: '2022-01-01', balance: '300' },
  // Day 2: the failed call is debited and refunded, so BOB ends where the receive left him
  { account: ALICE, token: ZNN, day: '2022-01-02', balance: '770' },
  { account: BOB, token: ZNN, day: '2022-01-02', balance: '330' },
  { account: ALICE, token: ISSUED_TOKEN, day: '2022-01-02', balance: '5000' },
  { account: DAVE, token: ISSUED_TOKEN, day: '2022-01-02', balance: '700' },
  { account: TOKEN_CONTRACT, token: ZNN, day: '2022-01-02', balance: '100' },
  { account: TOKEN_CONTRACT, token: ISSUED_TOKEN, day: '2022-01-02', balance: '0' },
  // Day 3: the Burn nets to zero for the contract, so it gets no day 3 row
  { account: ALICE, token: ZNN, day: '2022-01-03', balance: '760' },
  { account: CAROL, token: ZNN, day: '2022-01-03', balance: '17' },
  { account: DAVE, token: ISSUED_TOKEN, day: '2022-01-03', balance: '500' },
];

/** `EXPECTED_ROWS` in the order and shape of `snapshot()`. */
export function expectedDays(): SnapshotRow[] {
  const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return EXPECTED_ROWS.map((r) => ({
    address: r.account,
    token_standard: r.token,
    day: r.day,
    balance: r.balance,
  })).sort(
    (a, b) =>
      byBytes(a.address, b.address) ||
      byBytes(a.token_standard, b.token_standard) ||
      byBytes(a.day, b.day),
  );
}
