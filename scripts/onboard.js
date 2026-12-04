#!/usr/bin/env node
/**
 * onboard.js
 * ----------
 * Project onboarding script for Meghana Manoj Constructions.
 *
 * Interactive mode:
 *   Drop new PDFs into data/Completed/ or data/Ongoing/ and run:
 *     node scripts/onboard.js
 *
 * Manifest (non-interactive) mode — used by the Admin Dashboard:
 *   node scripts/onboard.js --manifest /path/to/manifest.json
 *
 * For each PDF the script will:
 *   1. Extract text and page images (page-1.jpg, page-2.jpg, ...)
 *   2. Generate standalone building.png, thumbnail.png, and thumbnail.jpg
 *      (using provided buildingImagePath, or pdfimages standalone render extraction)
 *   3. Create data/<Completed|Ongoing>/<id>/ with brochure.pdf and extracted assets
 *   4. Append the entry to both .js and .json data files (kept in sync)
 *   5. Move the original PDF to data/Processed/<Completed|Ongoing>/
 *   6. Run scripts/resolve-maps.js to refresh data/projects/maps.js
 *
 * Dependencies (must be on PATH):
 *   node       >= 14
 *   pdftotext  (poppler-utils)
 *   pdftoppm   (poppler-utils)
 *   pdfimages  (poppler-utils)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync, spawnSync } = require('child_process');

// ── Paths ────────────────────────────────────────────────────────────────────

const ROOT = path.resolve(__dirname, '..');
const COMPLETED_DIR = path.join(ROOT, 'data', 'Completed');
const ONGOING_DIR = path.join(ROOT, 'data', 'Ongoing');
const PROCESSED_DIR = path.join(ROOT, 'data', 'Processed');

const DATA_FILES = {
  completed: {
    js: path.join(ROOT, 'data', 'projects', 'completed.js'),
    json: path.join(ROOT, 'data', 'projects', 'completed.json'),
    jsVar: 'COMPLETED_PROJECTS',
    projectDir: COMPLETED_DIR,
    processedDir: path.join(PROCESSED_DIR, 'Completed'),
    folderName: 'Completed',
  },
  ongoing: {
    js: path.join(ROOT, 'data', 'projects', 'ongoing.js'),
    json: path.join(ROOT, 'data', 'projects', 'ongoing.json'),
    jsVar: 'ONGOING_PROJECTS',
    projectDir: ONGOING_DIR,
    processedDir: path.join(PROCESSED_DIR, 'Ongoing'),
    folderName: 'Ongoing',
  },
};

// ── ID & Text Helpers ────────────────────────────────────────────────────────

/** Convert "Manoj Enclave" → "manoj-enclave" */
function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Load all existing IDs from a JSON data file. */
function loadExistingIds(jsonPath) {
  try {
    const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    return new Set(data.map((p) => p.id));
  } catch {
    return new Set();
  }
}

/** Check across BOTH completed and ongoing JSON files. */
function allExistingIds() {
  return new Set([
    ...loadExistingIds(DATA_FILES.completed.json),
    ...loadExistingIds(DATA_FILES.ongoing.json),
  ]);
}

function normalizeMotto(motto, fallback) {
  const raw = String(motto || fallback || '').trim().replace(/^"+|"+$/g, '');
  return `"${raw}"`;
}

// ── PDF & Image Helpers ──────────────────────────────────────────────────────

function checkDeps() {
  const missing = [];
  for (const cmd of ['pdftotext', 'pdftoppm', 'pdfimages']) {
    const r = spawnSync(cmd, ['-v'], { stdio: 'pipe' });
    if (r.error) missing.push(cmd);
  }
  if (missing.length) {
    console.error(`\nMissing dependencies: ${missing.join(', ')}`);
    console.error('Install poppler:');
    console.error('  macOS:  brew install poppler');
    console.error('  Ubuntu: sudo apt-get install poppler-utils');
    console.error('  Windows: https://github.com/oschwartz10612/poppler-windows/releases\n');
    process.exit(1);
  }
}

