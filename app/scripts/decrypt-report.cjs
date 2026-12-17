#!/usr/bin/env node
// Decrypts a diagnostic report downloaded with the full or raw-key option (vetro-diagnostics.json.enc).
// The envelope is RSA-OAEP-SHA256(AES-256-GCM key) + AES-256-GCM(data), made in the browser with the
// embedded public key; only this private key opens it.
// Usage: node app/scripts/decrypt-report.cjs <file.enc> [private-key.pem]   (default: ~/vetro-report-private.pem)
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const subtle = require('node:crypto').webcrypto.subtle;
(async () => {
    const file = process.argv[2], keyFile = process.argv[3] || path.join(os.homedir(), 'vetro-report-private.pem');
    if (!file) { console.error('usage: node app/scripts/decrypt-report.cjs <file.enc> [private-key.pem]'); process.exit(1); }
    const env = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (env.v !== 1 || env.alg !== 'RSA-OAEP-SHA256+AES-256-GCM') throw Error('not a vetro encrypted report');
    const b64d = s => new Uint8Array(Buffer.from(s, 'base64'));
    const pem = fs.readFileSync(keyFile, 'utf8');
    const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
    const rsa = await subtle.importKey('pkcs8', der, {name: 'RSA-OAEP', hash: 'SHA-256'}, false, ['decrypt']);
    const raw = await subtle.decrypt({name: 'RSA-OAEP'}, rsa, b64d(env.k));
    const aes = await subtle.importKey('raw', raw, {name: 'AES-GCM'}, false, ['decrypt']);
    const plain = await subtle.decrypt({name: 'AES-GCM', iv: b64d(env.iv)}, aes, b64d(env.data));
    process.stdout.write(Buffer.from(plain));
})().catch(e => { console.error(e.message || e); process.exit(1); });
