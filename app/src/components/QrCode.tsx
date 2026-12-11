// A QR code as SVG (qrcode-generator). One path for all dark modules, with a
// quiet zone of 4 modules, as the standard asks.
import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

export function QrCode({ text, size = 220, label }: { text: string; size?: number; label: string }) {
  const { n, d } = useMemo(() => {
    const qr = qrcode(0, 'M'); // 0: the smallest version that holds the text
    qr.addData(text, 'Byte');
    qr.make();
    const count = qr.getModuleCount();
    let path = '';
    for (let r = 0; r < count; r++)
      for (let c = 0; c < count; c++) if (qr.isDark(r, c)) path += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { n: count + 8, d: path };
  }, [text]);
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="rounded-lg bg-white">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#161a14" />
    </svg>
  );
}