function extractPdfText(pdfPath) {
  try {
    return execFileSync('pdftotext', [pdfPath, '-'], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    return '';
  }
}

/** Read width and height from a PNG file's IHDR chunk without external deps. */
function getPngDimensions(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    if (bytesRead < 24) return null;
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      return null;
    }
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  } catch {
    return null;
  }
}

/**
 * Extract embedded images from page 1 of a PDF and rank candidates for the
 * standalone 3D building elevation render (excluding full-page cover backgrounds
 * and tiny logos/icons).
 */
function extractBuildingCandidates(pdfPath, outWorkDir) {
  fs.mkdirSync(outWorkDir, { recursive: true });
  const prefix = path.join(outWorkDir, 'candidate');

  try {
    execFileSync('pdfimages', ['-png', '-f', '1', '-l', '1', pdfPath, prefix], {
      stdio: 'pipe',
    });
  } catch {
    return [];
  }

  const files = fs
    .readdirSync(outWorkDir)
    .filter((f) => /^candidate-\d+\.png$/i.test(f))
    .sort();

  const items = [];
  for (const filename of files) {
    const fullPath = path.join(outWorkDir, filename);
    const dims = getPngDimensions(fullPath);
    const stat = fs.statSync(fullPath);
    if (!dims || dims.width < 200 || dims.height < 200) continue;

    const area = dims.width * dims.height;
    const ratio = dims.width / dims.height;
    items.push({
      filename,
      path: fullPath,
      width: dims.width,
      height: dims.height,
      area,
      ratio,
      sizeBytes: stat.size,
      isLikelyBackground: false,
      score: 0,
    });
  }

  if (items.length === 0) return [];

  // Identify full-page cover background: largest image when tall poster aspect & multiple images exist
  const maxArea = Math.max(...items.map((i) => i.area));
  for (const item of items) {
    const isTallPoster = item.ratio < 0.78 && item.height >= 1200;
    const isLargest = item.area === maxArea;
    if (items.length > 1 && isLargest && (isTallPoster || item.area > 2200000)) {
      item.isLikelyBackground = true;
    }
  }

  // Score candidates: prefer non-background, high-resolution, building-proportioned renders
  for (const item of items) {
    let score = Math.log10(Math.max(item.area, 1000)) * 20;
    if (item.isLikelyBackground) score -= 100;
    if (item.width >= 450 && item.height >= 350) score += 25;
    // Building elevations typically have aspect ratios between 0.75 and 1.65
    if (item.ratio >= 0.75 && item.ratio <= 1.65) score += 20;
    item.score = Math.round(score * 10) / 10;
  }

  items.sort((a, b) => b.score - a.score);
  return items;
}

/** Convert image to PNG if needed, or copy directly, and produce thumbnail.png + thumbnail.jpg. */
function writeBuildingAssets(sourceImagePath, outDir) {
  const buildingPng = path.join(outDir, 'building.png');
  const thumbPng = path.join(outDir, 'thumbnail.png');
  const thumbJpg = path.join(outDir, 'thumbnail.jpg');

  const isPng = getPngDimensions(sourceImagePath) !== null;
  if (isPng) {
    fs.copyFileSync(sourceImagePath, buildingPng);
  } else {
    // Attempt conversion via sips (macOS), otherwise copy as fallback
    const conv = spawnSync('sips', ['-s', 'format', 'png', sourceImagePath, '--out', buildingPng], {
      stdio: 'pipe',
    });
    if (conv.status !== 0 || !fs.existsSync(buildingPng)) {
      fs.copyFileSync(sourceImagePath, buildingPng);
    }
  }

  fs.copyFileSync(buildingPng, thumbPng);

  // Generate compressed JPEG thumbnail if sips is available (macOS)
  const jpgConv = spawnSync(
    'sips',
    ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', buildingPng, '--out', thumbJpg],
    { stdio: 'pipe' }
  );
  if (jpgConv.status !== 0) {
    // Non-macOS fallback: ignore thumbnail.jpg if converter unavailable
    if (fs.existsSync(thumbJpg)) fs.unlinkSync(thumbJpg);
  }
}

