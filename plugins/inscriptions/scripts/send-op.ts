/**
 * Development tool: sign and send one block on a local devnet, so the
 * Inscriptions plugin can be exercised before the hub's own flows exist.
 *
 *   ZRC321_DEV_MNEMONIC="..." npm run inscriptions:send-op -- \
 *     --index 3 --to self --data '{"p":"zrc-321","op":"collection",...}'
 *
 * Modes:
 *   send (default)  --to <address|self> [--token <zts>] [--amount <n>] [--data <json>]
 *   issue           --issue <supply>   issues a decimals-0, non-mintable token
 *   burn            --burn <zts>:<amount>
 *   receive         --receive  receives every unreceived block of the account
 *
 * It refuses a node that is not on localhost, a node whose frontier momentum
 * is not chain 69 (the devnet), and any account index but 3 and 5.
 */
import { parseArgs } from 'node:util';
import {
  AccountBlockTemplate,
  Address,
  KeyStore,
  TokenStandard,
  ZNN_ZTS,
  Zenon,
} from 'znn-typescript-sdk';

const DEVNET_CHAIN_ID = 69;
const ALLOWED_INDEXES = [3, 5];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      index: { type: 'string', default: '3' },
      url: { type: 'string', default: 'ws://localhost:35998' },
      to: { type: 'string' },
      token: { type: 'string' },
      amount: { type: 'string', default: '0' },
      data: { type: 'string' },
      issue: { type: 'string' },
      burn: { type: 'string' },
      receive: { type: 'boolean', default: false },
      dry: { type: 'boolean', default: false },
    },
  });

  const mnemonic = process.env.ZRC321_DEV_MNEMONIC;
  if (!mnemonic) fail('Set ZRC321_DEV_MNEMONIC to the devnet mnemonic.');

  const index = Number(values.index);
  if (!ALLOWED_INDEXES.includes(index))
    fail(`Use an account index of ${ALLOWED_INDEXES.join(' or ')}.`);

  const url = values.url as string;
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // an unparsable url has no host and is refused below
  }
  if (host !== 'localhost' && host !== '127.0.0.1') fail('Only a node on localhost is allowed.');

  Zenon.setChainID(DEVNET_CHAIN_ID);
  const keyPair = KeyStore.fromMnemonic(mnemonic as string).getKeyPair(index);
  const zenon = Zenon.getInstance();

  const connect = async (): Promise<void> => {
    await zenon.initialize(url);
    const frontier = await zenon.ledger.getFrontierMomentum();
    if (frontier.chainIdentifier !== DEVNET_CHAIN_ID) {
      zenon.clearConnection();
      fail(
        `The node reports chain ${frontier.chainIdentifier}, not the devnet (${DEVNET_CHAIN_ID}).`,
      );
    }
  };

  if (values.receive) {
    await connect();
    try {
      const pending = await zenon.ledger.getUnreceivedBlocksByAddress(keyPair.getAddress());
      for (const unreceived of pending.list) {
        const sent = await zenon.send(AccountBlockTemplate.receive(unreceived.hash), keyPair);
        console.log(`received ${unreceived.hash.toString()} in ${sent.hash.toString()}`);
      }
    } finally {
      zenon.clearConnection();
    }
    return;
  }

  let block: AccountBlockTemplate;
  if (values.issue !== undefined) {
    const supply = BigInt(values.issue);
    block = zenon.embedded.token.issueToken(
      'InscriptionsTest',
      'ITST',
      'example.com',
      supply,
      supply,
      0,
      false,
      true,
      false,
    );
  } else if (values.burn !== undefined) {
    const [standard, amount] = values.burn.split(':');
    block = zenon.embedded.token.burnToken(TokenStandard.parse(standard), BigInt(amount));
  } else {
    if (!values.to) fail('Pass --to <address|self>.');
    const to = values.to === 'self' ? keyPair.getAddress() : Address.parse(values.to as string);
    const token = values.token ? TokenStandard.parse(values.token) : ZNN_ZTS;
    block = AccountBlockTemplate.send(to, token, BigInt(values.amount as string));
    if (values.data !== undefined) block.data = Buffer.from(values.data, 'utf8');
  }

  console.log(`from ${keyPair.getAddress().toString()} (index ${index})`);
  if (values.dry) {
    console.log('dry run, nothing sent');
    return;
  }

  await connect();
  try {
    const sent = await zenon.send(block, keyPair);
    console.log(`sent ${sent.hash.toString()}`);
  } finally {
    zenon.clearConnection();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
