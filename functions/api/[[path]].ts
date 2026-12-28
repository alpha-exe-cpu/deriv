import { base64ToBytes, hashPassword, randomId, randomToken, sha256Hex, verifyPassword } from '../_lib/crypto.ts';
import { buildPdfFromJpegs } from '../_lib/pdf.ts';
import { putBlob, seedD1IfEmpty } from '../_lib/seed.ts';
import { type CloudflareEnv, type D1Database, SCHEMA_STATEMENTS } from '../_lib/types.ts';

type UserRole = 'student' | 'teacher' | 'parent' | 'admin';

interface UserPublic {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarColor: string;
  createdAt: string;
}

interface RubricQuestion {
  id: string;
  label: string;
  prompt: string;
  maxMarks: number;
  topic: string;
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SESSION_COOKIE_NAME = 'deriv_session';
const AVATAR_COLORS = ['#1f4e5f', '#2b5944', '#7b3f2f', '#3c4f76', '#6b4c7b', '#8a5a18'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_ROLES = new Set(['student', 'teacher', 'parent', 'admin']);
const VALID_DIFFICULTIES = new Set(['easy', 'medium', 'hard']);
const VALID_PUBLISH_MODES = new Set(['after_deadline', 'after_check', 'manual', 'always']);
const VALID_ANNOTATION_TYPES = new Set(['stroke', 'highlighter', 'tick', 'cross', 'text', 'stamp']);

const ALLOWED_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
};

let initPromise: Promise<void> | null = null;
let initializedDb: D1Database | null = null;

async function ensureReady(env: CloudflareEnv): Promise<D1Database> {
  if (!env.DB) {
    throw new HttpError(
      503,
      'Cloudflare D1 database binding "DB" is not configured yet. Add a D1 binding named DB in Pages Settings -> Functions.',
      'missing_d1',
    );
  }
  const db = env.DB;
  if (initializedDb !== db || !initPromise) {
    initializedDb = db;
    initPromise = (async () => {
      await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
      await seedD1IfEmpty(env, db);
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
  return db;
}

function nowIso(): string {
  return new Date().toISOString();
}

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...extraHeaders,
    },
  });
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function extractToken(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (auth && auth.startsWith('Bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  return parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE_NAME] || null;
}

function sessionCookie(token: string, ttlHours: number, isHttps: boolean): string {
  const maxAge = Math.max(0, Math.floor(ttlHours * 3600));
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
}

function clearCookie(isHttps: boolean): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') {
      throw new HttpError(400, 'Expected a JSON object body.', 'invalid_json');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Malformed JSON request body.', 'invalid_json');
  }
}

function reqStr(v: unknown, field: string, min = 1, max = 200): string {
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be a string.`, 'validation_error');
  const t = v.trim();
  if (t.length < min || t.length > max) {
    throw new HttpError(400, `${field} must be between ${min} and ${max} characters.`, 'validation_error');
  }
  return t;
}

function optStr(v: unknown, field: string, max = 2000): string {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be a string.`, 'validation_error');
  const t = v.trim();
  if (t.length > max) throw new HttpError(400, `${field} must be at most ${max} characters.`, 'validation_error');
  return t;
}

function reqEmail(v: unknown): string {
  const e = reqStr(v, 'Email', 5, 180).toLowerCase();
  if (!EMAIL_RE.test(e)) throw new HttpError(400, 'Please enter a valid email address.', 'validation_error');
  return e;
}

function reqRole(v: unknown, allowAdmin = false): UserRole {
  if (typeof v !== 'string' || !VALID_ROLES.has(v)) throw new HttpError(400, 'Invalid user role.', 'validation_error');
  if (!allowAdmin && v === 'admin') throw new HttpError(403, 'Admin accounts cannot self-register.', 'forbidden');
  return v as UserRole;
}

function reqNum(v: unknown, field: string, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, `${field} must be between ${min} and ${max}.`, 'validation_error');
  }
  return n;
}

function parseIso(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, 'Date must be an ISO string.', 'validation_error');
  const ts = Date.parse(v);
  if (!Number.isFinite(ts)) throw new HttpError(400, 'Invalid date value.', 'validation_error');
  return new Date(ts).toISOString();
}

function parseRubricJson(raw: unknown): RubricQuestion[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function validateRubric(input: unknown): RubricQuestion[] {
  if (!Array.isArray(input) || input.length === 0) {
    return [{ id: 'q1', label: 'Q1', prompt: 'Complete solution', maxMarks: 10, topic: 'General' }];
  }
  if (input.length > 50) throw new HttpError(400, 'Maximum 50 questions per assignment.', 'validation_error');
  return input.map((raw, i) => {
    const o = (raw || {}) as Record<string, unknown>;
    return {
      id: optStr(o.id, 'Question ID', 64) || `q${i + 1}`,
      label: optStr(o.label, 'Question label', 40) || `Q${i + 1}`,
      prompt: optStr(o.prompt, 'Question prompt', 1000) || '',
      maxMarks: reqNum(o.maxMarks ?? o.max_marks ?? 1, 'Max marks', 0.5, 200),
      topic: optStr(o.topic, 'Question topic', 120) || 'General',
    };
  });
}

function clampUnit(v: unknown, fb = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fb;
  return Number(Math.min(1, Math.max(0, n)).toFixed(5));
}

function validateAnnotations(input: unknown): unknown[] {
  if (!Array.isArray(input)) throw new HttpError(400, 'Annotations must be an array.', 'validation_error');
  if (input.length > 1500) throw new HttpError(400, 'Too many annotations on one page.', 'validation_error');
  return input.map((raw, i) => {
    const a = (raw || {}) as Record<string, unknown>;
    const type = String(a.type || '');
    if (!VALID_ANNOTATION_TYPES.has(type)) throw new HttpError(400, `Invalid annotation type: ${type}`, 'validation_error');
    const color = typeof a.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(a.color) ? a.color : '#c82829';
    const size = Math.min(40, Math.max(1, Number(a.size) || 3));
    const id = optStr(a.id, 'ID', 80) || `ann_${i}_${Date.now()}`;
    if (type === 'stroke' || type === 'highlighter') {
      const pts = Array.isArray(a.points) ? a.points.slice(0, 4000) : [];
      return {
        id,
        type,
        color,
        size,
        points: pts.map((p) => {
          const o = (p || {}) as Record<string, unknown>;
          return { x: clampUnit(o.x), y: clampUnit(o.y), p: typeof o.p === 'number' ? clampUnit(o.p, 0.5) : undefined };
        }),
      };
    }
    return {
      id,
      type,
      color,
      size,
      x: clampUnit(a.x),
      y: clampUnit(a.y),
      ...(type === 'text' ? { text: optStr(a.text, 'Text', 500) } : {}),
      ...(type === 'stamp' ? { stamp: optStr(a.stamp, 'Stamp', 80) } : {}),
    };
  });
}

function parseDataUrl(
  dataUrl: string,
  maxBytes: number,
  allowedPrefixes = ['image/', 'application/pdf', 'audio/'],
): { mimeType: string; ext: string; bytes: Uint8Array } {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    throw new HttpError(400, 'File must be a valid data URL.', 'invalid_file');
  }
  const comma = dataUrl.indexOf(',');
  if (comma === -1) throw new HttpError(400, 'Malformed data URL.', 'invalid_file');
  const parts = dataUrl.slice(5, comma).split(';').map((s) => s.trim().toLowerCase());
  const mimeType = parts[0] || '';
  const ext = ALLOWED_MIME_EXT[mimeType];
  if (!ext) throw new HttpError(400, `Unsupported file type: ${mimeType || 'unknown'}.`, 'invalid_file_type');
  if (!allowedPrefixes.some((p) => mimeType.startsWith(p))) {
    throw new HttpError(400, `File type ${mimeType} is not allowed here.`, 'invalid_file_type');
  }
  const payload = dataUrl.slice(comma + 1);
  const bytes = parts.includes('base64')
    ? base64ToBytes(payload)
    : new TextEncoder().encode(decodeURIComponent(payload));
  if (bytes.length === 0) throw new HttpError(400, 'Uploaded file is empty.', 'invalid_file');
  if (bytes.length > maxBytes) throw new HttpError(413, 'Uploaded file exceeds the size limit.', 'file_too_large');
  return { mimeType, ext, bytes };
}