function extractPages(pdfPath, outDir) {
  execFileSync('pdftoppm', ['-jpeg', '-r', '150', pdfPath, path.join(outDir, 'page')], {
    stdio: 'pipe',
  });

  // Rename page-01.jpg → page-1.jpg, page-02.jpg → page-2.jpg, etc.
  const files = fs.readdirSync(outDir).filter((f) => /^page-\d+\.jpg$/.test(f));
  for (const f of files) {
    const num = parseInt(f.replace(/^page-0*/, '').replace('.jpg', ''), 10);
    const renamed = `page-${num}.jpg`;
    if (f !== renamed) {
      fs.renameSync(path.join(outDir, f), path.join(outDir, renamed));
    }
  }

  // Sort numerically (page-1, page-2, ..., page-10)
  return fs
    .readdirSync(outDir)
    .filter((f) => /^page-\d+\.jpg$/.test(f))
    .sort((a, b) => {
      const na = parseInt(a.match(/\d+/)[0], 10);
      const nb = parseInt(b.match(/\d+/)[0], 10);
      return na - nb;
    })
    .map((f) => f.replace('.jpg', ''));
}

function extractImages(pdfPath, outDir, customBuildingImagePath = null) {
  const pages = extractPages(pdfPath, outDir);

  if (customBuildingImagePath && fs.existsSync(customBuildingImagePath)) {
    writeBuildingAssets(customBuildingImagePath, outDir);
    return { pages, buildingSource: 'custom' };
  }

  // Extract embedded standalone 3D building render from page 1 via pdfimages
  const tmpDir = fs.mkdtempSync(path.join(outDir, '.extract-'));
  try {
    const candidates = extractBuildingCandidates(pdfPath, tmpDir);
    const best = candidates.find((c) => !c.isLikelyBackground) || candidates[0];
    if (best && fs.existsSync(best.path)) {
      writeBuildingAssets(best.path, outDir);
      return { pages, buildingSource: `pdfimages:${best.filename} (${best.width}x${best.height})` };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Fallback only if PDF contains no extractable standalone image
  const cover = path.join(outDir, 'page-1.jpg');
  if (fs.existsSync(cover)) {
    writeBuildingAssets(cover, outDir);
  }
  return { pages, buildingSource: 'fallback:page-1' };
}

/** Heuristic suggestion parser from extracted PDF text for pre-filling admin fields. */
function parsePdfSuggestions(pdfText, filename) {
  const lines = String(pdfText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const fullText = lines.join(' ');

  const suggestedId = slugify(String(filename || 'project').replace(/\.pdf$/i, '').replace(/^\d+-/, ''));

  // Detect unit area (e.g. "1200 SFT", "1450-1550 Sqft")
  const areaMatch = fullText.match(/\b(\d{3,4}(?:\s*[-–]\s*\d{3,4})?\s*(?:sft|sq\.?\s*ft|sqft))\b/i);
  const unitArea = areaMatch ? areaMatch[1].toUpperCase().replace(/\s+/g, ' ') : '';

  // Detect BHK type (e.g. "2 & 3 BHK", "3 BHK")
  const bhkMatch = fullText.match(/\b((?:\d\s*(?:&|and|,)\s*)?\d\s*BHK)\b/i);
  const unitType = bhkMatch ? `${bhkMatch[1].toUpperCase()} Apartments` : 'Residential Apartments';

  // Detect project name candidate (lines starting with Manoj / Meghana)
  const nameLine = lines.find((l) => /\bmanoj\b/i.test(l) && l.length < 60 && !/constructions/i.test(l));
  const fallbackName = suggestedId
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

  // Detect address / location hints (Malkajgiri, Safilguda, Hyderabad, Colony, Nagar)
  const locLine =
    lines.find((l) => /(malkajgiri|safilguda|hyderabad|secunderabad|anand\s*bagh|colony|nagar|road)/i.test(l) && l.length < 110) ||
    '';

  return {
    suggestedId,
    name: nameLine || fallbackName || '',
    location: locLine,
    unitArea,
    unitType,
    previewLines: lines.slice(0, 60),
  };
}

// ── Scan for loose PDFs ───────────────────────────────────────────────────────

function findLoosePdfs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.pdf') && fs.statSync(path.join(dir, f)).isFile())
    .map((f) => path.join(dir, f));
}

// ── Data file writers ─────────────────────────────────────────────────────────

function valueToSource(v, depth) {
  if (typeof v === 'string') {
    const escaped = v
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    if (Array.isArray(v[0])) {
      const pad = '  '.repeat(depth + 1);
      const rows = v.map(
        (row) => `${pad}[${row.map((c) => valueToSource(String(c), depth + 1)).join(', ')}]`
      );
      return `[\n${rows.join(',\n')}\n${'  '.repeat(depth)}]`;
    }
    if (v.length <= 2) return `[${v.map((s) => valueToSource(s, depth + 1)).join(', ')}]`;
    const pad = '  '.repeat(depth + 1);
    return `[\n${v.map((s) => `${pad}${valueToSource(s, depth + 1)}`).join(',\n')}\n${'  '.repeat(depth)}]`;
  }
  if (typeof v === 'object' && v !== null) {
    const pad = '  '.repeat(depth + 1);
    const entries = Object.entries(v).map(([k2, v2]) => `${pad}${k2}: ${valueToSource(v2, depth + 1)}`);
    return `{\n${entries.join(',\n')}\n${'  '.repeat(depth)}}`;
  }
  return JSON.stringify(v);
}

/** Convert a plain JS object to nicely formatted JS source (not JSON). */
function jsObjectToSource(obj, indentLevel) {
  const pad = '  '.repeat(indentLevel);
  const pad2 = '  '.repeat(indentLevel + 1);
  const lines = [`${pad}{`];

  const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
  entries.forEach(([k, v], idx) => {
    const comma = idx < entries.length - 1 ? ',' : '';
    lines.push(`${pad2}${k}: ${valueToSource(v, indentLevel + 1)}${comma}`);
  });

  lines.push(`${pad}}`);
  return lines.join('\n');
}

/** Append one entry object to the JS data file. */
function appendToJs(jsPath, entry) {
  let src = fs.readFileSync(jsPath, 'utf8');
  const entryStr = jsObjectToSource(entry, 1);

  const closeIdx = src.lastIndexOf('];');
  if (closeIdx === -1) throw new Error(`Cannot find ]; in ${jsPath}`);

  const before = src.slice(0, closeIdx).trimEnd();
  const withComma = before.endsWith('}') ? before + ',' : before;
  src = withComma + '\n' + entryStr + '\n];\n';

  fs.writeFileSync(jsPath, src, 'utf8');
}

/** Append one entry object to the JSON data file. */
function appendToJson(jsonPath, entry) {
  const arr = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  arr.push(entry);
  fs.writeFileSync(jsonPath, JSON.stringify(arr, null, 2) + '\n', 'utf8');
}

// ── Build final entry objects ─────────────────────────────────────────────────

function buildCompletedEntry(fields, projectId, pages) {
  const dir = `data/Completed/${projectId}`;
  return {
    id: projectId,
    name: fields.name,
    tag: fields.tag || 'Residential',
    shortLoc: fields.shortLoc,
    motto: normalizeMotto(fields.motto, 'Not Just A Home, Also Your Dream'),
    location: fields.location,
    mapsQuery: fields.mapsQuery || slugify(fields.location).replace(/-/g, '+'),
    ...(fields.mapsUrl ? { mapsUrl: fields.mapsUrl } : {}),
    dataDir: dir,
    pdf: `${dir}/brochure.pdf`,
    floorplan: pages.length >= 2 ? [`${dir}/page-2.jpg`] : [`${dir}/page-1.jpg`],
    brochure: pages.map((p) => `${dir}/${p}.jpg`),
    desc: fields.desc,
    specs: fields.specs,
  };
}

function buildOngoingEntry(fields, projectId, pages) {
  const dir = `data/Ongoing/${projectId}`;
  const pctRaw = Number(fields.progress?.percent ?? 50);
  const pct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, Math.round(pctRaw))) : 50;

  return {
    id: projectId,
    name: fields.name,
    tag: fields.tag || 'Residential',
    shortLoc: fields.shortLoc,
    motto: normalizeMotto(fields.motto, 'Quality Homes, Trusted Builder'),
    location: fields.location,
    mapsQuery: fields.mapsQuery || slugify(fields.location).replace(/-/g, '+'),
    ...(fields.mapsUrl ? { mapsUrl: fields.mapsUrl } : {}),
    dataDir: dir,
    pdf: `${dir}/brochure.pdf`,
    thumbnail: `${dir}/building.png`,
    floorplan: pages.length >= 2 ? [`${dir}/page-2.jpg`] : [`${dir}/page-1.jpg`],
    brochure: pages.map((p) => `${dir}/${p}.jpg`),
    desc: fields.desc,
    meta: fields.meta,
    progress: {
      label: fields.progress?.label || 'Construction in progress',
      percent: pct,
      note: fields.progress?.note || 'Structure and finishing works underway.',
    },
    specs: fields.specs,
  };
}

