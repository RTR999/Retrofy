/* ============================================================================
 * Retrofy Core — pure, DOM-free render kernel.
 * Loaded by: index.html (fallback paint path), worker.js (main path),
 *            tests/core.test.js (Node).
 * No canvas, no document, no window: pure math in → colors/svg/text out.
 * ==========================================================================*/
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RetrofyCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Palettes (sRGB triplets)
   * ------------------------------------------------------------------ */
  var PALETTES = {
    gameboy: [[15, 56, 15], [48, 98, 48], [139, 172, 15], [155, 188, 15]],
    mac: [[0, 0, 0], [255, 255, 255]],
    pico8: [
      [0, 0, 0], [29, 43, 83], [126, 37, 83], [0, 135, 81],
      [171, 82, 54], [95, 87, 79], [194, 195, 199], [255, 241, 232],
      [255, 0, 77], [255, 163, 0], [255, 236, 39], [0, 228, 54],
      [41, 173, 255], [131, 118, 156], [255, 119, 168], [255, 204, 170]
    ],
    cga: [[0, 0, 0], [85, 255, 255], [255, 85, 255], [255, 255, 255]],
    c64: [
      [0, 0, 0], [255, 255, 255], [136, 0, 0], [170, 255, 238],
      [204, 68, 204], [0, 204, 85], [0, 0, 170], [238, 238, 119],
      [221, 136, 85], [102, 68, 0], [255, 119, 119], [51, 51, 51],
      [119, 119, 119], [170, 255, 102], [0, 136, 255], [187, 187, 187]
    ],
    zx: [
      [0, 0, 0], [0, 0, 205], [205, 0, 0], [205, 0, 205],
      [0, 205, 0], [0, 205, 205], [205, 205, 0], [205, 205, 205],
      [0, 0, 255], [255, 0, 0], [255, 0, 255], [0, 255, 0],
      [0, 255, 255], [255, 255, 0], [255, 255, 255]
    ],
    amber: [[24, 8, 0], [255, 176, 0]]
  };

  /* Glyph ramps, always ordered dark → light. */
  var CHARSETS = {
    ascii: ['@', '%', '#', '*', '+', '=', '-', ':', '.', ' '],
    blocks: ['\u2588', '\u2593', '\u2592', '\u2591', ' '],
    binary: ['0', '1']
  };

  /* One-click looks. Keys must match the palette ids where relevant. */
  var PRESETS = {
    'gameboy': { palette: 'gameboy', dither: 'floyd', ditherStrength: 1, shape: 'square', colorDetail: 16, gap: 0, bg: '#0f380f', res: 100 },
    'mac1984': { palette: 'mac', dither: 'atkinson', ditherStrength: 1, shape: 'square', colorDetail: 2, gap: 0, bg: '#ffffff', res: 110 },
    'pico8': { palette: 'pico8', dither: 'floyd', ditherStrength: 0.8, shape: 'square', colorDetail: 16, gap: 0, bg: '#000000', res: 100 },
    'c64': { palette: 'c64', dither: 'none', ditherStrength: 1, shape: 'square', colorDetail: 16, gap: 1, bg: '#352879', res: 90 },
    'cga-arcade': { palette: 'cga', dither: 'bayer8', ditherStrength: 1, shape: 'square', colorDetail: 4, gap: 0, bg: '#000000', res: 120 },
    'led-matrix': { palette: 'amber', dither: 'bayer8', ditherStrength: 0.6, shape: 'circle', colorDetail: 2, gap: 2, bg: '#0a0400', res: 90 },
    'ascii': { palette: 'grayscale', dither: 'floyd', ditherStrength: 1, shape: 'ascii', colorDetail: 16, gap: 0, bg: '#000000', res: 120 },
    'blueprint': { palette: 'custom', customHex: '#0b1f3a, #123a63, #1f6fb2, #7fc4e8, #ffffff', dither: 'floyd', ditherStrength: 1, shape: 'square', colorDetail: 16, gap: 0, bg: '#0b1f3a', res: 110 }
  };

  /* 8x8 ordered (Bayer) matrix, normalised to -0.5 .. +0.5 */
  var BAYER_RAW = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
    12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
    15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21
  ];
  var BAYER = new Float32Array(64);
  for (var bi = 0; bi < 64; bi++) BAYER[bi] = BAYER_RAW[bi] / 64 - 0.5;

  /* ------------------------------------------------------------------ *
   * Color math — sRGB <-> OKLab (perceptually uniform nearest-colour)
   * ------------------------------------------------------------------ */
  var D2R = Math.PI / 180;

  function srgbToLinear(c) {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  /**
   * Converts sRGB (0-255) to OKLab. Writes into `out` (length >= 3) and
   * returns it, so hot loops allocate nothing.
   */
  function srgbToOklab(r, g, b, out) {
    var lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
    var l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
    var m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
    var s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
    var l_ = Math.cbrt(l), m_ = Math.cbrt(m), s_ = Math.cbrt(s);
    out[0] = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
    out[1] = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
    out[2] = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
    return out;
  }

  /** Perceptual luminance 0-1 (CIE-ish, from sRGB), used for text ramps. */
  function luminance(r, g, b) {
    return (0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b));
  }

  /* ------------------------------------------------------------------ *
   * Parsing helpers
   * ------------------------------------------------------------------ */
  function hexToRgb(hex) {
    if (typeof hex !== 'string') return [0, 0, 0];
    var h = hex.trim().replace(/^#/, '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return [0, 0, 0];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function rgbToHex(r, g, b) {
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  /**
   * Parses a free-form list of hex colours.
   * Accepts `#fff`, `fff`, `#ffffff`, `#ffffff80` (alpha ignored) and any
   * mix of comma / semicolon / space separators.
   * @returns {{colors: number[][], invalid: string[]}}
   */
  function parseHexList(input) {
    var colors = [], invalid = [];
    var tokens = String(input || '').split(/[\s,;]+/).filter(Boolean);
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i].replace(/^#/, '').replace(/^0x/i, '');
      if (t.length === 3) {
        if (!/^[0-9a-fA-F]{3}$/.test(t)) { invalid.push(tokens[i]); continue; }
        colors.push([parseInt(t[0] + t[0], 16), parseInt(t[1] + t[1], 16), parseInt(t[2] + t[2], 16)]);
      } else if (t.length === 6 || t.length === 8) {
        if (!/^[0-9a-fA-F]+$/.test(t)) { invalid.push(tokens[i]); continue; }
        colors.push([parseInt(t.slice(0, 2), 16), parseInt(t.slice(2, 4), 16), parseInt(t.slice(4, 6), 16)]);
      } else {
        invalid.push(tokens[i]);
      }
    }
    return { colors: colors, invalid: invalid };
  }

  /** Splits a custom-character string into grapheme-ish units (emoji safe). */
  function splitChars(str) {
    var raw = String(str == null ? '' : str);
    if (!raw.trim()) return ['X'];
    var parts = raw.trim().split(/\s+/);
    // "X O" -> ['X','O']; "❤️⭐️" (no spaces) -> code-point split
    if (parts.length > 1) return parts.map(function (p) { return Array.from(p).slice(0, 2).join(''); });
    return Array.from(raw.trim());
  }

  /* ------------------------------------------------------------------ *
   * Palette preparation + nearest lookup
   * ------------------------------------------------------------------ */
  function preparePalette(rgbList) {
    var n = rgbList.length;
    var lab = new Float64Array(n * 3);
    var tmp = new Float64Array(3);
    for (var i = 0; i < n; i++) {
      srgbToOklab(rgbList[i][0], rgbList[i][1], rgbList[i][2], tmp);
      lab[i * 3] = tmp[0]; lab[i * 3 + 1] = tmp[1]; lab[i * 3 + 2] = tmp[2];
    }
    return { rgb: rgbList, lab: lab, size: n };
  }

  /** Index of the perceptually nearest palette entry (OKLab squared distance). */
  function nearestIndex(lab, L, a, b) {
    var best = 0, bestD = Infinity;
    for (var i = 0, p = 0; i < lab.length; i += 3, p++) {
      var dl = L - lab[i], da = a - lab[i + 1], db = b - lab[i + 2];
      // L is weighted up slightly: luminance errors read worse than hue errors
      var d = dl * dl * 1.4 + da * da + db * db;
      if (d < bestD) { bestD = d; best = p; }
    }
    return best;
  }

  /* ------------------------------------------------------------------ *
   * Tone adjustments (brightness / contrast / gamma / saturation)
   * ------------------------------------------------------------------ */
  function buildLut(adj) {
    adj = adj || {};
    var brightness = clamp(adj.brightness == null ? 0 : adj.brightness, -100, 100);
    var contrast = clamp(adj.contrast == null ? 0 : adj.contrast, -100, 100);
    var gamma = clamp(adj.gamma == null ? 1 : adj.gamma, 0.1, 5);
    var c = contrast * 2.55;
    var cf = (259 * (c + 255)) / (255 * (259 - c));
    var lut = new Uint8ClampedArray(256);
    for (var i = 0; i < 256; i++) {
      var v = i + brightness * 1.28;
      v = cf * (v - 127.5) + 127.5;
      v = Math.max(0, Math.min(255, v));
      if (gamma !== 1) v = 255 * Math.pow(v / 255, 1 / gamma);
      lut[i] = v;
    }
    return lut;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /* ------------------------------------------------------------------ *
   * Geometry helper (shared with the canvas painter in script.js)
   * ------------------------------------------------------------------ */
  function computeBlockSize(cols, rows, target) {
    var longest = Math.max(cols, rows) || 1;
    return Math.max(1, Math.floor((target || 1200) / longest));
  }

  /* ------------------------------------------------------------------ *
   * Main render
   * ------------------------------------------------------------------ *
   * @param {Object} o
   *   pixels   Uint8ClampedArray RGBA, already resampled to cols x rows
   *   cols, rows  grid size
   *   palette  'original' | 'grayscale' | 'posterize' | 'custom' | PALETTES key
   *   customColors  number[][] (rgb triplets) used when palette === 'custom'
   *   colorDetail   bands for grayscale/posterize (2..64)
   *   dither   'none' | 'floyd' | 'atkinson' | 'bayer8'
   *   ditherStrength 0..2
   *   shape    'square' | 'circle' | 'diamond' | 'binary' | 'ascii' |
   *            'blocks' | 'custom_char'
   *   chars    raw custom character string
   *   gap      grid gap in output pixels
   *   bg       background / alpha matte colour
   *   adjust   {brightness, contrast, gamma, saturation}
   *   blockSize  output pixels per cell
   *   svg      boolean (default true)
   */
  function render(o) {
    var cols = o.cols | 0, rows = o.rows | 0;
    if (cols < 1 || rows < 1) throw new Error('render: cols/rows must be >= 1');
    var pixels = o.pixels;
    var n = cols * rows;
    if (!pixels || pixels.length < n * 4) throw new Error('render: pixel buffer too small');

    var bgRgb = hexToRgb(o.bg || '#000000');
    var adj = o.adjust || {};
    var lut = buildLut(adj);
    var sat = adj.saturation == null ? 1 : adj.saturation / 100;
    var dither = o.dither || 'none';
    var strength = o.ditherStrength == null ? 1 : clamp(+o.ditherStrength, 0, 2);
    var levels = Math.max(2, Math.min(64, Math.round(o.colorDetail || 16)));
    var q = 255 / (levels - 1);

    /* ---- palette mode resolution ---- */
    var mode = o.palette || 'grayscale';
    var pal = null;
    if (mode === 'custom') {
      var custom = (o.customColors && o.customColors.length) ? o.customColors : [[0, 0, 0], [255, 255, 255]];
      pal = preparePalette(custom);
    } else if (PALETTES[mode]) {
      pal = preparePalette(PALETTES[mode]);
      levels = pal.size;
      q = 255 / Math.max(1, levels - 1);
    }
    var isOriginal = mode === 'original';
    var isGray = mode === 'grayscale';
    var isPoster = mode === 'posterize';

    /* ---- 1. alpha matte + tone adjustments into a float buffer ---- */
    var buf = new Float32Array(n * 3);
    for (var i = 0, p = 0; i < n; i++, p += 4) {
      var a = pixels[p + 3] / 255;
      var r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
      if (a < 1) {
        r = r * a + bgRgb[0] * (1 - a);
        g = g * a + bgRgb[1] * (1 - a);
        b = b * a + bgRgb[2] * (1 - a);
      }
      r = lut[Math.round(r)]; g = lut[Math.round(g)]; b = lut[Math.round(b)];
      if (sat !== 1) {
        var l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
      }
      var k = i * 3;
      buf[k] = r; buf[k + 1] = g; buf[k + 2] = b;
    }

    var colors = new Uint8ClampedArray(n * 3);
    var labTmp = new Float64Array(3);

    function quantizeInto(r, g, b, out) {
      if (isOriginal) { out[0] = r; out[1] = g; out[2] = b; return; }
      if (isGray) {
        var L = luminance(clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255));
        var v = Math.round(Math.sqrt(L) * (levels - 1)) / (levels - 1) * 255;
        out[0] = out[1] = out[2] = v; return;
      }
      if (isPoster) {
        out[0] = Math.round(clamp(r, 0, 255) / q) * q;
        out[1] = Math.round(clamp(g, 0, 255) / q) * q;
        out[2] = Math.round(clamp(b, 0, 255) / q) * q;
        return;
      }
      srgbToOklab(clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), labTmp);
      var idx = nearestIndex(pal.lab, labTmp[0], labTmp[1], labTmp[2]);
      out[0] = pal.rgb[idx][0]; out[1] = pal.rgb[idx][1]; out[2] = pal.rgb[idx][2];
    }

    var out = new Float64Array(3);

    /* ---- 2. quantise (+ dither) ---- */
    if (dither === 'floyd' || dither === 'atkinson') {
      // error diffusion works on the float buffer: no Uint8 clamping mid-flight
      var spreads = dither === 'floyd'
        ? [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]]
        : [[1, 0, 1 / 8], [2, 0, 1 / 8], [-1, 1, 1 / 8], [0, 1, 1 / 8], [1, 1, 1 / 8], [0, 2, 1 / 8]];
      for (var y = 0; y < rows; y++) {
        // serpentine scan: alternating direction kills the diagonal "worm" artefacts
        var ltr = (y % 2) === 0;
        for (var step = 0; step < cols; step++) {
          var x = ltr ? step : cols - 1 - step;
          var ci = (y * cols + x) * 3;
          var cr = buf[ci], cg = buf[ci + 1], cb = buf[ci + 2];
          quantizeInto(cr, cg, cb, out);
          colors[ci] = out[0]; colors[ci + 1] = out[1]; colors[ci + 2] = out[2];
          var eR = (cr - out[0]) * strength, eG = (cg - out[1]) * strength, eB = (cb - out[2]) * strength;
          for (var s = 0; s < spreads.length; s++) {
            var nx = x + (ltr ? spreads[s][0] : -spreads[s][0]);
            var ny = y + spreads[s][1], f = spreads[s][2];
            if (nx >= 0 && nx < cols && ny < rows) {
              var ni = (ny * cols + nx) * 3;
              // clamp while accumulating: without this the error runs away and a
              // palette that cannot reach the source colour flattens into one tone
              buf[ni] = clamp(buf[ni] + eR * f, 0, 255);
              buf[ni + 1] = clamp(buf[ni + 1] + eG * f, 0, 255);
              buf[ni + 2] = clamp(buf[ni + 2] + eB * f, 0, 255);
            }
          }
        }
      }
    } else if (dither === 'bayer8') {
      var amp = (255 / Math.max(2, levels)) * strength * 1.5;
      for (var y2 = 0; y2 < rows; y2++) {
        for (var x2 = 0; x2 < cols; x2++) {
          var di = (y2 * cols + x2) * 3;
          var off = BAYER[(y2 % 8) * 8 + (x2 % 8)] * amp;
          quantizeInto(buf[di] + off, buf[di + 1] + off, buf[di + 2] + off, out);
          colors[di] = out[0]; colors[di + 1] = out[1]; colors[di + 2] = out[2];
        }
      }
    } else {
      for (var y3 = 0; y3 < rows; y3++) {
        for (var x3 = 0; x3 < cols; x3++) {
          var ni3 = (y3 * cols + x3) * 3;
          quantizeInto(buf[ni3], buf[ni3 + 1], buf[ni3 + 2], out);
          colors[ni3] = out[0]; colors[ni3 + 1] = out[1]; colors[ni3 + 2] = out[2];
        }
      }
    }

    /* ---- 3. glyph ramp for text shapes ---- */
    var shape = o.shape || 'square';
    var isText = shape === 'binary' || shape === 'ascii' || shape === 'blocks' || shape === 'custom_char';
    var charset = null;
    if (shape === 'binary') charset = CHARSETS.binary;
    else if (shape === 'ascii') charset = CHARSETS.ascii;
    else if (shape === 'blocks') charset = CHARSETS.blocks;
    else if (shape === 'custom_char') charset = splitChars(o.chars);

    var glyphs = null;
    if (isText) {
      glyphs = new Uint16Array(n);
      var last = charset.length - 1;
      // On a light background ink = darkness; on a dark background Ink = light.
      var onLight = luminance(bgRgb[0], bgRgb[1], bgRgb[2]) > 0.35;
      for (var gi = 0; gi < n; gi++) {
        var L2 = luminance(colors[gi * 3], colors[gi * 3 + 1], colors[gi * 3 + 2]);
        var t = Math.sqrt(L2); // gamma-ish so mid tones spread out
        var pos = onLight ? t : 1 - t;
        glyphs[gi] = Math.max(0, Math.min(last, Math.round(pos * last)));
      }
    }

    var blockSize = Math.max(1, Math.round(o.blockSize || computeBlockSize(cols, rows)));
    var gap = Math.max(0, Math.min(blockSize - 1, Math.round(o.gap || 0)));

    var result = {
      cols: cols,
      rows: rows,
      blockSize: blockSize,
      gap: gap,
      colors: colors,
      glyphs: glyphs,
      charset: charset,
      shape: shape,
      isText: isText,
      text: buildText(cols, rows, colors, glyphs, charset)
    };

    if (o.svg !== false) {
      result.svg = buildSVG({
        cols: cols, rows: rows, colors: colors, glyphs: glyphs, charset: charset,
        shape: shape, blockSize: blockSize, gap: gap, bg: o.bg || '#000000'
      });
    }
    return result;
  }

  /* ------------------------------------------------------------------ *
   * Plain-text (ASCII / TXT export) render
   * ------------------------------------------------------------------ */
  function buildText(cols, rows, colors, glyphs, charset) {
    var ramp = charset || CHARSETS.ascii;
    var lines = [];
    for (var y = 0; y < rows; y++) {
      var line = '';
      for (var x = 0; x < cols; x++) {
        var i = y * cols + x;
        if (glyphs) line += ramp[glyphs[i]];
        else {
          var L = Math.sqrt(luminance(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]));
          line += ramp[Math.max(0, Math.min(ramp.length - 1, Math.round((1 - L) * (ramp.length - 1))))];
        }
      }
      lines.push(line);
    }
    return lines.join('\n');
  }

  /* ------------------------------------------------------------------ *
   * SVG export
   * ------------------------------------------------------------------ *
   * - colours are grouped into <g fill="..."> so the hex appears once
   * - squares are run-length merged (vertical greedy) instead of one
   *   <rect> per pixel: a flat sky drops from thousands of nodes to one
   * - fill-opacity instead of rgba() so Illustrator / Inkscape / plotters
   *   parse the file (rgba() inside a paint attribute is not SVG 1.1)
   */
  function buildSVG(p) {
    var cols = p.cols, rows = p.rows, colors = p.colors;
    var bs = p.blockSize, gap = p.gap;
    var shape = p.shape, glyphs = p.glyphs, charset = p.charset;
    var isText = shape === 'binary' || shape === 'ascii' || shape === 'blocks' || shape === 'custom_char';
    var nodeCount = 0;

    // integer colour keys for fast comparison
    var keys = new Uint32Array(cols * rows);
    for (var i = 0; i < cols * rows; i++) {
      keys[i] = (colors[i * 3] << 16) | (colors[i * 3 + 1] << 8) | colors[i * 3 + 2];
    }
    var groups = new Map(); // hex -> array of element strings
    function push(hex, el) { var a = groups.get(hex); if (!a) { a = []; groups.set(hex, a); } a.push(el); }

    var cell = bs, inner = Math.max(1, bs - gap);

    if (isText) {
      var fontSize = Math.max(1, inner);
      for (var ty = 0; ty < rows; ty++) {
        for (var tx = 0; tx < cols; tx++) {
          var ti = ty * cols + tx;
          var ch = charset[glyphs[ti]];
          if (!ch || ch === ' ') continue; // nothing to draw
          var cx = tx * cell + inner / 2, cy = ty * cell + inner / 2;
          push(hexOf(keys[ti]),
            '<text x="' + num(cx) + '" y="' + num(cy) + '">' + escapeXml(ch) + '</text>');
          nodeCount++;
        }
      }
      var textAttrs = ' font-family="monospace, DejaVu Sans Mono, monospace" font-size="' + num(fontSize) +
        '" font-weight="bold" text-anchor="middle" dominant-baseline="central"';
      return assemble(groups, p.bg, cols * cell, rows * cell, textAttrs);
    }

    if (shape === 'square') {
      var used = new Uint8Array(cols * rows);
      for (var y = 0; y < rows; y++) {
        for (var x = 0; x < cols; x++) {
          var idx = y * cols + x;
          if (used[idx]) continue;
          var key = keys[idx];
          var w = 1;
          while (x + w < cols && !used[idx + w] && keys[idx + w] === key) w++;
          var h = 1;
          grow: while (y + h < rows) {
            var rowBase = (y + h) * cols + x;
            for (var k = 0; k < w; k++) {
              if (used[rowBase + k] || keys[rowBase + k] !== key) break grow;
            }
            h++;
          }
          for (var yy = 0; yy < h; yy++) {
            var base = (y + yy) * cols + x;
            for (var kk = 0; kk < w; kk++) used[base + kk] = 1;
          }
          push(hexOf(key),
            '<rect x="' + (x * cell) + '" y="' + (y * cell) + '" width="' + (w * cell - gap) +
            '" height="' + (h * cell - gap) + '"/>');
          nodeCount++;
        }
      }
      return assemble(groups, p.bg, cols * cell, rows * cell, ' shape-rendering="crispEdges"');
    }

    // circles / diamonds
    for (var sy = 0; sy < rows; sy++) {
      for (var sx = 0; sx < cols; sx++) {
        var si = sy * cols + sx;
        var dx = sx * cell, dy = sy * cell;
        var ccx = dx + inner / 2, ccy = dy + inner / 2;
        if (shape === 'circle') {
          push(hexOf(keys[si]),
            '<circle cx="' + num(ccx) + '" cy="' + num(ccy) + '" r="' + num(inner / 2) + '"/>');
        } else {
          push(hexOf(keys[si]),
            '<polygon points="' + num(ccx) + ',' + dy + ' ' + (dx + inner) + ',' + num(ccy) + ' ' +
            num(ccx) + ',' + (dy + inner) + ' ' + dx + ',' + num(ccy) + '"/>');
        }
        nodeCount++;
      }
    }
    return assemble(groups, p.bg, cols * cell, rows * cell, ' shape-rendering="geometricPrecision"');
  }

  function assemble(groups, bg, w, h, groupAttrs) {
    var out = ['<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h +
      '" viewBox="0 0 ' + w + ' ' + h + '">',
      '<rect width="' + w + '" height="' + h + '" fill="' + (bg || '#000000') + '"/>'];
    groups.forEach(function (els, hex) {
      out.push('<g fill="' + hex + '"' + (groupAttrs || '') + '>');
      for (var i = 0; i < els.length; i++) out.push(els[i]);
      out.push('</g>');
    });
    out.push('</svg>');
    return out.join('\n');
  }

  function hexOf(key) {
    return '#' + ('000000' + (key >>> 0).toString(16)).slice(-6);
  }

  function num(v) {
    var r = Math.round(v * 100) / 100;
    return String(r);
  }

  function escapeXml(s) {
    return String(s).replace(/[<>&"']/g, function (c) {
      return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c];
    });
  }

  return {
    PALETTES: PALETTES,
    CHARSETS: CHARSETS,
    PRESETS: PRESETS,
    BAYER: BAYER,
    render: render,
    buildSVG: buildSVG,
    buildText: buildText,
    srgbToOklab: srgbToOklab,
    srgbToLinear: srgbToLinear,
    luminance: luminance,
    srgbToHex: rgbToHex,
    hexToRgb: hexToRgb,
    parseHexList: parseHexList,
    splitChars: splitChars,
    preparePalette: preparePalette,
    nearestIndex: nearestIndex,
    buildLut: buildLut,
    computeBlockSize: computeBlockSize,
    escapeXml: escapeXml
  };
});
