# مراجعة كود Retrofy — سطر بسطر

> الكود اللي اتراجع: `shndnth/Retrofy` عند الكوميت `c58dc25` (index.html 131 سطر، script.js 341 سطر، style.css 294 سطر).
> كل الأرقام هنا بتشاور على **الملفات الأصلية** قبل التعديل، عشان تقدر تلاقي المكان بسرعة.
> الفايلات الجديدة اللي فيها الإصلاحات موجودة في نفس الفولدر (script.js / retrofy-core.js / worker.js …) وكل بند متكتوب جنبه الحل.

---

## 0. الخلاصة في 10 سطور

| # | المشكلة | مكانها | خطورتها |
|---|---|---|---|
| 1 | تحديثات الـ sliders بتضيع وقت المعالجة | `script.js:145` | 🔴 |
| 2 | الـ dithering بيكتب الخطأ في `Uint8ClampedArray` فبيتقص | `script.js:201-206` | 🔴 |
| 3 | `rgba()` جوه `fill` بتاع الـ SVG | `script.js:253` | 🔴 |
| 4 | الحروف بالـ index بتكسر الإيموجي | `script.js:263` | 🟠 |
| 5 | عنصر SVG لكل بكسل → ملفات بالميجا | `script.js:259-277` | 🟠 |
| 6 | `parseHex` بيرفض `#fff` وبيسقط على أبيض/أسود في صمت | `script.js:25-29` | 🟠 |
| 7 | مسافة الألوان luma-weighted RGB مش إدراكية | `script.js:22-24` | 🟡 |
| 8 | الـ custom dropdowns مش accessible فعليًا + الـ select المخفي في الـ tab order | `script.js:43-90` + `style.css:134` | 🟠 |
| 9 | مفيش pan/pinch على الموبايل (mousedown بس) | `script.js:122-131` | 🟡 |
| 10 | Webcam بتصوّر أول فريم (أسود غالبًا) + `alert()` | `script.js:315-327` | 🟡 |

---

## 1. أخطاء حقيقية (Bugs) — لازم تتصلح

### 1.1 أي تغيير في الـ slider وقت الرندر بيتم تجاهله بصمت
**`script.js:144-154`**
```js
requestRender(isNew = false) {
    if (!this.currentImage || this.isProcessing) return;   // ← السطر 145
    this.isProcessing = true;
    setTimeout(() => { ... }, 10);
```
`isProcessing` قافل الباب: لو المستخدم حرّك الـ slider ولسه الرندر شغّال، الطلب بيرجع `return` **ومفيش أي إعادة محاولة**. على `res = 250` + Atkinson الرندر بياخد مئات الميلي ثانية، وأي حركة في النص ده بتضيع → المستخدم حاسس إن "السلايدر بيعلّق".

**الحل (مطبّق):** flag `dirty` + `pump()` — أي تغيير أثناء الشغل بيتسجل، ولما الرندر يخلص بيتنفذ فورًا:
```js
function pump() { if (busy || !dirty) return; dirty = false; busy = true; ... }
// في نهاية handleResult:  if (render.dirty) scheduleRender(true);
```
وكمان `setTimeout(…, 10)` **مش** بيطلع الحساب من الـ main thread (خلافًا لما مكتوب في الـ README) — الفايل الجديد بيستخدم Web Worker حقيقي.

---

### 1.2 الـ Floyd–Steinberg / Atkinson مكسورين بسبب التقصيب (clamping)
**`script.js:201-206`**
```js
const distribute = (ox, oy, ratio) => {
    const oi = ((y+oy) * cols + (x+ox)) * 4;
    data[oi] += eR * ratio;        // data = Uint8ClampedArray !!
```
`data` جاي من `getImageData` ونوعه `Uint8ClampedArray`. أي `+= error` بيتقص لـ 0..255 **في نفس اللحظة**، والخطأ اللي مالوش مكان بيروح في الهوا. النتيجة: مناطق سودة متسدّدة (crushed shadows) وتدرّجات ناقصة — ده أهم سبب إن الـ dithering مش طالع "احترافي".

**الحل (مطبّق):** مخزن `Float32Array` منفصل للخطأ + диффузия بالـ serpentine (سطر يمين/سطر شمال) + تقصيب **وقت التجميع** عشان الخطأ ما يهربش لمالانهاية:
```js
buf[ni] = clamp(buf[ni] + eR * f, 0, 255);
```
اختبار `node tests/core.test.js` بيتأكد إن الرمادي المتوسط بيطلع تغطية بين 8 و 56 بكسل من 64 (مش 64/64 أبيض ولا صفر).

