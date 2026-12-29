/* QR code (byte mode, error correction level M, versions 1-10) drawn as SVG. No library needed.
   Used on labels when a code has characters a Code 128 barcode cannot hold, such as Thai.
   window.WH_qrSvg(text, {size}) returns an <svg> string, or '' when the text is too long. */
(function () {
  // [data codewords per block..., ec codewords per block] for level M, versions 1-10
  const BLOCKS = [null,
    [[16], 10], [[28], 16], [[44], 26], [[32, 32], 18], [[43, 43], 24],
    [[27, 27, 27, 27], 16], [[31, 31, 31, 31], 18], [[38, 38, 39, 39], 22],
    [[36, 36, 36, 37, 37], 22], [[43, 43, 43, 43, 44], 26]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  // GF(256) with polynomial 0x11d
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function rsEc(data, n) {
    let gen = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= mul(gen[j], EXP[i]); }
      gen = next;
    }
    const res = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ res.shift(); res.push(0);
      if (f) for (let j = 0; j < n; j++) res[j] ^= mul(gen[j + 1], f);
    }
    return res;
  }
  function utf8(text) { return Array.from(new TextEncoder().encode(String(text))); }

  function encode(text) {
    const bytes = utf8(text);
    let ver = 0;
    for (let v = 1; v <= 10; v++) {
      const cap = BLOCKS[v][0].reduce((a, b) => a + b, 0) * 8;
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= cap) { ver = v; break; }
    }
    if (!ver) return null;
    const [dataBlocks, ecn] = BLOCKS[ver];
    const total = dataBlocks.reduce((a, b) => a + b, 0);
    // bit stream
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
    put(0, Math.min(4, total * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const cw = [];
    for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0xec; cw.length < total; pad ^= 0xec ^ 0x11) cw.push(pad);
    // split into blocks, add error correction, interleave
    const blocks = [], ecs = [];
    let k = 0;
    for (const n of dataBlocks) { const b = cw.slice(k, k + n); k += n; blocks.push(b); ecs.push(rsEc(b, ecn)); }
    const out = [];
    const maxLen = Math.max(...dataBlocks);
    for (let i = 0; i < maxLen; i++) blocks.forEach((b) => { if (i < b.length) out.push(b[i]); });
    for (let i = 0; i < ecn; i++) ecs.forEach((e) => out.push(e[i]));
    return { ver, codewords: out };
  }

  function matrix(text) {
    const enc = encode(text);
    if (!enc) return null;
    const { ver, codewords } = enc;
    const size = 17 + ver * 4;
    const m = Array.from({ length: size }, () => new Array(size).fill(null));
    const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < size && c < size) { m[r][c] = v; fixed[r][c] = true; } };
    const finder = (r, c) => {
      for (let i = -1; i <= 7; i++) for (let j = -1; j <= 7; j++) {
        const on = i >= 0 && i <= 6 && j >= 0 && j <= 6 && (i === 0 || i === 6 || j === 0 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4));
        set(r + i, c + j, on);
      }
    };
    finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
    for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const al = ALIGN[ver];
    for (const r of al) for (const c of al) {
      if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (r === al[al.length - 1] && c === 6)) continue;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) set(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1);
    }
    // reserve format areas and the dark module
    for (let i = 0; i < 9; i++) { if (!fixed[8][i]) set(8, i, false); if (!fixed[i][8]) set(i, 8, false); }
    for (let i = 0; i < 8; i++) { set(8, size - 1 - i, false); set(size - 1 - i, 8, false); }
    set(size - 8, 8, true);
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      const vbits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const b = ((vbits >> i) & 1) === 1;
        set(Math.floor(i / 3), size - 11 + (i % 3), b);
        set(size - 11 + (i % 3), Math.floor(i / 3), b);
      }
    }
    // data placement
    const dataBits = [];
    codewords.forEach((c) => { for (let i = 7; i >= 0; i--) dataBits.push((c >> i) & 1); });
    let bi = 0, up = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let t = 0; t < size; t++) {
        const r = up ? size - 1 - t : t;
        for (let d = 0; d < 2; d++) {
          const c = col - d;
          if (!fixed[r][c]) { m[r][c] = bi < dataBits.length ? dataBits[bi] === 1 : false; bi++; }
        }
      }
      up = !up;
    }
    const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
    function withMask(mi) {
      const g = m.map((row, r) => row.map((v, c) => (fixed[r][c] ? v : v !== MASKS[mi](r, c))));
      // format info: level M = 00
      let f = mi, rem = f;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
      const fbits = ((f << 10) | rem) ^ 0x5412;
      for (let i = 0; i < 15; i++) {
        const b = ((fbits >> i) & 1) === 1;
        // first copy, around the top-left finder
        if (i < 6) g[i][8] = b; else if (i === 6) g[7][8] = b; else if (i === 7) g[8][8] = b; else if (i === 8) g[8][7] = b; else g[8][14 - i] = b;
        // second copy, split between the top-right and bottom-left finders
        if (i < 8) g[8][size - 1 - i] = b; else g[size - 15 + i][8] = b;
      }
      return g;
    }
    function penalty(g) {
      let p = 0;
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < size; i++) {
        let run = 1;
        for (let j = 1; j < size; j++) {
          const a = pass ? g[j][i] : g[i][j], b = pass ? g[j - 1][i] : g[i][j - 1];
          if (a === b) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
        }
      }
      for (let i = 0; i < size - 1; i++) for (let j = 0; j < size - 1; j++) {
        const v = g[i][j];
        if (v === g[i + 1][j] && v === g[i][j + 1] && v === g[i + 1][j + 1]) p += 3;
      }
      let dark = 0;
      g.forEach((row) => row.forEach((v) => { if (v) dark++; }));
      p += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
      return p;
    }
    let best = null, bestP = Infinity;
    for (let mi = 0; mi < 8; mi++) { const g = withMask(mi); const p = penalty(g); if (p < bestP) { bestP = p; best = g; } }
    return best;
  }
  window.WH_qrMatrix = matrix;
  window.WH_qrSvg = function (text, opt) {
    const g = text && String(text).length ? matrix(text) : null;
    if (!g) return '';
    const n = g.length, q = 4, px = (opt && opt.size) || 64;
    let path = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (g[r][c]) path += `M${c + q} ${r + q}h1v1h-1z`;
    return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  };
})();
