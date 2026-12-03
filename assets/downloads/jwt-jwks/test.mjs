import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { SignJWT, UnsecuredJWT, createLocalJWKSet, exportJWK, generateKeyPair, generateSecret } from 'jose';
import {
  AUDIENCE, AuthenticationError, AuthorizationError, ISSUER, JWKS_URL, SERVICE,
  VerificationUnavailableError, createRemoteVerifier, createWorkloadVerifier, issueWorkloadToken,
} from './workload.mjs';

// No real credentials, files, sockets or remote services are used by these tests.
const noNetwork = mock.method(globalThis, 'fetch', async () => {
  throw new Error('Unexpected network attempt in a local test');
});
after(() => mock.restoreAll());
const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 3072 });
const now = Math.floor(Date.now() / 1000);
const kid = 'example-key-1';
const jwks = { keys: [{ ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' }] };
const localKeys = createLocalJWKSet(jwks);
const verify = createWorkloadVerifier(localKeys, { clock: () => new Date(now * 1000) });
const base = {
  iss: ISSUER, aud: AUDIENCE, sub: SERVICE, actor_type: 'service', service_identity: SERVICE,
  scope: 'public-chat:write', iat: now, nbf: now, exp: now + 300,
};
const sign = (claims = {}, header = {}) => new SignJWT({ ...base, ...claims })
  .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid, ...header }).sign(privateKey);
const rejectsAs = (promise, ErrorType, status) => assert.rejects(promise, (error) => {
  assert.ok(error instanceof ErrorType);
  assert.equal(error.status, status);
  return true;
});

test('a generated 3072-bit RSA key signs a 300-second write workload', async () => {
  assert.equal(publicKey.algorithm.modulusLength, 3072);
  const token = await issueWorkloadToken(privateKey, kid, 'postChat', now);
  const payload = await verify(token, 'postChat');
  assert.equal(payload.exp - payload.iat, 300);
  assert.equal(payload.scope, 'public-chat:write');
  assert.equal(payload.actor_type, 'service');
  assert.equal(payload.service_identity, SERVICE);
  assert.equal(Object.hasOwn(payload, 'tenant_id'), false);
});

test('read tokens work for reads and cannot authorize writes', async () => {
  const token = await issueWorkloadToken(privateKey, kid, 'readCard', now);
  assert.equal((await verify(token, 'readCard')).scope, 'public-chat:read');
  await rejectsAs(verify(token, 'postChat'), AuthorizationError, 403);
});

test('unregistered operations and invalid issuer inputs fail before signing', async () => {
  assert.throws(() => issueWorkloadToken(privateKey, kid, 'deleteEverything'), TypeError);
  assert.throws(() => issueWorkloadToken(privateKey, '', 'postChat'), TypeError);
  assert.throws(() => issueWorkloadToken(privateKey, kid, 'postChat', NaN), TypeError);
  await assert.rejects(verify(await sign(), 'deleteEverything'), TypeError);
});

test('missing and malformed tokens are authentication failures', async () => {
  for (const token of [undefined, null, '', 'not-a-jwt', 'a.b.c']) {
    await rejectsAs(verify(token, 'postChat'), AuthenticationError, 401);
  }
});

test('tampered signatures are rejected', async () => {
  const parts = (await sign()).split('.');
  parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  await rejectsAs(verify(parts.join('.'), 'postChat'), AuthenticationError, 401);
});

test('a different RSA key cannot impersonate the published key', async () => {
  const other = await generateKeyPair('RS256', { modulusLength: 3072 });
  const token = await new SignJWT(base).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid }).sign(other.privateKey);
  await rejectsAs(verify(token, 'postChat'), AuthenticationError, 401);
});

test('issuer, audience and subject are fixed by the verifier', async () => {
  for (const claims of [{ iss: 'https://other.example.com' }, { aud: 'other-api' }, { sub: 'other-service' }]) {
    await rejectsAs(verify(await sign(claims), 'postChat'), AuthenticationError, 401);
  }
});

test('required claims cannot be omitted', async () => {
  for (const claim of Object.keys(base)) {
    const payload = { ...base };
    delete payload[claim];
    const token = await new SignJWT(payload).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid }).sign(privateKey);
    await rejectsAs(verify(token, 'postChat'), AuthenticationError, 401);
  }
});

test('missing or wrong token type is rejected', async () => {
  for (const typ of [undefined, 'access-token-for-another-profile']) {
    await rejectsAs(verify(await sign({}, { typ }), 'postChat'), AuthenticationError, 401);
  }
});

