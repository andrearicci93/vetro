#!/usr/bin/env node
// One-time setup: generates the RSA-4096 key pair that full / raw-key diagnostic reports are encrypted to in the
// browser (REPORT_PUBLIC_JWK in app/service/dashboard.js). The private key is written OUTSIDE the repo with
// mode 0600 — never commit it. Rotate anytime by re-running this and pasting the new public JWK.
// Usage: node app/scripts/gen-report-key.cjs [private-key-out.pem]   (default: ~/vetro-report-private.pem)
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const subtle = require('node:crypto').webcrypto.subtle;
(async () => {
    const out = process.argv[2] || path.join(os.homedir(), 'vetro-report-private.pem');
    const pair = await subtle.generateKey({name: 'RSA-OAEP', modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['encrypt', 'decrypt']);
    const pkcs8 = Buffer.from(await subtle.exportKey('pkcs8', pair.privateKey));
    const pem = '-----BEGIN PRIVATE KEY-----\n' + pkcs8.toString('base64').replace(/.{64}/g, '$&\n') + '\n-----END PRIVATE KEY-----\n';
    fs.writeFileSync(out, pem, {mode: 0o600});
    const jwk = await subtle.exportKey('jwk', pair.publicKey);
    console.log('private key written to ' + out + ' (mode 0600, keep it secret and outside the repo)');
    console.log('paste this as REPORT_PUBLIC_JWK in app/service/dashboard.js:');
    console.log(JSON.stringify(jwk));
})().catch(e => { console.error(e); process.exit(1); });