// ── Core Onboarding Execution (shared by CLI & Manifest mode) ─────────────────

function archiveLoosePdf(pdfPath, processedDir) {
  fs.mkdirSync(processedDir, { recursive: true });
  const baseName = path.basename(pdfPath);
  let dest = path.join(processedDir, baseName);
  if (fs.existsSync(dest)) {
    const ext = path.extname(baseName);
    const stem = path.basename(baseName, ext);
    dest = path.join(processedDir, `${stem}-${Date.now()}${ext}`);
  }
  fs.renameSync(pdfPath, dest);
  return dest;
}

function executeOnboarding({ pdfPath, type, fields, buildingImagePath = null, skipMaps = false }) {
  if (!DATA_FILES[type]) {
    throw new Error(`Invalid project type "${type}". Must be "completed" or "ongoing".`);
  }

  const cfg = DATA_FILES[type];
  const resolvedPdfPath = path.isAbsolute(pdfPath) ? pdfPath : path.resolve(ROOT, pdfPath);
  if (!fs.existsSync(resolvedPdfPath)) {
    throw new Error(`PDF file not found: ${resolvedPdfPath}`);
  }

  const projectId = slugify(fields.id);
  if (!projectId) {
    throw new Error('Project ID cannot be empty.');
  }

  const existingIds = allExistingIds();
  if (existingIds.has(projectId)) {
    throw new Error(`Project ID "${projectId}" already exists.`);
  }

  const projectDir = path.join(cfg.projectDir, projectId);
  if (fs.existsSync(projectDir)) {
    throw new Error(`Project folder already exists: ${path.relative(ROOT, projectDir)}`);
  }

  fs.mkdirSync(projectDir, { recursive: true });

  // Copy PDF as brochure.pdf
  const brochureDest = path.join(projectDir, 'brochure.pdf');
  fs.copyFileSync(resolvedPdfPath, brochureDest);
  console.log(`  ✔ Copied PDF → ${path.relative(ROOT, brochureDest)}`);

  // Extract page images and standalone building.png / thumbnail.png / thumbnail.jpg
  console.log('  ✔ Extracting page images & building elevation...');
  const { pages, buildingSource } = extractImages(brochureDest, projectDir, buildingImagePath);
  console.log(`    Pages (${pages.length}): ${pages.join(', ')}`);
  console.log(`    Building render (${buildingSource}) → ${path.relative(ROOT, path.join(projectDir, 'building.png'))}`);

  // Build entry
  const entry =
    type === 'completed'
      ? buildCompletedEntry(fields, projectId, pages)
      : buildOngoingEntry(fields, projectId, pages);

  // Keep .js and .json synchronized
  appendToJs(cfg.js, entry);
  appendToJson(cfg.json, entry);
  console.log(`  ✔ Added to ${path.relative(ROOT, cfg.js)}`);
  console.log(`  ✔ Added to ${path.relative(ROOT, cfg.json)}`);

  // Move original loose PDF to Processed/
  const archivedPath = archiveLoosePdf(resolvedPdfPath, cfg.processedDir);
  console.log(`  ✔ Moved original PDF → ${path.relative(ROOT, archivedPath)}`);

  let mapEmbedUrl = null;
  if (!skipMaps) {
    console.log('  ✔ Refreshing map coordinates (scripts/resolve-maps.js)...');
    execFileSync('node', [path.join(ROOT, 'scripts', 'resolve-maps.js')], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    const mapsPath = path.join(ROOT, 'data', 'projects', 'maps.js');
    if (fs.existsSync(mapsPath)) {
      const mapsContent = fs.readFileSync(mapsPath, 'utf8');
      const m = mapsContent.match(new RegExp(`"${projectId}":\\s*"([^"]+)"`));
      if (m) mapEmbedUrl = m[1];
    }
  }

  const createdFiles = fs
    .readdirSync(projectDir)
    .sort()
    .map((f) => path.posix.join('data', cfg.folderName, projectId, f));

  console.log(`\n  ✅ Project "${entry.name}" (${projectId}) onboarded successfully.\n`);

  return {
    entry,
    projectDir: path.posix.join('data', cfg.folderName, projectId),
    createdFiles,
    archivedPdf: path.relative(ROOT, archivedPath).replace(/\\/g, '/'),
    buildingSource,
    mapEmbedUrl,
  };
}

// ── Interactive Prompts ───────────────────────────────────────────────────────

function createPromptHelpers() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  const ask = (question, defaultValue = '') =>
    new Promise((resolve) => {
      const hint = defaultValue ? ` [${defaultValue}]` : '';
      rl.question(`  ${question}${hint}: `, (ans) => {
        resolve(ans.trim() || defaultValue);
      });
    });

  const askRequired = (question) =>
    new Promise((resolve) => {
      const retry = () => {
        rl.question(`  ${question}: `, (ans) => {
          if (ans.trim()) resolve(ans.trim());
          else {
            console.log('  (required — please enter a value)');
            retry();
          }
        });
      };
      retry();
    });

  return { rl, ask, askRequired };
}