---

### 1.3 الـ SVG فيه `rgba()` في `fill` → بيتكسر في Illustrator/Inkscape/الـ plotters
**`script.js:253-254` و 267-277`**
```js
const fill = `rgba(${r}, ${g}, ${b}, ${a})`;   // بيستخدم للـ canvas وللـ SVG
this.ctx.fillStyle = fill;
...
this.svgCode += `<rect ... fill="${fill}" />`;
```
`rgba()` جوه paint attribute مش SVG 1.1 — الريبو نفسه بيقول إن الـ SVG مخصص للـ laser cutters والـ pen plotters، ودي بالظبط الأدوات اللي هترفضه. وكمان الشفافية بتتطبّق مرتين (canvas بيركّب فوق الخلفية، الـ SVG لأ) → الـ PNG والـ SVG مش متطابقين.

**الحل (مطبّق):** الـ core بيطلع `#rrggbb` + يجمّع العناصر في `<g fill="#…">`.

---

### 1.4 الحروف المخصصة بتتكسر مع الإيموجي والمسافات
**`script.js:261-264`**
```js
let charSet = ... : (document.getElementById('custom-chars').value || 'X');
const charToDraw = charSet[Math.min(cIdx, charSet.length - 1)];
```
`charSet[i]` بياخد **code unit** مش حرف: `😀` = زوج surrogate، فالنتيجة نص إيموجي → مربع فاضي. والـ README بيعلن `♥♦♣♠` وإيموجي. وكمان القيمة الافتراضية `"X O"` بتتحوّل لـ `['X',' ','O']` — المسافة بتصبح "حرف" بيرسم فراغ في نص الصورة.
**الحل:** `Array.from()` + تقسيم على المسافات لو كل توكِن حرف واحد (`core.js → splitChars`)، واختبار بيمنع أي "lone surrogate".

---

### 1.5 `parseHex` هشّ وبيسقط على أبيض/أسود في صمت
**`script.js:25-29`**
```js
const hexes = hexString.match(/#[0-9a-fA-F]{6}/g);
if(!hexes) return [[0,0,0], [255,255,255]];
```
- `#fff` أو `fff` أو `0xRRGGBB` أو `#rrggbbaa` (من Figma) → مش مفهومة.
- لو المستخدم كتب غلطة، الباليت بتتحول لأبيض/أسود **من غير أي رسالة** — المستخدم مش هيفهم ليه الصورة بقت أبيض وأسود.
**الحل:** `parseHexList()` بتقبل 3/6/8 خانات وفواصل `, ; مسافة`، وبترجّع `invalid[]`، والواجهة بتكتب "Ignored: oops" وتحتفظ بالباليت القديمة.

---

### 1.6 باقي أخطاء صغيرة بس ملموسة

| مكان | المشكلة | الحل |
|---|---|---|
| `script.js:159` | `rows = Math.floor(cols*ratio)` → صورة 880×640 على 100 عمود تبقى 72 سطر بدل 73 → انضغاط واضح | `Math.round` |
| `script.js:168` | `drawImage` من غير `imageSmoothingQuality='high'` → الـ downscale الافتراضي 'low' بيولّد aliasing قبل الـ dithering | `'high'` |
| `script.js:295` | history بيخزّن `toDataURL` بالحجم الكامل × 8 → 10-25 ميجا نصوص في الـ DOM، وكليك على عنصر بياخد **الناتج** كمصدر جديد (فقدان جودة كل دورة) | snapshot للإعدادات + thumbnail 96px |
| `script.js:307-313` | `FileReader` + dataURL = نسخة زيادة في الذاكرة | `URL.createObjectURL` + تصغير المصدر لـ 2048px |
| `script.js:330-333` | تنزيل PNG بـ `toDataURL` (متزامن، بيجمّد الواجهة) | `canvas.toBlob()` |
| `script.js:321` | `video.onloadedmetadata` → الصورة بتتاخد قبل ما الكاميرا تظبّط التعريض = فريم أسود | معاينة live + زرار Capture |
| `script.js:327` | `alert("Webcam access denied.")` | toast |
| `script.js:122-131` | pan/zoom بـ `mousedown` بس → **مفيش أي pan/pinch على الموبايل** | Pointer Events + pinch |
| `script.js:178` | `PRESET_PALETTES[palMode]` لـ `original` بيرجّع `undefined` → كل قناة بتتقصّب على 16 مستوى؛ يعني "Original Colors" مش أصلية | وضع `original` حقيقي + وضع `posterize` منفصل |
| `script.js:180-214` vs `240-252` | نفس منطق الـ quantization مكرر مرتين → نفس الإعداد بيطلع نتايج مختلفة شكله بين الـ dither modes | kernel واحد في الـ core |

