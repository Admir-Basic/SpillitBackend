import { createHash, randomBytes, randomInt } from 'node:crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** No 0/O/1/I — easy to read aloud and type. */
const SHORT_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomString(alphabet: string, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[randomInt(alphabet.length)];
  return out;
}

/** Invite link code: spillit.app/j/<code>. 10 base62 chars ≈ 59 bits. */
export const newInviteCode = () => randomString(BASE62, 10);
/** Group ID typed by hand for join requests, e.g. "K7QM2X". */
export const newShortId = () => randomString(SHORT_ID_ALPHABET, 6);
export const newReferralCode = () => randomString(SHORT_ID_ALPHABET, 8);

/** Opaque refresh token (returned once to the client; only its hash is stored). */
export const newRefreshToken = () => `rt_${randomBytes(32).toString('base64url')}`;
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Normalises a typed short ID: upper-case, strips spaces/dashes. */
export const normalizeShortId = (value: string) => value.toUpperCase().replace(/[\s-]/g, '');