async function promptCompletedFields(prompts, pdfText, suggestedId, existingIds) {
  const { ask, askRequired } = prompts;
  console.log('\n' + '─'.repeat(60));
  console.log('PDF CONTENT PREVIEW (first 40 lines):');
  console.log('─'.repeat(60));
  pdfText.split('\n').slice(0, 40).forEach((l) => console.log('  ' + l));
  console.log('─'.repeat(60) + '\n');

  let id;
  while (true) {
    id = await ask('Project ID (unique slug)', suggestedId);
    id = slugify(id);
    if (!id) {
      console.log('  (ID cannot be empty)');
      continue;
    }
    if (existingIds.has(id)) {
      console.log(`  ✗ ID "${id}" already exists. Choose a different one.`);
    } else break;
  }

  const name = await askRequired('Project Name (e.g. Meghana Manoj Enclave)');
  const tag = await ask('Tag', 'Residential');
  const shortLoc = await askRequired('Short Location (e.g. Dindayal Nagar, Malkajgiri)');
  const location = await askRequired('Full Location (e.g. Dindayal Nagar, Road No-6, Malkajgiri)');
  const motto = await ask('Motto / Tagline', 'Not Just A Home, Also Your Dream');
  const mapsQuery = await ask(
    'Maps Query (words joined by + for geocoding)',
    slugify(location).replace(/-/g, '+')
  );
  const mapsUrl = await ask('Google Maps share URL (optional, maps.app.goo.gl/...)');
  const desc = await askRequired('Short description (1–2 sentences)');

  console.log('\n  Add project specs (key–value pairs). Leave Key blank to finish.');
  const specs = [
    ['Type', tag + ' Apartments'],
    ['Location', location],
    ['Status', 'Completed & Handed Over'],
  ];
  while (true) {
    const key = await ask('  Spec key (or press Enter to finish)');
    if (!key) break;
    const val = await askRequired('  Spec value');
    specs.push([key, val]);
  }

  return {
    id,
    name,
    tag,
    shortLoc,
    motto,
    location,
    mapsQuery,
    ...(mapsUrl ? { mapsUrl } : {}),
    desc,
    specs,
  };
}

