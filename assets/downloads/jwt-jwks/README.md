# One JWT/JWKS workload example

This is the runnable Node.js example accompanying **JWT and JWKS in Production:
Building Trust Between APIs**. It uses fictional **Gateway → Analysis API**
identities and the maintained [`jose`](https://github.com/panva/jose) library.
There is no web framework, HTTP server, real credential or deployment script.

## Run

Use Node.js 24 or later. Dependency `jose` is pinned to `6.2.19`; the lockfile
records its npm registry URL and integrity hash.

```sh
npm ci --ignore-scripts
npm test
```

The 20 native `node:test` cases generate real 3072-bit RSA keys in memory. They
exercise signing, verification, policy failures, leeway boundaries and key
lookup. Local JWKS fixtures and a stubbed `fetch` keep tests offline: no real
HTTP request is made. Tokens and private keys are never printed or saved.
Verified with Node.js `24.15.0`; `npm test` exited `0`, 20 passed, zero failures.
Timing printed by the runner is test execution time, not an API benchmark.

## Read the example

- `workload.mjs`: one signer, a verifier factory, a persistent remote-JWKS
  factory and three typed errors.
- `test.mjs`: the complete executable example and its denial checks. Only
  public key parameters are exported into the in-memory JWKS.

The issuer is `https://gateway.example.com`, audience `analysis-api`, and
subject/service identity `gateway`. A caller's trusted route code chooses
`postChat` or `readCard`; it must not accept a requested scope from a browser.
Those operations map to exactly `public-chat:write` and `public-chat:read`.
This example accepts exactly one operation scope per token.

The JWT must use RS256 and `typ: JWT`, include a nonempty string `kid`, and
pass issuer, audience, subject, required-claim and time validation. Workload
policy additionally requires `actor_type: service` and the expected service
identity, without user delegation, a Middleware user ID or tenant context.
An otherwise valid user token does not become a workload token.

Tokens are issued for **300 seconds**. The sample also rejects an encoded
`exp - iat` above 300 seconds, a nonpositive lifetime and an empty validity
interval. It allows **30 seconds of clock tolerance**; this is not added to the
encoded lifetime. This maximum accepted lifespan is deliberately stricter than
the historical system in the article, which issued 300-second tokens but
allowed a 3,600-second verifier ceiling. Do not describe this sample as an exact
copy of that deployed validator.

## Remote discovery and error handling

Call `createRemoteVerifier()` once at process startup, then reuse the returned
function. Its JWKS URL is fixed by trusted application configuration, not
decoded from `iss`, `jku`, `x5u` or `kid`. The example uses HTTPS, a 3-second fetch
timeout, a 300-second freshness window and a 30-second refresh cooldown.
Unknown key IDs do not bypass the cooldown. Redirects are not followed; a
non-200 response is an unavailable verification dependency.

| Error type | Intended HTTP mapping | Meaning |
| --- | --- | --- |
| `AuthenticationError` | `401` | Missing, malformed, expired or otherwise invalid token; unknown key in a successfully loaded set |
| `AuthorizationError` | `403` | Authenticated token has the wrong workload context or exact operation scope |
| `VerificationUnavailableError` | `503` | Key fetching/loading failed, so verification cannot complete |

An HTTP adapter is outside this example. It must return generic errors, add the
appropriate Bearer challenge for `401`, and preserve dependency failures as
service failures. Unexpected programming exceptions remain exceptions; they
are not converted into invalid-token errors. Do not log bearer tokens or dump
error causes containing claims. Never retry an unsuccessful protected request
as anonymous.

This workload check does not implement session capabilities, object ownership,
user delegation, revocation, rate limiting, key storage/publication or a complete
rotation protocol. A valid workload JWT alone does not authorize possession of
an anonymous visitor session. Those are separate application responsibilities.

## Library references

- [`jwtVerify`](https://github.com/panva/jose/blob/main/docs/jwt/verify/functions/jwtVerify.md)
- [JWT claim verification options](https://github.com/panva/jose/blob/main/docs/types/interfaces/JWTClaimVerificationOptions.md)
- [`createRemoteJWKSet`](https://github.com/panva/jose/blob/main/docs/jwks/remote/functions/createRemoteJWKSet.md)

The library performs cryptographic signing and verification. The sample adds
the explicit trust and authorization policy; it does not implement RSA itself.
