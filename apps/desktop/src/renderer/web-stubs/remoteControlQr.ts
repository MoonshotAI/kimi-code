import QRCode from 'qrcode/lib/browser.js';

export async function createRemoteControlQrDataUrl(url: string): Promise<string | undefined> {
  try {
    return await QRCode.toDataURL(url, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 136,
    });
  } catch {
    return undefined;
  }
}
