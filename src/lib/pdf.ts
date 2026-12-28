/**
 * Zero-dependency pure-TypeScript PDF builder that embeds one or more JPEG page images
 * into a standards-compliant multi-page PDF document (A4-proportioned pages).
 */

interface JpegSize {
  width: number;
  height: number;
}

function readJpegDimensions(buf: Buffer): JpegSize {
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
    // Standalone markers without length field
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = buf.readUInt16BE(offset + 2);
    if (segmentLength < 2) break;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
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
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += 2 + segmentLength;
  }
  return { width: 1240, height: 1754 };
}

export function buildPdfFromJpegs(jpegs: Buffer[]): Buffer {
  if (jpegs.length === 0) {
    throw new Error('Cannot build PDF with zero pages');
  }

  // Object numbering:
  // 1 = Catalog
  // 2 = Pages
  // For each page i (0-based):
  //   pageObj = 3 + i * 3
  //   contentObj = 4 + i * 3
  //   imageObj = 5 + i * 3
  const objects: Buffer[] = [];
  const pageRefs: string[] = [];

  for (let i = 0; i < jpegs.length; i++) {
    pageRefs.push(`${3 + i * 3} 0 R`);
  }

  objects.push(Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'ascii'));
  objects.push(
    Buffer.from(
      `2 0 obj\n<< /Type /Pages /Kids [ ${pageRefs.join(' ')} ] /Count ${jpegs.length} >>\nendobj\n`,
      'ascii',
    ),
  );

  // Standard A4 point dimensions (595.28 x 841.89)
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
    const streamBytes = Buffer.byteLength(streamContent, 'ascii');

    objects.push(
      Buffer.from(
        `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im${i} ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
        'ascii',
      ),
    );
    objects.push(
      Buffer.from(
        `${contentObjId} 0 obj\n<< /Length ${streamBytes} >>\nstream\n${streamContent}endstream\nendobj\n`,
        'ascii',
      ),
    );
    objects.push(
      Buffer.concat([
        Buffer.from(
          `${imageObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBuf.length} >>\nstream\n`,
          'ascii',
        ),
        imgBuf,
        Buffer.from('\nendstream\nendobj\n', 'ascii'),
      ]),
    );
  }

  const header = Buffer.from('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n', 'binary');
  const chunks: Buffer[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;

  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += obj.length;
  }

  const xrefStart = cursor;
  const totalObjects = objects.length + 1;
  let xref = `xref\n0 ${totalObjects}\n`;
  xref += '0000000000 65535 f \n';
  for (let i = 1; i < totalObjects; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer =
    `trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  chunks.push(Buffer.from(xref + trailer, 'ascii'));
  return Buffer.concat(chunks);
}
