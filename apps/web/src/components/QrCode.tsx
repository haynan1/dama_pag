import { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * QR code desenhado aqui mesmo, sem rede e sem imagem: um único `<path>` com os módulos escuros,
 * juntando os vizinhos da mesma linha. Claro sobre escuro só no entorno — o código em si é preto
 * sobre branco, que é o que todas as câmeras leem.
 */
export function QrCode({ value, label, size = 168 }: { value: string; label: string; size?: number }) {
  const { path, modules } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 2 });
    let d = '';
    qr.data.forEach((row, y) => {
      let x = 0;
      while (x < qr.size) {
        if (!row[x]) {
          x++;
          continue;
        }
        const start = x;
        while (x < qr.size && row[x]) x++;
        d += `M${start} ${y}h${x - start}v1h${start - x}z`;
      }
    });
    return { path: d, modules: qr.size };
  }, [value]);

  return (
    <svg
      viewBox={`0 0 ${modules} ${modules}`}
      width={size}
      height={size}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={modules} height={modules} fill="#fff" />
      <path d={path} fill="#0a0a0b" />
    </svg>
  );
}