async function promptOngoingFields(prompts, pdfText, suggestedId, existingIds) {
  const { ask, askRequired } = prompts;
  console.log('\n' + '─'.repeat(60));
  console.log('PDF CONTENT PREVIEW (first 40 lines):');
  console.log('─'.repeat(60));
  pdfText.split('\n').slice(0, 40).forEach((l) => console.log('  ' + l));
  console.log('─'.repeat(60) + '\n');

  let id;
  while (true) {
    id = await ask('Project ID (unique slug)', suggestedId);
    id = slugify(id);
    if (!id) {
      console.log('  (ID cannot be empty)');
      continue;
    }
    if (existingIds.has(id)) {
      console.log(`  ✗ ID "${id}" already exists. Choose a different one.`);
    } else break;
  }

  const name = await askRequired('Project Name');
  const tag = await ask('Tag', 'Residential');
  const shortLoc = await askRequired('Short Location');
  const location = await askRequired('Full Location');
  const motto = await ask('Motto / Tagline', 'Quality Homes, Trusted Builder');
  const mapsQuery = await ask('Maps Query', slugify(location).replace(/-/g, '+'));
  const mapsUrl = await ask('Google Maps share URL (optional)');
  const desc = await askRequired('Short description');
  const progressPct = parseInt(await ask('Construction progress %', '50'), 10);
  const progressLabel = await ask('Progress label', 'Construction in progress');
  const progressNote = await ask('Progress note', 'Structure and finishing works underway.');
  const unitArea = await ask('Unit area (e.g. 1200 SFT)');
  const unitType = await ask('Unit type (e.g. 2 & 3 BHK Apartments)');

  console.log('\n  Add project specs. Leave Key blank to finish.');
  const specs = [
    ['Location', location],
    ['Type', unitType || tag + ' Apartments'],
    ['Status', 'Ongoing — Limited Units Available'],
  ];
  while (true) {
    const key = await ask('  Spec key (or press Enter to finish)');
    if (!key) break;
    const val = await askRequired('  Spec value');
    specs.push([key, val]);
  }

  const meta = [
    [shortLoc, 'Location'],
    ['Limited Units', 'Availability'],
    [unitArea || 'Spacious', unitArea ? 'Area' : 'Apartments'],
  ];

  return {
    id,
    name,
    tag,
    shortLoc,
    motto,
    location,
    mapsQuery,
    ...(mapsUrl ? { mapsUrl } : {}),
    desc,
    meta,
    progress: { label: progressLabel, percent: progressPct, note: progressNote },
    specs,
  };
}

