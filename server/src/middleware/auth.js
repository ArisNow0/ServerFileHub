const crypto = require('node:crypto');
const { HttpError } = require('../lib/errors');

function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const providedHash = crypto.createHash('sha256').update(provided).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

function createAuthMiddleware(apiToken) {
  return function authenticate(req, res, next) {
    const header = req.get('authorization');
    if (typeof header !== 'string') return next(new HttpError(401));

    const match = /^Bearer ([^\s]+)$/.exec(header);
    if (!match || !tokenMatches(match[1], apiToken)) return next(new HttpError(401));
    return next();
  };
}

module.exports = { tokenMatches, createAuthMiddleware };
