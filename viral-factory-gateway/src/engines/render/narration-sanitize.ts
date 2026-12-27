/** Limpieza del guion antes de planificar escenas (compartida por produce-local y /v1/agents/plan). */
export function sanitizeNarrationText(raw: unknown): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  // Negritas y cursivas pegadas de un chat (**así**, __así__, `así`): se dice el texto, no los signos.
  s = s.replace(/\*+|_{2,}|`+/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/\b(?:enfoque|escena\s*\d+|paso\s*\d+)\s*[:\-]?\s*/gi, ' ');
  s = s.replace(/\b(?:ai_video|ai_image|stickman|2\.5d|9:16|16:9|super[-_\s]?api|openverse|ffmpeg)\b/gi, ' ');
  s = s.replace(/\b\d+\s*(?:-|a)\s*\d+\s*s\b/gi, ' ');
  s = s.replace(/\s+([.,;:!?])/g, '$1');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}
