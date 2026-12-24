'use strict';
// Roundtrip and negative tests for the service-side report encryption (app/service/report-crypto.js).
const assert = require('assert');
const crypto = require('crypto');
const rc = require('../service/report-crypto.js');
const REPORT_PUBLIC_KEY = require('../service/report-key.js');

(async () => {
    // The shipped public key is a real RSA public PEM, with no private material in it.
    assert(REPORT_PUBLIC_KEY.includes('BEGIN PUBLIC KEY'), 'public PEM');
    assert(!REPORT_PUBLIC_KEY.includes('PRIVATE KEY'), 'no private material in the shipped key');
    const pub = crypto.createPublicKey(REPORT_PUBLIC_KEY);
    assert.equal(pub.asymmetricKeyType, 'rsa');
    assert.equal(pub.asymmetricKeyDetails.modulusLength, 4096, 'RSA-4096');

    // Roundtrip with a test key pair (the service module accepts a key override for tests).
    const pair = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
    const pubPem = pair.publicKey.export({type: 'spki', format: 'pem'});
    const privPem = pair.privateKey.export({type: 'pkcs8', format: 'pem'});
    const text = JSON.stringify({format: 'vetro-diagnostics', hello: 'world àèéìòù', n: 42}, null, 2) + '\n';
    const env = rc.encrypt(text, pubPem);
    assert.equal(env.v, 2);
    assert(/^RSA-OAEP-(SHA1|SHA256)\+AES-256-CBC\+HMAC-SHA256$/.test(env.alg), 'alg field: ' + env.alg);
    assert(!JSON.stringify(env).includes('hello'), 'no plaintext in the envelope');
    assert.equal(rc.decrypt(env, privPem), text, 'roundtrip preserves the plaintext, unicode included');

    // Tampering, wrong key, wrong envelope version: all refused, no partial output.
    const tampered = Object.assign({}, env, {data: env.data.slice(0, -4) + (env.data.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA')});
    assert.throws(() => rc.decrypt(tampered, privPem), /HMAC mismatch|bad envelope|error/i, 'tampered ciphertext refused');
    const other = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
    assert.throws(() => rc.decrypt(env, other.privateKey.export({type: 'pkcs8', format: 'pem'})), 'wrong key refused');
    assert.throws(() => rc.decrypt({v: 1, alg: env.alg, k: env.k}, privPem), /v2/, 'old envelope version refused');
    assert.throws(() => rc.decrypt({v: 2, alg: 'RSA-OAEP-SHA256+AES-256-GCM', k: env.k}, privPem), /unknown envelope alg/, 'unknown alg refused');

    // Two encryptions of the same text differ (fresh key material and IV every time).
    const env2 = rc.encrypt(text, pubPem);
    assert.notEqual(env.k, env2.k);
    assert.notEqual(env.iv, env2.iv);
    console.log('PASS report-crypto: shipped key shape, roundtrip, tamper/wrong-key/version refusal, fresh randomness');
})().catch(e => { console.error(e); process.exit(1); });
