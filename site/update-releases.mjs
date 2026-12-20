// Refreshes site/content/releases.json from public GitHub Releases.
// Falls back to the bundled file if the network/API is unavailable.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(dir, 'content', 'releases.json');
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'dizo-site-build',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

try {
  const res = await fetch('https://api.github.com/repos/doctorBax/dizo/releases?per_page=50', { headers });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const raw = await res.json();
  const releases = raw
    .filter((r) => !r.draft)
    .map((r) => ({
      tag: r.tag_name,
      name: r.name || r.tag_name,
      version: String(r.tag_name).replace(/^v/, ''),
      publishedAt: r.published_at,
      url: r.html_url,
      prerelease: !!r.prerelease,
      body: r.body || '',
      assets: (r.assets || []).map((a) => ({
        name: a.name,
        size: a.size,
        url: a.browser_download_url,
      })),
    }));
  if (!releases.length) throw new Error('no releases returned');
  let prev = [];
  try { prev = JSON.parse(readFileSync(outFile, 'utf8')); } catch {}
  const next = JSON.stringify(releases, null, 2) + '\n';
  if (JSON.stringify(prev) !== JSON.stringify(releases)) writeFileSync(outFile, next);
  console.log(`releases: ${releases.length}, latest ${releases[0].version}`);
} catch (err) {
  console.warn(`update-releases: ${err.message}; keeping bundled releases.json`);
  if (!readFileSync) process.exit(1);
  try { readFileSync(outFile); } catch { process.exit(1); }
}
