// Converte um data URL (ex.: assinatura do canvas) em Blob sem usar fetch().
// fetch('data:...') é bloqueado pela CSP (connect-src não inclui data:) e
// aparece como "Failed to fetch" — por isso a conversão é feita localmente.
export function dataUrlToBlob(dataUrl: string): Blob {
    const [header, base64] = dataUrl.split(',');
    const mime = header.match(/data:([^;]+)/)?.[1] || 'application/octet-stream';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
}