test('missing, empty and nonstring key IDs never reach the key resolver', async () => {
  let lookups = 0;
  const guarded = createWorkloadVerifier(async (...args) => { lookups += 1; return localKeys(...args); });
  for (const value of [undefined, '', '  ', 12]) {
    await rejectsAs(guarded(await sign({}, { kid: value }), 'postChat'), AuthenticationError, 401);
  }
  assert.equal(lookups, 0);
});

test('an unknown key ID is rejected after consulting the trusted set', async () => {
  await rejectsAs(verify(await sign({}, { kid: 'unpublished-key' }), 'postChat'), AuthenticationError, 401);
});

test('HS256 and unsigned JWTs cannot change the verifier algorithm', async () => {
  const symmetric = await new SignJWT(base)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid }).sign(await generateSecret('HS256'));
  await rejectsAs(verify(symmetric, 'postChat'), AuthenticationError, 401);
  await rejectsAs(verify(new UnsecuredJWT(base).encode(), 'postChat'), AuthenticationError, 401);
});

test('expiration honors a 30-second leeway, then rejects', async () => {
  const withinLeeway = await sign({ iat: now - 320, nbf: now - 320, exp: now - 20 });
  assert.equal((await verify(withinLeeway, 'postChat')).exp, now - 20);
  const expired = await sign({ iat: now - 330, nbf: now - 330, exp: now - 30 });
  await rejectsAs(verify(expired, 'postChat'), AuthenticationError, 401);
});

test('future issued-at and not-before dates beyond leeway are rejected', async () => {
  for (const claims of [{ iat: now + 31, nbf: now, exp: now + 300 }, { nbf: now + 31 }]) {
    await rejectsAs(verify(await sign(claims), 'postChat'), AuthenticationError, 401);
  }
  assert.equal((await verify(await sign({ iat: now + 30, nbf: now + 30 }), 'postChat')).iat, now + 30);
});

test('zero, reversed, excessive and empty-validity lifespans are rejected', async () => {
  for (const claims of [{ exp: now }, { exp: now - 1 }, { exp: now + 301 }, { nbf: now + 10, exp: now + 10 }]) {
    await rejectsAs(verify(await sign(claims), 'postChat'), AuthenticationError, 401);
  }
});

test('numeric dates must be numbers', async () => {
  for (const claim of ['iat', 'nbf', 'exp']) {
    await rejectsAs(verify(await sign({ [claim]: String(base[claim]) }), 'postChat'), AuthenticationError, 401);
  }
});

test('other workloads and delegated or tenant-bound context cannot use this policy', async () => {
  const denied = [
    { actor_type: 'user' }, { service_identity: 'another-service' },
    { middleware_user_id: 42 }, { on_behalf_of: { sub: 'visitor-42' } },
    { tenant_id: 'tenant-1' }, { tenant_id: null },
  ];
  for (const claims of denied) {
    await rejectsAs(verify(await sign(claims), 'postChat'), AuthorizationError, 403);
  }
});

test('scope checks are exact, with no wildcard or multiple-scope shortcut', async () => {
  for (const scope of ['', '*', 'public-chat:*', 'public-chat:read', 'public-chat:write admin', ['public-chat:write']]) {
    await rejectsAs(verify(await sign({ scope }), 'postChat'), AuthorizationError, 403);
  }
});

test('key-discovery outages are unavailable verification, not invalid tokens', async () => {
  const cause = new Error('Simulated resolver unavailable');
  const unavailable = createWorkloadVerifier(async () => { throw cause; });
  await rejectsAs(unavailable(await sign(), 'postChat'), VerificationUnavailableError, 503);
});

test('remote lookup uses one fixed HTTPS address, caches keys and refuses redirects', async () => {
  assert.equal(noNetwork.mock.callCount(), 0);
  const requests = [];
  noNetwork.mock.mockImplementation(async (url, options) => {
    requests.push({ url, redirect: options.redirect });
    return new Response(JSON.stringify(jwks), { status: 200 });
  });
  try {
    const remote = createRemoteVerifier();
    const token = await sign({}, { jku: 'https://untrusted.example.com/keys' });
    await remote(token, 'postChat');
    await remote(token, 'postChat');
    assert.deepEqual(requests, [{ url: JWKS_URL, redirect: 'manual' }]);
    noNetwork.mock.mockImplementation(async () => new Response('', { status: 302, headers: { Location: 'https://untrusted.example.com' } }));
    await rejectsAs(createRemoteVerifier()(token, 'postChat'), VerificationUnavailableError, 503);
  } finally {
    noNetwork.mock.mockImplementation(async () => { throw new Error('Unexpected network attempt'); });
  }
});
