import { MAX_URI_LENGTH } from '../constants.js';

const HTTPS = /^https:\/\/([A-Za-z0-9][A-Za-z0-9.-]*)(?::[0-9]{1,5})?(?:[/?#][\x21-\x7e]*)?$/;
const IPFS = /^ipfs:\/\/[A-Za-z0-9]+(?:\/[\x21-\x7e]*)?$/;

/**
 * `https://` host[:port][/?#...] or `ipfs://` cid[/...]. Byte-level rules,
 * at most 2,048 bytes, no URL library.
 */
export function validUri(uri: unknown): boolean {
  if (typeof uri !== 'string' || uri.length > MAX_URI_LENGTH) return false;

  const https = HTTPS.exec(uri);
  if (https) return https[1].length <= 253;

  return IPFS.test(uri);
}
