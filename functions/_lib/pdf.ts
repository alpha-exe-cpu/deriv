// Zero-dependency Web-standard PDF builder (Uint8Array only — Cloudflare Workers safe)

const asciiEncoder = new TextEncoder();

function readJpegDimensions(buf: Uint8Array): { width: number; height: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Invalid JPEG buffer');
  }
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = (buf[offset + 2] << 8) | buf[offset + 3];
    if (segmentLength < 2) break;
    if (
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2 ||
      marker === 0xc3 ||
      marker === 0xc5 ||
      marker === 0xc6 ||
      marker === 0xc7 ||
      marker === 0xc9 ||
      marker === 0xca ||
      marker === 0xcb ||
      marker === 0xcd ||
      marker === 0xce ||
      marker === 0xcf
    ) {
      const height = (buf[offset + 5] << 8) | buf[offset + 6];
      const width = (buf[offset + 7] << 8) | buf[offset + 8];
      if (width > 0 && height > 0) return { width, height };
    }
    offset += 2 + segmentLength;
  }
  return { width: 1240, height: 1754 };
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export function buildPdfFromJpegs(jpegs: Uint8Array[]): Uint8Array {
  if (jpegs.length === 0) throw new Error('Cannot build PDF with zero pages');

  const objects: Uint8Array[] = [];
  const pageRefs: string[] = [];
  for (let i = 0; i < jpegs.length; i++) pageRefs.push(`${3 + i * 3} 0 R`);

  objects.push(asciiEncoder.encode('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'));
  objects.push(
    asciiEncoder.encode(
      `2 0 obj\n<< /Type /Pages /Kids [ ${pageRefs.join(' ')} ] /Count ${jpegs.length} >>\nendobj\n`,
    ),
  );

  const a4Width = 595.28;
  const a4Height = 841.89;

  for (let i = 0; i < jpegs.length; i++) {
    const imgBuf = jpegs[i];
    const { width: pxW, height: pxH } = readJpegDimensions(imgBuf);
    const landscape = pxW > pxH;
    const pageW = landscape ? a4Height : a4Width;
    const pageH = landscape ? a4Width : a4Height;
    const scale = Math.min(pageW / pxW, pageH / pxH);
    const drawW = Number((pxW * scale).toFixed(2));
    const drawH = Number((pxH * scale).toFixed(2));
    const offsetX = Number(((pageW - drawW) / 2).toFixed(2));
    const offsetY = Number(((pageH - drawH) / 2).toFixed(2));

    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imageObjId = 5 + i * 3;

    const streamContent = `q\n${drawW} 0 0 ${drawH} ${offsetX} ${offsetY} cm\n/Im${i} Do\nQ\n`;
    const streamBytes = asciiEncoder.encode(streamContent);

    objects.push(
      asciiEncoder.encode(
        `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im${i} ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
      ),
    );
    objects.push(
      concatBytes([
        asciiEncoder.encode(`${contentObjId} 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`),
        streamBytes,
        asciiEncoder.encode('endstream\nendobj\n'),
      ]),
    );
    objects.push(
      concatBytes([
        asciiEncoder.encode(
          `${imageObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBuf.length} >>\nstream\n`,
        ),
        imgBuf,
        asciiEncoder.encode('\nendstream\nendobj\n'),
      ]),
    );
  }

  const header = new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a,
    0x25, 0xff, 0xff, 0xff, 0xff, 0x0a,
  ]);
  const chunks: Uint8Array[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;

  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += obj.length;
  }

  const xrefStart = cursor;
  const totalObjects = objects.length + 1;
  let xref = `xref\n0 ${totalObjects}\n0000000000 65535 f \n`;
  for (let i = 1; i < totalObjects; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(asciiEncoder.encode(xref + trailer));
  return concatBytes(chunks);
}
