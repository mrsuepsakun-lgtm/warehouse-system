/* Code 128 (set B) barcodes drawn as SVG, for product and shelf labels. No library needed.
   window.WH_barcodeSvg(text, {height}) returns an <svg> string, or '' when the text has characters set B cannot hold. */
(function () {
  // bar/space widths of the 107 Code 128 symbols (103 Start A, 104 Start B, 105 Start C, 106 Stop)
  const W = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 '
    + '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 '
    + '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 '
    + '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 '
    + '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 '
    + '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 '
    + '311141 411131 211412 211214 211232 2331112').split(' ');
  function modules(text) {
    const codes = [104];
    for (const ch of String(text)) {
      const c = ch.charCodeAt(0);
      if (c < 32 || c > 126) return null;
      codes.push(c - 32);
    }
    let sum = 104;
    for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
    codes.push(sum % 103, 106);
    return codes.map((v) => W[v]).join('');
  }
  window.WH_barcode128 = modules;
  window.WH_barcodeSvg = function (text, opt) {
    const m = modules(text);
    if (!m || !String(text).length) return '';
    const h = (opt && opt.height) || 48, quiet = 10;
    let x = quiet, bars = '';
    for (let i = 0; i < m.length; i++) {
      const w = +m[i];
      if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${w}" height="${h}"/>`;
      x += w;
    }
    const total = x + quiet;
    return `<svg class="bc" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${h}" preserveAspectRatio="none" role="img" aria-label="${String(text).replace(/[<>&"]/g, '')}"><rect width="${total}" height="${h}" fill="#fff"/><g fill="#000">${bars}</g></svg>`;
  };
})();
