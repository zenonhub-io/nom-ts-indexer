import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import type { IndexedAccountBlockEvent } from '../../../../src/plugins/types.js';
import { Pipeline } from '../../src/pipeline.js';
import { ztsFromHash } from '../../../../src/helpers/zts-from-hash.js';
import { clearAll, createPluginTables, seedChain } from './harness.js';

const SCRATCH = 'inscriptions_cost_test';
const ALICE = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqmrpr03rcc';

let db: Knex;
let nextBlock = 1;

beforeAll(async () => {
  db = await createScratchDatabase(SCRATCH);
  await createPluginTables(db);
});

afterAll(async () => {
  await dropScratchDatabase(db, SCRATCH);
});

function event(type: number, data: Buffer): IndexedAccountBlockEvent {
  const id = nextBlock++;
  return {
    accountBlockId: id,
    hash: id.toString(16).padStart(64, '0'),
    blockType: type,
    height: BigInt(id),
    fromAddress: ALICE,
    toAddress: ALICE,
    amount: '0',
    tokenStandard: null,
    rawData: data,
    decodedArgs: null,
    momentum: { momentumId: id, height: BigInt(100 + id), hash: `m${id}`, timestamp: id },
    contractMethod: null,
    pairedBlockHash: null,
    callStatus: null,
  };
}

const json = (value: Record<string, unknown>) =>
  Buffer.from(JSON.stringify({ p: 'zrc-321', ...value }));

async function time(count: number, run: (i: number) => Promise<void>): Promise<number> {
  const start = process.hrtime.bigint();
  for (let i = 0; i < count; i++) await run(i);
  return Number(process.hrtime.bigint() - start) / 1e6 / count;
}

describe('per-block cost', () => {
  it('measures a realistic block in a populated collection', async () => {
    await clearAll(db);
    const pipeline = new Pipeline(db, 1n);
    await pipeline.process(
      event(
        2,
        json({ op: 'collection', slug: 'zenats', name: 'ZeNats', type: 'public', max: '10000' }),
      ),
    );

    // 5,000 existing inscriptions, written directly
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      inscription_id: `zenats-${i + 1}`,
      collection: 'zenats',
      number: i + 1,
      name: `ZeNats #${i + 1}`,
      creator: ALICE,
      updater: ALICE,
      owner: ALICE,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await db('zrc321_inscriptions').insert(rows.slice(i, i + 500));
    }
    await db('zrc321_collections').where({ slug: 'zenats' }).update({ minted: 5000 });

    const ext = {
      'attributes.v1': Array.from({ length: 20 }, (_, i) => ({
        trait_type: `t${i}`,
        value: `v${i}`,
      })),
    };
    const mint = await time(300, () =>
      pipeline.process(
        event(
          2,
          json({ op: 'inscribe', collection: 'zenats', name: 'New', image: 'ipfs://QmXxx', ext }),
        ),
      ),
    );
    const update = await time(300, (i) =>
      pipeline.process(
        event(2, json({ op: 'inscribe', collection: 'zenats', id: `zenats-${i + 1}`, ext })),
      ),
    );
    const transfer = await time(300, (i) =>
      pipeline.process(event(2, json({ op: 'transfer', id: `zenats-${i + 1}` }))),
    );
    const noData = await time(20000, () => pipeline.process(event(2, Buffer.alloc(0))));
    const foreign = await time(20000, () =>
      pipeline.process(event(2, Buffer.from('{"p":"zrc-pk"}'))),
    );
    const receive = await time(20000, () => pipeline.process(event(3, Buffer.alloc(0))));

    console.log(
      `per block (ms): inscribe create ${mint.toFixed(2)}, inscribe update ${update.toFixed(2)}, ` +
        `transfer ${transfer.toFixed(2)}, send without data ${noData.toFixed(4)}, ` +
        `foreign data ${foreign.toFixed(4)}, receive ${receive.toFixed(4)}`,
    );
    expect(mint).toBeLessThan(50);
    expect(update).toBeLessThan(50);
    expect(noData).toBeLessThan(1);
  });

  /** Registration time for a supply-2 token that was sent back and forth `sends` times. */
  async function registrationMs(sends: number): Promise<number> {
    await clearAll(db);
    const issueHash = 'd'.repeat(64);
    const standard = ztsFromHash(issueHash);
    const bob = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqmmzghpyg9';
    await seedChain(
      db,
      [{ address: ALICE, firstBlockHeight: 1 }],
      [],
      [
        {
          tokenStandard: standard,
          issueHash,
          receiveHash: '8'.repeat(64),
          supplyHash: '9'.repeat(64),
          issuer: ALICE,
          decimals: 0,
          isMintable: false,
          totalSupply: '2',
          issuedAtHeight: 2,
        },
      ],
    );

    const alice = (await db('nom_accounts').where({ address: ALICE }).first()).id;
    const other = (await db('nom_accounts').insert({ address: bob }).returning('id'))[0].id;
    const token = (await db('nom_tokens').where({ token_standard: standard }).first()).id;
    const momentum = (await db('nom_momentums').where({ height: 2 }).first()).id;
    const heights = new Map([
      [alice, 100],
      [other, 0],
    ]);
    const rows = Array.from({ length: sends }, (_, i) => {
      const from = i % 2 === 0 ? alice : other;
      const height = (heights.get(from) as number) + 1;
      heights.set(from, height);
      return {
        block_type: 2,
        height,
        account_id: from,
        to_account_id: from === alice ? other : alice,
        momentum_id: momentum,
        hash: `p${i}`.padStart(64, '0'),
        created_at: new Date(2000),
        token_id: token,
        amount: '1',
      };
    });
    for (let i = 0; i < rows.length; i += 2000) {
      await db('nom_account_blocks').insert(rows.slice(i, i + 2000));
    }

    const [reg] = await db('nom_account_blocks')
      .insert({
        block_type: 2,
        height: 1000,
        account_id: alice,
        to_account_id: alice,
        momentum_id: momentum,
        hash: 'e'.repeat(64),
        created_at: new Date(2000),
      })
      .returning('id');
    const events = [
      {
        ...event(
          2,
          json({
            op: 'collection',
            slug: 'zenats',
            name: 'Z',
            type: 'bound',
            token_standard: standard,
          }),
        ),
        accountBlockId: reg.id,
        hash: 'e'.repeat(64),
        momentum: { momentumId: momentum, height: 50n, hash: 'm50', timestamp: 50 },
      },
    ];
    const pipeline = new Pipeline(db, 1n);
    const start = process.hrtime.bigint();
    await pipeline.process(events[0]);
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    expect(await db('zrc321_bound_holdings')).toHaveLength(2);
    return elapsed;
  }

  it('registers a token with a long history in time that does not grow with each send', async () => {
    const small = await registrationMs(5000);
    const large = await registrationMs(100000);
    console.log(
      `registration (ms): 5,000 sends ${small.toFixed(0)}, 100,000 sends ${large.toFixed(0)}`,
    );
    expect(small).toBeLessThan(5000);
    expect(large).toBeLessThan(60000);
  }, 600000);
});
