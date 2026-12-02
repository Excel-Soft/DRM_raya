// Shrinks a photo/screenshot in the browser before upload so it uploads fast:
// longest side max 1600px, JPEG quality 0.8 (a 4–8 MB phone screenshot becomes
// ~150–400 KB and stays readable). Non-images, GIFs and already small files are
// returned unchanged; if anything fails the original file is used.
export const IMAGE_UPLOAD_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.jfif,.png,.webp";
export const IMAGE_UPLOAD_MAX_MB = 10;
export const IMAGE_UPLOAD_HINT = `JPG, PNG or WEBP — max ${IMAGE_UPLOAD_MAX_MB} MB (large images are compressed automatically)`;

export async function compressImageForUpload(file: File, maxSide = 1600, quality = 0.8): Promise<File> {
  if (!/^image\/(jpe?g|png|webp)$/i.test(file.type) || file.size < 300 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff"; // transparent PNG areas -> white, not black
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}
