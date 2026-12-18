#!/usr/bin/env node
// One-time setup / rotation: generates the RSA-4096 report-encryption key pair. The private key is
// written OUTSIDE the repo with mode 0600 (never commit it, keep an offline backup); the public PEM is
// printed to paste into app/service/report-key.js, the same pattern as rooting/release.cjs keygen for
// the update-signing key. Runs on the maintainer's machine, not on the TV.
// Usage: node app/scripts/gen-report-key.cjs [private-key-out.pem]   (default: ~/vetro-report-private.pem)
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
(function main() {
    const out = process.argv[2] || path.join(os.homedir(), 'vetro-report-private.pem');
    if (fs.existsSync(out)) { console.error('Refusing to overwrite ' + out); process.exit(1); }
    const keys = crypto.generateKeyPairSync('rsa', {modulusLength: 4096});
    fs.writeFileSync(out, keys.privateKey.export({type: 'pkcs8', format: 'pem'}), {mode: 0o600});
    const publicPem = keys.publicKey.export({type: 'spki', format: 'pem'});
    console.log('Private key: ' + out + '  (mode 0600, never commit it, keep an offline backup)');
    console.log('Paste this into app/service/report-key.js as the exported string:\n');
    console.log(publicPem);
})();
