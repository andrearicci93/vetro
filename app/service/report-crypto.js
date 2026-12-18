'use strict';
// Encryption of sensitive diagnostic reports (full=1 / keyraw=1) to the developer's public key,
// done in the service BEFORE the report is served: the plaintext never leaves the TV process and
// never transits the LAN in clear. Written for the oldest runtime the service runs on (Node 4.4 on
// Tizen 5.5, see compat.js): plain crypto module, no WebCrypto, OAEP hash chosen by runtime version
// (the oaepHash option exists since Node 15; older runtimes use the OAEP default, SHA-1) and recorded
// in the envelope's alg field so the decrypt side always knows what to use.
//
// Envelope v2 (JSON): {v:2, alg:'RSA-OAEP-<SHA1|SHA256>+AES-256-CBC+HMAC-SHA256',
//   k: base64(RSA-OAEP(wrapped 64-byte key material)), iv: base64(16 B),
//   data: base64(AES-256-CBC plaintext), mac: base64(HMAC-SHA256(iv||data))}
// The 64 wrapped bytes are 32 AES key + 32 HMAC key. Encrypt-then-MAC over iv||ciphertext.
var crypto = require('crypto');
var PUBLIC_KEY_PEM = require('./report-key.js');
var CONST = crypto.constants || require('constants');
var OAEP = CONST.RSA_PKCS1_OAEP_PADDING;
var NODE_MAJOR = parseInt(String(process.versions && process.versions.node || '0').split('.')[0], 10) || 0;
var ALG_RE = /^RSA-OAEP-(SHA1|SHA256)\+AES-256-CBC\+HMAC-SHA256$/;

function b64buf(s) { return Buffer.from(String(s == null ? '' : s), 'base64'); }
function safeEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var r = 0;
    for (var i = 0; i < a.length; i++) r |= a[i] ^ b[i];
    return r === 0;
}
// OAEP options for a public key: SHA-256 when the runtime honors oaepHash (Node >= 15), else the default.
function oaepPublicOptions(pem) {
    var opts = {key: pem, padding: OAEP};
    if (NODE_MAJOR >= 15) {
        try {
            crypto.publicEncrypt({key: pem, padding: OAEP, oaepHash: 'sha256'}, Buffer.from([0]));
            opts.oaepHash = 'sha256';
        } catch (e) { /* runtime refuses the option: keep the default hash */ }
    }
    return opts;
}
function encrypt(plainText, pubPem) {
    var opts = oaepPublicOptions(pubPem || PUBLIC_KEY_PEM);
    var hashWord = opts.oaepHash === 'sha256' ? 'SHA256' : 'SHA1';
    var keyMat = crypto.randomBytes(64);
    var iv = crypto.randomBytes(16);
    var cipher = crypto.createCipheriv('aes-256-cbc', keyMat.slice(0, 32), iv);
    var data = Buffer.concat([cipher.update(Buffer.from(String(plainText), 'utf8')), cipher.final()]);
    var mac = crypto.createHmac('sha256', keyMat.slice(32)).update(Buffer.concat([iv, data])).digest();
    var wrapped = crypto.publicEncrypt(opts, keyMat);
    return {
        v: 2,
        alg: 'RSA-OAEP-' + hashWord + '+AES-256-CBC+HMAC-SHA256',
        k: wrapped.toString('base64'),
        iv: iv.toString('base64'),
        data: data.toString('base64'),
        mac: mac.toString('base64')
    };
}
function decrypt(envelope, privPem, passphrase) {
    if (!envelope || envelope.v !== 2 || typeof envelope.alg !== 'string') throw new Error('not a vetro encrypted report (expected envelope v2)');
    var m = ALG_RE.exec(envelope.alg);
    if (!m) throw new Error('unknown envelope alg');
    var priv = {key: privPem, padding: OAEP};
    if (passphrase) priv.passphrase = passphrase;
    if (m[1] === 'SHA256') priv.oaepHash = 'sha256';
    var keyMat;
    try {
        keyMat = crypto.privateDecrypt(priv, b64buf(envelope.k));
    } catch (e) {
        // The runtime honored a different OAEP hash than the envelope declares: try the other one.
        var alt = {key: privPem, padding: OAEP, oaepHash: m[1] === 'SHA256' ? 'sha1' : 'sha256'};
        if (passphrase) alt.passphrase = passphrase;
        keyMat = crypto.privateDecrypt(alt, b64buf(envelope.k));
    }
    if (keyMat.length !== 64) throw new Error('bad wrapped key length');
    var iv = b64buf(envelope.iv), data = b64buf(envelope.data), mac = b64buf(envelope.mac);
    if (iv.length !== 16 || mac.length !== 32 || !data.length) throw new Error('bad envelope field lengths');
    var expect = crypto.createHmac('sha256', keyMat.slice(32)).update(Buffer.concat([iv, data])).digest();
    if (!safeEqual(expect, mac)) throw new Error('HMAC mismatch: wrong key or tampered file');
    var dec = crypto.createDecipheriv('aes-256-cbc', keyMat.slice(0, 32), iv);
    return Buffer.concat([dec.update(data), dec.final()]).toString('utf8');
}
module.exports = {encrypt: encrypt, decrypt: decrypt, ALG_RE: ALG_RE};
