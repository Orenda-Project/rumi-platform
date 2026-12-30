/**
 * A small QR code maker, so the coach page can show the phone link as a code to scan without loading anything
 * from the internet.
 *
 *   JugnuQR.matrix(text)  → array of rows, each an array of true (dark) / false (light)
 *   JugnuQR.svg(text, px) → an <svg> string, with the quiet border a scanner needs
 *
 * Scope, kept small on purpose: byte mode (any UTF-8 text), error correction level M, versions 1 to 10 (up to 213
 * bytes), all eight mask patterns with the standard's scoring to pick one. Written from the QR code standard
 * (ISO/IEC 18004).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JugnuQR = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Level M, versions 1..10: [error-correction bytes per block, blocks in group 1, data bytes each, blocks in group 2, data bytes each]
  var BLOCKS = [null,
    [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44]];
  var ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  // Arithmetic in the field GF(256) the standard uses (polynomial x^8 + x^4 + x^3 + x^2 + 1).
  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i += 1) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
    for (var j = 255; j < 512; j += 1) EXP[j] = EXP[j - 255];
  }());
  function mul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }

  /** The error-correction bytes for one block of data. */
  function ecBytes(data, n) {
    var gen = [1];
    for (var i = 0; i < n; i += 1) {
      var next = new Array(gen.length + 1).fill(0);
      for (var j = 0; j < gen.length; j += 1) { next[j] ^= gen[j]; next[j + 1] ^= mul(gen[j], EXP[i]); }
      gen = next;
    }
    var rem = new Array(n).fill(0);
    data.forEach(function (d) {
      var f = d ^ rem.shift();
      rem.push(0);
      for (var k = 0; k < n; k += 1) rem[k] ^= mul(gen[k + 1], f);
    });
    return rem;
  }

  function utf8(text) {
    var s = unescape(encodeURIComponent(String(text)));
    var out = [];
    for (var i = 0; i < s.length; i += 1) out.push(s.charCodeAt(i));
    return out;
  }

  function dataCapacity(v) { var b = BLOCKS[v]; return b[1] * b[2] + b[3] * b[4]; }

  /** The smallest version that holds the bytes, or 0 when the text is too long. */
  function versionFor(n) {
    for (var v = 1; v <= 10; v += 1) {
      var header = 4 + (v < 10 ? 8 : 16);
      if (n * 8 + header <= dataCapacity(v) * 8) return v;
    }
    return 0;
  }

  /** The final sequence of bytes: data and error correction, block by block, interleaved. */
  function codewords(bytes, v) {
    var bits = [];
    var push = function (val, len) { for (var i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1); };
    push(4, 4);
    push(bytes.length, v < 10 ? 8 : 16);
    bytes.forEach(function (b) { push(b, 8); });
    var cap = dataCapacity(v) * 8;
    for (var t = 0; t < 4 && bits.length < cap; t += 1) bits.push(0);
    while (bits.length % 8) bits.push(0);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (var pad = 0; data.length < cap / 8; pad += 1) data.push(pad % 2 ? 0x11 : 0xec);

    var spec = BLOCKS[v];
    var blocks = [];
    var at = 0;
    [[spec[1], spec[2]], [spec[3], spec[4]]].forEach(function (g) {
      for (var k = 0; k < g[0]; k += 1) { var d = data.slice(at, at + g[1]); at += g[1]; blocks.push({ d: d, e: ecBytes(d, spec[0]) }); }
    });
    var out = [];
    var longest = Math.max(spec[2], spec[4]);
    for (var c = 0; c < longest; c += 1) blocks.forEach(function (b) { if (c < b.d.length) out.push(b.d[c]); });
    for (var e = 0; e < spec[0]; e += 1) blocks.forEach(function (b) { out.push(b.e[e]); });
    return out;
  }

  function bch(value, poly, len, total) {
    var v = value << (total - len);
    var top = total - 1;
    var plen = poly.toString(2).length;
    for (var i = top; i >= plen - 1; i -= 1) if ((v >> i) & 1) v ^= poly << (i - (plen - 1));
    return (value << (total - len)) | v;
  }

  var MASKS = [
    function (r, c) { return (r + c) % 2 === 0; },
    function (r) { return r % 2 === 0; },
    function (r, c) { return c % 3 === 0; },
    function (r, c) { return (r + c) % 3 === 0; },
    function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
    function (r, c) { return ((r * c) % 2) + ((r * c) % 3) === 0; },
    function (r, c) { return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; },
    function (r, c) { return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; },
  ];

  /** The fixed parts of the code (corner squares, timing lines, small alignment squares) and which cells they take. */
  function frame(v) {
    var n = 17 + 4 * v;
    var m = [], used = [];
    for (var r = 0; r < n; r += 1) { m.push(new Array(n).fill(false)); used.push(new Array(n).fill(false)); }
    var set = function (r, c, dark) { if (r >= 0 && r < n && c >= 0 && c < n) { m[r][c] = dark; used[r][c] = true; } };
    var finder = function (r0, c0) {
      for (var r = -1; r <= 7; r += 1) for (var c = -1; c <= 7; c += 1) {
        var inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        var dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(r0 + r, c0 + c, dark);
      }
    };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    for (var i = 8; i < n - 8; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    var a = ALIGN[v];
    a.forEach(function (r0) { a.forEach(function (c0) {
      // the three corners that hold the big squares have no small square
      var last = a[a.length - 1];
      if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === last) || (r0 === last && c0 === 6)) return;
      for (var r = -2; r <= 2; r += 1) for (var c = -2; c <= 2; c += 1) set(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }); });
    // Cells kept for the format information (written once the mask is chosen), and the one always-dark cell.
    for (var k = 0; k < 9; k += 1) { if (!used[8][k]) set(8, k, false); if (!used[k][8]) set(k, 8, false); }
    for (var q = 0; q < 8; q += 1) { set(8, n - 1 - q, false); set(n - 1 - q, 8, false); }
    set(n - 8, 8, true);
    if (v >= 7) {
      var info = bch(v, 0x1f25, 6, 18);
      for (var b = 0; b < 18; b += 1) {
        var bit = ((info >> b) & 1) === 1;
        set(Math.floor(b / 3), n - 11 + (b % 3), bit);
        set(n - 11 + (b % 3), Math.floor(b / 3), bit);
      }
    }
    return { n: n, m: m, used: used };
  }

  function writeFormat(m, n, mask) {
    // Level M is 00 in the format bits; the result is combined with a fixed pattern so it is never all light.
    var bits = bch(mask, 0x537, 5, 15) ^ 0x5412;
    for (var i = 0; i < 15; i += 1) {
      var bit = ((bits >> i) & 1) === 1;
      // one copy around the top-left corner square
      if (i < 6) m[i][8] = bit; else if (i < 8) m[i + 1][8] = bit; else m[8][i === 8 ? 7 : 14 - i] = bit;
      // the other copy split between the top-right and bottom-left corners
      if (i < 8) m[8][n - 1 - i] = bit; else m[n - 15 + i][8] = bit;
    }
  }

  function penalty(m, n) {
    var score = 0, r, c, k;
    var line = function (get) {
      for (var a = 0; a < n; a += 1) {
        var run = 1;
        for (var b = 1; b < n; b += 1) {
          if (get(a, b) === get(a, b - 1)) run += 1;
          else { if (run >= 5) score += run - 2; run = 1; }
        }
        if (run >= 5) score += run - 2;
        for (var s = 0; s + 10 < n; s += 1) {
          var p = '';
          for (k = 0; k < 11; k += 1) p += get(a, s + k) ? '1' : '0';
          if (p === '10111010000' || p === '00001011101') score += 40;
        }
      }
    };
    line(function (a, b) { return m[a][b]; });
    line(function (a, b) { return m[b][a]; });
    for (r = 0; r < n - 1; r += 1) for (c = 0; c < n - 1; c += 1) {
      if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
    }
    var dark = 0;
    for (r = 0; r < n; r += 1) for (c = 0; c < n; c += 1) if (m[r][c]) dark += 1;
    score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
    return score;
  }

  function matrix(text) {
    var bytes = utf8(text);
    var v = versionFor(bytes.length);
    if (!v) throw new Error('JugnuQR: the text is too long for a code (' + bytes.length + ' bytes)');
    var words = codewords(bytes, v);
    var bits = [];
    words.forEach(function (w) { for (var i = 7; i >= 0; i -= 1) bits.push((w >> i) & 1); });
    var best = null;
    for (var mask = 0; mask < 8; mask += 1) {
      var f = frame(v);
      var n = f.n, m = f.m, at = 0, up = true;
      for (var col = n - 1; col > 0; col -= 2) {
        if (col === 6) col -= 1; // the vertical timing line takes a whole column
        for (var step = 0; step < n; step += 1) {
          var row = up ? n - 1 - step : step;
          for (var d = 0; d < 2; d += 1) {
            var c = col - d;
            if (f.used[row][c]) continue;
            var bit = at < bits.length ? bits[at] === 1 : false;
            at += 1;
            m[row][c] = MASKS[mask](row, c) ? !bit : bit;
          }
        }
        up = !up;
      }
      writeFormat(m, n, mask);
      var p = penalty(m, n);
      if (!best || p < best.p) best = { p: p, m: m };
    }
    return best.m;
  }

  function svg(text, px) {
    var m = matrix(text);
    var n = m.length, q = 4, size = n + q * 2;
    var d = '';
    for (var r = 0; r < n; r += 1) for (var c = 0; c < n; c += 1) if (m[r][c]) d += 'M' + (c + q) + ' ' + (r + q) + 'h1v1h-1z';
    var side = px || 220;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" width="' + side + '" height="' + side + '" shape-rendering="crispEdges" role="img" aria-label="QR code">'
      + '<rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + d + '" fill="#001F3F"/></svg>';
  }

  return { matrix: matrix, svg: svg, versionFor: versionFor };
}));
