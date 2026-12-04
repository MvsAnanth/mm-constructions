#!/usr/bin/env node
/**
 * admin-server.js
 * ---------------
 * Standalone authenticated Admin Server for Meghana Manoj Constructions.
 * Bound to 127.0.0.1 only by default so it is never exposed publicly.
 *
 * Usage:
 *   ./scripts/start-admin.sh
 *   ADMIN_USERNAME=admin ADMIN_PASSWORD=... node scripts/admin-server.js
 *   node scripts/admin-server.js --init-env
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');

const onboard = require('./onboard.js');

const ROOT = onboard.ROOT;
const ADMIN_UI_DIR = path.join(__dirname, 'admin-ui');
const STAGING_ROOT = path.join(ROOT, 'data', '.staging');
const ENV_FILE = path.join(ROOT, '.env');
const MAPS_FILE = path.join(ROOT, 'data', 'projects', 'maps.js');

const DEFAULT_HOST = process.env.ADMIN_HOST || '127.0.0.1';
const DEFAULT_PORT = parseInt(process.env.ADMIN_PORT || '8090', 10);
const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const SESSION_COOKIE = 'mm_admin_session';

// ── Env & Credentials Helpers ─────────────────────────────────────────────────

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function promptLine(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (hidden && process.stdout.isTTY) {
      const origWrite = rl._writeToOutput;
      rl._writeToOutput = function (str) {
        if (str.includes(question) || str === '\r\n' || str === '\n') {
          origWrite.call(rl, str);
        }
      };
    }
    rl.question(question, (ans) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(ans.trim());
    });
  });
}

async function resolveCredentials(forceInitEnv = false) {
  loadDotEnv(ENV_FILE);

  let username = process.env.ADMIN_USERNAME || '';
  let passwordHash = process.env.ADMIN_PASSWORD_HASH || '';
  const plainPassword = process.env.ADMIN_PASSWORD || '';

  if (plainPassword && !passwordHash) {
    passwordHash = hashPassword(plainPassword);
  }

  if (forceInitEnv || !username || !passwordHash) {
    if (!process.stdin.isTTY) {
      console.error(
        'ERROR: Admin credentials not configured.\n' +
          'Run ./scripts/start-admin.sh interactively or set ADMIN_USERNAME and ADMIN_PASSWORD (or .env).'
      );
      process.exit(1);
    }

    console.log('\n╔══════════════════════════════════════════════════════════╗');
    console.log('║    Meghana Manoj Admin Portal — Credential Setup         ║');
    console.log('╚══════════════════════════════════════════════════════════╝\n');

    while (!username) {
      username = await promptLine('  Admin username [admin]: ');
      username = username || 'admin';
    }

    let pw = '';
    while (pw.length < 6) {
      pw = await promptLine('  Admin password (min 6 chars): ', true);
      if (pw.length < 6) console.log('  Password must be at least 6 characters.');
    }

    passwordHash = hashPassword(pw);

    const saveAns = await promptLine('  Save hashed credentials to .env (gitignored) for future starts? [Y/n]: ');
    if (!saveAns || saveAns.toLowerCase().startsWith('y')) {
      saveCredentialsToEnv(username, passwordHash);
      console.log('  ✔ Saved hashed credentials to .env (mode 600).\n');
    }
  }

  return { username, passwordHash };
}

function saveCredentialsToEnv(username, passwordHash) {
  let existing = [];
  if (fs.existsSync(ENV_FILE)) {
    existing = fs
      .readFileSync(ENV_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('ADMIN_USERNAME=') && !l.startsWith('ADMIN_PASSWORD_HASH=') && !l.startsWith('ADMIN_PASSWORD='));
  }
  existing.push(`ADMIN_USERNAME=${username}`);
  existing.push(`ADMIN_PASSWORD_HASH=${passwordHash}`);
  fs.writeFileSync(ENV_FILE, existing.join('\n') + '\n', { mode: 0o600 });
}

// ── Session & Security Utilities ──────────────────────────────────────────────

const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET
  ? Buffer.from(process.env.ADMIN_SESSION_SECRET, 'utf8')
  : crypto.randomBytes(32);

function signSession(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || !payload.u || !payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) cookies[k] = decodeURIComponent(v);
  }
  return cookies;
}

function getAuthenticatedSession(req) {
  const cookies = parseCookies(req);
  return verifySessionToken(cookies[SESSION_COOKIE]);
}

function setAdminSecurityHeaders(res, isPreview = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  if (!isPreview) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: blob:",
        "frame-src https://maps.google.com https://www.google.com",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
      ].join('; ')
    );
  } else {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
}

// Simple per-IP login rate limiter
const loginAttempts = new Map();
function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, resetAt: now + 60_000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 60_000;
  }
  if (entry.count >= 10) {
    return Math.ceil((entry.resetAt - now) / 1000);
  }
  entry.count += 1;
  loginAttempts.set(ip, entry);
  return 0;
}

function resetRateLimit(ip) {
  loginAttempts.delete(ip);
}

// ── HTTP Helpers ──────────────────────────────────────────────────────────────

function sendJson(res, status, data, isPreview = false) {
  setAdminSecurityHeaders(res, isPreview);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml',
};

function serveStaticFile(res, filePath, isPreview = false) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  setAdminSecurityHeaders(res, isPreview);
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': data.length,
  });
  res.end(data);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Payload exceeds limit (${Math.round(maxBytes / (1024 * 1024))} MB)`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 20 * 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

/** Minimal RFC 7578 multipart/form-data parser using Buffer.indexOf (no external deps). */
function parseMultipart(bodyBuf, contentTypeHeader) {
  const boundaryMatch = String(contentTypeHeader || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) throw new Error('Missing multipart boundary');
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const delim = Buffer.from(`--${boundary}`);
  const parts = [];

  let pos = bodyBuf.indexOf(delim);
  while (pos !== -1) {
    const afterDelim = pos + delim.length;
    if (bodyBuf[afterDelim] === 0x2d && bodyBuf[afterDelim + 1] === 0x2d) break; // -- closing

    const headerStart = bodyBuf.indexOf(Buffer.from('\r\n'), afterDelim);
    if (headerStart === -1) break;
    const headerEnd = bodyBuf.indexOf(Buffer.from('\r\n\r\n'), headerStart + 2);
    if (headerEnd === -1) break;

    const rawHeaders = bodyBuf.slice(headerStart + 2, headerEnd).toString('utf8');
    const dataStart = headerEnd + 4;
    const nextDelim = bodyBuf.indexOf(delim, dataStart);
    if (nextDelim === -1) break;

    // Strip trailing \r\n before next boundary
    let dataEnd = nextDelim;
    if (bodyBuf[dataEnd - 2] === 0x0d && bodyBuf[dataEnd - 1] === 0x0a) {
      dataEnd -= 2;
    }

    const dispMatch = rawHeaders.match(/Content-Disposition:[^\r\n]*\bname="([^"]+)"/i);
    const fileMatch = rawHeaders.match(/Content-Disposition:[^\r\n]*\bfilename="([^"]*)"/i);
    if (dispMatch) {
      parts.push({
        name: dispMatch[1],
        filename: fileMatch ? path.basename(fileMatch[1]) : null,
        data: bodyBuf.slice(dataStart, dataEnd),
      });
    }
    pos = nextDelim;
  }

  return parts;
}

