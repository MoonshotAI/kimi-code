import QRCode from 'qrcode';

export async function createRemoteControlQrDataUrl(
  url: string,
  options: { margin?: number } = {},
): Promise<string | undefined> {
  try {
    return await QRCode.toDataURL(url, {
      errorCorrectionLevel: 'M',
      margin: options.margin ?? 2,
      width: 136,
      color: { dark: '#000000', light: '#ffffff' },
    });
  } catch {
    return undefined;
  }
}
