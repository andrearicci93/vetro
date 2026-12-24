'use strict';
// CLI regression tests for private, atomic report output. Every key and report below is synthetic
// and lives in a temporary directory; no default key, device, network, or firmware helper is used.
const assert = require('assert').strict;
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');
const reportCrypto = require('../service/report-crypto.js');

const script = path.join(__dirname, '..', 'scripts', 'decrypt-report.cjs');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-decrypt-report-'));
const childEnv = Object.assign({}, process.env, {HOME: directory, USERPROFILE: directory});
delete childEnv.VETRO_REPORT_KEY_PASSPHRASE;

function fixture(name, envelope, privatePem) {
    const dir = path.join(directory, name);
    fs.mkdirSync(dir);
    const input = path.join(dir, 'input.enc.json');
    const key = path.join(dir, 'private-key.pem');
    fs.writeFileSync(input, JSON.stringify(envelope), {mode: 0o600});
    fs.writeFileSync(key, privatePem, {mode: 0o600});
    return {dir, input, key};
}

function run(args, preload) {
    const prefix = preload ? ['--require', preload] : [];
    const result = spawnSync(process.execPath, prefix.concat(script, args), {
        encoding: 'utf8', env: childEnv, timeout: 20000
    });
    assert.ifError(result.error);
    return result;
}

function assertSuccess(result) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '', 'file output must not also go to stdout');
}

function assertFailure(result) {
    assert.notEqual(result.status, 0, 'command should fail');
    assert.equal(result.stdout, '', 'failures must not leak plaintext to stdout');
    assert.ok(result.stderr.length > 0, 'failure should be explained on stderr');
}

function mode(file) {
    return fs.statSync(file).mode & 0o777;
}

function names(f) {
    return fs.readdirSync(f.dir).sort();
}

