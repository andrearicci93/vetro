#!/usr/bin/env node
// Decrypts a sensitive diagnostic report (full=1 / keyraw=1 download, vetro-diagnostics.enc.json).
// The envelope (v2) was produced by the TV service with app/service/report-crypto.js; only the
// private half of the report key pair opens it. The decrypted report is untrusted input: never
// render it as HTML or execute parts of it.
// Usage: node app/scripts/decrypt-report.cjs <file.enc.json> [private-key.pem] [-o out.json]
// Default key: ~/vetro-report-private.pem. Passphrase-protected PEM: set VETRO_REPORT_KEY_PASSPHRASE.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const reportCrypto = require('../service/report-crypto.js');
(function main() {
    try {
        const args = process.argv.slice(2);
        let outFile = null;
        const pos = [];
        for (let i = 0; i < args.length; i++) {
            if (args[i] === '-o') { outFile = args[++i]; }
            else pos.push(args[i]);
        }
        const file = pos[0], keyFile = pos[1] || path.join(os.homedir(), 'vetro-report-private.pem');
        if (!file) { console.error('usage: node app/scripts/decrypt-report.cjs <file.enc.json> [private-key.pem] [-o out.json]'); process.exit(1); }
        const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
        const pem = fs.readFileSync(keyFile, 'utf8');
        const plain = reportCrypto.decrypt(envelope, pem, process.env.VETRO_REPORT_KEY_PASSPHRASE || undefined);
        if (outFile) fs.writeFileSync(outFile, plain, {mode: 0o600});
        else process.stdout.write(plain);
    } catch (e) {
        console.error('decrypt failed: ' + (e && e.message ? e.message : e));
        process.exit(1);
    }
})();
