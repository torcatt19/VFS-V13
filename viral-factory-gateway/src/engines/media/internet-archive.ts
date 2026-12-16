// Internet Archive (archive.org) como fuente de VÍDEO REAL para B-roll: búsqueda pública sin clave ni cupo.
// Solo se aceptan licencias aptas para uso comercial: dominio público / CC0 / CC BY / CC BY-SA (se guarda el crédito).
// NC (no comercial) y ND (sin derivadas) se descartan. Las claves «S3» de archive.org sirven para SUBIR y publicar
// archivos en el Archive (contenido público): VFS no las usa ni sube nada.
// API pública (documentación de archive.org): advancedsearch.php (búsqueda) y /metadata/{id} (archivos del ítem).
export interface ArchiveDoc { identifier?: string; title?: string | string[]; licenseurl?: string | string[]; creator?: string | string[] }
export interface ArchiveFile { name?: string; format?: string; size?: string; width?: string; height?: string; length?: string; source?: string }

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] || '' : v || '');

/** Licencia apta para uso comercial → etiqueta legible; si no lo es, null. Función pura. */
export function commercialLicenseLabel(licenseUrl: string): string | null {
  const u = licenseUrl.toLowerCase();
  if (!u) return null;
  if (/publicdomain\/(zero|mark)/.test(u)) return /zero/.test(u) ? 'CC0 (dominio público)' : 'Dominio público';
  if (/creativecommons\.org\/licenses\//.test(u)) {
    if (/-nc|\/nc|-nd|\/nd/.test(u)) return null;
    if (/\/by-sa\//.test(u)) return 'CC BY-SA (atribución, compartir igual)';
    if (/\/by\//.test(u)) return 'CC BY (atribución)';
  }
  return null;
}

export function buildArchiveSearchUrl(query: string, rows = 8): string {
  const q = `(${query.replace(/[()"]/g, ' ').trim()}) AND mediatype:(movies) AND licenseurl:*`;
  const p = new URLSearchParams({ q, rows: String(rows), page: '1', output: 'json' });
  for (const f of ['identifier', 'title', 'licenseurl', 'creator']) p.append('fl[]', f);
  return `https://archive.org/advancedsearch.php?${p.toString()}`;
}

/** Elige el mejor MP4 «original» o derivado razonable (≤ 400 MB). Función pura. */
export function pickArchiveMp4(files: ArchiveFile[]): ArchiveFile | null {
  const mp4 = files.filter((f) => /\.mp4$/i.test(f.name || '') && Number(f.size || 0) > 0 && Number(f.size || 0) < 400 * 1024 * 1024);
  if (!mp4.length) return null;
  mp4.sort((a, b) => (Number(b.height || 0) - Number(a.height || 0)) || (Number(a.size || 0) - Number(b.size || 0)));
  return mp4[0];
}

export function archiveDownloadUrl(identifier: string, fileName: string): string {
  return `https://archive.org/download/${encodeURIComponent(identifier)}/${fileName.split('/').map(encodeURIComponent).join('/')}`;
}

export function archiveDocParts(d: ArchiveDoc): { id: string; title: string; license: string | null; creator: string } {
  return { id: one(d.identifier as string), title: one(d.title), license: commercialLicenseLabel(one(d.licenseurl)), creator: one(d.creator) || 'Internet Archive' };
}