try {
    const pair = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
    const publicPem = pair.publicKey.export({type: 'spki', format: 'pem'});
    const privatePem = pair.privateKey.export({type: 'pkcs8', format: 'pem'});
    const plain = JSON.stringify({format: 'vetro-diagnostics', message: 'synthetic report', value: 42}, null, 2) + '\n';
    const envelope = reportCrypto.encrypt(plain, publicPem);

    // Without -o, the decrypted report remains on stdout and no output file is created.
    {
        const f = fixture('stdout', envelope, privatePem);
        const inputBefore = fs.readFileSync(f.input);
        const result = run([f.input, f.key]);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, plain);
        assert.equal(result.stderr, '');
        assert.ok(inputBefore.equals(fs.readFileSync(f.input)), 'stdout mode leaves the input unchanged');
        assert.deepEqual(names(f), ['input.enc.json', 'private-key.pem']);
    }

    // A new output is private and is written without a stdout copy.
    {
        const f = fixture('new-output', envelope, privatePem);
        const output = path.join(f.dir, 'output.json');
        const result = run([f.input, f.key, '-o', output]);
        assertSuccess(result);
        assert.equal(fs.readFileSync(output, 'utf8'), plain);
        assert.equal(mode(output), 0o600);
        assert.deepEqual(names(f), ['input.enc.json', 'output.json', 'private-key.pem'].sort());
    }

    // Replacing an ordinary 0644 file must not retain its permissive mode or modify the input.
    {
        const f = fixture('existing-output', envelope, privatePem);
        const output = path.join(f.dir, 'output.json');
        fs.writeFileSync(output, 'old synthetic contents\n', {mode: 0o644});
        fs.chmodSync(output, 0o644);
        const inputBefore = fs.readFileSync(f.input);
        const inputMode = mode(f.input);
        const result = run([f.input, f.key, '-o', output]);
        assertSuccess(result);
        assert.equal(fs.readFileSync(output, 'utf8'), plain);
        assert.equal(mode(output), 0o600, 'replacement fixes the existing 0644 permissions');
        assert.ok(inputBefore.equals(fs.readFileSync(f.input)), 'output replacement leaves the input unchanged');
        assert.equal(mode(f.input), inputMode);
        assert.deepEqual(names(f), ['input.enc.json', 'output.json', 'private-key.pem'].sort());
    }

    // A symbolic-link destination is refused, so neither the link nor its target is replaced.
    if (process.platform !== 'win32') {
        const f = fixture('symlink-output', envelope, privatePem);
        const target = path.join(f.dir, 'target.json');
        const output = path.join(f.dir, 'output.json');
        fs.writeFileSync(target, 'synthetic target contents\n', {mode: 0o644});
        fs.symlinkSync(target, output);
        const targetBefore = fs.readFileSync(target);
        const namesBefore = names(f);
        const result = run([f.input, f.key, '-o', output]);
        assertFailure(result);
        assert.ok(fs.lstatSync(output).isSymbolicLink(), 'the symbolic link itself is preserved');
        assert.ok(targetBefore.equals(fs.readFileSync(target)), 'the symbolic-link target is unchanged');
        assert.deepEqual(names(f), namesBefore, 'no temporary file remains');
    }

    // The encrypted input cannot be replaced by its own decrypted contents.
    {
        const f = fixture('input-alias', envelope, privatePem);
        const inputBefore = fs.readFileSync(f.input);
        const namesBefore = names(f);
        const result = run([f.input, f.key, '-o', f.input]);
        assertFailure(result);
        assert.ok(inputBefore.equals(fs.readFileSync(f.input)));
        assert.deepEqual(names(f), namesBefore);
    }

    // A missing -o value is an error, not a request to fall back to stdout.
    {
        const f = fixture('missing-output-value', envelope, privatePem);
        const inputBefore = fs.readFileSync(f.input);
        const namesBefore = names(f);
        const result = run([f.input, f.key, '-o']);
        assertFailure(result);
        assert.ok(inputBefore.equals(fs.readFileSync(f.input)));
        assert.deepEqual(names(f), namesBefore);
    }

    // A pre-existing key file, its aliases and ambiguous output arguments must be safe.
    {
        const f = fixture('protected-paths', envelope, privatePem);
        const alias = path.join(f.dir, 'alias.pem');
        fs.linkSync(f.key, alias);
        const before = names(f);
        for (const target of [f.key, alias]) assertFailure(run([f.input, f.key, '-o', target]));
        assertFailure(run([f.input, f.key, '-o', path.join(f.dir, 'one'), '-o', path.join(f.dir, 'two')]));
        assert.deepEqual(names(f), before);
        assert.equal(fs.readFileSync(f.key, 'utf8'), privatePem);
        assert.equal(fs.statSync(alias).ino, fs.statSync(f.key).ino);
    }

    // A directory cannot be replaced with a report.
    {
        const f = fixture('directory', envelope, privatePem);
        const output = path.join(f.dir, 'destination');
        fs.mkdirSync(output);
        const keep = path.join(output, 'keep.txt');
        fs.writeFileSync(keep, 'keep this directory\n');
        const namesBefore = names(f);
        const result = run([f.input, f.key, '-o', output]);
        assertFailure(result);
        assert.equal(fs.readFileSync(keep, 'utf8'), 'keep this directory\n');
        assert.deepEqual(names(f), namesBefore, 'rejected output leaves no temporary file');
    }

    // Simulate a filesystem error after the private temporary file has been written.
    {
        const f = fixture('rename-failure', envelope, privatePem);
        const preload = path.join(f.dir, 'rename-error.cjs');
        const output = path.join(f.dir, 'previous.json');
        fs.writeFileSync(output, 'previous report');
        fs.writeFileSync(preload, "require('node:fs').renameSync = () => { throw Error('simulated rename failure'); };");
        const before = names(f);
        const result = run([f.input, f.key, '-o', output], preload);
        assertFailure(result);
        assert.match(result.stderr, /simulated rename failure/);
        assert.equal(fs.readFileSync(output, 'utf8'), 'previous report');
        assert.deepEqual(names(f), before, 'failed replacement removes the temporary file');
    }

    console.log('PASS decrypt-report: private atomic output, 0644 replacement, symlink/input guards, missing -o, cleanup, stdout compatibility');
} finally {
    fs.rmSync(directory, {recursive: true, force: true});
}
