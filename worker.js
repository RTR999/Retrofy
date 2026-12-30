/* Retrofy render worker.
 * Runs the whole quantise + dither + SVG build off the main thread so the
 * UI never freezes, even at 250x250 with error diffusion. */
/* global importScripts, RetrofyCore */
'use strict';

importScripts('retrofy-core.js');

function now() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

self.onmessage = function (e) {
  var msg = e.data || {};
  if (msg.cmd !== 'render') return;
  var t0 = now();
  try {
    var pixels = new Uint8ClampedArray(msg.pixels);
    var opts = msg.options || {};
    opts.pixels = pixels;
    var res = RetrofyCore.render(opts);
    var transfer = [res.colors.buffer];
    if (res.glyphs) transfer.push(res.glyphs.buffer);
    self.postMessage({
      id: msg.id,
      ok: true,
      cols: res.cols,
      rows: res.rows,
      blockSize: res.blockSize,
      gap: res.gap,
      shape: res.shape,
      isText: res.isText,
      charset: res.charset,
      colors: res.colors,
      glyphs: res.glyphs,
      text: res.text,
      svg: res.svg,
      ms: Math.round(now() - t0)
    }, transfer);
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: String((err && err.message) || err) });
  }
};
