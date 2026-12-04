#!/usr/bin/env node
/**
 * resolve-maps.js
 * ---------------
 * Reads all project data files and resolves a Google Maps embed URL
 * for every project, using whichever source is available:
 *
 *   1. mapsUrl  (maps.app.goo.gl short link) → follow redirect → extract lat/lng
 *   2. mapsQuery (address string)             → Nominatim geocode → lat/lng
 *
 * Writes: data/projects/maps.js
 *   const MAPS_EMBEDS = { "project-id": "https://maps.google.com/maps?q=lat,lng&z=17&output=embed", ... }
 *
 * Usage:
 *   node scripts/resolve-maps.js           # resolves missing/new pins, preserves existing
 *   node scripts/resolve-maps.js --force   # re-resolves all projects (preserves old pin if lookup fails)
 */

'use strict';

const https = require('https');
const http = require('http');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const url = require('url');

const ROOT = path.resolve(__dirname, '..');
const DATA_FILES = [
  { json: path.join(ROOT, 'data', 'projects', 'completed.json'), js: path.join(ROOT, 'data', 'projects', 'completed.js') },
  { json: path.join(ROOT, 'data', 'projects', 'ongoing.json'), js: path.join(ROOT, 'data', 'projects', 'ongoing.js') },
];
const OUT_FILE = path.join(ROOT, 'data', 'projects', 'maps.js');
const EMBED_ZOOM = 17;

// Build CA list including macOS / Homebrew cert bundles so Node TLS works reliably
function buildCaList() {
  const ca = [...tls.rootCertificates];
  for (const certPath of ['/etc/ssl/cert.pem', '/opt/homebrew/etc/ca-certificates/cert.pem']) {
    try {
      if (fs.existsSync(certPath)) {
        const pem = fs.readFileSync(certPath, 'utf8');
        const certs = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
        ca.push(...certs);
      }
    } catch {
      // ignore
    }
  }
  return ca;
}

const EXTRA_CA = buildCaList();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadExistingEmbeds() {
  if (!fs.existsSync(OUT_FILE)) return {};
  const content = fs.readFileSync(OUT_FILE, 'utf8');
  const existing = {};
  const re = /"([^"]+)":\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    existing[m[1]] = m[2];
  }
  return existing;
}

/** Follow redirects via GET and return the final URL. */
function resolveRedirectGet(shortUrl, hops = 0) {
  if (hops > 5) return Promise.resolve(shortUrl);
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = url.parse(shortUrl);
    } catch {
      return resolve(null);
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const opts = {
      hostname: parsed.hostname,
      path: parsed.path,
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      ...(parsed.protocol === 'https:' ? { ca: EXTRA_CA } : {}),
    };
    const req = lib.request(opts, (res) => {
      const loc = res.headers.location;
      res.destroy();
      if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
        const nextUrl = new URL(loc, shortUrl).toString();
        resolveRedirectGet(nextUrl, hops + 1).then(resolve);
      } else {
        resolve(shortUrl);
      }
    });
    req.setTimeout(10000, () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** Extract lat,lng from a resolved Google Maps URL. */
function extractCoords(fullUrl) {
  if (!fullUrl) return null;
  let m = fullUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m) return [m[1], m[2]];
  m = fullUrl.match(/\/place\/(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m) return [m[1], m[2]];
  m = fullUrl.match(/\/search\/(-?\d+\.\d+),\s*\+?(-?\d+\.\d+)/);
  if (m) return [m[1], m[2]];
  m = fullUrl.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m) return [m[1], m[2]];
  return null;
}

