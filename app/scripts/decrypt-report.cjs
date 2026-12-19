#!/usr/bin/env node
// Decrypts a sensitive diagnostic report (full=1 / keyraw=1 download, vetro-diagnostics.enc.json).
// The envelope (v2) was produced by the TV service with app/service/report-crypto.js; only the
// private half of the report key pair opens it. The decrypted report is untrusted input: never
// render it as HTML or execute parts of it.
// Usage: node app/scripts/decrypt-report.cjs <file.enc.json> [private-key.pem] [-o out.json]
// Default key: ~/vetro-report-private.pem. Passphrase-protected PEM: set VETRO_REPORT_KEY_PASSPHRASE.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const reportCrypto = require('../service/report-crypto.js');
const USAGE = 'usage: node app/scripts/decrypt-report.cjs <file.enc.json> [private-key.pem] [-o out.json]';

function lstatOrNull(file) {
    try { return fs.lstatSync(file); }
    catch (e) {
        if (e && e.code === 'ENOENT') return null;
        throw e;
    }
}

function checkOutput(outFile, inputFile, keyFile) {
    const dest = lstatOrNull(outFile);
    if (!dest) return;
    if (dest.isSymbolicLink()) throw new Error('refusing to overwrite a symbolic link');
    if (!dest.isFile()) throw new Error('output must be a regular file');
    for (const file of [inputFile, keyFile]) {
        const source = fs.statSync(file);
        if (source.dev === dest.dev && source.ino === dest.ino)
            throw new Error('output file must differ from the input and key files');
    }
}

function writePrivateFile(outFile, text, inputFile, keyFile) {
    // The temporary file is beside the destination, so rename stays on one filesystem.
    // Exclusive creation and mode 0600 keep plaintext private, including with a permissive umask.
    const temp = path.join(
        path.dirname(outFile),
        '.' + path.basename(outFile) + '.' + process.pid + '.' + crypto.randomBytes(12).toString('hex') + '.tmp'
    );
    let fd = null, created = false;
    try {
        fd = fs.openSync(temp, 'wx', 0o600);
        created = true;
        fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, text, {encoding: 'utf8'});
        fs.closeSync(fd);
        fd = null;
        // Do not follow a destination swapped to a symlink while decrypting.
        checkOutput(outFile, inputFile, keyFile);
        fs.renameSync(temp, outFile);
        created = false;
    } catch (e) {
        if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
        if (created) { try { fs.unlinkSync(temp); } catch (_) {} }
        throw e;
    }
}

(function main() {
    try {
        const args = process.argv.slice(2);
        let outFile = null;
        const pos = [];
        for (let i = 0; i < args.length; i++) {
            if (args[i] === '-o') {
                if (outFile !== null) throw new Error('use -o only once');
                if (i + 1 >= args.length || !args[i + 1] || args[i + 1] === '-o') {
                    throw new Error('option -o requires an output file');
                }
                outFile = args[++i];
            } else pos.push(args[i]);
        }
        const file = pos[0], keyFile = pos[1] || path.join(os.homedir(), 'vetro-report-private.pem');
        if (!file || pos.length > 2) throw new Error(USAGE);
        if (outFile !== null) checkOutput(outFile, file, keyFile);
        const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
        const pem = fs.readFileSync(keyFile, 'utf8');
        const plain = reportCrypto.decrypt(envelope, pem, process.env.VETRO_REPORT_KEY_PASSPHRASE || undefined);
        if (outFile !== null) writePrivateFile(outFile, plain, file, keyFile);
        else process.stdout.write(plain);
    } catch (e) {
        console.error('decrypt failed: ' + (e && e.message ? e.message : e));
        process.exit(1);
    }
})();