// ── Staging Cleanup ───────────────────────────────────────────────────────────

function cleanupOldStaging() {
  if (!fs.existsSync(STAGING_ROOT)) return;
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(STAGING_ROOT)) {
    const full = path.join(STAGING_ROOT, name);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }
}

function sanitizePdfFilename(filename) {
  const base = path.basename(String(filename || 'brochure.pdf')).replace(/[^a-zA-Z0-9._ -]/g, '-');
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function parseMapsJs() {
  if (!fs.existsSync(MAPS_FILE)) return {};
  const content = fs.readFileSync(MAPS_FILE, 'utf8');
  const map = {};
  const re = /"([^"]+)":\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    map[m[1]] = m[2];
  }
  return map;
}

function runCommandAsync(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

// ── Request Router ────────────────────────────────────────────────────────────

async function handleRequest(req, res, creds) {
  const reqUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = decodeURIComponent(reqUrl.pathname);
  const ip = req.socket.remoteAddress || '127.0.0.1';

  // ── Public-to-localhost Auth Endpoints ──
  if (pathname === '/api/auth/session' && req.method === 'GET') {
    const sess = getAuthenticatedSession(req);
    if (!sess) {
      return sendJson(res, 200, { authenticated: false });
    }
    return sendJson(res, 200, {
      authenticated: true,
      username: sess.u,
      csrfToken: sess.csrf,
    });
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const retryAfter = checkRateLimit(ip);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      return sendError(res, 429, `Too many failed attempts. Try again in ${retryAfter}s.`);
    }

    let body;
    try {
      body = await readJsonBody(req, 16 * 1024);
    } catch {
      return sendError(res, 400, 'Invalid JSON body.');
    }

    const user = String(body.username || '').trim();
    const pass = String(body.password || '');

    if (!safeEqualStrings(user, creds.username) || !verifyPassword(pass, creds.passwordHash)) {
      return sendError(res, 401, 'Invalid admin username or password.');
    }

    resetRateLimit(ip);
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const token = signSession({
      u: creds.username,
      csrf: csrfToken,
      exp: Date.now() + SESSION_TTL_MS,
    });

    setAdminSecurityHeaders(res);
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(
        SESSION_TTL_MS / 1000
      )}`
    );
    return sendJson(res, 200, {
      ok: true,
      authenticated: true,
      username: creds.username,
      csrfToken,
    });
  }

  // ── Standalone Admin UI Static Shell (renders login gate when unauthenticated) ──
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    return serveStaticFile(res, path.join(ADMIN_UI_DIR, 'index.html'));
  }
  if (req.method === 'GET' && pathname === '/admin.css') {
    return serveStaticFile(res, path.join(ADMIN_UI_DIR, 'admin.css'));
  }
  if (req.method === 'GET' && pathname === '/admin.js') {
    return serveStaticFile(res, path.join(ADMIN_UI_DIR, 'admin.js'));
  }
  if (req.method === 'GET' && pathname === '/assets/logo.png') {
    return serveStaticFile(res, path.join(ROOT, 'data', 'Meghana_Manoj_Logo.PNG'));
  }

  // ── Everything below requires valid admin session ──
  const sess = getAuthenticatedSession(req);
  if (!sess) {
    return sendError(res, 401, 'Authentication required.');
  }

  // CSRF check for all authenticated POST requests
  if (req.method === 'POST') {
    const csrfHeader = req.headers['x-csrf-token'];
    if (!safeEqualStrings(csrfHeader, sess.csrf)) {
      return sendError(res, 403, 'Invalid or missing CSRF token.');
    }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    return sendJson(res, 200, { ok: true });
  }

  // ── Authenticated Public Website Preview (/preview/*) ──
  if (req.method === 'GET' && (pathname === '/preview' || pathname.startsWith('/preview/'))) {
    const rel = pathname === '/preview' || pathname === '/preview/' ? 'index.html' : pathname.slice('/preview/'.length);
    const resolved = path.resolve(ROOT, rel);
    if (!resolved.startsWith(ROOT + path.sep) && resolved !== ROOT) {
      return sendError(res, 403, 'Forbidden path.');
    }
    return serveStaticFile(res, resolved, true);
  }

  // ── Project Inventory & Loose PDFs ──
  if (pathname === '/api/projects' && req.method === 'GET') {
    const completed = JSON.parse(fs.readFileSync(onboard.DATA_FILES.completed.json, 'utf8'));
    const ongoing = JSON.parse(fs.readFileSync(onboard.DATA_FILES.ongoing.json, 'utf8'));
    const maps = parseMapsJs();
    const looseCompleted = onboard
      .findLoosePdfs(onboard.DATA_FILES.completed.projectDir)
      .map((p) => path.basename(p));
    const looseOngoing = onboard
      .findLoosePdfs(onboard.DATA_FILES.ongoing.projectDir)
      .map((p) => path.basename(p));

    return sendJson(res, 200, {
      ok: true,
      completed,
      ongoing,
      maps,
      loosePdfs: { completed: looseCompleted, ongoing: looseOngoing },
      existingIds: Array.from(onboard.allExistingIds()),
    });
  }

  // ── Inspect Uploaded PDF (or loose PDF) & Extract Pages + Building Render Candidates ──
  if (pathname === '/api/inspect-pdf' && req.method === 'POST') {
    cleanupOldStaging();
    let buf;
    try {
      buf = await readRawBody(req, MAX_PDF_BYTES);
    } catch (err) {
      return sendError(res, 413, err.message);
    }

    let parts;
    try {
      parts = parseMultipart(buf, req.headers['content-type']);
    } catch (err) {
      return sendError(res, 400, err.message);
    }

    const pdfPart = parts.find((p) => p.name === 'pdf');
    if (!pdfPart || !pdfPart.data || pdfPart.data.length < 5) {
      return sendError(res, 400, 'Please attach a valid PDF brochure file.');
    }
    if (pdfPart.data.slice(0, 5).toString('ascii') !== '%PDF-') {
      return sendError(res, 400, 'Uploaded file does not have a valid %PDF- header.');
    }

    const token = crypto.randomBytes(16).toString('hex');
    const stageDir = path.join(STAGING_ROOT, token);
    const candidatesDir = path.join(stageDir, 'candidates');
    fs.mkdirSync(candidatesDir, { recursive: true });

    const originalFilename = sanitizePdfFilename(pdfPart.filename);
    const stagedPdf = path.join(stageDir, 'source.pdf');
    fs.writeFileSync(stagedPdf, pdfPart.data);
    fs.writeFileSync(
      path.join(stageDir, 'meta.json'),
      JSON.stringify({ originalFilename, sizeBytes: pdfPart.data.length })
    );

    try {
      const pdfText = onboard.extractPdfText(stagedPdf);
      const pages = onboard.extractPages(stagedPdf, stageDir);
      const candidates = onboard.extractBuildingCandidates(stagedPdf, candidatesDir);
      const suggestions = onboard.parsePdfSuggestions(pdfText, originalFilename);
      const existingIds = Array.from(onboard.allExistingIds());

      // Ensure suggestedId does not collide
      let uniqueSuggestedId = suggestions.suggestedId || 'new-project';
      if (existingIds.includes(uniqueSuggestedId)) {
        let suffix = 2;
        while (existingIds.includes(`${uniqueSuggestedId}-${suffix}`)) suffix += 1;
        uniqueSuggestedId = `${uniqueSuggestedId}-${suffix}`;
      }
      suggestions.suggestedId = uniqueSuggestedId;

      const defaultCandidate =
        (candidates.find((c) => !c.isLikelyBackground) || candidates[0] || {}).filename || null;

      return sendJson(res, 200, {
        ok: true,
        token,
        originalFilename,
        sizeBytes: pdfPart.data.length,
        pages: pages.map((p) => ({
          name: p,
          url: `/api/staging/${token}/${p}.jpg`,
        })),
        candidates: candidates.map((c) => ({
          filename: c.filename,
          width: c.width,
          height: c.height,
          sizeBytes: c.sizeBytes,
          isLikelyBackground: c.isLikelyBackground,
          score: c.score,
          url: `/api/staging/${token}/candidates/${c.filename}`,
        })),
        defaultCandidate,
        suggestions,
        existingIds,
      });
    } catch (err) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      return sendError(res, 500, `Failed to inspect PDF: ${err.message}`);
    }
  }

  // ── Serve Staged Preview Images ──
  if (req.method === 'GET' && pathname.startsWith('/api/staging/')) {
    const rest = pathname.slice('/api/staging/'.length);
    const segs = rest.split('/').filter(Boolean);
    if (segs.length < 2 || !/^[a-f0-9]{32}$/.test(segs[0])) {
      return sendError(res, 400, 'Invalid staging path.');
    }
    const stageDir = path.join(STAGING_ROOT, segs[0]);
    const target = path.resolve(stageDir, ...segs.slice(1));
    if (!target.startsWith(stageDir + path.sep)) {
      return sendError(res, 403, 'Forbidden.');
    }
    const ext = path.extname(target).toLowerCase();
    if (!['.jpg', '.png'].includes(ext)) {
      return sendError(res, 403, 'Only preview images may be read.');
    }
    return serveStaticFile(res, target);
  }

  // ── Onboard Project (place PDF in data/, run scripts/onboard.js --manifest, generate building.png + map) ──
  if (pathname === '/api/onboard' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req, 25 * 1024 * 1024);
    } catch (err) {
      return sendError(res, 400, `Invalid request body: ${err.message}`);
    }

    const type = body.type;
    if (type !== 'completed' && type !== 'ongoing') {
      return sendError(res, 400, 'Project type must be "completed" or "ongoing".');
    }

    const token = String(body.token || '');
    if (!/^[a-f0-9]{32}$/.test(token)) {
      return sendError(res, 400, 'Missing or invalid staging token. Please inspect the PDF first.');
    }

    const stageDir = path.join(STAGING_ROOT, token);
    const stagedPdf = path.join(stageDir, 'source.pdf');
    const stagedMetaFile = path.join(stageDir, 'meta.json');
    if (!fs.existsSync(stagedPdf) || !fs.existsSync(stagedMetaFile)) {
      return sendError(res, 404, 'Staged PDF expired or not found. Please upload the PDF again.');
    }

    const fields = body.fields || {};
    const projectId = onboard.slugify(fields.id);
    if (!projectId) {
      return sendError(res, 400, 'Project ID is required and must contain letters or numbers.');
    }
    if (onboard.allExistingIds().has(projectId)) {
      return sendError(res, 409, `Project ID "${projectId}" already exists.`);
    }

    const targetDir = onboard.DATA_FILES[type].projectDir;
    if (fs.existsSync(path.join(targetDir, projectId))) {
      return sendError(res, 409, `Target folder already exists for "${projectId}".`);
    }

    for (const reqField of ['name', 'shortLoc', 'location', 'desc']) {
      if (!String(fields[reqField] || '').trim()) {
        return sendError(res, 400, `Missing required field: ${reqField}`);
      }
    }

    // Prepare building image source (candidate selection, canvas crop PNG, or uploaded PNG/JPG)
    let buildingImagePath = null;
    const sel = body.buildingSelection || { mode: 'auto' };

    if (sel.mode === 'candidate' && sel.filename) {
      const candidateName = path.basename(String(sel.filename));
      const candidatePath = path.join(stageDir, 'candidates', candidateName);
      if (!fs.existsSync(candidatePath)) {
        return sendError(res, 400, 'Selected building image candidate not found.');
      }
      buildingImagePath = candidatePath;
    } else if ((sel.mode === 'crop' || sel.mode === 'upload') && sel.dataUrl) {
      const m = String(sel.dataUrl).match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/);
      if (!m) {
        return sendError(res, 400, 'Invalid building image data URL.');
      }
      const imgBuf = Buffer.from(m[2], 'base64');
      if (imgBuf.length > MAX_IMAGE_BYTES) {
        return sendError(res, 413, 'Building image exceeds 15 MB limit.');
      }
      const ext = m[1] === 'png' ? '.png' : '.jpg';
      buildingImagePath = path.join(stageDir, `selected-building${ext}`);
      fs.writeFileSync(buildingImagePath, imgBuf);
    }

    // Step 1: Place PDF under data/Completed/ or data/Ongoing/ with clean naming
    const stageMeta = JSON.parse(fs.readFileSync(stagedMetaFile, 'utf8'));
    fs.mkdirSync(targetDir, { recursive: true });
    let dropName = `${projectId}-${sanitizePdfFilename(stageMeta.originalFilename)}`;
    let dropPdfPath = path.join(targetDir, dropName);
    if (fs.existsSync(dropPdfPath)) {
      dropName = `${projectId}-${Date.now()}.pdf`;
      dropPdfPath = path.join(targetDir, dropName);
    }
    fs.copyFileSync(stagedPdf, dropPdfPath);

    // Build normalized fields payload for manifest
    const specs = Array.isArray(fields.specs)
      ? fields.specs
          .map(([k, v]) => [String(k || '').trim(), String(v || '').trim()])
          .filter(([k, v]) => k && v)
      : [];

    const cleanFields = {
      id: projectId,
      name: String(fields.name).trim(),
      tag: String(fields.tag || 'Residential').trim(),
      shortLoc: String(fields.shortLoc).trim(),
      location: String(fields.location).trim(),
      motto: String(fields.motto || '').trim(),
      mapsQuery:
        String(fields.mapsQuery || '').trim() ||
        onboard.slugify(fields.location).replace(/-/g, '+'),
      ...(String(fields.mapsUrl || '').trim() ? { mapsUrl: String(fields.mapsUrl).trim() } : {}),
      desc: String(fields.desc).trim(),
      specs,
    };

    if (type === 'ongoing') {
      const pct = Math.max(0, Math.min(100, Math.round(Number(fields.progress?.percent ?? 50) || 0)));
      cleanFields.progress = {
        label: String(fields.progress?.label || 'Construction in progress').trim(),
        percent: pct,
        note: String(fields.progress?.note || 'Structure and finishing works underway.').trim(),
      };
      const unitArea = String(fields.unitArea || '').trim();
      const availability = String(fields.availability || 'Limited Units').trim();
      cleanFields.meta = [
        [cleanFields.shortLoc, 'Location'],
        [availability, 'Availability'],
        [unitArea || 'Spacious', unitArea ? 'Area' : 'Apartments'],
      ];
    }

    const manifestPath = path.join(stageDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          type,
          pdfPath: path.relative(ROOT, dropPdfPath),
          buildingImagePath,
          skipMaps: false,
          fields: cleanFields,
        },
        null,
        2
      )
    );

    // Step 2: Run scripts/onboard.js --manifest
    try {
      const execRes = await runCommandAsync(
        process.execPath,
        [path.join(ROOT, 'scripts', 'onboard.js'), '--manifest', manifestPath],
        ROOT
      );

      const fullLog = [
        `> Placed PDF in ${path.relative(ROOT, dropPdfPath)}`,
        `> Running: node scripts/onboard.js --manifest ...`,
        execRes.stdout.trim(),
        execRes.stderr.trim(),
      ]
        .filter(Boolean)
        .join('\n');

      if (execRes.code !== 0) {
        // Clean up dropped loose PDF if still present
        if (fs.existsSync(dropPdfPath)) fs.unlinkSync(dropPdfPath);
        return sendJson(res, 500, {
          ok: false,
          error: 'Onboarding script exited with an error.',
          log: fullLog,
        });
      }

      let result = null;
      const resultLine = execRes.stdout
        .split(/\r?\n/)
        .find((l) => l.startsWith('ONBOARD_RESULT_JSON:'));
      if (resultLine) {
        try {
          result = JSON.parse(resultLine.slice('ONBOARD_RESULT_JSON:'.length));
        } catch {
          // ignore
        }
      }

      fs.rmSync(stageDir, { recursive: true, force: true });

      return sendJson(res, 200, {
        ok: true,
        placedLoosePdf: path.relative(ROOT, dropPdfPath).replace(/\\/g, '/'),
        result,
        log: fullLog,
      });
    } catch (err) {
      if (fs.existsSync(dropPdfPath)) fs.unlinkSync(dropPdfPath);
      return sendError(res, 500, `Failed to execute onboarding script: ${err.message}`);
    }
  }

  // ── Refresh Maps On Demand ──
  if (pathname === '/api/resolve-maps' && req.method === 'POST') {
    try {
      const execRes = await runCommandAsync(
        process.execPath,
        [path.join(ROOT, 'scripts', 'resolve-maps.js'), '--force'],
        ROOT
      );
      const maps = parseMapsJs();
      return sendJson(res, execRes.code === 0 ? 200 : 500, {
        ok: execRes.code === 0,
        count: Object.keys(maps).length,
        maps,
        log: [execRes.stdout, execRes.stderr].filter(Boolean).join('\n'),
      });
    } catch (err) {
      return sendError(res, 500, err.message);
    }
  }

  return sendError(res, 404, 'Not Found');
}

// ── Server Startup ────────────────────────────────────────────────────────────

async function startServer() {
  const args = process.argv.slice(2);
  if (args.includes('--init-env')) {
    await resolveCredentials(true);
    return;
  }

  const creds = await resolveCredentials(false);
  cleanupOldStaging();

  const server = http.createServer((req, res) => {
    handleRequest(req, res, creds).catch((err) => {
      console.error('Unhandled request error:', err);
      if (!res.headersSent) {
        sendError(res, 500, 'Internal server error.');
      }
    });
  });

  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`\n🔐 Meghana Manoj Admin Portal running at http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log(`   Loopback-only access — login required (user: "${creds.username}").\n`);
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start admin server:', err);
    process.exit(1);
  });
}

module.exports = {
  hashPassword,
  verifyPassword,
  signSession,
  verifySessionToken,
  parseMultipart,
  sanitizePdfFilename,
};