---

## 2. الأداء

1. **`script.js:149`** — الـ README بيقول "بتتبعت للـ event loop عشان الواجهة متهنجش". `setTimeout` **مش** بينقل الحساب لـ thread تاني؛ هو بس بيأجّله. على 250×182 = 45,500 بكسل × 16 لون في الباليت = ~730 ألف حساب مسافة + بناء نص SVG ضخم، كله على الـ main thread.
   **مطبّق:** كل الحساب (quantize + dither + SVG) بقى في `worker.js` (Blob/Worker عادي)، والـ main thread بيرسم بس. لو الـ Worker اتمنع (فتح بـ `file://` مثلًا) بيرجع تلقائيًا لنفس الـ kernel على الـ main thread.
2. **`script.js:22-24`** — `findClosest` بيعمل تحويل/مسافة لكل بكسل × كل لون في الباليت. **مطبّق:** تحويل الباليت لـ OKLab **مرة واحدة** قبل اللوب، والبكسل مرة واحدة.
3. **`script.js:259-277`** — عنصر SVG لكل بكسل بثلاث خانات عشرية. 45 ألف عنصر ≈ **2.5–3 ميجا** نص.
   **مطبّق:** دمج أفقي ورأسي (run-length) للمربعات + تجميع بالألوان + أرقام صحيحة. صورة مسطّحة 20×20 بقت عنصر واحد بدل 400.
4. **`script.js:266`** — `escapeXml` معرّفة **جوه** اللوب، بتتعاد لكل بكسل.
5. **`script.js:170`** — إنشاء canvas offscreen جديد كل رندر؛ **مطبّق:** canvas واحد معاد الاستخدام.
6. **الرسم على الـ canvas** — `fillStyle` + `fillRect` لكل بكسل = 45 ألف تغيير حالة. **مطبّق:** `Path2D` واحد لكل لون → عدد قليل من `fill()`.

---

## 3. دقة الألوان

- **`script.js:22-24`** — `(Δr)²*0.3 + (Δg)²*0.59 + (Δb)²*0.11` دي مش مسافة إدراكية، دي RGB موزونة؛ على ألوان مشبعة بتغلط كتير (أزرق غامق/أحمر غامق/بنفسجي بيتلخبطوا).
- **`script.js:20`** — `getBrightness` بتستخدم 0.299/0.587/0.114 و`colorDistance` بتستخدم 0.3/0.59/0.11 — مصدرين حقيقة لنفس الحاجة.
- **مطبّق:** تحويل sRGB → **OKLab** (المعادلات القياسية لـ Björn Ottosson) ومسافة إقليدية في OKLab مع وزن L = 1.4، ولومينانس إدراكي من sRGB linear للـ ASCII ramps، عشان `sqrt(L)` توزّع الحروف على التدرّج بالتساوي.
- **`script.js:178`** — "Original Colors" كانت بتقصّب كل قناة على `maxColors` مستوى. بقى فيه:
  `original` (صفر تقصيب) / `posterize` (تقصيب لكل قناة) / `grayscale` / باليتات جاهزة + `mac`, `zx`, `amber`.

---

## 4. الـ Accessibility

1. **`script.js:43-90` + `style.css:134`** — الـ `<select>` الأصلي بيتخفّى بـ `opacity:0; width:1px` و**بيفضل في الـ tab order**؛ يعني اللي بيمشي بالكيبورد بيوقف على عنصر مش شايفه. وكمان:
   - الـ trigger مالوش `aria-haspopup` / `aria-expanded` / `aria-controls`.
   - الأسهم و Escape و Home/End مش مدعومة (click بس).
   - `sync()` بيعيد بناء القائمة بعد كل اختيار → الفوكس بيضيع.
   - الـ README بيقول "fully accessible" وده مش صحيح.
   **مطبّق:** رجعت لـ `<select>` الأصلي مع `appearance:none` + سهم SVG. مجاني: كيبورد، موبايل native picker، screen readers، بلا JS. حذفت ~90 سطر.
