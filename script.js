// ==========================================
// 1. CONSTANTS & MATH UTILS
// ==========================================
const bayer8 = [
    [ 0, 32,  8, 40,  2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26],
    [12, 44,  4, 36, 14, 46,  6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
    [ 3, 35, 11, 43,  1, 33,  9, 41], [51, 19, 59, 27, 49, 17, 57, 25],
    [15, 47,  7, 39, 13, 45,  5, 37], [63, 31, 55, 23, 61, 29, 53, 21]
];

const PRESET_PALETTES = {
    gameboy: [[15, 56, 15], [48, 98, 48], [139, 172, 15], [155, 188, 15]],
    cga: [[0,0,0], [85,255,255], [255,85,255], [255,255,255]],
    pico8: [[0,0,0],[29,43,83],[126,37,83],[0,135,81],[171,82,54],[95,87,79],[194,195,199],[255,241,232],[255,0,77],[255,163,0],[255,236,39],[0,228,54],[41,173,255],[131,118,156],[255,119,168],[255,204,170]],
    c64: [[0,0,0],[255,255,255],[136,0,0],[170,255,238],[204,68,204],[0,204,85],[0,0,170],[238,238,119],[221,136,85],[102,68,0],[255,119,119],[51,51,51],[119,119,119],[170,255,102],[0,136,255],[187,187,187]]
};

class ColorMath {
    static getBrightness(r, g, b) {
        return (r * 0.299 + g * 0.587 + b * 0.114);
    }
    static colorDistance(r1, g1, b1, r2, g2, b2) {
        return (r1-r2)**2 * 0.3 + (g1-g2)**2 * 0.59 + (b1-b2)**2 * 0.11;
    }
    static parseHex(hexString) {
        const hexes = hexString.match(/#[0-9a-fA-F]{6}/g);
        if(!hexes) return [[0,0,0], [255,255,255]]; 
        return hexes.map(hex => [ parseInt(hex.slice(1,3),16), parseInt(hex.slice(3,5),16), parseInt(hex.slice(5,7),16) ]);
    }
    static findClosest(r, g, b, palArray) {
        let minDiv = Infinity; let closest = palArray[0];
        for(let i=0; i<palArray.length; i++) {
            const d = this.colorDistance(r, g, b, palArray[i][0], palArray[i][1], palArray[i][2]);
            if(d < minDiv) { minDiv = d; closest = palArray[i]; }
        }
        return closest;
    }
}

// ==========================================
// 2. CUSTOM UI CONTROLLER
// ==========================================
class UIController {
    static initSelects() {
        const customSelectUIs = [];
        document.querySelectorAll('select').forEach(select => {
            const host = document.createElement('div');
            host.className = 'custom-select';
            select.parentNode.insertBefore(host, select);
            host.appendChild(select);
            select.classList.add('native-select-hidden');

            const trigger = document.createElement('button');
            trigger.type = 'button'; trigger.className = 'custom-select-trigger';
            host.appendChild(trigger);

            const menu = document.createElement('div');
            menu.className = 'custom-select-menu';
            host.appendChild(menu);

            const sync = () => {
                const active = select.options[select.selectedIndex];
                trigger.textContent = active ? active.textContent : '';
                menu.innerHTML = '';
                for (const opt of select.options) {
                    const btn = document.createElement('button');
                    btn.type = 'button'; btn.className = 'custom-select-option';
                    btn.textContent = opt.textContent;
                    if(opt.value === select.value) btn.classList.add('is-selected');
                    btn.addEventListener('click', (e) => {
                        e.stopPropagation(); select.value = opt.value;
                        select.dispatchEvent(new Event('change', { bubbles: true }));
                        host.classList.remove('open');
                    });
                    menu.appendChild(btn);
                }
            };
            sync();
            select.addEventListener('change', sync);
            trigger.addEventListener('click', (e) => {
                e.stopPropagation(); 
                const opening = !host.classList.contains('open');
                document.querySelectorAll('.custom-select').forEach(el => el.classList.remove('open'));
                if (opening) host.classList.add('open');
            });
            customSelectUIs.push(host);
        });
        document.addEventListener('click', () => document.querySelectorAll('.custom-select').forEach(el => el.classList.remove('open')));
    }
}

// ==========================================
// 3. CORE RENDERING ENGINE
// ==========================================
class RenderEngine {
    constructor() {
        this.canvas = document.getElementById('output');
        this.ctx = this.canvas.getContext('2d');
        this.currentImage = null;
        this.svgCode = '';
        this.isProcessing = false;
        this.setupBindings();
    }

    setupBindings() {
        ['color', 'res', 'gap'].forEach(id => {
            document.getElementById(id).addEventListener('input', e => {
                document.getElementById(`val-${id}`).innerText = e.target.value + (id==='color'?'':'px');
                this.requestRender();
            });
        });
        
        ['palette', 'dither-type', 'shape', 'crt-toggle', 'bg-color', 'custom-hex', 'custom-chars'].forEach(id => {
            document.getElementById(id).addEventListener(id.includes('custom') ? 'input' : 'change', () => this.requestRender());
        });

        document.getElementById('palette').addEventListener('change', e => {
            document.getElementById('custom-hex').style.display = e.target.value === 'custom' ? 'block' : 'none';
        });
        document.getElementById('shape').addEventListener('change', e => {
            document.getElementById('custom-chars').style.display = e.target.value === 'custom_char' ? 'block' : 'none';
        });

        let scale = 1, panX = 0, panY = 0, isDragging = false, startX, startY;
        const wrapper = document.getElementById('canvas-wrapper');
        wrapper.addEventListener('wheel', e => { e.preventDefault(); scale += e.deltaY > 0 ? -0.1 : 0.1; scale = Math.max(0.1, Math.min(scale, 15)); this.applyTransform(scale, panX, panY); });
        wrapper.addEventListener('mousedown', e => { isDragging = true; startX = e.clientX - panX; startY = e.clientY - panY; });
        window.addEventListener('mouseup', () => isDragging = false);
        window.addEventListener('mousemove', e => { if (isDragging) { panX = e.clientX - startX; panY = e.clientY - startY; this.applyTransform(scale, panX, panY); }});
        wrapper.addEventListener('dblclick', () => { scale = 1; panX = 0; panY = 0; this.applyTransform(scale, panX, panY); });
    }

    applyTransform(scale, panX, panY) {
        this.canvas.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
    }

    setImage(img) {
        this.currentImage = img;
        document.getElementById('placeholder').style.display = 'none';
        this.applyTransform(1, 0, 0);
        this.requestRender(true);
    }

    requestRender(isNew = false) {
        if (!this.currentImage || this.isProcessing) return;
        this.isProcessing = true;
        document.getElementById('loading-indicator').style.display = 'block';
        
        setTimeout(() => {
            this.executeRender(isNew);
            document.getElementById('loading-indicator').style.display = 'none';
            this.isProcessing = false;
        }, 10);
    }

    executeRender(isNewImage) {
        const cols = parseInt(document.getElementById('res').value);
        const ratio = this.currentImage.height / this.currentImage.width;
        const rows = Math.floor(cols * ratio);

        const blockSize = Math.max(1, Math.floor(1200 / Math.max(cols, rows)));
        const outW = cols * blockSize; const outH = rows * blockSize;
        
        this.canvas.width = outW; this.canvas.height = outH;

        const offCtx = document.createElement('canvas').getContext('2d');
        offCtx.canvas.width = cols; offCtx.canvas.height = rows;
        offCtx.drawImage(this.currentImage, 0, 0, cols, rows);
        const data = offCtx.getImageData(0, 0, cols, rows).data;

        const maxColors = parseInt(document.getElementById('color').value);
        const gap = parseInt(document.getElementById('gap').value);
        const palMode = document.getElementById('palette').value;
        const dither = document.getElementById('dither-type').value;
        const shape = document.getElementById('shape').value;
        const bgColor = document.getElementById('bg-color').value;
        
        let activePal = palMode === 'custom' ? ColorMath.parseHex(document.getElementById('custom-hex').value) : PRESET_PALETTES[palMode];

        if (dither === 'floyd' || dither === 'atkinson') {
            for (let y = 0; y < rows; y++) {
                for (let x = 0; x < cols; x++) {
                    const i = (y * cols + x) * 4;
                    let r = data[i], g = data[i+1], b = data[i+2];

                    let nr, ng, nb;
                    if (palMode === 'grayscale') {
                        const avg = ColorMath.getBrightness(r, g, b); 
                        const quant = 255 / (maxColors - 1);
                        nr = ng = nb = Math.round(avg / quant) * quant;
                    } else if (activePal) {
                        const closest = ColorMath.findClosest(r, g, b, activePal);
                        nr = closest[0]; ng = closest[1]; nb = closest[2];
                    } else {
                        const quant = 255 / (maxColors - 1);
                        nr = Math.round(r/quant)*quant; ng = Math.round(g/quant)*quant; nb = Math.round(b/quant)*quant;
                    }

                    data[i] = nr; data[i+1] = ng; data[i+2] = nb;
                    const eR = r - nr, eG = g - ng, eB = b - nb;

                    const distribute = (ox, oy, ratio) => {
                        if (x+ox >= 0 && x+ox < cols && y+oy >= 0 && y+oy < rows) {
                            const oi = ((y+oy) * cols + (x+ox)) * 4;
                            data[oi] += eR * ratio; data[oi+1] += eG * ratio; data[oi+2] += eB * ratio;
                        }
                    };

                    if(dither === 'floyd') {
                        distribute(1, 0, 7/16); distribute(-1, 1, 3/16); distribute(0, 1, 5/16); distribute(1, 1, 1/16);
                    } else if (dither === 'atkinson') {
                        distribute(1,0, 1/8); distribute(2,0, 1/8); distribute(-1,1, 1/8); 
                        distribute(0,1, 1/8); distribute(1,1, 1/8); distribute(0,2, 1/8);
                    }
                }
            }
        }

        this.ctx.fillStyle = bgColor;
        this.ctx.fillRect(0, 0, outW, outH);
        this.svgCode = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${outW} ${outH}"><rect width="100%" height="100%" fill="${bgColor}"/>\n`;

        const isText = ['binary', 'ascii', 'custom_char'].includes(shape);
        if (isText) {
            this.ctx.font = `bold ${Math.max(1, blockSize - gap)}px monospace`;
            this.ctx.textAlign = "center"; this.ctx.textBaseline = "middle";
        }

        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                const i = (y * cols + x) * 4;
                let r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3] / 255; 

                if (dither === 'bayer8' || dither === 'none') {
                    if (dither === 'bayer8') {
                        const threshold = ((bayer8[y % 8][x % 8] / 64) - 0.5);
                        const spread = 255 / maxColors;
                        r += threshold * spread * 1.5; g += threshold * spread * 1.5; b += threshold * spread * 1.5;
                        r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b));
                    }
                    if (palMode === 'grayscale') {
                        const avg = ColorMath.getBrightness(r,g,b); const q = 255 / (maxColors - 1);
                        r = g = b = Math.round(avg / q) * q;
                    } else if (activePal) {
                        const closest = ColorMath.findClosest(r, g, b, activePal); r=closest[0]; g=closest[1]; b=closest[2];
                    } else {
                        const q = 255 / (maxColors - 1);
                        r = Math.round(r/q)*q; g = Math.round(g/q)*q; b = Math.round(b/q)*q;
                    }
                }
                
                if (a === 0) continue;
                const fill = `rgba(${r}, ${g}, ${b}, ${a})`;
                this.ctx.fillStyle = fill;
                
                const dX = (x * blockSize), dY = (y * blockSize);
                const dW = Math.max(1, blockSize - gap), dH = Math.max(1, blockSize - gap);
                const cx = dX + dW/2, cy = dY + dH/2;

                if (isText) {
                    let charSet = shape === 'binary' ? '01' : shape === 'ascii' ? '@%#*+=-:. ' : (document.getElementById('custom-chars').value || 'X');
                    const cIdx = Math.floor((ColorMath.getBrightness(r,g,b) / 256) * charSet.length);
                    const charToDraw = charSet[Math.min(cIdx, charSet.length - 1)];

                    this.ctx.fillText(charToDraw, cx, cy);
                    const escapeXml = s => s.replace(/[<>&"']/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','\'':'&apos;','"':'&quot;'}[c]));
                    this.svgCode += `<text x="${cx}" y="${cy}" font-family="monospace" font-size="${dW}" font-weight="bold" fill="${fill}" text-anchor="middle" dominant-baseline="central">${escapeXml(charToDraw)}</text>\n`;
                } else if (shape === 'circle') {
                    this.ctx.beginPath(); this.ctx.arc(cx, cy, Math.min(dW, dH)/2, 0, Math.PI * 2); this.ctx.fill();
                    this.svgCode += `<circle cx="${cx}" cy="${cy}" r="${Math.min(dW,dH)/2}" fill="${fill}" />\n`;
                } else if (shape === 'diamond') {
                    this.ctx.beginPath(); this.ctx.moveTo(cx, dY); this.ctx.lineTo(dX + dW, cy); this.ctx.lineTo(cx, dY + dH); this.ctx.lineTo(dX, cy); this.ctx.closePath(); this.ctx.fill();
                    this.svgCode += `<polygon points="${cx},${dY} ${dX+dW},${cy} ${cx},${dY+dH} ${dX},${cy}" fill="${fill}" />\n`;
                } else {
                    this.ctx.fillRect(dX, dY, dW, dH);
                    this.svgCode += `<rect x="${dX}" y="${dY}" width="${dW}" height="${dH}" fill="${fill}" />\n`;
                }
            }
        }
        this.svgCode += `</svg>`;

        if (document.getElementById('crt-toggle').checked) {
            this.ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
            for(let y = 0; y < rows; y++) this.ctx.fillRect(0, (y * blockSize), outW, Math.max(1, blockSize * 0.3)); 
            const g = this.ctx.createRadialGradient(outW/2, outH/2, outW*0.4, outW/2, outH/2, outW*0.8);
            g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.5)');
            this.ctx.fillStyle = g; this.ctx.fillRect(0, 0, outW, outH);
        }

        if(isNewImage) this.addToHistory();
    }

    addToHistory() {
        const historyStrip = document.getElementById('history');
        const dataUrl = this.canvas.toDataURL('image/png');
        const thumb = document.createElement('div');
        thumb.className = 'history-item'; thumb.style.backgroundImage = `url(${dataUrl})`;
        thumb.onclick = () => { const img = new Image(); img.onload = () => this.setImage(img); img.src = dataUrl; };
        historyStrip.prepend(thumb);
        if (historyStrip.children.length > 8) historyStrip.removeChild(historyStrip.lastChild);
    }
}

