declare module 'qrcode/lib/browser.js' {
  interface BrowserQrCode {
    toDataURL(text: string, options?: Record<string, unknown>): Promise<string>;
  }

  const QRCode: BrowserQrCode;
  export default QRCode;
}