2. **`index.html:47,66,77,106`** — `<label>` من غير `for` → الضغط على الاسم مش بيفوكس الحقل، والقارئ مش عارف اسم الحقل.
3. **`style.css`** — مفيش أي `:focus-visible` → مفيش مؤشر فوكس خالص.
4. **`index.html:120`** — `<canvas>` من غير `role="img"`/`aria-label`.
5. **`index.html:119`** — استخدام inline `style="display:none"` + `style.display='block'` من الـ JS بدل `hidden`.
6. **مطبّق كمان:** `aria-live` على الـ status، `aria-pressed` على زرار Compare، `output` مع `for` للقيم، `label` للـ toggles، `<noscript>`، وتباين ألوان أعلى للـ focus.

---

## 5. الريبو نفسه

- **`index.html:10`** — `fonts.googleapis.com` طلب خارجي على صفحة بتقول "100% locally, never uploaded". كسر للخصوصية + كسر للشكل offline. **مطبّق:** `system-ui` stack، صفر طلبات خارجية.
- مفيش `<meta name="description">` ولا `theme-color` ولا OG tags → لينك الريبو على تويتر/ديسكورد بيطلع فاضي.
- مفيش **demo link** ولا صور قبل/بعد ولا GIF → مفيش سبب إن حد يفتح الريبو.
- **مفيش أي tests** ولا CI.
- الـ README فيه ادعاءات مش صح: "asynchronous … preventing the UI from freezing" و"fully accessible" و"webcam feed" (اللي هو snapshot واحدة).

---

## 6. اللي عملته في الفايلات الجديدة

| ملف | إيه اللي فيه |
|---|---|
| **`retrofy-core.js`** (جديد) | kernel رياضي نقي بدون DOM: OKLab، باليتات، dithering، رامب الحروف، بناء SVG + TXT. نفس الملف بيشتغل في المتصفح، في الـ Worker، وفي Node للاختبارات. |
| **`worker.js`** (جديد) | Web Worker بيستقبل البكسلات (transferable) وبيرجّع الألوان + الـ SVG + النص. |
| **`script.js`** (معاد كتابته) | debounce + dirty/pump (مفيش تحديث بيضيع)، drag & drop، لصق Ctrl+V، مقارنة قبل/بعد بـ split، presets، sliders (brightness/contrast/gamma/saturation/dither strength)، حفظ الإعدادات في localStorage، تصدير PNG/SVG/TXT + Copy text، هيستوري للـ looks، pinch-zoom، webcam بمعاينة، toasts. |
| **`index.html`** | selects أصلية، labels مربوطة، `hidden`، manifest/PWA، meta، noscript، `<details>` لعرض الـ ASCII. |
| **`style.css`** | نفس الهوية البصرية + focus-visible، `[hidden]`، حالات disabled، بقية المكونات الجديدة. |
| **`tests/core.test.js`** (جديد) | 26 اختبار بدون أي اعتماديات (`node tests/core.test.js`). |
| **`manifest.webmanifest` + `sw.js` + `icons/`** | PWA بتشتغل offline. |
| **`.github/workflows/pages.yml`** | نشر تلقائي على GitHub Pages. |
| **`docs/`** | صور قبل/بعد + شيت ستايلات + ASCII sample + screenshot حقيقي للتطبيق. |

### اللي اتأكدت منه فعليًا
- `node tests/core.test.js` → **26/26 نجحت** (تقسيم HEX، OKLab مقابل قيم مرجعية، ثبات الرندر، إن الـ dither مش بيقصّ، SVG مدموج، escaping، الحروف).
- **Chrome headless حقيقي** (CDP) على الصفحة نفسها: تحميل صورة → رندر في الـ Worker (`100×73 grid · 1200×876 px · 35 ms · worker`)، تطبيق preset، 250 عمود + Atkinson، 12 تغيير slider ورا بعض (كلهم وصلوا)، compare، ASCII، HEX غلط، localStorage، reset، إيموجي، هيستوري → **صفر أخطاء في الكونسول**.

### اللي سيبته برّا (مقصود)
- **GIF / فيديو** — محتاج encoder خارجي (كان هيكسر قاعدة zero-dependency).
- **معالجة batch** — تستاهل واجهة لوحدها.
- **فلتر live على الكاميرا** — حاليًا snapshot + Capture (أبسط وأضمن).

### ترتيب الشغل المقترح لو هتكمل
1. اعمل commit للفايلات دي، فعّل Pages، وحط لينك الـ demo فوق في الـ README.
2. صوّر GIF قصير بالـ presets (Chrome → Record tab).
3. بعد كده: `OffscreenCanvas` في الـ Worker عشان الرسم نفسه كمان يخرج من الـ main thread.
4. بعد كده: GIF export عبر `gif.js` في worker منفصل (اختياري، مع الحفاظ على fallback).
