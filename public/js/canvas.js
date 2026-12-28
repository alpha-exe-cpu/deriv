/**
 * Vector Red-Pen Annotation Canvas for Deriv.
 * Stores all strokes, highlights, ticks, crosses, text notes, and stamps in normalized [0..1]
 * coordinates so annotations stay pixel-aligned across desktop, tablet, mobile, and future Android.
 */

export const FEEDBACK_STAMPS = [
  'Good Approach',
  'Silly Error',
  'Formula Mistake',
  'Sign Error',
  'Missing Unit',
  'Check Steps',
  'Re-attempt',
];

function drawTick(ctx, x, y, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(3, size * 0.9);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x - size * 3.2, y - size * 0.3);
  ctx.lineTo(x - size * 0.8, y + size * 2.4);
  ctx.lineTo(x + size * 4.2, y - size * 3.4);
  ctx.stroke();
  ctx.restore();
}

function drawCross(ctx, x, y, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(3, size * 0.9);
  ctx.lineCap = 'round';
  const r = size * 2.7;
  ctx.beginPath();
  ctx.moveTo(x - r, y - r);
  ctx.lineTo(x + r, y + r);
  ctx.moveTo(x + r, y - r);
  ctx.lineTo(x - r, y + r);
  ctx.stroke();
  ctx.restore();
}

function drawStamp(ctx, x, y, label, color, scale) {
  ctx.save();
  const fontSize = Math.round(13 * scale);
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const textW = ctx.measureText(label.toUpperCase()).width;
  const padX = 9 * scale;
  const boxW = textW + padX * 2;
  const boxH = fontSize + 10 * scale;

  ctx.translate(x, y);
  ctx.rotate(-0.06);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, 2 * scale);

  const rx = -boxW / 2;
  const ry = -boxH / 2;
  ctx.beginPath();
  ctx.roundRect(rx, ry, boxW, boxH, 5 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label.toUpperCase(), 0, 1);
  ctx.restore();
}

function drawTextNote(ctx, x, y, text, color, scale) {
  if (!text) return;
  ctx.save();
  const fontSize = Math.round(14 * scale);
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const maxWidth = 240 * scale;
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);

  const lineH = fontSize * 1.3;
  const boxW = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14 * scale;
  const boxH = lines.length * lineH + 10 * scale;

  ctx.fillStyle = 'rgba(255, 253, 245, 0.94)';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, 1.4 * scale);
  ctx.beginPath();
  ctx.roundRect(x, y - boxH / 2, boxW, boxH, 6 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => {
    ctx.fillText(l, x + 7 * scale, y - boxH / 2 + 5 * scale + i * lineH);
  });
  ctx.restore();
}

export function renderAnnotationsOnContext(ctx, width, height, annotations) {
  const scale = Math.max(0.75, width / 760);
  for (const a of annotations || []) {
    const color = a.color || '#c82829';
    if ((a.type === 'stroke' || a.type === 'highlighter') && Array.isArray(a.points) && a.points.length > 0) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (a.type === 'highlighter') {
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = Math.max(14, (a.size || 6) * 3.8 * scale);
      } else {
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = Math.max(1.8, (a.size || 3) * scale);
      }
      ctx.beginPath();
      const first = a.points[0];
      ctx.moveTo(first.x * width, first.y * height);
      if (a.points.length === 1) {
        ctx.lineTo(first.x * width + 0.5, first.y * height + 0.5);
      } else {
        for (let i = 1; i < a.points.length; i++) {
          ctx.lineTo(a.points[i].x * width, a.points[i].y * height);
        }
      }
      ctx.stroke();
      ctx.restore();
    } else if (a.type === 'tick') {
      drawTick(ctx, (a.x ?? 0.5) * width, (a.y ?? 0.5) * height, (a.size || 4) * scale * 1.4, color);
    } else if (a.type === 'cross') {
      drawCross(ctx, (a.x ?? 0.5) * width, (a.y ?? 0.5) * height, (a.size || 4) * scale * 1.4, color);
    } else if (a.type === 'stamp') {
      drawStamp(ctx, (a.x ?? 0.5) * width, (a.y ?? 0.5) * height, a.stamp || 'CHECK', color, scale);
    } else if (a.type === 'text') {
      drawTextNote(ctx, (a.x ?? 0.1) * width, (a.y ?? 0.1) * height, a.text || '', color, scale);
    }
  }
}

function hitTestAnnotation(a, nx, ny) {
  const threshold = 0.045;
  if ((a.type === 'stroke' || a.type === 'highlighter') && Array.isArray(a.points)) {
    return a.points.some((p) => Math.hypot(p.x - nx, p.y - ny) < threshold);
  }
  if (typeof a.x === 'number' && typeof a.y === 'number') {
    return Math.hypot(a.x - nx, a.y - ny) < 0.065;
  }
  return false;
}

export class AnnotationController {
  constructor({ canvas, img, initialAnnotations = [], readOnly = false, onChange, onPinClick }) {
    this.canvas = canvas;
    this.img = img;
    this.ctx = canvas.getContext('2d');
    this.readOnly = readOnly;
    this.onChange = onChange;
    this.onPinClick = onPinClick;

    this.annotations = structuredClone(initialAnnotations || []);
    this.undoStack = [];
    this.redoStack = [];

    this.tool = 'pen'; // pen | highlighter | tick | cross | text | stamp | eraser | doubt | voice
    this.color = '#c82829';
    this.size = 3;
    this.activeStamp = FEEDBACK_STAMPS[0];

    this.drawing = false;
    this.currentStroke = null;
    this.resizeObserver = null;

    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    this._onPointerDown = this.handlePointerDown.bind(this);
    this._onPointerMove = this.handlePointerMove.bind(this);
    this._onPointerUp = this.handlePointerUp.bind(this);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.img.addEventListener('load', () => this.resize());
  }

