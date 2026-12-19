const fs = require('node:fs');
const path = require('node:path');

const secPath = path.join(process.argv[2], 'viral-factory-gateway', 'src', 'core', 'security.ts');
let src = fs.readFileSync(secPath, 'utf8');

if (!/export\s+(async\s+)?function\s+assertAllowedMediaProxyUrl\b/.test(src)) {
  const hasSafeResolved = /\bassertSafeResolvedUrl\b/.test(src);
  const addition = hasSafeResolved
    ? `\nexport async function assertAllowedMediaProxyUrl(rawUrl: string): Promise<URL> {\n  return await assertSafeResolvedUrl(rawUrl);\n}\n`
    : `\nexport async function assertAllowedMediaProxyUrl(rawUrl: string): Promise<URL> {\n  const parsed = new URL(String(rawUrl || '').trim());\n  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {\n    throw new Error(\`Unsupported media proxy protocol: \${parsed.protocol}\`);\n  }\n  return parsed;\n}\n`;
  fs.writeFileSync(secPath, src.trimEnd() + '\n' + addition, 'utf8');
  console.log('SECURITY_PROXY_URL_ADDED');
} else {
  console.log('SECURITY_PROXY_URL_ALREADY_PRESENT');
}
