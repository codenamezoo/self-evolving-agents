import crypto from 'node:crypto';

/** Short url-safe id. */
export function newId() {
  return crypto.randomBytes(9).toString('base64url');
}
