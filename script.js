/* ============================================================================
 * Retrofy — UI controller, viewport, export pipeline.
 * The heavy math lives in retrofy-core.js and runs inside worker.js.
 * ==========================================================================*/
'use strict';

(function () {
  var Core = window.RetrofyCore;
  var $ = function (id) { return document.getElementById(id); };

  if (!Core) {
    document.body.insertAdjacentHTML('afterbegin',
      '<p class="noscript">Retrofy core failed to load — make sure retrofy-core.js sits next to index.html.</p>');
    return;
  }

  /* ------------------------------------------------------------------ *
   * Constants & state
   * ------------------------------------------------------------------ */
  var OUTPUT_TARGET = 1200;   // px on the long edge of the rendered canvas
  var MAX_SOURCE = 2048;      // source images are downscaled to this first
  var STORAGE_KEY = 'retrofy.settings.v1';

  var DEFAULTS = {
    palette: 'original', customHex: '', colorDetail: 16,
    dither: 'none', ditherStrength: 1,
    shape: 'square', chars: 'X O',
    res: 100, gap: 0, bg: '#000000', crt: false,
    brightness: 0, contrast: 0, gamma: 1, saturation: 100
  };

  var settings = Object.assign({}, DEFAULTS);

  var canvas = $('output');
  var ctx = canvas.getContext('2d');
  var beforeImg = $('before');
  var stack = $('canvas-stack');
  var wrapper = $('canvas-wrapper');
  var scratch = document.createElement('canvas');

  var source = null;          // { canvas, width, height, name, url }
  var lastResult = null;      // last RenderResult (colors, svg, text …)
  var render = { busy: false, dirty: false, timer: 0, seq: 0, history: null };
  var worker = null, workerBroken = false;
  var view = { scale: 1, x: 0, y: 0 };
  var compare = false;
  var webcam = { stream: null };
  var snapshotTimer = 0;

  /* ------------------------------------------------------------------ *
   * Tiny helpers
   * ------------------------------------------------------------------ */
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function toast(message, kind) {
    var el = $('toast');
    el.textContent = message;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.hidden = true; }, 3200);
  }

  function download(blobOrUrl, filename) {
    var url = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    if (typeof blobOrUrl !== 'string') setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function stamp(name, ext) {
    var bits = [settings.palette, settings.dither !== 'none' ? settings.dither : null, settings.shape]
      .filter(Boolean).join('-');
    return 'retrofy-' + (name || bits || 'render') + '-' + Date.now() + '.' + ext;
  }

  /* ------------------------------------------------------------------ *
   * Settings <-> DOM
   * ------------------------------------------------------------------ */
  var FIELDS = {
    palette: { id: 'palette', type: 'string' },
    customHex: { id: 'custom-hex', type: 'string' },
    colorDetail: { id: 'color', type: 'number' },
    dither: { id: 'dither-type', type: 'string' },
    ditherStrength: { id: 'dither-strength', type: 'number', scale: 100 },
    shape: { id: 'shape', type: 'string' },
    chars: { id: 'custom-chars', type: 'string' },
    res: { id: 'res', type: 'number' },
    gap: { id: 'gap', type: 'number' },
    bg: { id: 'bg-color', type: 'string' },
    crt: { id: 'crt-toggle', type: 'boolean' },
    brightness: { id: 'brightness', type: 'number' },
    contrast: { id: 'contrast', type: 'number' },
    gamma: { id: 'gamma', type: 'number' },
    saturation: { id: 'saturation', type: 'number' }
  };

  function readSettings() {
    Object.keys(FIELDS).forEach(function (key) {
      var f = FIELDS[key], el = $(f.id);
      if (!el) return;
      if (f.type === 'boolean') settings[key] = el.checked;
      else if (f.type === 'number') settings[key] = (parseFloat(el.value) || 0) / (f.scale || 1);
      else settings[key] = el.value;
    });
  }

  function applySettingsToUI() {
    Object.keys(FIELDS).forEach(function (key) {
      var f = FIELDS[key], el = $(f.id);
      if (!el) return;
      if (f.type === 'boolean') el.checked = !!settings[key];
      else if (f.type === 'number') el.value = settings[key] * (f.scale || 1);
      else el.value = settings[key] == null ? '' : settings[key];
    });
    syncLabels();
    syncVisibility();
    syncAvailability();
  }

  var LABELS = {
    colorDetail: function (v) { return v; },
    ditherStrength: function (v) { return Math.round(v * 100) + '%'; },
    saturation: function (v) { return Math.round(v) + '%'; },
    gamma: function (v) { return Number(v).toFixed(2); },
    res: function (v) { return v + ' px'; },
    gap: function (v) { return v + ' px'; },
    brightness: function (v) { return (v > 0 ? '+' : '') + v; },
    contrast: function (v) { return (v > 0 ? '+' : '') + v; }
  };

  function syncLabels() {
    Object.keys(LABELS).forEach(function (key) {
      var out = $('val-' + FIELDS[key].id);
      if (out) out.textContent = LABELS[key](settings[key]);
    });
  }

  function syncVisibility() {
    var hex = $('custom-hex'), hexHint = $('custom-hex-hint');
    var showHex = settings.palette === 'custom';
    hex.hidden = !showHex; hexHint.hidden = !showHex;
    $('custom-chars').hidden = settings.shape !== 'custom_char';
  }

  function syncAvailability() {
    var detail = $('color');
    var detailUseful = settings.palette === 'grayscale' || settings.palette === 'posterize';
    detail.disabled = !detailUseful;
    detail.closest('.control-group').classList.toggle('is-muted', !detailUseful);

    var ds = $('dither-strength');
    ds.disabled = settings.dither === 'none';
    ds.closest('.control-group').classList.toggle('is-muted', settings.dither === 'none');
  }

  function saveSettings() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* private mode */ }
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      Object.keys(DEFAULTS).forEach(function (key) {
        if (parsed && parsed[key] !== undefined) settings[key] = parsed[key];
      });
    } catch (e) { /* ignore corrupt state */ }
  }

  /* ------------------------------------------------------------------ *
   * Palette resolution (custom hex is validated, never silently b/w)
   * ------------------------------------------------------------------ */
  function resolvePalette() {
    var hint = $('custom-hex-hint');
    if (settings.palette !== 'custom') {
      hint.textContent = ''; hint.classList.remove('warn');
      return { palette: settings.palette };
    }
    var parsed = Core.parseHexList(settings.customHex);
    if (parsed.invalid.length) {
      hint.textContent = 'Ignored: ' + parsed.invalid.slice(0, 4).join(', ');
      hint.classList.add('warn');
    } else if (parsed.colors.length < 2) {
      hint.textContent = 'Enter at least two hex codes (e.g. #000000, #ff004d).';
      hint.classList.add('warn');
    } else {
      hint.textContent = parsed.colors.length + ' colors in palette';
      hint.classList.remove('warn');
    }
    return {
      palette: 'custom',
      customColors: parsed.colors.length >= 2 ? parsed.colors : [[0, 0, 0], [255, 255, 255]]
    };
  }

  /* ------------------------------------------------------------------ *
   * Source loading (file / drop / paste / webcam)
   * ------------------------------------------------------------------ */
  function setSource(imgEl, name) {
    var w = imgEl.naturalWidth || imgEl.width;
    var h = imgEl.naturalHeight || imgEl.height;
    if (!w || !h) { toast('That image could not be decoded.', 'warn'); return; }

    var scale = Math.min(1, MAX_SOURCE / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));

    var c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    var cx = c.getContext('2d');
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(imgEl, 0, 0, cw, ch);

    source = { canvas: c, width: cw, height: ch, name: name || 'image' };
    source.url = previewURL(c);

    beforeImg.src = source.url;

    $('placeholder').hidden = true;
    $('status').textContent = source.name + ' · ' + cw + '×' + ch + ' px';
    ['download-png', 'download-svg', 'copy-text', 'download-txt', 'compare-btn', 'zoom-reset']
      .forEach(function (id) { $(id).disabled = false; });

    resetView();
    render.history = true;
    scheduleRender(true);
  }

  function previewURL(canvasEl) {
    // smaller copy for the before/after overlay + history thumbs
    var max = 1400;
    var s = Math.min(1, max / Math.max(canvasEl.width, canvasEl.height));
    if (s === 1) return canvasEl.toDataURL('image/png');
    var t = document.createElement('canvas');
    t.width = Math.round(canvasEl.width * s);
    t.height = Math.round(canvasEl.height * s);
    t.getContext('2d').drawImage(canvasEl, 0, 0, t.width, t.height);
    return t.toDataURL('image/png');
  }

  function loadFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('That file is not an image.', 'warn'); return; }
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      setSource(img, (file.name || 'image').replace(/\.[^.]+$/, ''));
      URL.revokeObjectURL(url);
    };
    img.onerror = function () {
      toast('Could not read that image.', 'warn');
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  /* ------------------------------------------------------------------ *
   * Render pipeline: debounce -> worker (or main thread) -> paint
   * ------------------------------------------------------------------ */
  function scheduleRender(immediate) {
    render.dirty = true;
    clearTimeout(render.timer);
    if (immediate) { pump(); return; }
    render.timer = setTimeout(pump, 60); // coalesce slider drags
  }

  function pump() {
    if (!source || render.busy || !render.dirty) return;
    render.dirty = false;
    render.busy = true;
    var t0 = performance.now();
    try {
      startRender(t0);
    } catch (err) {
      render.busy = false;
      toast('Render failed: ' + (err.message || err), 'warn');
    }
  }

  function startRender(t0) {
    var cols = clamp(Math.round(settings.res), 8, 400);
    var ratio = source.height / source.width;
    var rows = Math.max(1, Math.round(cols * ratio));
    var blockSize = Core.computeBlockSize(cols, rows, OUTPUT_TARGET);

    var pixels = resample(cols, rows);

    var pal = resolvePalette();
    var options = {
      cols: cols, rows: rows, blockSize: blockSize,
      gap: clamp(Math.round(settings.gap), 0, Math.max(0, blockSize - 1)),
      palette: pal.palette,
      customColors: pal.customColors,
      colorDetail: settings.colorDetail,
      dither: settings.dither,
      ditherStrength: settings.ditherStrength,
      shape: settings.shape,
      chars: settings.chars,
      bg: settings.bg,
      adjust: {
        brightness: settings.brightness,
        contrast: settings.contrast,
        gamma: settings.gamma,
        saturation: settings.saturation
      }
    };

    render.seq++;
    var id = render.seq;
    render.kind = 'worker';
    $('loading-indicator').hidden = false;

    var w = ensureWorker();
    if (w) {
      try {
        w.postMessage({ cmd: 'render', id: id, pixels: pixels.buffer, options: options }, [pixels.buffer]);
        return;
      } catch (e) {
        workerBroken = true; worker = null;
      }
    }
    // Fallback: same kernel, main thread (e.g. opened from file:// where
    // workers are blocked).
    render.kind = 'main';
    setTimeout(function () {
      var res;
      try {
        res = Core.render(Object.assign({ pixels: resample(cols, rows) }, options));
      } catch (err) {
        render.busy = false;
        $('loading-indicator').hidden = true;
        toast('Render failed: ' + (err.message || err), 'warn');
        return;
      }
      handleResult(res, id, performance.now() - t0, 'main');
    }, 0);
  }

  /** Downscale the source to the grid and hand back RGBA bytes. */
  function resample(cols, rows) {
    scratch.width = cols; scratch.height = rows;
    var sctx = scratch.getContext('2d', { willReadFrequently: true });
    sctx.clearRect(0, 0, cols, rows);
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(source.canvas, 0, 0, cols, rows);
    return sctx.getImageData(0, 0, cols, rows).data;
  }

  function ensureWorker() {
    if (worker || workerBroken) return worker;
    if (typeof Worker !== 'function') { workerBroken = true; return null; }
    try {
      worker = new Worker('worker.js');
      worker.onmessage = function (e) {
        var msg = e.data || {};
        if (!msg.ok) {
          render.busy = false;
          $('loading-indicator').hidden = true;
          toast('Render failed: ' + (msg.error || 'unknown'), 'warn');
          if (render.dirty) scheduleRender(true);
          return;
        }
        msg.colors = new Uint8ClampedArray(msg.colors);
        msg.glyphs = msg.glyphs ? new Uint16Array(msg.glyphs) : null;
        handleResult(msg, msg.id, msg.ms, 'worker');
      };
      worker.onerror = function () {
        workerBroken = true;
        worker = null;
        // a pending render was lost: re-run on the main thread
        if (render.busy) { render.busy = false; render.dirty = true; pump(); }
      };
    } catch (e) {
      workerBroken = true;
      worker = null;
    }
    return worker;
  }

  function handleResult(res, id, ms, runner) {
    if (id !== render.seq) return; // stale
    lastResult = res;
    paint(res);
    render.busy = false;
    $('loading-indicator').hidden = true;

    var w = res.cols * res.blockSize, h = res.rows * res.blockSize;
    $('status').textContent = source.name + ' · ' + res.cols + '×' + res.rows + ' grid · ' +
      w + '×' + h + ' px · ' + Math.round(ms) + ' ms · ' + (runner === 'worker' ? 'worker' : 'main thread');

    updateTextOutput(res);
    ['download-png', 'download-svg', 'copy-text', 'download-txt'].forEach(function (bid) {
      $(bid).disabled = false;
    });
    $('download-svg').disabled = !res.svg;

    if (render.history) { render.history = false; pushHistory(); }
    scheduleSnapshot();

    if (render.dirty) scheduleRender(true);
  }

  /* ------------------------------------------------------------------ *
   * Canvas painting (per-colour paths = one fill() per colour)
   * ------------------------------------------------------------------ */
  function paint(res) {
    var cols = res.cols, rows = res.rows, bs = res.blockSize, gap = res.gap;
    var w = cols * bs, h = rows * bs;
    var inner = Math.max(1, bs - gap);

    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = settings.bg;
    ctx.fillRect(0, 0, w, h);

    var colors = res.colors;
    var keyAt = function (i) { return (colors[i * 3] << 16) | (colors[i * 3 + 1] << 8) | colors[i * 3 + 2]; };
    var hexOf = function (key) { return '#' + ('000000' + (key >>> 0).toString(16)).slice(-6); };

    if (res.isText) {
      ctx.font = 'bold ' + inner + 'px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var buckets = new Map();
      for (var ty = 0; ty < rows; ty++) {
        for (var tx = 0; tx < cols; tx++) {
          var ti = ty * cols + tx;
          var ch = res.charset[res.glyphs[ti]];
          if (!ch || ch === ' ') continue;
          var tk = keyAt(ti);
          var bucket = buckets.get(tk);
          if (!bucket) { bucket = { hex: hexOf(tk), items: [] }; buckets.set(tk, bucket); }
          bucket.items.push(ch, tx * bs + inner / 2, ty * bs + inner / 2);
        }
      }
      buckets.forEach(function (bucket) {
        ctx.fillStyle = bucket.hex;
        for (var k = 0; k < bucket.items.length; k += 3) {
          ctx.fillText(bucket.items[k], bucket.items[k + 1], bucket.items[k + 2]);
        }
      });
    } else {
      var paths = new Map();
      var shape = res.shape;
      for (var y = 0; y < rows; y++) {
        for (var x = 0; x < cols; x++) {
          var i = y * cols + x;
          var key = keyAt(i);
          var path = paths.get(key);
          if (!path) {
            path = new Path2D();
            paths.set(key, path);
          }
          var dx = x * bs, dy = y * bs;
          if (shape === 'circle') {
            var r = inner / 2;
            path.moveTo(dx + inner / 2 + r, dy + inner / 2);
            path.arc(dx + inner / 2, dy + inner / 2, r, 0, Math.PI * 2);
            path.closePath();
          } else if (shape === 'diamond') {
            path.moveTo(dx + inner / 2, dy);
            path.lineTo(dx + inner, dy + inner / 2);
            path.lineTo(dx + inner / 2, dy + inner);
            path.lineTo(dx, dy + inner / 2);
            path.closePath();
          } else {
            path.rect(dx, dy, inner, inner);
          }
        }
      }
      paths.forEach(function (path, key) {
        ctx.fillStyle = hexOf(key);
        ctx.fill(path);
      });
    }

    if (settings.crt) drawCRT(w, h, rows, bs);
    computeFit();
  }

  function drawCRT(w, h, rows, bs) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
    for (var y = 0; y < rows; y++) ctx.fillRect(0, y * bs, w, Math.max(1, bs * 0.3));
    var g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.5)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  /* ------------------------------------------------------------------ *
   * Text output panel
   * ------------------------------------------------------------------ */
  function updateTextOutput(res) {
    var pre = $('ascii-out');
    var text = res.text || '';
    var MAX_CHARS = 120000;
    pre.textContent = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + '\n…' : text;
    $('text-output').dataset.chars = String(text.length);
  }

  /* ------------------------------------------------------------------ *
   * History = "recent looks" (settings snapshots, not megabytes of PNG)
   * ------------------------------------------------------------------ */
  function snapshotLook() {
    var thumb = thumbnail();
    pushHistory({
      thumb: thumb,
      settings: JSON.parse(JSON.stringify(settings)),
      key: JSON.stringify(settings)
    });
  }

  function pushHistory(entry) {
    if (!source) return;
    entry = entry || {};
    var patch = { thumb: entry.thumb || thumbnail(), settings: entry.settings || JSON.parse(JSON.stringify(settings)) };
    patch.key = JSON.stringify(patch.settings);
    var strip = $('history');
    var first = strip.firstElementChild;
    if (first && first.dataset.key === patch.key) return; // nothing changed

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history-item';
    btn.dataset.key = patch.key;
    btn.title = 'Restore this look';
    btn.setAttribute('aria-label', 'Restore look: ' + describeSettings(patch.settings));
    btn.style.backgroundImage = 'url(' + patch.thumb + ')';
    btn.addEventListener('click', function () {
      settings = Object.assign({}, DEFAULTS, patch.settings);
      applySettingsToUI();
      saveSettings();
      scheduleRender(true);
    });
    strip.prepend(btn);
    while (strip.children.length > 8) strip.removeChild(strip.lastChild);
  }

  function describeSettings(s) {
    var bits = [s.palette, s.dither !== 'none' ? s.dither : 'no dither', s.shape];
    return bits.join(', ');
  }

  function thumbnail() {
    var t = document.createElement('canvas');
    var size = 96;
    var ratio = canvas.width / canvas.height;
    t.width = ratio >= 1 ? size : Math.round(size * ratio);
    t.height = ratio >= 1 ? Math.round(size / ratio) : size;
    var tx = t.getContext('2d');
    tx.imageSmoothingEnabled = true;
    tx.drawImage(canvas, 0, 0, t.width, t.height);
    return t.toDataURL('image/jpeg', 0.75);
  }

  function scheduleSnapshot() {
    clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(snapshotLook, 900);
  }

  /* ------------------------------------------------------------------ *
   * Viewport: zoom, pan, pinch, compare split
   * ------------------------------------------------------------------ */
  var fitScale = 1;

  /** Scale that makes the whole output visible; user zoom is multiplied on top. */
  function computeFit() {
    if (!canvas.width || !canvas.height) return;
    var pad = 24;
    var boxW = Math.max(64, wrapper.clientWidth - pad);
    var boxH = Math.max(64, wrapper.clientHeight - pad);
    fitScale = Math.min(1, boxW / canvas.width, boxH / canvas.height);
    applyView();
  }

  function applyView() {
    var s = view.scale * fitScale;
    stack.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + s + ')';
  }

  function resetView() {
    view = { scale: 1, x: 0, y: 0 };
    computeFit();
  }

  function bindViewport() {
    wrapper.addEventListener('wheel', function (e) {
      e.preventDefault();
      var factor = e.deltaY > 0 ? 0.9 : 1.1;
      view.scale = clamp(view.scale * factor, 0.1, 15);
      applyView();
    }, { passive: false });

    var pointers = new Map();
    var pinchStart = 0, startScale = 1, dragStart = null;

    wrapper.addEventListener('pointerdown', function (e) {
      if (e.target.closest('.webcam-overlay, .compare-bar')) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      wrapper.setPointerCapture(e.pointerId);
      if (pointers.size === 1) {
        dragStart = { x: e.clientX - view.x, y: e.clientY - view.y };
      } else if (pointers.size === 2) {
        pinchStart = pinchDistance(pointers);
        startScale = view.scale;
        dragStart = null;
      }
    });

    wrapper.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinchStart) {
        var d = pinchDistance(pointers);
        view.scale = clamp(startScale * (d / pinchStart), 0.1, 15);
        applyView();
      } else if (dragStart) {
        view.x = e.clientX - dragStart.x;
        view.y = e.clientY - dragStart.y;
        applyView();
      }
    });

    var release = function (e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStart = 0;
      if (pointers.size === 0) dragStart = null;
    };
    wrapper.addEventListener('pointerup', release);
    wrapper.addEventListener('pointercancel', release);

    wrapper.addEventListener('dblclick', resetView);
    $('zoom-reset').addEventListener('click', resetView);

    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(function () { computeFit(); }).observe(wrapper);
    } else {
      window.addEventListener('resize', computeFit);
    }
  }

  function pinchDistance(map) {
    var pts = Array.from(map.values());
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
  }

  function setCompare(on) {
    compare = on;
    var bar = $('compare-bar');
    beforeImg.hidden = !on;
    $('compare-handle').hidden = !on;
    bar.hidden = !on;
    $('compare-btn').setAttribute('aria-pressed', String(on));
    $('compare-btn').classList.toggle('is-on', on);
    updateSplit();
  }

  function updateSplit() {
    var p = clamp(parseInt($('compare-range').value, 10) || 0, 0, 100);
    beforeImg.style.clipPath = 'inset(0 0 0 ' + p + '%)';
    var handle = $('compare-handle');
    handle.style.left = p + '%';
  }

  /* ------------------------------------------------------------------ *
   * Exports
   * ------------------------------------------------------------------ */
  function exportPNG() {
    if (!source) return;
    canvas.toBlob(function (blob) {
      if (blob) download(blob, stamp(source.name, 'png'));
      else download(canvas.toDataURL('image/png'), stamp(source.name, 'png'));
    }, 'image/png');
  }

  function exportSVG() {
    if (!lastResult || !lastResult.svg) { toast('SVG is not ready yet.', 'warn'); return; }
    download(new Blob([lastResult.svg], { type: 'image/svg+xml;charset=utf-8' }), stamp(source.name, 'svg'));
  }

  function exportTXT() {
    if (!lastResult) return;
    download(new Blob([lastResult.text], { type: 'text/plain;charset=utf-8' }), stamp(source.name, 'txt'));
  }

  function copyText() {
    if (!lastResult) return;
    var text = lastResult.text;
    var done = function () { toast('Text copied (' + text.length.toLocaleString() + ' characters).', 'ok'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, legacyCopy);
    } else legacyCopy();

    function legacyCopy() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Copy blocked by the browser.', 'warn'); }
      ta.remove();
    }
  }

  /* ------------------------------------------------------------------ *
   * Presets & reset
   * ------------------------------------------------------------------ */
  function buildPresets() {
    var host = $('presets');
    var LABELS = {
      'gameboy': 'Game Boy', 'mac1984': 'Mac 1984', 'pico8': 'PICO-8',
      'c64': 'C64', 'cga-arcade': 'CGA arcade', 'led-matrix': 'LED matrix',
      'ascii': 'ASCII', 'blueprint': 'Blueprint'
    };
    Object.keys(Core.PRESETS).forEach(function (key) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip preset';
      btn.dataset.preset = key;
      btn.textContent = LABELS[key] || key;
      btn.addEventListener('click', function () { applyPreset(key); });
      host.appendChild(btn);
    });
  }

  function applyPreset(key) {
    var p = Core.PRESETS[key];
    if (!p) return;
    settings = Object.assign({}, settings, {
      palette: p.palette,
      dither: p.dither,
      ditherStrength: p.ditherStrength,
      shape: p.shape,
      colorDetail: p.colorDetail,
      gap: p.gap,
      bg: p.bg,
      res: p.res
    });
    if (p.customHex) { settings.palette = 'custom'; settings.customHex = p.customHex; }
    applySettingsToUI();
    saveSettings();
    markPreset(key);
    render.history = true;
    scheduleRender(true);
  }

  function markPreset(key) {
    Array.prototype.forEach.call(document.querySelectorAll('.preset'), function (b) {
      b.classList.toggle('is-on', b.dataset.preset === key);
    });
  }

  function clearPresetMark() { markPreset(null); }

  /* ------------------------------------------------------------------ *
   * Webcam
   * ------------------------------------------------------------------ */
  function startWebcam() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('This browser has no camera API.', 'warn');
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then(function (stream) {
        webcam.stream = stream;
        var video = $('video');
        video.srcObject = stream;
        $('webcam-overlay').hidden = false;
        video.play().catch(function () { /* autoplay is muted, usually fine */ });
      })
      .catch(function () { toast('Camera access was denied or unavailable.', 'warn'); });
  }

  function stopWebcam() {
    if (webcam.stream) webcam.stream.getTracks().forEach(function (t) { t.stop(); });
    webcam.stream = null;
    $('video').srcObject = null;
    $('webcam-overlay').hidden = true;
  }

  function captureWebcam() {
    var video = $('video');
    if (!video.videoWidth) { toast('Camera is still warming up, try again.', 'warn'); return; }
    var c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    var img = new Image();
    img.onload = function () {
      setSource(img, 'webcam');
      stopWebcam();
    };
    img.src = c.toDataURL('image/png');
  }

  /* ------------------------------------------------------------------ *
   * Drag & drop / paste
   * ------------------------------------------------------------------ */
  function bindDropZone() {
    var depth = 0;
    var show = function (on) { $('drop-overlay').hidden = !on; };

    ['dragenter', 'dragover'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (!e.dataTransfer || !Array.prototype.some.call(e.dataTransfer.types, function (t) { return t === 'Files'; })) return;
        e.preventDefault();
        if (type === 'dragenter') depth++;
        show(true);
      });
    });
    window.addEventListener('dragleave', function () {
      depth = Math.max(0, depth - 1);
      if (depth === 0) show(false);
    });
    window.addEventListener('drop', function (e) {
      if (!e.dataTransfer) return;
      e.preventDefault();
      depth = 0;
      show(false);
      var file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) loadFile(file);
    });
    window.addEventListener('paste', function (e) {
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          loadFile(items[i].getAsFile());
          e.preventDefault();
          return;
        }
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */
  function bindControls() {
    var SLIDERS = ['color', 'res', 'gap', 'dither-strength', 'brightness', 'contrast', 'gamma', 'saturation'];
    var SELECTS = ['palette', 'dither-type', 'shape'];
    var IMMEDIATE = ['bg-color', 'crt-toggle'];

    SLIDERS.forEach(function (id) {
      $(id).addEventListener('input', function () {
        readSettings(); syncLabels(); clearPresetMark();
        scheduleRender(false);
      });
    });

    SELECTS.forEach(function (id) {
      $(id).addEventListener('change', function () {
        readSettings(); syncVisibility(); syncAvailability(); clearPresetMark();
        scheduleRender(true);
      });
    });

    ['custom-hex', 'custom-chars'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        readSettings();
        scheduleRender(false);
      });
    });

    IMMEDIATE.forEach(function (id) {
      $(id).addEventListener('change', function () {
        readSettings(); clearPresetMark(); scheduleRender(true);
      });
    });

    $('upload-btn').addEventListener('click', function () { $('image-upload').click(); });
    $('image-upload').addEventListener('change', function (e) {
      if (e.target.files && e.target.files[0]) loadFile(e.target.files[0]);
      e.target.value = '';
    });

    $('download-png').addEventListener('click', exportPNG);
    $('download-svg').addEventListener('click', exportSVG);
    $('download-txt').addEventListener('click', exportTXT);
    $('copy-text').addEventListener('click', copyText);

    $('compare-btn').addEventListener('click', function () { setCompare(!compare); });
    $('compare-range').addEventListener('input', updateSplit);

    $('webcam-btn').addEventListener('click', startWebcam);
    $('webcam-cancel').addEventListener('click', stopWebcam);
    $('webcam-capture').addEventListener('click', captureWebcam);

    $('reset-settings').addEventListener('click', function () {
      settings = Object.assign({}, DEFAULTS);
      applySettingsToUI();
      saveSettings();
      clearPresetMark();
      scheduleRender(true);
      toast('Settings reset.', 'ok');
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!document.hidden && !$('webcam-overlay').hidden) stopWebcam();
        else if (compare) setCompare(false);
      }
      // "c" toggles compare when not typing
      var tag = (document.activeElement && document.activeElement.tagName) || '';
      if ((e.key === 'c' || e.key === 'C') && !/INPUT|TEXTAREA|SELECT/.test(tag) && !e.metaKey && !e.ctrlKey) {
        if (source) setCompare(!compare);
      }
    });

    // debounce persistence
    var saveTimer = 0;
    var queueSave = function () {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveSettings, 300);
    };
    document.addEventListener('input', queueSave);
    document.addEventListener('change', queueSave);
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (!/^https?:$/.test(location.protocol)) return; // file:// has no SW
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* offline mode is a bonus */ });
    });
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */
  loadSettings();
  applySettingsToUI();
  buildPresets();
  bindControls();
  bindViewport();
  bindDropZone();
  setCompare(false);
  registerServiceWorker();

  // expose for debugging / console tinkering
  window.Retrofy = {
    get settings() { return settings; },
    get result() { return lastResult; },
    get source() { return source; },
    render: function () { scheduleRender(true); },
    core: Core,
    loadFile: loadFile
  };
})();