async function processPdfInteractive(prompts, pdfPath, type) {
  const existingIds = allExistingIds();
  const pdfName = path.basename(pdfPath);
  const pdfText = extractPdfText(pdfPath);
  const suggestId = slugify(pdfName.replace(/\.pdf$/i, '').replace(/^\d+-/, ''));

  console.log(`\n${'═'.repeat(60)}`);
  console.log(`Processing [${type.toUpperCase()}]: ${pdfName}`);
  console.log('═'.repeat(60));

  const fields =
    type === 'completed'
      ? await promptCompletedFields(prompts, pdfText, suggestId, existingIds)
      : await promptOngoingFields(prompts, pdfText, suggestId, existingIds);

  executeOnboarding({ pdfPath, type, fields, skipMaps: true });
  return true;
}

// ── CLI Entrypoint ────────────────────────────────────────────────────────────

async function runManifestMode(manifestPath) {
  checkDeps();
  const absManifest = path.resolve(manifestPath);
  if (!fs.existsSync(absManifest)) {
    throw new Error(`Manifest file not found: ${absManifest}`);
  }
  const manifest = JSON.parse(fs.readFileSync(absManifest, 'utf8'));
  const result = executeOnboarding({
    pdfPath: manifest.pdfPath,
    type: manifest.type,
    fields: manifest.fields,
    buildingImagePath: manifest.buildingImagePath || null,
    skipMaps: Boolean(manifest.skipMaps),
  });
  console.log(`ONBOARD_RESULT_JSON:${JSON.stringify(result)}`);
}

