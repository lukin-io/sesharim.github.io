import { SignJWT, createRemoteJWKSet, errors, jwtVerify } from 'jose';

export const ISSUER = 'https://gateway.example.com';
export const AUDIENCE = 'analysis-api';
export const SERVICE = 'gateway';
export const TOKEN_SECONDS = 300;
export const CLOCK_TOLERANCE_SECONDS = 30;
export const JWKS_URL = 'https://gateway.example.com/.well-known/jwks.json';

// Select operations in trusted route code, never from a visitor's requested scope.
const scopes = Object.freeze({
  postChat: 'public-chat:write',
  readCard: 'public-chat:read',
});

function scopeFor(operation) {
  if (typeof operation !== 'string' || !Object.hasOwn(scopes, operation)) throw new TypeError('Unknown operation');
  return scopes[operation];
}

function validKid(kid) {
  return typeof kid === 'string' && kid.trim().length > 0;
}

export class AuthenticationError extends Error {
  status = 401;
  constructor(options) { super('Invalid service token', options); }
}

export class AuthorizationError extends Error {
  status = 403;
  constructor() { super('Service is not permitted for this operation'); }
}

export class VerificationUnavailableError extends Error {
  status = 503;
  constructor(options) { super('Verification keys unavailable', options); }
}

/** Issue one operation's workload token. Keys come from trusted server setup. */
export function issueWorkloadToken(privateKey, kid, operation, now = Math.floor(Date.now() / 1000)) {
  if (!validKid(kid)) throw new TypeError('A nonempty key ID is required');
  if (!Number.isSafeInteger(now)) throw new TypeError('Expected integer epoch seconds');
  return new SignJWT({ actor_type: 'service', service_identity: SERVICE, scope: scopeFor(operation) })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(SERVICE)
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + TOKEN_SECONDS)
    .sign(privateKey);
}

/** Build once per process. The optional clock supports deterministic local tests. */
export function createWorkloadVerifier(resolveKey, { clock = () => new Date() } = {}) {
  const guardedResolver = async (header, token) => {
    // kid selects a key in the configured set; it never selects a URL or file.
    if (!validKid(header.kid)) throw new AuthenticationError();
    try {
      return await resolveKey(header, token);
    } catch (cause) {
      if (cause instanceof errors.JWKSNoMatchingKey) throw new AuthenticationError({ cause });
      throw new VerificationUnavailableError({ cause });
    }
  };

  return async (token, operation) => {
    const requiredScope = scopeFor(operation);
    if (typeof token !== 'string' || token.length === 0) throw new AuthenticationError();
    let payload;
    try {
      ({ payload } = await jwtVerify(token, guardedResolver, {
        algorithms: ['RS256'],
        issuer: ISSUER,
        audience: AUDIENCE,
        subject: SERVICE,
        typ: 'JWT',
        requiredClaims: ['exp', 'iat', 'nbf', 'actor_type', 'service_identity', 'scope'],
        maxTokenAge: TOKEN_SECONDS,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        currentDate: clock(),
      }));
    } catch (cause) {
      // Fetch/configuration failures already have their own error; no anonymous retry.
      if (cause instanceof AuthenticationError || cause instanceof VerificationUnavailableError) throw cause;
      if (cause instanceof errors.JOSEError) throw new AuthenticationError({ cause });
      throw cause;
    }

    if (payload.exp <= payload.iat || payload.exp - payload.iat > TOKEN_SECONDS || payload.nbf >= payload.exp) {
      throw new AuthenticationError();
    }
    if (payload.actor_type !== 'service' || payload.service_identity !== SERVICE
        || payload.scope !== requiredScope
        || ['middleware_user_id', 'on_behalf_of', 'tenant_id'].some((key) => Object.hasOwn(payload, key))) {
      throw new AuthorizationError();
    }
    return payload;
  };
}

/** Call once at startup and keep the returned verifier across requests. */
export function createRemoteVerifier() {
  // Deployment-owned configuration: never use token-supplied iss/jku/x5u as a URL.
  const url = new URL(JWKS_URL);
  if (url.protocol !== 'https:') throw new TypeError('JWKS must use HTTPS');
  const resolveKey = createRemoteJWKSet(url, {
    timeoutDuration: 3_000,
    cacheMaxAge: 300_000,
    cooldownDuration: 30_000,
  });
  return createWorkloadVerifier(resolveKey);
}