async function saveFile(
  env: CloudflareEnv,
  db: D1Database,
  dataUrl: string,
  originalName: string,
  uploadedBy: string,
  maxBytes: number,
  allowedPrefixes: string[],
): Promise<{ id: string; sha256: string; mimeType: string; byteSize: number }> {
  const { mimeType, ext, bytes } = parseDataUrl(dataUrl, maxBytes, allowedPrefixes);
  let stored;
  try {
    stored = await putBlob(env, db, bytes, mimeType, ext);
  } catch (err) {
    throw new HttpError(413, err instanceof Error ? err.message : 'File upload failed.', 'file_too_large');
  }
  const id = randomId();
  const cleanName = (originalName || 'upload').replace(/[^\w.\- ()]/g, '_').slice(0, 120);
  await db
    .prepare(
      `INSERT INTO files (id, storage_key, original_name, mime_type, byte_size, sha256, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, stored.storageKey, cleanName, mimeType, stored.byteSize, stored.sha256, uploadedBy, nowIso())
    .run();
  return { id, sha256: stored.sha256, mimeType, byteSize: stored.byteSize };
}

async function createSession(db: D1Database, userId: string, ttlHours: number): Promise<string> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
  await db
    .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(randomId(), userId, tokenHash, expiresAt, nowIso())
    .run();
  return token;
}

async function getAuthUser(db: D1Database, request: Request): Promise<UserPublic | null> {
  const token = extractToken(request);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.avatar_color, u.created_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<{
      id: string;
      name: string;
      email: string;
      role: UserRole;
      avatar_color: string;
      created_at: string;
      expires_at: string;
    }>();
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    avatarColor: row.avatar_color,
    createdAt: row.created_at,
  };
}

async function requireAuth(db: D1Database, request: Request, roles?: UserRole[]): Promise<UserPublic> {
  const user = await getAuthUser(db, request);
  if (!user) throw new HttpError(401, 'Authentication required.', 'unauthorized');
  if (roles && !roles.includes(user.role)) throw new HttpError(403, 'You do not have permission for this action.', 'forbidden');
  return user;
}

async function notifyUser(
  db: D1Database,
  userId: string,
  kind: string,
  title: string,
  body: string,
  linkHash: string,
): Promise<void> {
  await db
    .prepare('INSERT INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
    .bind(randomId(), userId, kind, title, body, linkHash, nowIso())
    .run();
}

async function generateInviteCode(db: D1Database): Promise<string> {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 15; i++) {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    let code = '';
    for (let j = 0; j < 6; j++) code += alphabet[bytes[j] % alphabet.length];
    const exists = await db.prepare('SELECT 1 as x FROM classes WHERE invite_code = ?').bind(code).first();
    if (!exists) return code;
  }
  return randomId().replace(/-/g, '').slice(0, 6).toUpperCase();
}

async function isParentOf(db: D1Database, parentId: string, studentId: string): Promise<boolean> {
  return Boolean(
    await db
      .prepare('SELECT 1 as x FROM parent_student_links WHERE parent_id = ? AND student_id = ?')
      .bind(parentId, studentId)
      .first(),
  );
}

async function isStudentInClass(db: D1Database, classId: string, studentId: string): Promise<boolean> {
  return Boolean(
    await db
      .prepare('SELECT 1 as x FROM class_members WHERE class_id = ? AND student_id = ?')
      .bind(classId, studentId)
      .first(),
  );
}

async function isTeacherOfClass(db: D1Database, classId: string, teacherId: string): Promise<boolean> {
  return Boolean(
    await db
      .prepare('SELECT 1 as x FROM classes WHERE id = ? AND teacher_id = ?')
      .bind(classId, teacherId)
      .first(),
  );
}

async function canViewSolution(
  db: D1Database,
  asg: { id: string; teacher_id: string; due_at: string | null; publish_solution: string; solution_published: number },
  user: UserPublic,
): Promise<boolean> {
  if (user.role === 'admin' || asg.teacher_id === user.id) return true;
  if (Number(asg.solution_published) === 1 || asg.publish_solution === 'always') return true;
  if (asg.publish_solution === 'after_deadline' && asg.due_at && Date.parse(asg.due_at) <= Date.now()) return true;
  if (asg.publish_solution === 'after_check') {
    if (user.role === 'student') {
      return Boolean(
        await db
          .prepare("SELECT 1 as x FROM submissions WHERE assignment_id = ? AND student_id = ? AND status IN ('checked', 'resubmit_requested') LIMIT 1")
          .bind(asg.id, user.id)
          .first(),
      );
    }
    if (user.role === 'parent') {
      return Boolean(
        await db
          .prepare("SELECT 1 as x FROM submissions s JOIN parent_student_links p ON p.student_id = s.student_id WHERE s.assignment_id = ? AND p.parent_id = ? AND s.status IN ('checked', 'resubmit_requested') LIMIT 1")
          .bind(asg.id, user.id)
          .first(),
      );
    }
  }
  return false;
}

function computeStreak(dates: string[]): number {
  if (dates.length === 0) return 0;
  const days = new Set(dates.map((d) => d.slice(0, 10)));
  const sorted = [...days].sort().reverse();
  const today = new Date();
  let cursor = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const todayKey = cursor.toISOString().slice(0, 10);
  const yesterdayKey = new Date(cursor.getTime() - 86400000).toISOString().slice(0, 10);
  if (!days.has(todayKey) && !days.has(yesterdayKey)) {
    const mostRecent = sorted[0];
    if (!mostRecent) return 0;
    cursor = new Date(`${mostRecent}T00:00:00Z`);
    if (Math.floor((Date.now() - cursor.getTime()) / 86400000) > 7) return 0;
  } else if (!days.has(todayKey)) {
    cursor = new Date(cursor.getTime() - 86400000);
  }
  let streak = 0;
  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak += 1;
    cursor = new Date(cursor.getTime() - 86400000);
  }
  return streak;
}

export async function onRequest(context: { request: Request; env: CloudflareEnv }): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();
  const isHttps = url.protocol === 'https:';
  const ttlHours = Math.max(1, Number.parseInt(env.SESSION_TTL_HOURS || '168', 10) || 168);
  const maxUploadBytes = Math.max(1, Number.parseInt(env.MAX_UPLOAD_MB || '15', 10) || 15) * 1024 * 1024;

  try {
    if (method === 'GET' && pathname === '/api/v1/health') {
      return jsonResponse({
        status: 'ok',
        service: 'deriv',
        runtime: 'cloudflare-pages',
        storage: env.UPLOADS ? 'r2' : 'd1-fallback',
        d1Configured: Boolean(env.DB),
        time: nowIso(),
      });
    }

    const db = await ensureReady(env);

    // ---- AUTH ----
    if (method === 'POST' && pathname === '/api/v1/auth/register') {
      const body = await readJson(request);
      const name = reqStr(body.name, 'Full name', 2, 100);
      const email = reqEmail(body.email);
      const password = reqStr(body.password, 'Password', 6, 128);
      const role = reqRole(body.role ?? 'student', false);
      const existing = await db.prepare('SELECT 1 as x FROM users WHERE email = ?').bind(email).first();
      if (existing) throw new HttpError(409, 'An account with this email already exists.', 'email_exists');

      const id = randomId();
      const createdAt = nowIso();
      const avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
      await db
        .prepare('INSERT INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, name, email, await hashPassword(password), role, avatarColor, createdAt)
        .run();
      const token = await createSession(db, id, ttlHours);
      const user: UserPublic = { id, name, email, role, avatarColor, createdAt };
      return jsonResponse({ user, token }, 201, { 'Set-Cookie': sessionCookie(token, ttlHours, isHttps) });
    }

    if (method === 'POST' && pathname === '/api/v1/auth/login') {
      const body = await readJson(request);
      const email = reqEmail(body.email);
      const password = reqStr(body.password, 'Password', 1, 128);
      const row = await db
        .prepare('SELECT id, name, email, password_hash, role, avatar_color, created_at FROM users WHERE email = ?')
        .bind(email)
        .first<{ id: string; name: string; email: string; password_hash: string; role: UserRole; avatar_color: string; created_at: string }>();
      if (!row || !(await verifyPassword(password, row.password_hash))) {
        throw new HttpError(401, 'Invalid email or password.', 'invalid_credentials');
      }
      const token = await createSession(db, row.id, ttlHours);
      const user: UserPublic = { id: row.id, name: row.name, email: row.email, role: row.role, avatarColor: row.avatar_color, createdAt: row.created_at };
      return jsonResponse({ user, token }, 200, { 'Set-Cookie': sessionCookie(token, ttlHours, isHttps) });
    }

    if (method === 'POST' && pathname === '/api/v1/auth/logout') {
      const token = extractToken(request);
      if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
      return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie(isHttps) });
    }

    if (method === 'GET' && pathname === '/api/v1/auth/me') {
      const user = await getAuthUser(db, request);
      if (!user) return jsonResponse({ user: null });
      const unread = await db
        .prepare('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0')
        .bind(user.id)
        .first<{ count: number }>();
      return jsonResponse({ user, unreadNotifications: Number(unread?.count || 0) });
    }

    // ---- NOTIFICATIONS ----
    if (method === 'GET' && pathname === '/api/v1/notifications') {
      const user = await requireAuth(db, request);
      const rows = await db
        .prepare('SELECT id, kind, title, body, link_hash, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
        .bind(user.id)
        .all();
      return jsonResponse({ notifications: rows.results });
    }

    if (method === 'POST' && pathname === '/api/v1/notifications/read-all') {
      const user = await requireAuth(db, request);
      await db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').bind(user.id).run();
      return jsonResponse({ ok: true });
    }

    let m = pathname.match(/^\/api\/v1\/notifications\/([^/]+)\/read$/);
    if (method === 'POST' && m) {
      const user = await requireAuth(db, request);
      await db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').bind(m[1], user.id).run();
      return jsonResponse({ ok: true });
    }

    // ---- CLASSES ----
    if (method === 'GET' && pathname === '/api/v1/classes') {
      const user = await requireAuth(db, request);
      let stmt;
      if (user.role === 'teacher') {
        stmt = db.prepare(`SELECT c.*, u.name as teacher_name, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count, (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count, (SELECT COUNT(*) FROM submissions s JOIN assignments a2 ON a2.id = s.assignment_id WHERE a2.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count FROM classes c JOIN users u ON u.id = c.teacher_id WHERE c.teacher_id = ? ORDER BY c.created_at DESC`).bind(user.id);
      } else if (user.role === 'student') {
        stmt = db.prepare(`SELECT c.*, u.name as teacher_name, (SELECT COUNT(*) FROM class_members cm2 WHERE cm2.class_id = c.id) as student_count, (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count FROM class_members cm JOIN classes c ON c.id = cm.class_id JOIN users u ON u.id = c.teacher_id WHERE cm.student_id = ? ORDER BY c.created_at DESC`).bind(user.id);
      } else if (user.role === 'parent') {
        stmt = db.prepare(`SELECT DISTINCT c.*, u.name as teacher_name, (SELECT COUNT(*) FROM class_members cm2 WHERE cm2.class_id = c.id) as student_count, (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count FROM parent_student_links psl JOIN class_members cm ON cm.student_id = psl.student_id JOIN classes c ON c.id = cm.class_id JOIN users u ON u.id = c.teacher_id WHERE psl.parent_id = ? ORDER BY c.created_at DESC`).bind(user.id);
      } else {
        stmt = db.prepare(`SELECT c.*, u.name as teacher_name, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count, (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count, (SELECT COUNT(*) FROM submissions s JOIN assignments a2 ON a2.id = s.assignment_id WHERE a2.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count FROM classes c JOIN users u ON u.id = c.teacher_id ORDER BY c.created_at DESC`);
      }
      return jsonResponse({ classes: (await stmt.all()).results });
    }

    if (method === 'POST' && pathname === '/api/v1/classes') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const body = await readJson(request);
      const name = reqStr(body.name, 'Class name', 2, 120);
      const subject = reqStr(body.subject, 'Subject', 2, 80);
      const section = optStr(body.section, 'Section', 60);
      const academicYear = optStr(body.academicYear, 'Academic year', 30) || '2026-27';
      const lb = body.leaderboardEnabled ? 1 : 0;
      const id = randomId();
      const inviteCode = await generateInviteCode(db);
      await db
        .prepare('INSERT INTO classes (id, name, subject, section, academic_year, invite_code, teacher_id, leaderboard_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, name, subject, section, academicYear, inviteCode, user.id, lb, nowIso())
        .run();
      return jsonResponse({ class: await db.prepare('SELECT * FROM classes WHERE id = ?').bind(id).first() }, 201);
    }

    if (method === 'POST' && pathname === '/api/v1/classes/join') {
      const user = await requireAuth(db, request, ['student']);
      const body = await readJson(request);
      const code = reqStr(body.inviteCode, 'Invite code', 4, 12).toUpperCase();
      const cls = await db.prepare('SELECT * FROM classes WHERE invite_code = ?').bind(code).first<{ id: string; name: string; teacher_id: string }>();
      if (!cls) throw new HttpError(404, 'No class found with that invite code.', 'not_found');
      const already = await isStudentInClass(db, cls.id, user.id);
      if (!already) {
        await db.prepare('INSERT INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)').bind(cls.id, user.id, nowIso()).run();
        await notifyUser(db, cls.teacher_id, 'class_join', 'New student joined', `${user.name} joined ${cls.name}`, `#/classes/${cls.id}`);
      }
      return jsonResponse({ class: cls, alreadyEnrolled: already });
    }

    m = pathname.match(/^\/api\/v1\/classes\/([^/]+)$/);
    if (m && method === 'GET') {
      const user = await requireAuth(db, request);
      const classId = m[1];
      const cls = await db.prepare('SELECT c.*, u.name as teacher_name, u.email as teacher_email FROM classes c JOIN users u ON u.id = c.teacher_id WHERE c.id = ?').bind(classId).first<Record<string, unknown>>();
      if (!cls) throw new HttpError(404, 'Class not found.', 'not_found');
      const allowed =
        user.role === 'admin' ||
        cls.teacher_id === user.id ||
        (user.role === 'student' && (await isStudentInClass(db, classId, user.id))) ||
        (user.role === 'parent' && Boolean(await db.prepare('SELECT 1 as x FROM parent_student_links p JOIN class_members cm ON cm.student_id = p.student_id WHERE p.parent_id = ? AND cm.class_id = ? LIMIT 1').bind(user.id, classId).first()));
      if (!allowed) throw new HttpError(403, 'Access denied to this class.', 'forbidden');

      const rosterRes = await db.prepare(`SELECT u.id, u.name, u.email, u.avatar_color, cm.joined_at, (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ? AND s.student_id = u.id) as submission_count, (SELECT ROUND(AVG(CASE WHEN a.max_marks > 0 THEN (s.total_marks / a.max_marks) * 100 END), 1) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ? AND s.student_id = u.id AND s.total_marks IS NOT NULL) as avg_pct FROM class_members cm JOIN users u ON u.id = cm.student_id WHERE cm.class_id = ? ORDER BY u.name ASC`).bind(classId, classId, classId).all();
      const announcements = (await db.prepare('SELECT an.*, u.name as author_name FROM announcements an JOIN users u ON u.id = an.author_id WHERE an.class_id = ? ORDER BY an.created_at DESC LIMIT 20').bind(classId).all()).results;
      const assignments = (await db.prepare(`SELECT a.id, a.title, a.subject, a.topic, a.difficulty, a.max_marks, a.due_at, a.release_at, a.created_at, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted', 'in_review')) as pending_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM assignments a WHERE a.class_id = ? ORDER BY COALESCE(a.due_at, a.created_at) DESC`).bind(classId).all()).results;
      const visibleAssignments = user.role === 'student' ? assignments.filter((a) => !a.release_at || Date.parse(String(a.release_at)) <= Date.now()) : assignments;
      let leaderboard: unknown[] = [];
      if (Number(cls.leaderboard_enabled) === 1) {
        leaderboard = (await db.prepare(`SELECT u.id, u.name, u.avatar_color, SUM(CASE WHEN s.id IS NOT NULL THEN 10 ELSE 0 END) + SUM(CASE WHEN s.is_late = 0 AND s.id IS NOT NULL THEN 5 ELSE 0 END) + COALESCE(ROUND(SUM(CASE WHEN a.max_marks > 0 AND s.total_marks IS NOT NULL THEN (s.total_marks / a.max_marks) * 15 ELSE 0 END)), 0) as points, COUNT(DISTINCT s.assignment_id) as completed_count FROM class_members cm JOIN users u ON u.id = cm.student_id LEFT JOIN assignments a ON a.class_id = cm.class_id LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = u.id WHERE cm.class_id = ? GROUP BY u.id ORDER BY points DESC, u.name ASC`).bind(classId).all()).results;
      }
      return jsonResponse({
        class: cls,
        roster: user.role === 'student' ? rosterRes.results.map((r) => ({ id: r.id, name: r.name, avatar_color: r.avatar_color })) : rosterRes.results,
        announcements,
        assignments: visibleAssignments,
        leaderboard,
      });
    }

    if (m && method === 'PATCH') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const classId = m[1];
      if (user.role === 'teacher' && !(await isTeacherOfClass(db, classId, user.id))) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const existing = await db.prepare('SELECT * FROM classes WHERE id = ?').bind(classId).first<{ name: string; subject: string; section: string; leaderboard_enabled: number }>();
      if (!existing) throw new HttpError(404, 'Class not found.', 'not_found');
      const body = await readJson(request);
      await db.prepare('UPDATE classes SET name = ?, subject = ?, section = ?, leaderboard_enabled = ? WHERE id = ?')
        .bind(
          body.name !== undefined ? reqStr(body.name, 'Class name', 2, 120) : existing.name,
          body.subject !== undefined ? reqStr(body.subject, 'Subject', 2, 80) : existing.subject,
          body.section !== undefined ? optStr(body.section, 'Section', 60) : existing.section,
          body.leaderboardEnabled !== undefined ? (body.leaderboardEnabled ? 1 : 0) : existing.leaderboard_enabled,
          classId,
        )
        .run();
      return jsonResponse({ class: await db.prepare('SELECT * FROM classes WHERE id = ?').bind(classId).first() });
    }

    m = pathname.match(/^\/api\/v1\/classes\/([^/]+)\/members\/([^/]+)$/);
    if (m && method === 'DELETE') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      if (user.role === 'teacher' && !(await isTeacherOfClass(db, m[1], user.id))) throw new HttpError(403, 'Forbidden.', 'forbidden');
      await db.prepare('DELETE FROM class_members WHERE class_id = ? AND student_id = ?').bind(m[1], m[2]).run();
      return jsonResponse({ ok: true });
    }

    m = pathname.match(/^\/api\/v1\/classes\/([^/]+)\/announcements$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const classId = m[1];
      if (user.role === 'teacher' && !(await isTeacherOfClass(db, classId, user.id))) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const title = reqStr(body.title, 'Title', 2, 140);
      const content = reqStr(body.body, 'Message', 2, 2000);
      const id = randomId();
      const createdAt = nowIso();
      await db.prepare('INSERT INTO announcements (id, class_id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, classId, user.id, title, content, createdAt).run();
      const members = (await db.prepare('SELECT student_id FROM class_members WHERE class_id = ?').bind(classId).all<{ student_id: string }>()).results;
      for (const mem of members) {
        await notifyUser(db, mem.student_id, 'announcement', `Announcement: ${title}`, content.slice(0, 120), `#/classes/${classId}`);
      }
      return jsonResponse({ announcement: { id, class_id: classId, author_id: user.id, author_name: user.name, title, body: content, created_at: createdAt } }, 201);
    }

    // ---- ASSIGNMENTS ----
    if (method === 'GET' && pathname === '/api/v1/assignments') {
      const user = await requireAuth(db, request);
      const cf = url.searchParams.get('classId');
      let rows: Record<string, unknown>[] = [];
      if (user.role === 'teacher') {
        const res = cf
          ? await db.prepare(`SELECT a.*, c.name as class_name, c.section as class_section, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = a.class_id) as class_size, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted', 'in_review')) as pending_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.teacher_id = ? AND a.class_id = ? ORDER BY COALESCE(a.due_at, a.created_at) DESC`).bind(user.id, cf).all()
          : await db.prepare(`SELECT a.*, c.name as class_name, c.section as class_section, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = a.class_id) as class_size, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted', 'in_review')) as pending_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.teacher_id = ? ORDER BY COALESCE(a.due_at, a.created_at) DESC`).bind(user.id).all();
        rows = res.results;
      } else if (user.role === 'student') {
        const res = cf
          ? await db.prepare(`SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name, (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_submission_id, (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_submission_status, (SELECT s.total_marks FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_total_marks, (SELECT s.is_late FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_is_late FROM class_members cm JOIN assignments a ON a.class_id = cm.class_id JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = a.teacher_id WHERE cm.student_id = ? AND a.class_id = ? ORDER BY COALESCE(a.due_at, a.created_at) DESC`).bind(user.id, user.id, user.id, user.id, user.id, cf).all()
          : await db.prepare(`SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name, (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_submission_id, (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_submission_status, (SELECT s.total_marks FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_total_marks, (SELECT s.is_late FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ? ORDER BY s.version DESC LIMIT 1) as my_is_late FROM class_members cm JOIN assignments a ON a.class_id = cm.class_id JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = a.teacher_id WHERE cm.student_id = ? ORDER BY COALESCE(a.due_at, a.created_at) DESC`).bind(user.id, user.id, user.id, user.id, user.id).all();
        rows = res.results.filter((a) => !a.release_at || Date.parse(String(a.release_at)) <= Date.now());
      } else {
        const res = cf
          ? await db.prepare(`SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM assignments a JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = a.teacher_id WHERE a.class_id = ? ORDER BY COALESCE(a.due_at, a.created_at) DESC`).bind(cf).all()
          : await db.prepare(`SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM assignments a JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = a.teacher_id ORDER BY COALESCE(a.due_at, a.created_at) DESC`).all();
        rows = res.results;
      }
      return jsonResponse({
        assignments: rows.map((r) => ({
          ...r,
          answer_key_text: user.role === 'student' || user.role === 'parent' ? undefined : r.answer_key_text,
          rubric: parseRubricJson(r.rubric_json),
        })),
      });
    }

    if (method === 'POST' && pathname === '/api/v1/assignments') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const body = await readJson(request);
      const classId = reqStr(body.classId, 'Class', 1, 80);
      const cls = await db.prepare('SELECT id, name, teacher_id FROM classes WHERE id = ?').bind(classId).first<{ id: string; name: string; teacher_id: string }>();
      if (!cls) throw new HttpError(404, 'Class not found.', 'not_found');
      if (user.role === 'teacher' && cls.teacher_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');

      const title = reqStr(body.title, 'Title', 2, 160);
      const description = optStr(body.description, 'Description', 4000);
      const subject = reqStr(body.subject, 'Subject', 2, 80);
      const topic = reqStr(body.topic, 'Topic', 2, 120);
      const difficulty = typeof body.difficulty === 'string' && VALID_DIFFICULTIES.has(body.difficulty) ? body.difficulty : 'medium';
      const rubric = validateRubric(body.rubric);
      const maxMarks = rubric.reduce((s, q) => s + q.maxMarks, 0);
      const answerKeyText = optStr(body.answerKeyText, 'Answer key', 8000);
      const releaseAt = parseIso(body.releaseAt);
      const dueAt = parseIso(body.dueAt);
      const allowLate = body.allowLate === false ? 0 : 1;
      const allowResub = body.allowResubmission === false ? 0 : 1;
      const publishSolution = typeof body.publishSolution === 'string' && VALID_PUBLISH_MODES.has(body.publishSolution) ? body.publishSolution : 'after_check';

      let keyFileId: string | null = null;
      if (typeof body.answerKeyDataUrl === 'string' && body.answerKeyDataUrl.length > 0) {
        keyFileId = (await saveFile(env, db, body.answerKeyDataUrl, optStr(body.answerKeyFileName, 'File', 120) || 'answer-key', user.id, maxUploadBytes, ['image/', 'application/pdf'])).id;
      }
      let attFileId: string | null = null;
      if (typeof body.attachmentDataUrl === 'string' && body.attachmentDataUrl.length > 0) {
        attFileId = (await saveFile(env, db, body.attachmentDataUrl, optStr(body.attachmentFileName, 'File', 120) || 'worksheet', user.id, maxUploadBytes, ['image/', 'application/pdf'])).id;
      }

      const id = randomId();
      const createdAt = nowIso();
      await db
        .prepare(`INSERT INTO assignments (id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks, rubric_json, answer_key_text, answer_key_file_id, attachment_file_id, release_at, due_at, allow_late, allow_resubmission, publish_solution, solution_published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, classId, cls.teacher_id, title, description, subject, topic, difficulty, maxMarks, JSON.stringify(rubric), answerKeyText, keyFileId, attFileId, releaseAt, dueAt, allowLate, allowResub, publishSolution, publishSolution === 'always' ? 1 : 0, createdAt)
        .run();

      if (!releaseAt || Date.parse(releaseAt) <= Date.now()) {
        const students = (await db.prepare('SELECT student_id FROM class_members WHERE class_id = ?').bind(classId).all<{ student_id: string }>()).results;
        for (const s of students) {
          await notifyUser(db, s.student_id, 'new_assignment', `New assignment: ${title}`, `${subject} · ${topic}`, `#/assignments/${id}`);
        }
      }
      return jsonResponse({ assignment: { id, class_id: classId, title, subject, topic, difficulty, max_marks: maxMarks, rubric, due_at: dueAt, created_at: createdAt } }, 201);
    }

    m = pathname.match(/^\/api\/v1\/assignments\/([^/]+)$/);
    if (m && method === 'GET') {
      const user = await requireAuth(db, request);
      const id = m[1];
      const row = await db.prepare('SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name FROM assignments a JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = a.teacher_id WHERE a.id = ?').bind(id).first<Record<string, unknown>>();
      if (!row) throw new HttpError(404, 'Assignment not found.', 'not_found');
      const allowed =
        user.role === 'admin' ||
        row.teacher_id === user.id ||
        (user.role === 'student' && (await isStudentInClass(db, String(row.class_id), user.id))) ||
        (user.role === 'parent' && Boolean(await db.prepare('SELECT 1 as x FROM parent_student_links p JOIN class_members cm ON cm.student_id = p.student_id WHERE p.parent_id = ? AND cm.class_id = ? LIMIT 1').bind(user.id, row.class_id).first()));
      if (!allowed) throw new HttpError(403, 'Access denied.', 'forbidden');
      if (user.role === 'student' && row.release_at && Date.parse(String(row.release_at)) > Date.now()) {
        throw new HttpError(403, 'Assignment not released yet.', 'not_released');
      }
      const showSol = await canViewSolution(db, { id: String(row.id), teacher_id: String(row.teacher_id), due_at: row.due_at ? String(row.due_at) : null, publish_solution: String(row.publish_solution), solution_published: Number(row.solution_published) }, user);
      let submissions: unknown[] = [];
      if (user.role === 'teacher' || user.role === 'admin') {
        submissions = (await db.prepare(`SELECT s.*, u.name as student_name, u.email as student_email, u.avatar_color, (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count, (SELECT COUNT(*) FROM doubt_threads dt WHERE dt.submission_id = s.id AND dt.status = 'open') as open_doubts FROM submissions s JOIN users u ON u.id = s.student_id WHERE s.assignment_id = ? ORDER BY CASE s.status WHEN 'submitted' THEN 0 WHEN 'in_review' THEN 1 WHEN 'resubmit_requested' THEN 2 ELSE 3 END, s.submitted_at ASC`).bind(id).all()).results;
      } else if (user.role === 'student') {
        submissions = (await db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count, (SELECT COUNT(*) FROM doubt_threads dt WHERE dt.submission_id = s.id AND dt.status = 'open') as open_doubts FROM submissions s WHERE s.assignment_id = ? AND s.student_id = ? ORDER BY s.version DESC`).bind(id, user.id).all()).results;
      } else {
        submissions = (await db.prepare(`SELECT s.*, u.name as student_name, (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count FROM submissions s JOIN parent_student_links p ON p.student_id = s.student_id JOIN users u ON u.id = s.student_id WHERE s.assignment_id = ? AND p.parent_id = ? ORDER BY s.version DESC`).bind(id, user.id).all()).results;
      }
      return jsonResponse({
        assignment: { ...row, rubric: parseRubricJson(row.rubric_json), solutionVisible: showSol, answer_key_text: showSol ? row.answer_key_text : '', answer_key_file_id: showSol ? row.answer_key_file_id : null },
        submissions,
      });
    }

    if (m && method === 'PATCH') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const id = m[1];
      const row = await db.prepare('SELECT id, teacher_id, class_id, title, solution_published, due_at, allow_late FROM assignments WHERE id = ?').bind(id).first<{ id: string; teacher_id: string; class_id: string; title: string; solution_published: number; due_at: string | null; allow_late: number }>();
      if (!row) throw new HttpError(404, 'Assignment not found.', 'not_found');
      if (user.role === 'teacher' && row.teacher_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const sp = body.solutionPublished !== undefined ? (body.solutionPublished ? 1 : 0) : row.solution_published;
      const due = body.dueAt !== undefined ? parseIso(body.dueAt) : row.due_at;
      const late = body.allowLate !== undefined ? (body.allowLate ? 1 : 0) : row.allow_late;
      await db.prepare('UPDATE assignments SET solution_published = ?, due_at = ?, allow_late = ? WHERE id = ?').bind(sp, due, late, id).run();
      if (sp === 1 && row.solution_published === 0) {
        const students = (await db.prepare('SELECT student_id FROM class_members WHERE class_id = ?').bind(row.class_id).all<{ student_id: string }>()).results;
        for (const s of students) await notifyUser(db, s.student_id, 'solution_published', 'Model solution released', `Reference solution available for "${row.title}"`, `#/assignments/${id}`);
      }
      return jsonResponse({ ok: true, solutionPublished: Boolean(sp), dueAt: due, allowLate: Boolean(late) });
    }

    // ---- SUBMISSIONS ----
    m = pathname.match(/^\/api\/v1\/assignments\/([^/]+)\/submissions$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request, ['student']);
      const assignmentId = m[1];
      const asg = await db.prepare('SELECT * FROM assignments WHERE id = ?').bind(assignmentId).first<{ id: string; class_id: string; teacher_id: string; title: string; due_at: string | null; allow_late: number; allow_resubmission: number; release_at: string | null }>();
      if (!asg) throw new HttpError(404, 'Assignment not found.', 'not_found');
      if (!(await isStudentInClass(db, asg.class_id, user.id))) throw new HttpError(403, 'Join this class before submitting.', 'forbidden');
      if (asg.release_at && Date.parse(asg.release_at) > Date.now()) throw new HttpError(403, 'Assignment is not open yet.', 'not_released');
      const isLate = asg.due_at && Date.now() > Date.parse(asg.due_at) ? 1 : 0;
      if (isLate && asg.allow_late === 0) throw new HttpError(403, 'Late submissions are closed.', 'deadline_passed');

      const body = await readJson(request);
      const pages = Array.isArray(body.pages) ? body.pages : [];
      if (pages.length === 0 || pages.length > 20) throw new HttpError(400, 'Upload between 1 and 20 pages.', 'validation_error');
      const studentNote = optStr(body.studentNote, 'Note', 1000);
      const prev = await db.prepare('SELECT id, version FROM submissions WHERE assignment_id = ? AND student_id = ? ORDER BY version DESC LIMIT 1').bind(assignmentId, user.id).first<{ id: string; version: number }>();
      if (prev && asg.allow_resubmission === 0) throw new HttpError(409, 'Re-submissions are disabled.', 'resubmit_disabled');

      const subId = randomId();
      const version = prev ? prev.version + 1 : 1;
      const submittedAt = nowIso();
      await db.prepare(`INSERT INTO submissions (id, assignment_id, student_id, version, previous_submission_id, status, is_late, student_note, submitted_at) VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?, ?)`)
        .bind(subId, assignmentId, user.id, version, prev ? prev.id : null, isLate, studentNote, submittedAt)
        .run();

      let dupFlag = 0;
      const dupNames: string[] = [];
      for (let i = 0; i < pages.length; i++) {
        const p = (pages[i] || {}) as Record<string, unknown>;
        if (typeof p.dataUrl !== 'string') throw new HttpError(400, `Page ${i + 1} missing file data.`, 'validation_error');
        const stored = await saveFile(env, db, p.dataUrl, optStr(p.name, 'Filename', 120) || `page-${i + 1}`, user.id, maxUploadBytes, ['image/', 'application/pdf']);
        await db.prepare("INSERT INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at) VALUES (?, ?, ?, ?, '[]', ?, ?)")
          .bind(randomId(), subId, i + 1, stored.id, stored.sha256, submittedAt)
          .run();
        const matches = (await db.prepare('SELECT DISTINCT u.name as student_name, s.id as other_sub_id FROM submission_pages sp JOIN submissions s ON s.id = sp.submission_id JOIN users u ON u.id = s.student_id WHERE s.assignment_id = ? AND s.student_id != ? AND sp.sha256 = ?').bind(assignmentId, user.id, stored.sha256).all<{ student_name: string; other_sub_id: string }>()).results;
        if (matches.length > 0) {
          dupFlag = 1;
          for (const mt of matches) {
            if (!dupNames.includes(mt.student_name)) dupNames.push(mt.student_name);
            await db.prepare("UPDATE submissions SET duplicate_flag = 1, duplicate_note = CASE WHEN duplicate_note = '' THEN ? ELSE duplicate_note END WHERE id = ?").bind(`Exact page match detected with ${user.name}`, mt.other_sub_id).run();
          }
        }
      }
      if (dupFlag === 1) {
        await db.prepare('UPDATE submissions SET duplicate_flag = 1, duplicate_note = ? WHERE id = ?').bind(`Exact page match detected with ${dupNames.join(', ')}`, subId).run();
      }
      await notifyUser(db, asg.teacher_id, 'new_submission', `${prev ? 'Re-submission' : 'New submission'}: ${asg.title}`, `${user.name} submitted ${pages.length} page${pages.length > 1 ? 's' : ''}${dupFlag ? ' · Duplicate flagged' : ''}`, `#/check/${subId}`);
      return jsonResponse({ submission: { id: subId, assignmentId, version, status: 'submitted', isLate: Boolean(isLate), duplicateFlag: Boolean(dupFlag), submittedAt } }, 201);
    }

    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)$/);
    if (m && method === 'GET') {
      const user = await requireAuth(db, request);
      const subId = m[1];
      const sub = await db.prepare(`SELECT s.*, a.title as assignment_title, a.description as assignment_description, a.subject, a.topic, a.difficulty, a.max_marks, a.rubric_json, a.answer_key_text, a.answer_key_file_id, a.attachment_file_id, a.due_at, a.publish_solution, a.solution_published, a.teacher_id, a.class_id, a.allow_resubmission, c.name as class_name, c.section as class_section, u.name as student_name, u.email as student_email, u.avatar_color as student_avatar_color FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = s.student_id WHERE s.id = ?`).bind(subId).first<Record<string, unknown>>();
      if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
      const allowed = user.role === 'admin' || sub.teacher_id === user.id || sub.student_id === user.id || (user.role === 'parent' && (await isParentOf(db, user.id, String(sub.student_id))));
      if (!allowed) throw new HttpError(403, 'Access denied.', 'forbidden');

      const pages = (await db.prepare('SELECT sp.id, sp.page_number, sp.file_id, sp.annotations_json, sp.sha256, f.mime_type, f.original_name, f.byte_size FROM submission_pages sp JOIN files f ON f.id = sp.file_id WHERE sp.submission_id = ? ORDER BY sp.page_number ASC').bind(subId).all()).results.map((p) => {
        let annotations: unknown[] = [];
        try { annotations = JSON.parse(String(p.annotations_json || '[]')); } catch { /* ignore */ }
        return { ...p, annotations };
      });
      const questionMarks = (await db.prepare('SELECT * FROM question_marks WHERE submission_id = ? ORDER BY question_id ASC').bind(subId).all()).results;
      const voiceNotes = (await db.prepare('SELECT vn.*, u.name as author_name, f.mime_type FROM voice_notes vn JOIN users u ON u.id = vn.author_id JOIN files f ON f.id = vn.file_id WHERE vn.submission_id = ? ORDER BY vn.created_at ASC').bind(subId).all()).results;
      const rawThreads = (await db.prepare('SELECT dt.*, u.name as creator_name FROM doubt_threads dt JOIN users u ON u.id = dt.created_by WHERE dt.submission_id = ? ORDER BY dt.created_at ASC').bind(subId).all()).results;
      const doubts = [];
      for (const t of rawThreads) {
        const messages = (await db.prepare('SELECT dm.*, u.name as author_name, u.role as author_role, u.avatar_color FROM doubt_messages dm JOIN users u ON u.id = dm.author_id WHERE dm.thread_id = ? ORDER BY dm.created_at ASC').bind(t.id).all()).results;
        doubts.push({ ...t, messages });
      }
      const showSol = await canViewSolution(db, { id: String(sub.assignment_id), teacher_id: String(sub.teacher_id), due_at: sub.due_at ? String(sub.due_at) : null, publish_solution: String(sub.publish_solution), solution_published: Number(sub.solution_published) }, user);
      const queue = user.role === 'teacher' || user.role === 'admin'
        ? (await db.prepare("SELECT s.id, u.name as student_name, s.status FROM submissions s JOIN users u ON u.id = s.student_id WHERE s.assignment_id = ? ORDER BY CASE s.status WHEN 'submitted' THEN 0 WHEN 'in_review' THEN 1 WHEN 'resubmit_requested' THEN 2 ELSE 3 END, s.submitted_at ASC").bind(sub.assignment_id).all()).results
        : [];
      return jsonResponse({
        submission: {
          ...sub,
          rubric: parseRubricJson(sub.rubric_json),
          solutionVisible: showSol,
          answer_key_text: showSol ? sub.answer_key_text : '',
          answer_key_file_id: showSol ? sub.answer_key_file_id : null,
          duplicate_flag: user.role === 'student' || user.role === 'parent' ? 0 : sub.duplicate_flag,
          duplicate_note: user.role === 'student' || user.role === 'parent' ? '' : sub.duplicate_note,
        },
        pages,
        questionMarks,
        voiceNotes,
        doubts,
        queue,
      });
    }

    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/pages\/([^/]+)\/annotations$/);
    if (m && method === 'PUT') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const [, subId, pageId] = m;
      const sub = await db.prepare('SELECT s.id, s.status, a.teacher_id FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').bind(subId).first<{ id: string; status: string; teacher_id: string }>();
      if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
      if (user.role === 'teacher' && sub.teacher_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const pg = await db.prepare('SELECT id FROM submission_pages WHERE id = ? AND submission_id = ?').bind(pageId, subId).first();
      if (!pg) throw new HttpError(404, 'Page not found.', 'not_found');
      const body = await readJson(request);
      const annotations = validateAnnotations(body.annotations);
      await db.prepare('UPDATE submission_pages SET annotations_json = ? WHERE id = ?').bind(JSON.stringify(annotations), pageId).run();
      if (sub.status === 'submitted') await db.prepare("UPDATE submissions SET status = 'in_review' WHERE id = ?").bind(subId).run();
      return jsonResponse({ ok: true, count: annotations.length });
    }

    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/grade$/);
    if (m && method === 'PUT') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const subId = m[1];
      const sub = await db.prepare('SELECT s.id, s.student_id, s.assignment_id, a.teacher_id, a.title, a.subject, a.topic, a.rubric_json, a.max_marks FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').bind(subId).first<{ id: string; student_id: string; assignment_id: string; teacher_id: string; title: string; subject: string; topic: string; rubric_json: string; max_marks: number }>();
      if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
      if (user.role === 'teacher' && sub.teacher_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const overallRemark = optStr(body.overallRemark, 'Overall remark', 2000);
      const status = String(body.status || 'checked');
      if (!['in_review', 'checked', 'resubmit_requested'].includes(status)) throw new HttpError(400, 'Invalid status.', 'validation_error');

      const rubric = parseRubricJson(sub.rubric_json);
      const marksMap = new Map<string, { marksAwarded: number; comment: string; flagged: boolean; addErr: boolean }>();
      for (const item of Array.isArray(body.questionMarks) ? body.questionMarks : []) {
        const o = (item || {}) as Record<string, unknown>;
        const qid = reqStr(o.questionId, 'Question ID', 1, 64);
        const q = rubric.find((r) => r.id === qid);
        const maxM = q ? q.maxMarks : sub.max_marks;
        const awarded = reqNum(o.marksAwarded ?? 0, 'Marks awarded', 0, maxM);
        marksMap.set(qid, {
          marksAwarded: awarded,
          comment: optStr(o.comment, 'Comment', 600),
          flagged: Boolean(o.flaggedForResubmit),
          addErr: o.addToErrorLog === undefined ? awarded < maxM : Boolean(o.addToErrorLog),
        });
      }

      let total = 0;
      const now = nowIso();
      for (const q of rubric) {
        const entry = marksMap.get(q.id);
        const awarded = entry ? entry.marksAwarded : 0;
        const comment = entry ? entry.comment : '';
        const flagged = entry?.flagged ? 1 : 0;
        total += awarded;
        if (entry || status !== 'in_review') {
          await db.prepare(`INSERT INTO question_marks (id, submission_id, question_id, question_label, topic, max_marks, marks_awarded, comment, flagged_for_resubmit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(submission_id, question_id) DO UPDATE SET marks_awarded = excluded.marks_awarded, comment = excluded.comment, flagged_for_resubmit = excluded.flagged_for_resubmit`)
            .bind(randomId(), subId, q.id, q.label, q.topic || sub.topic, q.maxMarks, awarded, comment, flagged)
            .run();
          if (status !== 'in_review' && (entry?.addErr || awarded < q.maxMarks || flagged === 1)) {
            await db.prepare(`INSERT INTO error_log (id, student_id, submission_id, assignment_id, question_id, question_label, subject, topic, marks_awarded, max_marks, teacher_note, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'to_revise', ?, ?) ON CONFLICT(student_id, submission_id, question_id) DO UPDATE SET marks_awarded = excluded.marks_awarded, teacher_note = excluded.teacher_note, updated_at = excluded.updated_at`)
              .bind(randomId(), sub.student_id, subId, sub.assignment_id, q.id, q.label, sub.subject, q.topic || sub.topic, awarded, q.maxMarks, comment || overallRemark || 'Review the marked steps.', now, now)
              .run();
          } else if (awarded >= q.maxMarks && flagged === 0) {
            await db.prepare('DELETE FROM error_log WHERE student_id = ? AND submission_id = ? AND question_id = ?').bind(sub.student_id, subId, q.id).run();
          }
        }
      }
      const finalTotal = Number(total.toFixed(2));
      const checkedAt = status === 'in_review' ? null : now;
      await db.prepare('UPDATE submissions SET status = ?, total_marks = ?, overall_remark = ?, checked_by = ?, checked_at = ? WHERE id = ?').bind(status, finalTotal, overallRemark, user.id, checkedAt, subId).run();
      if (status === 'checked' || status === 'resubmit_requested') {
        await notifyUser(db, sub.student_id, status === 'resubmit_requested' ? 'resubmit_requested' : 'submission_checked', status === 'resubmit_requested' ? `Re-attempt requested: ${sub.title}` : `Copy checked: ${sub.title}`, `Score: ${finalTotal} / ${sub.max_marks}`, `#/submission/${subId}`);
      }
      return jsonResponse({ ok: true, status, totalMarks: finalTotal, maxMarks: sub.max_marks, checkedAt });
    }

    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/voice-notes$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const subId = m[1];
      const sub = await db.prepare('SELECT s.id, s.student_id, a.teacher_id, a.title FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').bind(subId).first<{ id: string; student_id: string; teacher_id: string; title: string }>();
      if (!sub) throw new HttpError(404, 'Not found.', 'not_found');
      if (user.role === 'teacher' && sub.teacher_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const pageId = reqStr(body.pageId, 'Page ID', 1, 80);
      const stored = await saveFile(env, db, reqStr(body.audioDataUrl, 'Audio', 20, maxUploadBytes * 2), 'voice-note', user.id, maxUploadBytes, ['audio/']);
      const id = randomId();
      const createdAt = nowIso();
      const x = Math.min(1, Math.max(0, Number(body.x) || 0.5));
      const y = Math.min(1, Math.max(0, Number(body.y) || 0.5));
      const durationSec = Math.min(300, Math.max(0, Number(body.durationSec) || 0));
      const label = optStr(body.label, 'Label', 120) || 'Voice note';
      await db.prepare('INSERT INTO voice_notes (id, submission_id, page_id, author_id, file_id, x, y, duration_sec, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, subId, pageId, user.id, stored.id, x, y, durationSec, label, createdAt).run();
      await notifyUser(db, sub.student_id, 'voice_note', `New voice note on ${sub.title}`, label, `#/submission/${subId}`);
      return jsonResponse({ voiceNote: { id, submission_id: subId, page_id: pageId, author_id: user.id, author_name: user.name, file_id: stored.id, x, y, duration_sec: durationSec, label, created_at: createdAt } }, 201);
    }

    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/export-pdf$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request);
      const subId = m[1];
      const sub = await db.prepare('SELECT s.id, s.student_id, a.teacher_id, a.title FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').bind(subId).first<{ id: string; student_id: string; teacher_id: string; title: string }>();
      if (!sub) throw new HttpError(404, 'Not found.', 'not_found');
      const allowed = user.role === 'admin' || sub.teacher_id === user.id || sub.student_id === user.id || (user.role === 'parent' && (await isParentOf(db, user.id, sub.student_id)));
      if (!allowed) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const pages = Array.isArray(body.pages) ? body.pages : [];
      if (pages.length === 0 || pages.length > 25) throw new HttpError(400, 'Provide 1 to 25 JPEG pages.', 'validation_error');
      const jpegs = pages.map((p) => {
        if (typeof p !== 'string') throw new HttpError(400, 'Expected JPEG data URL.', 'validation_error');
        return parseDataUrl(p, 12 * 1024 * 1024, ['image/jpeg', 'image/jpg']).bytes;
      });
      const pdfBytes = buildPdfFromJpegs(jpegs);
      const safeTitle = sub.title.replace(/[^\w\-]+/g, '_').slice(0, 60) || 'checked-copy';
      return new Response(pdfBytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="deriv-${safeTitle}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/ai-hints$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const subId = m[1];
      const sub = await db.prepare('SELECT s.*, a.rubric_json, a.teacher_id, (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').bind(subId).first<Record<string, unknown>>();
      if (!sub) throw new HttpError(404, 'Not found.', 'not_found');
      if (user.role === 'teacher' && sub.teacher_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const rubric = parseRubricJson(sub.rubric_json);
      const hints: Array<{ severity: 'info' | 'warn'; text: string }> = [];
      if (rubric.length > 1 && Number(sub.page_count || 0) < 2) {
        hints.push({ severity: 'warn', text: `Only ${sub.page_count} page uploaded for ${rubric.length} rubric questions — verify all questions were attempted.` });
      }
      if (Number(sub.duplicate_flag) === 1) {
        hints.push({ severity: 'warn', text: `Integrity alert: ${String(sub.duplicate_note || 'Matching page hash found.')}` });
      }
      if (Number(sub.is_late) === 1) hints.push({ severity: 'info', text: 'Submitted after deadline — apply late policy if configured.' });
      hints.push({ severity: 'info', text: 'Checklist: verify signs, units, and final answers before approving marks.' });
      return jsonResponse({ mode: 'rule_based_preview', disclaimer: 'Advisory checklist only. A human teacher always approves final marks.', hints });
    }

    // ---- DOUBTS ----
    m = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/doubts$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request, ['student', 'teacher', 'admin']);
      const subId = m[1];
      const sub = await db.prepare('SELECT s.id, s.student_id, a.teacher_id, a.title FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').bind(subId).first<{ id: string; student_id: string; teacher_id: string; title: string }>();
      if (!sub) throw new HttpError(404, 'Not found.', 'not_found');
      if (user.role !== 'admin' && user.id !== sub.student_id && user.id !== sub.teacher_id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const pageId = reqStr(body.pageId, 'Page ID', 1, 80);
      const msg = reqStr(body.body, 'Doubt message', 2, 1500);
      const x = Math.min(1, Math.max(0, Number(body.x) || 0.5));
      const y = Math.min(1, Math.max(0, Number(body.y) || 0.5));
      const threadId = randomId();
      const createdAt = nowIso();
      await db.prepare("INSERT INTO doubt_threads (id, submission_id, page_id, x, y, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)").bind(threadId, subId, pageId, x, y, user.id, createdAt).run();
      await db.prepare('INSERT INTO doubt_messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(randomId(), threadId, user.id, msg, createdAt).run();
      const target = user.id === sub.student_id ? sub.teacher_id : sub.student_id;
      await notifyUser(db, target, 'doubt_opened', `New doubt on ${sub.title}`, `${user.name}: ${msg.slice(0, 100)}`, target === sub.teacher_id ? `#/check/${subId}` : `#/submission/${subId}`);
      return jsonResponse({ doubt: { id: threadId, submission_id: subId, page_id: pageId, x, y, status: 'open', created_by: user.id, creator_name: user.name, created_at: createdAt, messages: [{ author_id: user.id, author_name: user.name, author_role: user.role, avatar_color: user.avatarColor, body: msg, created_at: createdAt }] } }, 201);
    }

    m = pathname.match(/^\/api\/v1\/doubts\/([^/]+)\/messages$/);
    if (m && method === 'POST') {
      const user = await requireAuth(db, request, ['student', 'teacher', 'admin']);
      const thread = await db.prepare('SELECT dt.id, dt.submission_id, s.student_id, a.teacher_id, a.title FROM doubt_threads dt JOIN submissions s ON s.id = dt.submission_id JOIN assignments a ON a.id = s.assignment_id WHERE dt.id = ?').bind(m[1]).first<{ id: string; submission_id: string; student_id: string; teacher_id: string; title: string }>();
      if (!thread) throw new HttpError(404, 'Not found.', 'not_found');
      if (user.role !== 'admin' && user.id !== thread.student_id && user.id !== thread.teacher_id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const text = reqStr(body.body, 'Reply', 1, 1500);
      const createdAt = nowIso();
      await db.prepare('INSERT INTO doubt_messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(randomId(), thread.id, user.id, text, createdAt).run();
      const target = user.id === thread.student_id ? thread.teacher_id : thread.student_id;
      await notifyUser(db, target, 'doubt_reply', `Reply on doubt (${thread.title})`, `${user.name}: ${text.slice(0, 100)}`, target === thread.teacher_id ? `#/check/${thread.submission_id}` : `#/submission/${thread.submission_id}`);
      return jsonResponse({ message: { thread_id: thread.id, author_id: user.id, author_name: user.name, author_role: user.role, avatar_color: user.avatarColor, body: text, created_at: createdAt } }, 201);
    }

    m = pathname.match(/^\/api\/v1\/doubts\/([^/]+)$/);
    if (m && method === 'PATCH') {
      const user = await requireAuth(db, request, ['student', 'teacher', 'admin']);
      const thread = await db.prepare('SELECT dt.id, s.student_id, a.teacher_id FROM doubt_threads dt JOIN submissions s ON s.id = dt.submission_id JOIN assignments a ON a.id = s.assignment_id WHERE dt.id = ?').bind(m[1]).first<{ id: string; student_id: string; teacher_id: string }>();
      if (!thread) throw new HttpError(404, 'Not found.', 'not_found');
      if (user.role !== 'admin' && user.id !== thread.student_id && user.id !== thread.teacher_id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const status = body.status === 'resolved' ? 'resolved' : 'open';
      await db.prepare('UPDATE doubt_threads SET status = ?, resolved_at = ? WHERE id = ?').bind(status, status === 'resolved' ? nowIso() : null, thread.id).run();
      return jsonResponse({ ok: true, status });
    }

    // ---- ERROR LOG ----
    if (method === 'GET' && pathname === '/api/v1/error-log') {
      const user = await requireAuth(db, request, ['student', 'parent', 'admin']);
      let sid = user.id;
      if (user.role === 'parent') {
        const reqSid = url.searchParams.get('studentId');
        if (reqSid && (await isParentOf(db, user.id, reqSid))) sid = reqSid;
        else {
          const first = await db.prepare('SELECT student_id FROM parent_student_links WHERE parent_id = ? LIMIT 1').bind(user.id).first<{ student_id: string }>();
          if (!first) return jsonResponse({ entries: [], subjects: [], topics: [] });
          sid = first.student_id;
        }
      } else if (user.role === 'admin' && url.searchParams.get('studentId')) {
        sid = String(url.searchParams.get('studentId'));
      }
      const conds = ['el.student_id = ?'];
      const vals: unknown[] = [sid];
      const subj = url.searchParams.get('subject');
      const top = url.searchParams.get('topic');
      const st = url.searchParams.get('status');
      if (subj) { conds.push('el.subject = ?'); vals.push(subj); }
      if (top) { conds.push('el.topic = ?'); vals.push(top); }
      if (st === 'to_revise' || st === 'revised') { conds.push('el.status = ?'); vals.push(st); }
      const entries = (await db.prepare(`SELECT el.*, a.title as assignment_title FROM error_log el JOIN assignments a ON a.id = el.assignment_id WHERE ${conds.join(' AND ')} ORDER BY el.updated_at DESC`).bind(...vals).all()).results;
      const meta = (await db.prepare('SELECT DISTINCT subject, topic FROM error_log WHERE student_id = ?').bind(sid).all<{ subject: string; topic: string }>()).results;
      return jsonResponse({ entries, subjects: [...new Set(meta.map((x) => x.subject))].sort(), topics: [...new Set(meta.map((x) => x.topic))].sort() });
    }

    m = pathname.match(/^\/api\/v1\/error-log\/([^/]+)$/);
    if (m && method === 'PATCH') {
      const user = await requireAuth(db, request, ['student']);
      const row = await db.prepare('SELECT id, student_id, student_reflection, status FROM error_log WHERE id = ?').bind(m[1]).first<{ id: string; student_id: string; student_reflection: string; status: string }>();
      if (!row) throw new HttpError(404, 'Not found.', 'not_found');
      if (row.student_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');
      const body = await readJson(request);
      const refl = body.studentReflection !== undefined ? optStr(body.studentReflection, 'Reflection', 1500) : row.student_reflection;
      const status = body.status === 'revised' ? 'revised' : body.status === 'to_revise' ? 'to_revise' : row.status;
      await db.prepare('UPDATE error_log SET student_reflection = ?, status = ?, updated_at = ? WHERE id = ?').bind(refl, status, nowIso(), row.id).run();
      return jsonResponse({ ok: true, status, studentReflection: refl });
    }

    // ---- DASHBOARDS ----
    if (method === 'GET' && pathname === '/api/v1/dashboard/student') {
      const user = await requireAuth(db, request, ['student']);
      const pendingAssignments = (await db.prepare(`SELECT a.id, a.title, a.subject, a.topic, a.difficulty, a.due_at, a.max_marks, c.name as class_name FROM class_members cm JOIN assignments a ON a.class_id = cm.class_id JOIN classes c ON c.id = a.class_id WHERE cm.student_id = ? AND (a.release_at IS NULL OR a.release_at <= ?) AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?) ORDER BY COALESCE(a.due_at, '9999-12-31') ASC LIMIT 8`).bind(user.id, nowIso(), user.id).all()).results;
      const recentSubmissions = (await db.prepare(`SELECT s.id, s.assignment_id, s.status, s.total_marks, s.overall_remark, s.is_late, s.submitted_at, s.checked_at, s.version, a.title as assignment_title, a.subject, a.topic, a.max_marks, c.name as class_name FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id WHERE s.student_id = ? ORDER BY s.submitted_at DESC LIMIT 12`).bind(user.id).all()).results;
      const allDates = (await db.prepare('SELECT submitted_at FROM submissions WHERE student_id = ?').bind(user.id).all<{ submitted_at: string }>()).results.map((r) => r.submitted_at);
      const stats = await db.prepare('SELECT COUNT(*) as total_submissions, SUM(CASE WHEN is_late = 0 THEN 1 ELSE 0 END) as on_time_count, ROUND(AVG(CASE WHEN a.max_marks > 0 AND s.total_marks IS NOT NULL THEN (s.total_marks / a.max_marks) * 100 END), 1) as avg_pct FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.student_id = ?').bind(user.id).first<{ total_submissions: number; on_time_count: number; avg_pct: number | null }>();
      const topicAccuracy = (await db.prepare('SELECT qm.topic, ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct, COUNT(*) as attempts FROM question_marks qm JOIN submissions s ON s.id = qm.submission_id WHERE s.student_id = ? GROUP BY qm.topic ORDER BY accuracy_pct ASC').bind(user.id).all()).results;
      const errCount = await db.prepare("SELECT COUNT(*) as count FROM error_log WHERE student_id = ? AND status = 'to_revise'").bind(user.id).first<{ count: number }>();
      const announcements = (await db.prepare('SELECT an.*, c.name as class_name, u.name as author_name FROM announcements an JOIN class_members cm ON cm.class_id = an.class_id JOIN classes c ON c.id = an.class_id JOIN users u ON u.id = an.author_id WHERE cm.student_id = ? ORDER BY an.created_at DESC LIMIT 5').bind(user.id).all()).results;
      const total = Number(stats?.total_submissions || 0);
      return jsonResponse({
        summary: {
          pendingCount: pendingAssignments.length,
          totalSubmissions: total,
          onTimeRate: total > 0 ? Math.round((Number(stats?.on_time_count || 0) / total) * 100) : 100,
          avgScorePct: Number(stats?.avg_pct ?? 0),
          streakDays: computeStreak(allDates),
          errorLogOpen: Number(errCount?.count || 0),
        },
        pendingAssignments,
        recentSubmissions,
        topicAccuracy,
        announcements,
      });
    }

    if (method === 'GET' && pathname === '/api/v1/dashboard/teacher') {
      const user = await requireAuth(db, request, ['teacher', 'admin']);
      const isT = user.role === 'teacher';
      const workload = (isT
        ? await db.prepare(`SELECT c.id, c.name, c.subject, c.section, c.invite_code, c.leaderboard_enabled, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count, (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count, (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count, (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = c.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at DESC`).bind(user.id).all()
        : await db.prepare(`SELECT c.id, c.name, c.subject, c.section, c.invite_code, c.leaderboard_enabled, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count, (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count, (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count, (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = c.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count FROM classes c ORDER BY c.created_at DESC`).all()).results;
      const pendingQueue = (isT
        ? await db.prepare(`SELECT s.id, s.assignment_id, s.status, s.is_late, s.duplicate_flag, s.submitted_at, s.version, u.name as student_name, u.avatar_color, a.title as assignment_title, a.subject, a.topic, a.max_marks, c.name as class_name, (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = s.student_id WHERE s.status IN ('submitted', 'in_review') AND a.teacher_id = ? ORDER BY s.duplicate_flag DESC, s.submitted_at ASC LIMIT 20`).bind(user.id).all()
        : await db.prepare(`SELECT s.id, s.assignment_id, s.status, s.is_late, s.duplicate_flag, s.submitted_at, s.version, u.name as student_name, u.avatar_color, a.title as assignment_title, a.subject, a.topic, a.max_marks, c.name as class_name, (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = s.student_id WHERE s.status IN ('submitted', 'in_review') ORDER BY s.duplicate_flag DESC, s.submitted_at ASC LIMIT 20`).all()).results;
      const openDoubts = (isT
        ? await db.prepare("SELECT dt.id, dt.submission_id, dt.created_at, u.name as student_name, a.title as assignment_title, (SELECT dm.body FROM doubt_messages dm WHERE dm.thread_id = dt.id ORDER BY dm.created_at ASC LIMIT 1) as question FROM doubt_threads dt JOIN submissions s ON s.id = dt.submission_id JOIN assignments a ON a.id = s.assignment_id JOIN users u ON u.id = s.student_id WHERE dt.status = 'open' AND a.teacher_id = ? ORDER BY dt.created_at DESC LIMIT 12").bind(user.id).all()
        : await db.prepare("SELECT dt.id, dt.submission_id, dt.created_at, u.name as student_name, a.title as assignment_title, (SELECT dm.body FROM doubt_messages dm WHERE dm.thread_id = dt.id ORDER BY dm.created_at ASC LIMIT 1) as question FROM doubt_threads dt JOIN submissions s ON s.id = dt.submission_id JOIN assignments a ON a.id = s.assignment_id JOIN users u ON u.id = s.student_id WHERE dt.status = 'open' ORDER BY dt.created_at DESC LIMIT 12").all()).results;
      const topicWeakness = (isT
        ? await db.prepare('SELECT qm.topic, ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct, COUNT(*) as attempts FROM question_marks qm JOIN submissions s ON s.id = qm.submission_id JOIN assignments a ON a.id = s.assignment_id WHERE a.teacher_id = ? GROUP BY qm.topic ORDER BY accuracy_pct ASC').bind(user.id).all()
        : await db.prepare('SELECT qm.topic, ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct, COUNT(*) as attempts FROM question_marks qm JOIN submissions s ON s.id = qm.submission_id JOIN assignments a ON a.id = s.assignment_id GROUP BY qm.topic ORDER BY accuracy_pct ASC').all()).results;
      const totals = await (isT
        ? db.prepare("SELECT SUM(CASE WHEN s.status IN ('submitted', 'in_review') THEN 1 ELSE 0 END) as pending_total, SUM(CASE WHEN s.status IN ('checked', 'resubmit_requested') THEN 1 ELSE 0 END) as checked_total, SUM(CASE WHEN s.duplicate_flag = 1 THEN 1 ELSE 0 END) as duplicate_total FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.teacher_id = ?").bind(user.id)
        : db.prepare("SELECT SUM(CASE WHEN s.status IN ('submitted', 'in_review') THEN 1 ELSE 0 END) as pending_total, SUM(CASE WHEN s.status IN ('checked', 'resubmit_requested') THEN 1 ELSE 0 END) as checked_total, SUM(CASE WHEN s.duplicate_flag = 1 THEN 1 ELSE 0 END) as duplicate_total FROM submissions s JOIN assignments a ON a.id = s.assignment_id")).first<{ pending_total: number | null; checked_total: number | null; duplicate_total: number | null }>();
      return jsonResponse({
        summary: { pendingCopies: Number(totals?.pending_total || 0), checkedCopies: Number(totals?.checked_total || 0), openDoubts: openDoubts.length, duplicateFlags: Number(totals?.duplicate_total || 0) },
        workload,
        pendingQueue,
        openDoubts,
        topicWeakness,
      });
    }

    if (method === 'GET' && pathname === '/api/v1/dashboard/parent') {
      const user = await requireAuth(db, request, ['parent', 'admin']);
      const linked = (await db.prepare('SELECT u.id, u.name, u.email, u.avatar_color FROM parent_student_links psl JOIN users u ON u.id = psl.student_id WHERE psl.parent_id = ?').bind(user.id).all<{ id: string; name: string; email: string; avatar_color: string }>()).results;
      const reports = [];
      for (const student of linked) {
        const assigned = await db.prepare('SELECT COUNT(*) as count FROM assignments a JOIN class_members cm ON cm.class_id = a.class_id WHERE cm.student_id = ?').bind(student.id).first<{ count: number }>();
        const sub = await db.prepare('SELECT COUNT(DISTINCT assignment_id) as count, ROUND(AVG(CASE WHEN a.max_marks > 0 AND s.total_marks IS NOT NULL THEN (s.total_marks / a.max_marks) * 100 END), 1) as avg_pct, SUM(CASE WHEN s.is_late = 0 THEN 1 ELSE 0 END) as on_time, COUNT(*) as total_rows FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.student_id = ?').bind(student.id).first<{ count: number; avg_pct: number | null; on_time: number | null; total_rows: number }>();
        const recentRemarks = (await db.prepare('SELECT s.id, a.title as assignment_title, a.subject, a.topic, a.max_marks, s.total_marks, s.overall_remark, s.checked_at, s.status FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.student_id = ? AND s.checked_at IS NOT NULL ORDER BY s.checked_at DESC LIMIT 8').bind(student.id).all()).results;
        const topics = (await db.prepare('SELECT qm.topic, ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct FROM question_marks qm JOIN submissions s ON s.id = qm.submission_id WHERE s.student_id = ? GROUP BY qm.topic ORDER BY accuracy_pct ASC').bind(student.id).all()).results;
        const ac = Number(assigned?.count || 0);
        const tr = Number(sub?.total_rows || 0);
        reports.push({
          student,
          submissionRate: ac > 0 ? Math.min(100, Math.round((Number(sub?.count || 0) / ac) * 100)) : 0,
          onTimeRate: tr > 0 ? Math.round((Number(sub?.on_time || 0) / tr) * 100) : 100,
          avgScorePct: Number(sub?.avg_pct ?? 0),
          recentRemarks,
          topics,
        });
      }
      return jsonResponse({ reports });
    }

    // ---- ADMIN ----
    if (method === 'GET' && pathname === '/api/v1/admin/overview') {
      await requireAuth(db, request, ['admin']);
      const counts = {
        users: Number((await db.prepare('SELECT COUNT(*) as c FROM users').first<{ c: number }>())?.c || 0),
        classes: Number((await db.prepare('SELECT COUNT(*) as c FROM classes').first<{ c: number }>())?.c || 0),
        assignments: Number((await db.prepare('SELECT COUNT(*) as c FROM assignments').first<{ c: number }>())?.c || 0),
        submissions: Number((await db.prepare('SELECT COUNT(*) as c FROM submissions').first<{ c: number }>())?.c || 0),
        checked: Number((await db.prepare("SELECT COUNT(*) as c FROM submissions WHERE status IN ('checked', 'resubmit_requested')").first<{ c: number }>())?.c || 0),
      };
      const users = (await db.prepare('SELECT id, name, email, role, avatar_color, created_at FROM users ORDER BY created_at DESC').all()).results;
      const classes = (await db.prepare('SELECT c.*, u.name as teacher_name, (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count FROM classes c JOIN users u ON u.id = c.teacher_id ORDER BY c.created_at DESC').all()).results;
      const parentLinks = (await db.prepare('SELECT psl.parent_id, psl.student_id, p.name as parent_name, s.name as student_name FROM parent_student_links psl JOIN users p ON p.id = psl.parent_id JOIN users s ON s.id = psl.student_id').all()).results;
      return jsonResponse({ counts, users, classes, parentLinks });
    }

    if (method === 'POST' && pathname === '/api/v1/admin/parent-links') {
      await requireAuth(db, request, ['admin']);
      const body = await readJson(request);
      await db.prepare('INSERT OR IGNORE INTO parent_student_links (parent_id, student_id, created_at) VALUES (?, ?, ?)').bind(reqStr(body.parentId, 'Parent ID', 1, 80), reqStr(body.studentId, 'Student ID', 1, 80), nowIso()).run();
      return jsonResponse({ ok: true }, 201);
    }

    m = pathname.match(/^\/api\/v1\/admin\/users\/([^/]+)\/role$/);
    if (m && method === 'PATCH') {
      await requireAuth(db, request, ['admin']);
      const role = reqRole((await readJson(request)).role, true);
      const res = await db.prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, m[1]).run();
      if (!res.meta?.changes) throw new HttpError(404, 'User not found.', 'not_found');
      return jsonResponse({ ok: true, role });
    }

    // ---- AUTHORIZED FILE SERVING (R2 or D1 fallback) ----
    m = pathname.match(/^\/api\/v1\/files\/([^/]+)$/);
    if (m && method === 'GET') {
      const user = await requireAuth(db, request);
      const fileId = m[1];
      const file = await db.prepare('SELECT id, storage_key, original_name, mime_type, byte_size FROM files WHERE id = ?').bind(fileId).first<{ id: string; storage_key: string; original_name: string; mime_type: string; byte_size: number }>();
      if (!file) throw new HttpError(404, 'File not found.', 'not_found');

      let ok = user.role === 'admin';
      if (!ok) {
        const sp = await db.prepare('SELECT s.student_id, a.teacher_id FROM submission_pages sp JOIN submissions s ON s.id = sp.submission_id JOIN assignments a ON a.id = s.assignment_id WHERE sp.file_id = ? LIMIT 1').bind(fileId).first<{ student_id: string; teacher_id: string }>();
        if (sp) ok = sp.student_id === user.id || sp.teacher_id === user.id || (user.role === 'parent' && (await isParentOf(db, user.id, sp.student_id)));
      }
      if (!ok) {
        const vn = await db.prepare('SELECT s.student_id, a.teacher_id FROM voice_notes vn JOIN submissions s ON s.id = vn.submission_id JOIN assignments a ON a.id = s.assignment_id WHERE vn.file_id = ? LIMIT 1').bind(fileId).first<{ student_id: string; teacher_id: string }>();
        if (vn) ok = vn.student_id === user.id || vn.teacher_id === user.id || (user.role === 'parent' && (await isParentOf(db, user.id, vn.student_id)));
      }
      if (!ok) {
        const asg = await db.prepare('SELECT id, class_id, teacher_id, due_at, publish_solution, solution_published, attachment_file_id, answer_key_file_id FROM assignments WHERE attachment_file_id = ? OR answer_key_file_id = ? LIMIT 1').bind(fileId, fileId).first<{ id: string; class_id: string; teacher_id: string; due_at: string | null; publish_solution: string; solution_published: number; attachment_file_id: string | null; answer_key_file_id: string | null }>();
        if (asg) {
          if (asg.teacher_id === user.id) ok = true;
          else if (asg.attachment_file_id === fileId) ok = (user.role === 'student' && (await isStudentInClass(db, asg.class_id, user.id))) || user.role === 'parent';
          else if (asg.answer_key_file_id === fileId) ok = await canViewSolution(db, asg, user);
        }
      }
      if (!ok) throw new HttpError(403, 'Access denied to this file.', 'forbidden');

      let bodyBytes: Uint8Array | null = null;
      if (env.UPLOADS) {
        const obj = await env.UPLOADS.get(file.storage_key);
        if (obj) bodyBytes = new Uint8Array(await obj.arrayBuffer());
      }
      if (!bodyBytes) {
        const blob = await db.prepare('SELECT content_b64 FROM file_blobs WHERE storage_key = ?').bind(file.storage_key).first<{ content_b64: string }>();
        if (blob) bodyBytes = base64ToBytes(blob.content_b64);
      }
      if (!bodyBytes) throw new HttpError(404, 'Stored file blob not found.', 'not_found');

      const headers: Record<string, string> = {
        'Content-Type': file.mime_type,
        'Content-Length': String(bodyBytes.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=300',
      };
      if (file.mime_type === 'image/svg+xml') {
        headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
      }
      if (url.searchParams.get('download') === '1' || file.mime_type === 'application/pdf') {
        headers['Content-Disposition'] = `${url.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; filename="${file.original_name.replace(/"/g, '')}"`;
      }
      return new Response(bodyBytes, { status: 200, headers });
    }

    throw new HttpError(404, `API endpoint not found: ${method} ${pathname}`, 'not_found');
  } catch (err) {
    if (err instanceof HttpError) {
      return jsonResponse({ error: err.message, code: err.code }, err.status);
    }
    console.error('[deriv-cf] Unhandled error:', err);
    return jsonResponse({ error: 'Internal server error', code: 'internal_error' }, 500);
  }
}
