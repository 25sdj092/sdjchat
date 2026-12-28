// Vercel 빌드: 환경변수 → public/config.js 생성. (외부 패키지 없음)
// 프런트엔드에는 공개 가능한 값만 들어간다. 비밀 키가 감지되면 빌드를 중단한다.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const configPath = join(root, 'public', 'config.js');
let existing = {};
try {
  const source = readFileSync(configPath, 'utf8');
  const match = source.match(/window\.APP_CONFIG\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (match) existing = JSON.parse(match[1]);
} catch { /* 최초 설치이거나 파일이 없으면 환경변수만 사용 */ }
const url = (env.SUPABASE_URL || existing.supabaseUrl || '').trim().replace(/\/+$/, '');
const key = (env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || existing.supabaseAnonKey || '').trim();
const vapid = (env.VAPID_PUBLIC_KEY || existing.vapidPublicKey || '').trim();
const giphy = (env.GIPHY_API_KEY || existing.giphyApiKey || '').trim();

// 파일 내용으로 버전(?v=)을 만들어 index.html 에 넣는다.
// 내용이 바뀐 파일만 새로 받고, 그대로인 파일은 기기에 저장된 것을 바로 쓴다. (vercel.json 의 immutable 캐시와 한 쌍)
function stampAssets(apiUrl) {
  const htmlPath = join(root, 'public', 'index.html');
  let html = readFileSync(htmlPath, 'utf8');
  for (const file of ['style.css', 'supabase.js', 'app.js']) {
    const hash = createHash('sha256').update(readFileSync(join(root, 'public', file))).digest('hex').slice(0, 10);
    html = html.replace(new RegExp('((?:src|href)="' + file.replace('.', '\\.') + ')(?:\\?v=[^"]*)?"'), '$1?v=' + hash + '"');
  }
  if (apiUrl) html = html.replace(/(<link id="api" rel="preconnect" href=")[^"]*"/, '$1' + apiUrl + '"');
  writeFileSync(htmlPath, html);
}

function fail(msg) { console.error('\n[build] ' + msg + '\n'); process.exit(1); }

if (!url && !key && !vapid && !giphy) {
  stampAssets('');
  console.log('[build] 환경변수가 없어 public/config.js 를 그대로 사용합니다.');
  process.exit(0);
}
if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url)) {
  fail('SUPABASE_URL 형식이 올바르지 않습니다. 예) https://abcdefgh.supabase.co');
}
if (!key) fail('SUPABASE_ANON_KEY(또는 SUPABASE_PUBLISHABLE_KEY)가 없습니다.');
if (key.startsWith('sb_secret_')) fail('SUPABASE_ANON_KEY 에 비밀 키(sb_secret_...)가 들어 있습니다. 공개 가능한 anon/publishable 키만 사용하세요.');
if (key.split('.').length === 3) {
  try {
    const role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role;
    if (role === 'service_role') fail('SUPABASE_ANON_KEY 에 service_role 키가 들어 있습니다. 절대 프런트엔드에 넣으면 안 됩니다. anon 키를 사용하세요.');
  } catch { /* JWT 가 아니면 무시 */ }
}
if (vapid && !/^[A-Za-z0-9_-]{80,100}$/.test(vapid)) fail('VAPID_PUBLIC_KEY 형식이 올바르지 않습니다. (web-push generate-vapid-keys 의 Public Key)');

const cfg = { supabaseUrl: url, supabaseAnonKey: key, vapidPublicKey: vapid, giphyApiKey: giphy };
writeFileSync(configPath,
  '/* 빌드 시 자동 생성됨 (공개 가능한 값만 포함) */\nwindow.APP_CONFIG = ' + JSON.stringify(cfg, null, 2) + ';\n');
stampAssets(url);
console.log('[build] public/config.js 생성 완료 (' + url + (vapid ? ', 푸시 활성' : ', 푸시 키 없음') + ')');
