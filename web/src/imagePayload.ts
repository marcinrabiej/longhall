// An image for POST .../upload (0.14.1 panel, 0.25.4 phone): PNG / JPEG / GIF / WebP up to 4 MB go as they are;
// anything larger or of another type is redrawn as a JPEG of at most 2400 px on the longer side.
export const IMG_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export async function imagePayload(blob: Blob, mediaType: string): Promise<{ mediaType: string; data: string }> {
  if (blob.size > 4 << 20 || !IMG_TYPES.includes(mediaType)) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise<Blob>((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('image conversion failed'))), 'image/jpeg', 0.85));
    mediaType = 'image/jpeg';
  }
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { mediaType, data: btoa(bin) };
}
