import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './http.ts';

const ALLOWED_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
};

export interface StoredFile {
  storageKey: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
}

export function ensureStorageDir(uploadDir: string): void {
  fs.mkdirSync(uploadDir, { recursive: true });
}

export function parseDataUrl(
  dataUrl: string,
  maxBytes: number,
  allowedPrefixes: string[] = ['image/', 'application/pdf', 'audio/'],
): { mimeType: string; buffer: Buffer } {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    throw new HttpError(400, 'File must be provided as a valid data URL.', 'invalid_file');
  }
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new HttpError(400, 'Malformed data URL.', 'invalid_file');
  }
  const header = dataUrl.slice(5, commaIdx);
  const parts = header.split(';').map((s) => s.trim().toLowerCase());
  const mimeType = parts[0] || '';
  const isBase64 = parts.includes('base64');

  if (!ALLOWED_MIME_EXT[mimeType]) {
    throw new HttpError(400, `Unsupported file type: ${mimeType || 'unknown'}.`, 'invalid_file_type');
  }
  if (!allowedPrefixes.some((p) => mimeType.startsWith(p))) {
    throw new HttpError(400, `File type ${mimeType} is not allowed here.`, 'invalid_file_type');
  }

  const rawPayload = dataUrl.slice(commaIdx + 1);
  const buffer = isBase64
    ? Buffer.from(rawPayload, 'base64')
    : Buffer.from(decodeURIComponent(rawPayload), 'utf8');

  if (buffer.length === 0) {
    throw new HttpError(400, 'Uploaded file is empty.', 'invalid_file');
  }
  if (buffer.length > maxBytes) {
    throw new HttpError(413, 'Uploaded file exceeds the size limit.', 'file_too_large');
  }
  return { mimeType, buffer };
}

export function saveBuffer(
  uploadDir: string,
  buffer: Buffer,
  mimeType: string,
): StoredFile {
  const ext = ALLOWED_MIME_EXT[mimeType];
  if (!ext) {
    throw new HttpError(400, `Unsupported MIME type: ${mimeType}`, 'invalid_file_type');
  }
  ensureStorageDir(uploadDir);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const storageKey = `${crypto.randomUUID()}${ext}`;
  const target = resolveSafePath(uploadDir, storageKey);
  fs.writeFileSync(target, buffer);
  return { storageKey, mimeType, byteSize: buffer.length, sha256 };
}

export function saveDataUrl(
  uploadDir: string,
  dataUrl: string,
  maxBytes: number,
  allowedPrefixes?: string[],
): StoredFile {
  const { mimeType, buffer } = parseDataUrl(dataUrl, maxBytes, allowedPrefixes);
  return saveBuffer(uploadDir, buffer, mimeType);
}

export function resolveSafePath(uploadDir: string, storageKey: string): string {
  if (!storageKey || storageKey !== path.basename(storageKey)) {
    throw new HttpError(400, 'Invalid storage key.', 'invalid_path');
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(storageKey)) {
    throw new HttpError(400, 'Invalid storage key characters.', 'invalid_path');
  }
  const root = path.resolve(uploadDir);
  const resolved = path.resolve(root, storageKey);
  if (!resolved.startsWith(root + path.sep)) {
    throw new HttpError(403, 'Forbidden file path.', 'invalid_path');
  }
  return resolved;
}

export function readStoredFile(uploadDir: string, storageKey: string): Buffer {
  const target = resolveSafePath(uploadDir, storageKey);
  if (!fs.existsSync(target)) {
    throw new HttpError(404, 'File not found.', 'not_found');
  }
  return fs.readFileSync(target);
}
