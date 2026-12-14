'use strict';
const fs = require('node:fs');

function scan(buf, size, from, ht, ent, mask, limit, used, state) {
  let i = from;
  while (buf[i] < 97) i++;

  while (i < size) {
    const start = i;
    let h = Math.imul(0x811c9dc5 ^ buf[i], 0x9e3779b1);
    let b = buf[++i];
    // 4x unrolled byte scan to reduce loop back-edges and avoid inner-loop OSR on long words
    while (b >= 97) {
      h = Math.imul(h ^ b, 0x9e3779b1);
      b = buf[++i];
      if (b < 97) break;
      h = Math.imul(h ^ b, 0x9e3779b1);
      b = buf[++i];
      if (b < 97) break;
      h = Math.imul(h ^ b, 0x9e3779b1);
      b = buf[++i];
      if (b < 97) break;
      h = Math.imul(h ^ b, 0x9e3779b1);
      b = buf[++i];
    }
    const len = i - start;

    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h = ((h ^ (h >>> 13)) >>> 2) | 1; // Positive 30-bit V8 Smi, never 0
    const tag = h & 0x3ff00000; // 10-bit hash tag in bits 20..29

    let s = (h - 1) & mask;
    for (;;) {
      s = (s + 1) & mask;
      const slot = ht[s];
      if (slot === 0) {
        const nid = ++used;
        const ep = nid << 2;
        ent[ep] = h;
        ent[ep + 1] = start;
        ent[ep + 2] = len;
        ent[ep + 3] = 1;
        ht[s] = tag | nid;
        if (used >= limit) {
          do { i++; } while (buf[i] < 97);
          state[0] = used;
          return i;
        }
        break;
      }
      if ((slot & 0x3ff00000) === tag) {
        const ep = (slot & 0xfffff) << 2;
        if (ent[ep] === h && ent[ep + 2] === len) {
          const es = ent[ep + 1];
          const last = len - 1;
          if (buf[es + last] === buf[start + last]) {
            if (len <= 64) {
              let k = 0;
              while (k < last && buf[es + k] === buf[start + k]) k++;
              if (k === last) {
                ent[ep + 3]++;
                break;
              }
            } else if (buf.compare(buf, es, es + last, start, start + last) === 0) {
              ent[ep + 3]++;
              break;
            }
          }
        }
      }
    }
    do { i++; } while (buf[i] < 97);
  }
  state[0] = used;
  return i;
}

function cmpWord(buf, s1, l1, s2, l2) {
  if (buf[s1] !== buf[s2]) return buf[s1] - buf[s2];
  const m = l1 < l2 ? l1 : l2;
  for (let k = 1; k < m; k++) {
    const d = buf[s1 + k] - buf[s2 + k];
    if (d !== 0) return d;
  }
  return l1 - l2;
}

function formatTop10(buf, ent, used) {
  const topS = new Int32Array(10);
  const topL = new Int32Array(10);
  const topC = new Int32Array(10);
  let topLen = 0;
  let minC = 0;
  let minB0 = 256;

  for (let id = 1; id <= used; id++) {
    const ep = id << 2;
    const c = ent[ep + 3];
    if (topLen === 10 && c < minC) continue;
    const st = ent[ep + 1];
    const ln = ent[ep + 2];
    if (topLen === 10 && c === minC) {
      const b0 = buf[st];
      if (b0 > minB0) continue;
      if (b0 === minB0 && cmpWord(buf, st, ln, topS[9], topL[9]) >= 0) continue;
    }
    let pos = topLen;
    while (pos > 0) {
      const pc = topC[pos - 1];
      if (c < pc || (c === pc && cmpWord(buf, st, ln, topS[pos - 1], topL[pos - 1]) > 0)) break;
      pos--;
    }
    if (pos < 10) {
      const stop = topLen < 10 ? topLen++ : 9;
      for (let j = stop; j > pos; j--) {
        topS[j] = topS[j - 1];
        topL[j] = topL[j - 1];
        topC[j] = topC[j - 1];
      }
      topS[pos] = st;
      topL[pos] = ln;
      topC[pos] = c;
      minC = topC[topLen - 1];
      minB0 = buf[topS[topLen - 1]];
    }
  }

  let out = '';
  for (let j = 0; j < topLen; j++) {
    out += buf.toString('latin1', topS[j], topS[j] + topL[j]) + ' ' + topC[j] + '\n';
  }
  return out;
}

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const files = fs.readdirSync(inDir);
let inName = '';
for (let i = 0; i < files.length; i++) {
  if (files[i].endsWith('.in')) { inName = files[i]; break; }
}
const id = inName.slice(0, -3);

const fd = fs.openSync(inDir + '/' + inName, 'r');
const fileSize = fs.fstatSync(fd).size;
const buf = Buffer.allocUnsafeSlow(fileSize + 8);
let size = 0;
while (size < fileSize) {
  const r = fs.readSync(fd, buf, size, fileSize - size, null);
  if (r <= 0) break;
  size += r;
}
fs.closeSync(fd);
// Double sentinel at actual bytes read: buf[size]=0 terminates words; buf[size+1]=97 terminates whitespace skip
buf[size] = 0;
buf[size + 1] = 97;

let cap = 64;
const capTarget = size > 524288 ? 131072 : (size >>> 2);
while (cap < capTarget) cap <<= 1;
let ht = new Int32Array(cap);
let limit = (cap * 3) >>> 2;
let ent = new Int32Array((limit + 2) << 2);
const state = new Int32Array(1);

let pos = 0;
while (pos < size) {
  pos = scan(buf, size, pos, ht, ent, cap - 1, limit, state[0], state);
  if (pos < size) {
    cap <<= 1;
    limit = (cap * 3) >>> 2;
    const newHt = new Int32Array(cap);
    const mask = cap - 1;
    const used = state[0];
    if (limit + 2 > (ent.length >>> 2)) {
      const newEnt = new Int32Array((limit + 2) << 2);
      newEnt.set(ent);
      ent = newEnt;
    }
    for (let u = 1; u <= used; u++) {
      const h = ent[u << 2];
      let s = h & mask;
      while (newHt[s] !== 0) s = (s + 1) & mask;
      newHt[s] = (h & 0x3ff00000) | u;
    }
    ht = newHt;
  }
}

const out = formatTop10(buf, ent, state[0]);
const outFile = outDir + '/' + id + '.out';
try {
  fs.writeFileSync(outFile, out);
} catch {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outFile, out);
}
