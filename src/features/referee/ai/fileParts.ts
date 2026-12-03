/** File fetching and request-part building for the referee engine: R2
 *  rulebook PDFs, inline PDFs/text/images and the parts the model sees. */
import { R2_PUBLIC_URL } from '../../../lib/r2Config';
import { fileToBase64 } from '../rulebook/pdfRendering';
import type { LegacyPart } from './conversation';

export type UserFile = { url: string; key: string; base64?: string; actualFile?: File };
export type RequestFile = UserFile & { isRulebook: boolean };
type FetchedBlob = { data: Blob; mimeType: string };

const R2_PROXY_PATH = '/api/r2/file/';

/** The public R2 URL behind a same-origin proxy URL (public URLs pass as
 *  fileData links so Google fetches the bytes instead of the phone). */
export function resolveR2Url(url: string): string {
  if (!url.includes(R2_PROXY_PATH)) return url;
  const fileKey = url.substring(url.indexOf(R2_PROXY_PATH) + R2_PROXY_PATH.length);
  return `${R2_PUBLIC_URL}/${fileKey}`;
}

export async function fetchBlob(url: string, signal?: AbortSignal): Promise<FetchedBlob | null> {
  try {
    const response = await fetch(resolveR2Url(url), { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return {
      data: await response.blob(),
      mimeType: response.headers.get('content-type') || 'image/jpeg',
    };
  } catch (error) {
    console.error('Could not fetch blob:', url, error);
    return null;
  }
}

export async function getInlineBlob(file: RequestFile, signal?: AbortSignal): Promise<Blob | File | null> {
  if (file.actualFile) return file.actualFile;
  if (file.base64) return (await fetch(file.base64, { signal })).blob();
  if (file.url.startsWith('data:')) return (await fetch(file.url, { signal })).blob();
  return null;
}

export async function appendImagePart(
  parts: LegacyPart[],
  prefixText: string,
  blob: Blob | File,
  mimeType = 'image/jpeg',
): Promise<void> {
  parts.push({ text: prefixText });
  parts.push({
    inlineData: {
      data: await fileToBase64(blob),
      mimeType,
    },
  });
}

/** A whole PDF as one document part. The public URL rides along: URL-mode
 *  requests send the PDF by link (the model fetches it) and keep the bytes
 *  only for the inline fallback. */
export async function appendPdfPart(parts: LegacyPart[], prefixText: string, blob: Blob | File, url?: string): Promise<void> {
  parts.push({ text: prefixText });
  parts.push({
    inlineData: { data: await fileToBase64(blob), mimeType: 'application/pdf' },
    ...(url ? { fileData: { fileUri: url, mimeType: 'application/pdf' } } : {}),
  });
}