// ==========================================
// 4. APP INITIALIZATION & EXPORT LOOP
// ==========================================
const Engine = new RenderEngine();

document.getElementById('upload-btn').addEventListener('click', () => document.getElementById('image-upload').click());
document.getElementById('image-upload').addEventListener('change', e => {
    if(!e.target.files[0]) return;
    const r = new FileReader();
    r.onload = ev => { const img = new Image(); img.onload = () => Engine.setImage(img); img.src = ev.target.result; };
    r.readAsDataURL(e.target.files[0]);
});

document.getElementById('webcam-btn').addEventListener('click', async () => {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        const video = document.getElementById('video'); video.srcObject = stream;
        video.onloadedmetadata = () => {
            const snap = document.createElement('canvas'); snap.width = video.videoWidth; snap.height = video.videoHeight;
            snap.getContext('2d').drawImage(video, 0, 0);
            const img = new Image(); img.onload = () => { Engine.setImage(img); stream.getTracks().forEach(t => t.stop()); };
            img.src = snap.toDataURL('image/png');
        };
    } catch (err) { alert("Webcam access denied."); }
});

document.getElementById('download-png').addEventListener('click', () => {
    if (!Engine.currentImage) return;
    const link = document.createElement('a'); link.download = `retrofy-${Date.now()}.png`; link.href = Engine.canvas.toDataURL('image/png'); link.click();
});

document.getElementById('download-svg').addEventListener('click', () => {
    if (!Engine.currentImage || !Engine.svgCode) return;
    const blob = new Blob([Engine.svgCode], {type: 'image/svg+xml;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.download = `retrofy-${Date.now()}.svg`; link.href = url; link.click(); URL.revokeObjectURL(url);
});

UIController.initSelects();