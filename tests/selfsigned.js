// tests/selfsigned.js -- a throwaway self-signed TLS certificate, made in memory with node:crypto
// alone (no openssl, no file on disk, nothing checked in). For e2e tests whose local server has to
// answer https for a real host name mapped onto it (--host-resolver-rules).
//
// Why the SPKI hash: Chromium will not cache a response whose certificate had an error, even one
// that --ignore-certificate-errors let through (net/http/http_cache_transaction.cc
// WriteResponseInfoToEntry: IsCertStatusError -> stop caching; the flag only turns the error into
// OK and keeps the status bits). --ignore-certificate-errors-spki-list=<base64 sha256 of the SPKI>
// is different: the network service's IgnoreErrorsCertVerifier answers OK with a clean status for
// a certificate whose key is on the list, so the response is an ordinary, cacheable one.
//
//   const { make } = require('./tests/selfsigned');
//   const c = make({ hosts: ['imgs.search.brave.com'], days: 7 });
//   https.createServer({ cert: c.certPem, key: c.keyPem }, handler);
//   electron args: '--ignore-certificate-errors-spki-list=' + c.spkiSha256
//
// ECDSA P-256, X.509 v3, subject = issuer = CN of the first host, subjectAltName = every host.
// Pure: tested in imgcache-harness.js (parsed and verified by node's X509Certificate, then a real
// TLS handshake that trusts only this certificate).
'use strict';
const crypto = require('crypto');

/* ---- a minimal DER writer ------------------------------------------------------------------- */
function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag, content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}
const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));
function int(buf) {
  let b = Buffer.from(buf);
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}
function oid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const out = [40 * arcs[0] + arcs[1]];
  for (const a of arcs.slice(2)) {
    const chunk = [a & 0x7f];
    for (let v = Math.floor(a / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
function time(d) {
  const p = (n, w) => String(n).padStart(w || 2, '0');
  const tail = p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
  const y = d.getUTCFullYear();
  // RFC 5280 4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050.
  return y < 2050 ? tlv(0x17, Buffer.from(p(y % 100) + tail, 'ascii')) : tlv(0x18, Buffer.from(p(y, 4) + tail, 'ascii'));
}

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  subjectAltName: '2.5.29.17',
};

function pem(label, der) {
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
  return '-----BEGIN ' + label + '-----\n' + b64 + '\n-----END ' + label + '-----\n';
}

/**
 * make({ hosts, days }) -> { certPem, keyPem, certDer, spkiSha256, hosts, notBefore, notAfter }.
 * hosts: DNS names for the subjectAltName (the first is also the CN). days: validity from an
 * hour ago (default 7). spkiSha256 is base64(sha256(SubjectPublicKeyInfo DER)), the form
 * --ignore-certificate-errors-spki-list takes.
 */
function make(opts) {
  const o = opts || {};
  const hosts = (Array.isArray(o.hosts) && o.hosts.length ? o.hosts : ['localhost']).map(String);
  const days = Number(o.days) > 0 ? Number(o.days) : 7;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const notBefore = new Date(Date.now() - 3600 * 1000);
  const notAfter = new Date(Date.now() + days * 86400 * 1000);
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; serial[0] |= 0x01;
  const sigAlg = seq(oid(OID.ecdsaSha256));
  const name = seq(set(seq(oid(OID.commonName), tlv(0x0c, Buffer.from(hosts[0], 'utf8')))));
  const san = seq(...hosts.map((h) => tlv(0x82, Buffer.from(h, 'ascii'))));   // [2] dNSName, IA5String
  const extensions = tlv(0xa3, seq(seq(oid(OID.subjectAltName), tlv(0x04, san))));
  const tbs = seq(
    tlv(0xa0, int([2])),          // [0] EXPLICIT version: v3
    int(serial),
    sigAlg,
    name,                          // issuer
    seq(time(notBefore), time(notAfter)),
    name,                          // subject (self-signed)
    spki,
    extensions);
  const sig = crypto.sign('sha256', tbs, privateKey);   // DER ECDSA-Sig-Value
  const certDer = seq(tbs, sigAlg, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  return {
    certPem: pem('CERTIFICATE', certDer),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    certDer,
    spkiSha256: crypto.createHash('sha256').update(spki).digest('base64'),
    hosts,
    notBefore,
    notAfter,
  };
}

module.exports = { make };
