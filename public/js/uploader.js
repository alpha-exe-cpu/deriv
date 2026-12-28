import { fileToDataUrl } from './api.js';

/**
 * Client-side multi-page handwritten image processing pipeline:
 * - Resize & compress (standard or Low-Bandwidth mode)
 * - Rotate 90 degrees
 * - Brightness / contrast cleanup & "Enhance Handwriting" preset
 * - Direct PDF passthrough when student uploads a PDF document
 */

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = src;
  });
}

export async function processImagePage(rawDataUrl, opts = {}) {
  const {
    rotation = 0,
    brightness = 100,
    contrast = 100,
    lowBandwidth = false,
  } = opts;

  const img = await loadImage(rawDataUrl);
  const swap = rotation % 180 !== 0;
  const srcW = swap ? img.naturalHeight : img.naturalWidth;
  const srcH = swap ? img.naturalWidth : img.naturalHeight;

  const maxDim = lowBandwidth ? 1024 : 1600;
  const scale = Math.max(srcW, srcH) > maxDim ? maxDim / Math.max(srcW, srcH) : 1;
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);

  if (brightness !== 100 || contrast !== 100) {
    ctx.filter = `brightness(${brightness}%) contrast(${contrast}%)`;
  }

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  const drawW = swap ? outH : outW;
  const drawH = swap ? outW : outH;
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  const quality = lowBandwidth ? 0.62 : 0.84;
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const approxBytes = Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75);
  return { dataUrl, approxBytes, width: outW, height: outH };
}

export async function createPageItemFromFile(file, lowBandwidth = false) {
  const rawDataUrl = await fileToDataUrl(file);
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    return {
      id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      isPdf: true,
      rawDataUrl,
      dataUrl: rawDataUrl,
      originalBytes: file.size,
      approxBytes: file.size,
      rotation: 0,
      brightness: 100,
      contrast: 100,
    };
  }
  const processed = await processImagePage(rawDataUrl, {
    rotation: 0,
    brightness: 100,
    contrast: 100,
    lowBandwidth,
  });
  return {
    id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name.replace(/\.[^.]+$/, '') + '.jpg',
    isPdf: false,
    rawDataUrl,
    dataUrl: processed.dataUrl,
    originalBytes: file.size,
    approxBytes: processed.approxBytes,
    rotation: 0,
    brightness: 100,
    contrast: 100,
  };
}

export function formatKb(bytes) {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