async function main() {
  const args = process.argv.slice(2);
  const manifestFlagIdx = args.indexOf('--manifest');
  if (manifestFlagIdx !== -1) {
    const manifestPath = args[manifestFlagIdx + 1];
    if (!manifestPath) {
      console.error('Usage: node scripts/onboard.js --manifest <path.json>');
      process.exit(1);
    }
    await runManifestMode(manifestPath);
    return;
  }

  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║     Meghana Manoj Constructions — Project Onboarding     ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');

  checkDeps();

  const completedPdfs = findLoosePdfs(COMPLETED_DIR);
  const ongoingPdfs = findLoosePdfs(ONGOING_DIR);
  const total = completedPdfs.length + ongoingPdfs.length;

  if (total === 0) {
    console.log('No new PDFs found in data/Completed/ or data/Ongoing/.');
    console.log('Drop brochure PDFs into those folders and re-run.\n');
    return;
  }

  console.log(`Found ${total} new PDF(s) to onboard:`);
  completedPdfs.forEach((p) => console.log(`  [completed] ${path.basename(p)}`));
  ongoingPdfs.forEach((p) => console.log(`  [ongoing]   ${path.basename(p)}`));
  console.log('');

  const prompts = createPromptHelpers();
  let processed = 0;

  try {
    for (const pdf of completedPdfs) {
      try {
        await processPdfInteractive(prompts, pdf, 'completed');
        processed++;
      } catch (err) {
        console.error(`  ✗ Error processing ${path.basename(pdf)}: ${err.message}`);
      }
    }

    for (const pdf of ongoingPdfs) {
      try {
        await processPdfInteractive(prompts, pdf, 'ongoing');
        processed++;
      } catch (err) {
        console.error(`  ✗ Error processing ${path.basename(pdf)}: ${err.message}`);
      }
    }
  } finally {
    prompts.rl.close();
  }

  if (processed > 0) {
    console.log(`\n${'─'.repeat(60)}`);
    console.log('Refreshing map coordinates for all projects...');
    try {
      execFileSync('node', [path.join(ROOT, 'scripts', 'resolve-maps.js')], {
        cwd: ROOT,
        stdio: 'inherit',
      });
    } catch (err) {
      console.error('  Warning: resolve-maps.js failed:', err.message);
    }
    console.log(`\n✅ Onboarding complete. ${processed}/${total} PDF(s) processed.`);
    console.log('   Reload index.html in your browser to see the new projects.\n');
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('\nFatal error:', err.message || err);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DATA_FILES,
  slugify,
  loadExistingIds,
  allExistingIds,
  extractPdfText,
  extractPages,
  extractBuildingCandidates,
  parsePdfSuggestions,
  findLoosePdfs,
  executeOnboarding,
  buildCompletedEntry,
  buildOngoingEntry,
};