/** Geocode an address string via Nominatim. Returns [lat, lng] or null. */
function geocode(address) {
  return new Promise((resolve) => {
    const withCountry = /\bindia\b/i.test(address) ? address : `${address}, India`;
    const query = encodeURIComponent(withCountry);
    const reqUrl = `https://nominatim.openstreetmap.org/search?q=${query}&format=json&limit=1`;
    const req = https.get(
      reqUrl,
      {
        headers: { 'User-Agent': 'resolve-maps/1.0 (mm-constructions-website)' },
        ca: EXTRA_CA,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const results = JSON.parse(data);
            if (Array.isArray(results) && results.length) {
              resolve([results[0].lat, results[0].lon]);
            } else {
              resolve(null);
            }
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.setTimeout(10000, () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

function buildEmbedUrl(lat, lng, zoom = EMBED_ZOOM) {
  return `https://maps.google.com/maps?q=${lat},${lng}&z=${zoom}&output=embed`;
}

function readProjects(cfg) {
  if (fs.existsSync(cfg.json)) {
    return JSON.parse(fs.readFileSync(cfg.json, 'utf8'));
  }
  const content = fs.readFileSync(cfg.js, 'utf8');
  const projects = [];
  const blockRe = /\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g;
  let m;
  while ((m = blockRe.exec(content)) !== null) {
    const block = m[0];
    const getField = (key) => {
      const r = new RegExp(`${key}:\\s*"([^"]+)"`);
      const fm = block.match(r);
      return fm ? fm[1] : null;
    };
    const id = getField('id');
    if (id) {
      projects.push({ id, mapsUrl: getField('mapsUrl'), mapsQuery: getField('mapsQuery'), shortLoc: getField('shortLoc') });
    }
  }
  return projects;
}

async function resolveProject(p) {
  if (p.mapsUrl) {
    console.log(`  [${p.id}] Resolving mapsUrl: ${p.mapsUrl}`);
    const finalUrl = await resolveRedirectGet(p.mapsUrl);
    const coords = extractCoords(finalUrl);
    if (coords) {
      console.log(`    → ${coords[0]}, ${coords[1]}`);
      return buildEmbedUrl(coords[0], coords[1]);
    }
    console.log(`    Could not extract coordinates from redirect — falling back to geocoding`);
  }

  const queriesToTry = [];
  if (p.mapsQuery) {
    const address = p.mapsQuery.replace(/\+/g, ' ');
    queriesToTry.push(address);
    const parts = address.split(/\s+/).filter(Boolean);
    if (parts.length > 3) {
      queriesToTry.push(parts.slice(-3).join(' '));
    }
  }
  if (p.shortLoc) {
    queriesToTry.push(p.shortLoc);
  }

  for (const q of [...new Set(queriesToTry)]) {
    console.log(`  [${p.id}] Geocoding: ${q}`);
    await sleep(1100);
    const coords = await geocode(q);
    if (coords) {
      console.log(`    → ${coords[0]}, ${coords[1]}`);
      return buildEmbedUrl(coords[0], coords[1]);
    }
  }

  console.log(`    Could not geocode ${p.id}`);
  return null;
}

async function main() {
  const force = process.argv.includes('--force');
  const existingEmbeds = loadExistingEmbeds();
  const embeds = {};

  for (const cfg of DATA_FILES) {
    console.log(`\nProcessing ${path.relative(ROOT, cfg.json)}`);
    const projects = readProjects(cfg);
    console.log(`  Found ${projects.length} projects`);

    for (const p of projects) {
      if (!force && existingEmbeds[p.id]) {
        embeds[p.id] = existingEmbeds[p.id];
        continue;
      }
      const embedUrl = await resolveProject(p);
      if (embedUrl) {
        embeds[p.id] = embedUrl;
      } else if (existingEmbeds[p.id]) {
        embeds[p.id] = existingEmbeds[p.id];
      }
    }
  }

  const lines = Object.entries(embeds).map(([id, u]) => `  "${id}": "${u}"`);
  const output = [
    '// Auto-generated by scripts/resolve-maps.js — do not edit manually.',
    '// Run: node scripts/resolve-maps.js',
    `// Generated: ${new Date().toISOString()}`,
    'const MAPS_EMBEDS = {',
    lines.join(',\n'),
    '};',
    '',
  ].join('\n');

  fs.writeFileSync(OUT_FILE, output);
  console.log(`\nWrote ${Object.keys(embeds).length} embed URLs to ${path.relative(ROOT, OUT_FILE)}`);
  console.log('Done. Reload the page to see updated maps.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