  destroy() {
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    this.resizeObserver?.disconnect();
  }

  setTool(tool) {
    this.tool = tool;
    this.canvas.style.cursor =
      tool === 'eraser' ? 'cell' : tool === 'doubt' || tool === 'voice' ? 'pointer' : 'crosshair';
  }

  setColor(color) {
    this.color = color;
  }

  setSize(size) {
    this.size = Number(size) || 3;
  }

  setStamp(label) {
    this.activeStamp = label;
    this.setTool('stamp');
  }

  getAnnotations() {
    return this.annotations;
  }

  loadAnnotations(list) {
    this.annotations = structuredClone(list || []);
    this.undoStack = [];
    this.redoStack = [];
    this.redraw();
  }

  _pushUndo() {
    this.undoStack.push(structuredClone(this.annotations));
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push(structuredClone(this.annotations));
    this.annotations = this.undoStack.pop();
    this.redraw();
    this.onChange?.(this.annotations);
    return true;
  }

  redo() {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push(structuredClone(this.annotations));
    this.annotations = this.redoStack.pop();
    this.redraw();
    this.onChange?.(this.annotations);
    return true;
  }

  clear() {
    if (this.annotations.length === 0) return;
    this._pushUndo();
    this.annotations = [];
    this.redraw();
    this.onChange?.(this.annotations);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.displayWidth = rect.width;
    this.displayHeight = rect.height;
    this.redraw();
  }

  _normalizedPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
      p: e.pressure && e.pressure > 0 ? Number(e.pressure.toFixed(3)) : 0.5,
    };
  }

  handlePointerDown(e) {
    const pt = this._normalizedPoint(e);

    if (this.tool === 'doubt' || this.tool === 'voice') {
      e.preventDefault();
      this.onPinClick?.(this.tool, pt.x, pt.y);
      return;
    }

    if (this.readOnly) return;
    e.preventDefault();

    if (this.tool === 'pen' || this.tool === 'highlighter') {
      this._pushUndo();
      this.drawing = true;
      this.currentStroke = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: this.tool === 'highlighter' ? 'highlighter' : 'stroke',
        color: this.tool === 'highlighter' && this.color === '#c82829' ? '#facc15' : this.color,
        size: this.tool === 'highlighter' ? Math.max(5, this.size) : this.size,
        points: [pt],
      };
      this.annotations.push(this.currentStroke);
      this.redraw();
      return;
    }

    if (this.tool === 'tick' || this.tool === 'cross') {
      this._pushUndo();
      this.annotations.push({
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: this.tool,
        color: this.tool === 'tick' ? '#15803d' : '#c82829',
        size: Math.max(3, this.size),
        x: pt.x,
        y: pt.y,
      });
      this.redraw();
      this.onChange?.(this.annotations);
      return;
    }

    if (this.tool === 'stamp') {
      this._pushUndo();
      this.annotations.push({
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: 'stamp',
        color: this.activeStamp === 'Good Approach' ? '#15803d' : this.color,
        size: 3,
        x: pt.x,
        y: pt.y,
        stamp: this.activeStamp,
      });
      this.redraw();
      this.onChange?.(this.annotations);
      return;
    }

    if (this.tool === 'text') {
      const note = window.prompt('Enter inline feedback note:');
      if (!note || !note.trim()) return;
      this._pushUndo();
      this.annotations.push({
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: 'text',
        color: this.color,
        size: 3,
        x: pt.x,
        y: pt.y,
        text: note.trim().slice(0, 400),
      });
      this.redraw();
      this.onChange?.(this.annotations);
      return;
    }

    if (this.tool === 'eraser') {
      const idx = [...this.annotations].reverse().findIndex((a) => hitTestAnnotation(a, pt.x, pt.y));
      if (idx !== -1) {
        const realIdx = this.annotations.length - 1 - idx;
        this._pushUndo();
        this.annotations.splice(realIdx, 1);
        this.redraw();
        this.onChange?.(this.annotations);
      }
    }
  }

  handlePointerMove(e) {
    if (!this.drawing || !this.currentStroke) return;
    e.preventDefault();
    const pt = this._normalizedPoint(e);
    const pts = this.currentStroke.points;
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.0025) {
      pts.push(pt);
      this.redraw();
    }
  }

  handlePointerUp() {
    if (!this.drawing) return;
    this.drawing = false;
    this.currentStroke = null;
    this.onChange?.(this.annotations);
  }

  redraw() {
    const w = this.displayWidth || this.canvas.getBoundingClientRect().width;
    const h = this.displayHeight || this.canvas.getBoundingClientRect().height;
    if (!w || !h) return;
    this.ctx.clearRect(0, 0, w, h);
    renderAnnotationsOnContext(this.ctx, w, h, this.annotations);
  }
}

/**
 * Renders a submission page image (PNG/JPEG/WebP/SVG) together with its vector annotations
 * onto an offscreen canvas and exports a crisp JPEG data URL for PDF export.
 */
export async function flattenPageToJpeg(imageUrl, annotations = []) {
  const res = await fetch(imageUrl, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Failed to load page image for PDF export.');
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Could not decode page image for export.'));
      img.src = objUrl;
    });
    const natW = img.naturalWidth || 900;
    const natH = img.naturalHeight || 1200;
    const maxW = 1240;
    const scale = natW > maxW ? maxW / natW : 1;
    const w = Math.round(natW * scale);
    const h = Math.round(natH * scale);

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fffdf7';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    renderAnnotationsOnContext(ctx, w, h, annotations);
    return canvas.toDataURL('image/jpeg', 0.86);
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}
