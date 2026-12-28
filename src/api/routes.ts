import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.ts';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSession,
  deleteSession,
  extractSessionToken,
  getAuthenticatedUser,
  hashPassword,
  requireAuth,
  verifyPassword,
} from '../lib/auth.ts';
import { HttpError, readJsonBody, sendJson } from '../lib/http.ts';
import { buildPdfFromJpegs } from '../lib/pdf.ts';
import { parseDataUrl, readStoredFile, saveDataUrl } from '../lib/storage.ts';
import {
  isIsoDateString,
  optionalString,
  requireDifficulty,
  requireEmail,
  requireNumber,
  requirePublishMode,
  requireRole,
  requireString,
  validateAnnotations,
  validateRubricQuestions,
} from '../lib/validation.ts';
import type { RubricQuestion, SubmissionStatus, UserPublic, UserRole } from '../types.ts';

const AVATAR_COLORS = ['#1f4e5f', '#2b5944', '#7b3f2f', '#3c4f76', '#6b4c7b', '#8a5a18'];

function nowIso(): string {
  return new Date().toISOString();
}

function generateInviteCode(db: DatabaseSync): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) code += alphabet[bytes[i] % alphabet.length];
    const exists = db.prepare('SELECT 1 FROM classes WHERE invite_code = ?').get(code);
    if (!exists) return code;
  }
  return crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
}

function notifyUser(
  db: DatabaseSync,
  userId: string,
  kind: string,
  title: string,
  body: string,
  linkHash: string,
): void {
  db.prepare(
    `INSERT INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(crypto.randomUUID(), userId, kind, title, body, linkHash, nowIso());
}

function registerStoredFile(
  db: DatabaseSync,
  uploadDir: string,
  dataUrl: string,
  originalName: string,
  uploadedBy: string,
  maxBytes: number,
  allowedPrefixes: string[],
): { id: string; sha256: string; mimeType: string; byteSize: number } {
  const saved = saveDataUrl(uploadDir, dataUrl, maxBytes, allowedPrefixes);
  const id = crypto.randomUUID();
  const cleanName = (originalName || 'upload').replace(/[^\w.\- ()]/g, '_').slice(0, 120);
  db.prepare(
    `INSERT INTO files (id, storage_key, original_name, mime_type, byte_size, sha256, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    saved.storageKey,
    cleanName,
    saved.mimeType,
    saved.byteSize,
    saved.sha256,
    uploadedBy,
    nowIso(),
  );
  return { id, sha256: saved.sha256, mimeType: saved.mimeType, byteSize: saved.byteSize };
}

function isParentOf(db: DatabaseSync, parentId: string, studentId: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM parent_student_links WHERE parent_id = ? AND student_id = ?')
    .get(parentId, studentId);
  return Boolean(row);
}

function isStudentInClass(db: DatabaseSync, classId: string, studentId: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM class_members WHERE class_id = ? AND student_id = ?')
    .get(classId, studentId);
  return Boolean(row);
}

function isTeacherOfClass(db: DatabaseSync, classId: string, teacherId: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM classes WHERE id = ? AND teacher_id = ?')
    .get(classId, teacherId);
  return Boolean(row);
}

function canViewSolution(
  db: DatabaseSync,
  assignment: {
    id: string;
    class_id: string;
    teacher_id: string;
    due_at: string | null;
    publish_solution: string;
    solution_published: number;
  },
  user: UserPublic,
): boolean {
  if (user.role === 'admin' || assignment.teacher_id === user.id) return true;
  if (assignment.solution_published === 1 || assignment.publish_solution === 'always') {
    return true;
  }
  if (
    assignment.publish_solution === 'after_deadline' &&
    assignment.due_at &&
    Date.parse(assignment.due_at) <= Date.now()
  ) {
    return true;
  }
  if (assignment.publish_solution === 'after_check') {
    if (user.role === 'student') {
      const checked = db
        .prepare(
          `SELECT 1 FROM submissions
           WHERE assignment_id = ? AND student_id = ? AND status IN ('checked', 'resubmit_requested')
           LIMIT 1`,
        )
        .get(assignment.id, user.id);
      return Boolean(checked);
    }
    if (user.role === 'parent') {
      const checked = db
        .prepare(
          `SELECT 1 FROM submissions s
           JOIN parent_student_links p ON p.student_id = s.student_id
           WHERE s.assignment_id = ? AND p.parent_id = ? AND s.status IN ('checked', 'resubmit_requested')
           LIMIT 1`,
        )
        .get(assignment.id, user.id);
      return Boolean(checked);
    }
  }
  return false;
}

function parseRubric(rubricJson: string): RubricQuestion[] {
  try {
    const parsed = JSON.parse(rubricJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function computeStudentStreak(isoDates: string[]): number {
  if (isoDates.length === 0) return 0;
  const days = new Set(isoDates.map((d) => d.slice(0, 10)));
  const sorted = [...days].sort().reverse();
  let streak = 0;
  const today = new Date();
  let cursor = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const todayKey = cursor.toISOString().slice(0, 10);
  const yesterday = new Date(cursor.getTime() - 86400000).toISOString().slice(0, 10);

  if (!days.has(todayKey) && !days.has(yesterday)) {
    // Allow showing streak anchored to most recent active week cluster if no submission today
    const mostRecent = sorted[0];
    if (!mostRecent) return 0;
    cursor = new Date(`${mostRecent}T00:00:00Z`);
    const gapDays = Math.floor((Date.now() - cursor.getTime()) / 86400000);
    if (gapDays > 7) return 0;
  } else if (!days.has(todayKey)) {
    cursor = new Date(cursor.getTime() - 86400000);
  }

  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak += 1;
    cursor = new Date(cursor.getTime() - 86400000);
  }
  return streak;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  db: DatabaseSync,
  config: AppConfig,
  url: URL,
): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  const pathname = url.pathname;

  // Health check
  if (method === 'GET' && pathname === '/api/v1/health') {
    sendJson(res, 200, { status: 'ok', service: 'deriv', time: nowIso() });
    return;
  }

  // ---- AUTH ----
  if (method === 'POST' && pathname === '/api/v1/auth/register') {
    const body = await readJsonBody(req, 64 * 1024);
    const name = requireString(body.name, 'Full name', 2, 100);
    const email = requireEmail(body.email);
    const password = requireString(body.password, 'Password', 6, 128);
    const role = requireRole(body.role ?? 'student', false);

    const existing = db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new HttpError(409, 'An account with this email already exists.', 'email_exists');
    }

    const userId = crypto.randomUUID();
    const createdAt = nowIso();
    const avatarColor = AVATAR_COLORS[crypto.randomInt(AVATAR_COLORS.length)];
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, avatar_color, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(userId, name, email, hashPassword(password), role, avatarColor, createdAt);

    const { token } = createSession(db, userId, config.sessionTtlHours);
    const user: UserPublic = { id: userId, name, email, role, avatarColor, createdAt };
    sendJson(
      res,
      201,
      { user, token },
      { 'Set-Cookie': buildSessionCookie(token, config.sessionTtlHours) },
    );
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/auth/login') {
    const body = await readJsonBody(req, 64 * 1024);
    const email = requireEmail(body.email);
    const password = requireString(body.password, 'Password', 1, 128);

    const row = db
      .prepare(
        `SELECT id, name, email, password_hash, role, avatar_color, created_at
         FROM users WHERE email = ?`,
      )
      .get(email) as
      | {
          id: string;
          name: string;
          email: string;
          password_hash: string;
          role: UserRole;
          avatar_color: string;
          created_at: string;
        }
      | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new HttpError(401, 'Invalid email or password.', 'invalid_credentials');
    }

    const { token } = createSession(db, row.id, config.sessionTtlHours);
    const user: UserPublic = {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      avatarColor: row.avatar_color,
      createdAt: row.created_at,
    };
    sendJson(
      res,
      200,
      { user, token },
      { 'Set-Cookie': buildSessionCookie(token, config.sessionTtlHours) },
    );
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/auth/logout') {
    const token = extractSessionToken(req);
    if (token) deleteSession(db, token);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie() });
    return;
  }

  if (method === 'GET' && pathname === '/api/v1/auth/me') {
    const user = getAuthenticatedUser(db, req);
    if (!user) {
      sendJson(res, 200, { user: null });
      return;
    }
    const unread = db
      .prepare('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { count: number };
    sendJson(res, 200, { user, unreadNotifications: unread.count });
    return;
  }

  // ---- NOTIFICATIONS ----
  if (method === 'GET' && pathname === '/api/v1/notifications') {
    const user = requireAuth(db, req);
    const rows = db
      .prepare(
        `SELECT id, kind, title, body, link_hash, is_read, created_at
         FROM notifications WHERE user_id = ?
         ORDER BY created_at DESC LIMIT 40`,
      )
      .all(user.id);
    sendJson(res, 200, { notifications: rows });
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/notifications/read-all') {
    const user = requireAuth(db, req);
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(user.id);
    sendJson(res, 200, { ok: true });
    return;
  }

  let match = pathname.match(/^\/api\/v1\/notifications\/([^/]+)\/read$/);
  if (method === 'POST' && match) {
    const user = requireAuth(db, req);
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(
      match[1],
      user.id,
    );
    sendJson(res, 200, { ok: true });
    return;
  }

  // ---- CLASSES ----
  if (method === 'GET' && pathname === '/api/v1/classes') {
    const user = requireAuth(db, req);
    let rows: unknown[] = [];
    if (user.role === 'teacher') {
      rows = db
        .prepare(
          `SELECT c.*, u.name as teacher_name,
             (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count,
             (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count,
             (SELECT COUNT(*) FROM submissions s JOIN assignments a2 ON a2.id = s.assignment_id
              WHERE a2.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count
           FROM classes c
           JOIN users u ON u.id = c.teacher_id
           WHERE c.teacher_id = ?
           ORDER BY c.created_at DESC`,
        )
        .all(user.id);
    } else if (user.role === 'student') {
      rows = db
        .prepare(
          `SELECT c.*, u.name as teacher_name,
             (SELECT COUNT(*) FROM class_members cm2 WHERE cm2.class_id = c.id) as student_count,
             (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count
           FROM class_members cm
           JOIN classes c ON c.id = cm.class_id
           JOIN users u ON u.id = c.teacher_id
           WHERE cm.student_id = ?
           ORDER BY c.created_at DESC`,
        )
        .all(user.id);
    } else if (user.role === 'parent') {
      rows = db
        .prepare(
          `SELECT DISTINCT c.*, u.name as teacher_name,
             (SELECT COUNT(*) FROM class_members cm2 WHERE cm2.class_id = c.id) as student_count,
             (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count
           FROM parent_student_links psl
           JOIN class_members cm ON cm.student_id = psl.student_id
           JOIN classes c ON c.id = cm.class_id
           JOIN users u ON u.id = c.teacher_id
           WHERE psl.parent_id = ?
           ORDER BY c.created_at DESC`,
        )
        .all(user.id);
    } else {
      rows = db
        .prepare(
          `SELECT c.*, u.name as teacher_name,
             (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count,
             (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count,
             (SELECT COUNT(*) FROM submissions s JOIN assignments a2 ON a2.id = s.assignment_id
              WHERE a2.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count
           FROM classes c
           JOIN users u ON u.id = c.teacher_id
           ORDER BY c.created_at DESC`,
        )
        .all();
    }
    sendJson(res, 200, { classes: rows });
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/classes') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const body = await readJsonBody(req, 64 * 1024);
    const name = requireString(body.name, 'Class name', 2, 120);
    const subject = requireString(body.subject, 'Subject', 2, 80);
    const section = optionalString(body.section, 'Section / Batch', 60);
    const academicYear = optionalString(body.academicYear, 'Academic year', 30) || '2026-27';
    const leaderboardEnabled = body.leaderboardEnabled ? 1 : 0;
    const id = crypto.randomUUID();
    const inviteCode = generateInviteCode(db);
    const createdAt = nowIso();

    db.prepare(
      `INSERT INTO classes (id, name, subject, section, academic_year, invite_code, teacher_id, leaderboard_enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, name, subject, section, academicYear, inviteCode, user.id, leaderboardEnabled, createdAt);

    const created = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
    sendJson(res, 201, { class: created });
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/classes/join') {
    const user = requireAuth(db, req, ['student']);
    const body = await readJsonBody(req, 32 * 1024);
    const code = requireString(body.inviteCode, 'Invite code', 4, 12).toUpperCase();
    const cls = db
      .prepare('SELECT * FROM classes WHERE invite_code = ?')
      .get(code) as { id: string; name: string; teacher_id: string } | undefined;
    if (!cls) {
      throw new HttpError(404, 'No class found with that invite code.', 'not_found');
    }
    const already = isStudentInClass(db, cls.id, user.id);
    if (!already) {
      db.prepare(
        'INSERT INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)',
      ).run(cls.id, user.id, nowIso());
      notifyUser(
        db,
        cls.teacher_id,
        'class_join',
        'New student joined',
        `${user.name} joined ${cls.name}`,
        `#/classes/${cls.id}`,
      );
    }
    sendJson(res, 200, { class: cls, alreadyEnrolled: already });
    return;
  }

  match = pathname.match(/^\/api\/v1\/classes\/([^/]+)$/);
  if (match && method === 'GET') {
    const user = requireAuth(db, req);
    const classId = match[1];
    const cls = db
      .prepare(
        `SELECT c.*, u.name as teacher_name, u.email as teacher_email
         FROM classes c JOIN users u ON u.id = c.teacher_id
         WHERE c.id = ?`,
      )
      .get(classId) as
      | { id: string; teacher_id: string; leaderboard_enabled: number; [k: string]: unknown }
      | undefined;
    if (!cls) throw new HttpError(404, 'Class not found.', 'not_found');

    const allowed =
      user.role === 'admin' ||
      cls.teacher_id === user.id ||
      (user.role === 'student' && isStudentInClass(db, classId, user.id)) ||
      (user.role === 'parent' &&
        Boolean(
          db
            .prepare(
              `SELECT 1 FROM parent_student_links p
               JOIN class_members cm ON cm.student_id = p.student_id
               WHERE p.parent_id = ? AND cm.class_id = ? LIMIT 1`,
            )
            .get(user.id, classId),
        ));
    if (!allowed) throw new HttpError(403, 'Access denied to this class.', 'forbidden');

    const roster = db
      .prepare(
        `SELECT u.id, u.name, u.email, u.avatar_color, cm.joined_at,
           (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
            WHERE a.class_id = ? AND s.student_id = u.id) as submission_count,
           (SELECT ROUND(AVG(CASE WHEN a.max_marks > 0 THEN (s.total_marks / a.max_marks) * 100 END), 1)
            FROM submissions s JOIN assignments a ON a.id = s.assignment_id
            WHERE a.class_id = ? AND s.student_id = u.id AND s.total_marks IS NOT NULL) as avg_pct
         FROM class_members cm
         JOIN users u ON u.id = cm.student_id
         WHERE cm.class_id = ?
         ORDER BY u.name ASC`,
      )
      .all(classId, classId, classId);

    const announcements = db
      .prepare(
        `SELECT an.*, u.name as author_name
         FROM announcements an JOIN users u ON u.id = an.author_id
         WHERE an.class_id = ?
         ORDER BY an.created_at DESC LIMIT 20`,
      )
      .all(classId);

    const assignments = db
      .prepare(
        `SELECT a.id, a.title, a.subject, a.topic, a.difficulty, a.max_marks, a.due_at, a.release_at, a.created_at,
           (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count,
           (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted', 'in_review')) as pending_count,
           (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count
         FROM assignments a
         WHERE a.class_id = ?
         ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
      )
      .all(classId) as Array<Record<string, unknown>>;

    const visibleAssignments =
      user.role === 'student'
        ? assignments.filter(
            (a) => !a.release_at || Date.parse(String(a.release_at)) <= Date.now(),
          )
        : assignments;

    let leaderboard: unknown[] = [];
    if (cls.leaderboard_enabled === 1) {
      leaderboard = db
        .prepare(
          `SELECT u.id, u.name, u.avatar_color,
             SUM(CASE WHEN s.id IS NOT NULL THEN 10 ELSE 0 END) +
             SUM(CASE WHEN s.is_late = 0 AND s.id IS NOT NULL THEN 5 ELSE 0 END) +
             COALESCE(ROUND(SUM(CASE WHEN a.max_marks > 0 AND s.total_marks IS NOT NULL THEN (s.total_marks / a.max_marks) * 15 ELSE 0 END)), 0) as points,
             COUNT(DISTINCT s.assignment_id) as completed_count
           FROM class_members cm
           JOIN users u ON u.id = cm.student_id
           LEFT JOIN assignments a ON a.class_id = cm.class_id
           LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = u.id
           WHERE cm.class_id = ?
           GROUP BY u.id
           ORDER BY points DESC, u.name ASC`,
        )
        .all(classId);
    }

    sendJson(res, 200, {
      class: cls,
      roster: user.role === 'student' ? roster.map((r) => {
        const row = r as Record<string, unknown>;
        return { id: row.id, name: row.name, avatar_color: row.avatar_color };
      }) : roster,
      announcements,
      assignments: visibleAssignments,
      leaderboard,
    });
    return;
  }

  if (match && method === 'PATCH') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const classId = match[1];
    if (user.role === 'teacher' && !isTeacherOfClass(db, classId, user.id)) {
      throw new HttpError(403, 'You can only edit your own classes.', 'forbidden');
    }
    const body = await readJsonBody(req, 32 * 1024);
    const existing = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId) as
      | { name: string; subject: string; section: string; leaderboard_enabled: number }
      | undefined;
    if (!existing) throw new HttpError(404, 'Class not found.', 'not_found');

    const name = body.name !== undefined ? requireString(body.name, 'Class name', 2, 120) : existing.name;
    const subject = body.subject !== undefined ? requireString(body.subject, 'Subject', 2, 80) : existing.subject;
    const section = body.section !== undefined ? optionalString(body.section, 'Section', 60) : existing.section;
    const leaderboardEnabled =
      body.leaderboardEnabled !== undefined
        ? body.leaderboardEnabled
          ? 1
          : 0
        : existing.leaderboard_enabled;

    db.prepare(
      'UPDATE classes SET name = ?, subject = ?, section = ?, leaderboard_enabled = ? WHERE id = ?',
    ).run(name, subject, section, leaderboardEnabled, classId);

    const updated = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
    sendJson(res, 200, { class: updated });
    return;
  }

  match = pathname.match(/^\/api\/v1\/classes\/([^/]+)\/members\/([^/]+)$/);
  if (match && method === 'DELETE') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const [, classId, studentId] = match;
    if (user.role === 'teacher' && !isTeacherOfClass(db, classId, user.id)) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }
    db.prepare('DELETE FROM class_members WHERE class_id = ? AND student_id = ?').run(
      classId,
      studentId,
    );
    sendJson(res, 200, { ok: true });
    return;
  }

  match = pathname.match(/^\/api\/v1\/classes\/([^/]+)\/announcements$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const classId = match[1];
    if (user.role === 'teacher' && !isTeacherOfClass(db, classId, user.id)) {
      throw new HttpError(403, 'You can only post to your own classes.', 'forbidden');
    }
    const body = await readJsonBody(req, 64 * 1024);
    const title = requireString(body.title, 'Title', 2, 140);
    const content = requireString(body.body, 'Message', 2, 2000);
    const id = crypto.randomUUID();
    const createdAt = nowIso();
    db.prepare(
      'INSERT INTO announcements (id, class_id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, classId, user.id, title, content, createdAt);

    const members = db
      .prepare('SELECT student_id FROM class_members WHERE class_id = ?')
      .all(classId) as Array<{ student_id: string }>;
    for (const m of members) {
      notifyUser(db, m.student_id, 'announcement', `Announcement: ${title}`, content.slice(0, 120), `#/classes/${classId}`);
    }
    sendJson(res, 201, { announcement: { id, class_id: classId, author_id: user.id, author_name: user.name, title, body: content, created_at: createdAt } });
    return;
  }

  // ---- ASSIGNMENTS ----
  if (method === 'GET' && pathname === '/api/v1/assignments') {
    const user = requireAuth(db, req);
    const classFilter = url.searchParams.get('classId');
    let rows: Array<Record<string, unknown>> = [];

    if (user.role === 'teacher') {
      rows = db
        .prepare(
          `SELECT a.*, c.name as class_name, c.section as class_section,
             (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = a.class_id) as class_size,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('submitted', 'in_review')) as pending_count,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count
           FROM assignments a JOIN classes c ON c.id = a.class_id
           WHERE a.teacher_id = ? ${classFilter ? 'AND a.class_id = ?' : ''}
           ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
        )
        .all(...(classFilter ? [user.id, classFilter] : [user.id])) as Array<Record<string, unknown>>;
    } else if (user.role === 'student') {
      rows = db
        .prepare(
          `SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name,
             (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?
              ORDER BY s.version DESC LIMIT 1) as my_submission_id,
             (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?
              ORDER BY s.version DESC LIMIT 1) as my_submission_status,
             (SELECT s.total_marks FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?
              ORDER BY s.version DESC LIMIT 1) as my_total_marks,
             (SELECT s.is_late FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?
              ORDER BY s.version DESC LIMIT 1) as my_is_late
           FROM class_members cm
           JOIN assignments a ON a.class_id = cm.class_id
           JOIN classes c ON c.id = a.class_id
           JOIN users u ON u.id = a.teacher_id
           WHERE cm.student_id = ? ${classFilter ? 'AND a.class_id = ?' : ''}
           ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
        )
        .all(
          ...(classFilter
            ? [user.id, user.id, user.id, user.id, user.id, classFilter]
            : [user.id, user.id, user.id, user.id, user.id]),
        ) as Array<Record<string, unknown>>;

      rows = rows.filter((a) => !a.release_at || Date.parse(String(a.release_at)) <= Date.now());
    } else {
      rows = db
        .prepare(
          `SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) as submission_count,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count
           FROM assignments a
           JOIN classes c ON c.id = a.class_id
           JOIN users u ON u.id = a.teacher_id
           ${classFilter ? 'WHERE a.class_id = ?' : ''}
           ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
        )
        .all(...(classFilter ? [classFilter] : [])) as Array<Record<string, unknown>>;
    }

    sendJson(res, 200, {
      assignments: rows.map((r) => ({
        ...r,
        answer_key_text:
          user.role === 'student' || user.role === 'parent' ? undefined : r.answer_key_text,
        rubric: parseRubric(String(r.rubric_json || '[]')),
      })),
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/assignments') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const body = await readJsonBody(req, config.maxUploadBytes * 2);
    const classId = requireString(body.classId, 'Class', 1, 80);
    const cls = db
      .prepare('SELECT id, name, teacher_id FROM classes WHERE id = ?')
      .get(classId) as { id: string; name: string; teacher_id: string } | undefined;
    if (!cls) throw new HttpError(404, 'Class not found.', 'not_found');
    if (user.role === 'teacher' && cls.teacher_id !== user.id) {
      throw new HttpError(403, 'You can only create assignments in your own classes.', 'forbidden');
    }

    const title = requireString(body.title, 'Title', 2, 160);
    const description = optionalString(body.description, 'Description', 4000);
    const subject = requireString(body.subject, 'Subject', 2, 80);
    const topic = requireString(body.topic, 'Topic', 2, 120);
    const difficulty = requireDifficulty(body.difficulty);
    const rubric = validateRubricQuestions(body.rubric);
    const maxMarks = rubric.reduce((sum, q) => sum + q.maxMarks, 0);
    const answerKeyText = optionalString(body.answerKeyText, 'Answer key', 8000);
    const releaseAt = isIsoDateString(body.releaseAt);
    const dueAt = isIsoDateString(body.dueAt);
    const allowLate = body.allowLate === false ? 0 : 1;
    const allowResubmission = body.allowResubmission === false ? 0 : 1;
    const publishSolution = requirePublishMode(body.publishSolution);

    let answerKeyFileId: string | null = null;
    if (typeof body.answerKeyDataUrl === 'string' && body.answerKeyDataUrl.length > 0) {
      const stored = registerStoredFile(
        db,
        config.uploadDir,
        body.answerKeyDataUrl,
        optionalString(body.answerKeyFileName, 'Answer key file', 120) || 'answer-key',
        user.id,
        config.maxUploadBytes,
        ['image/', 'application/pdf'],
      );
      answerKeyFileId = stored.id;
    }

    let attachmentFileId: string | null = null;
    if (typeof body.attachmentDataUrl === 'string' && body.attachmentDataUrl.length > 0) {
      const stored = registerStoredFile(
        db,
        config.uploadDir,
        body.attachmentDataUrl,
        optionalString(body.attachmentFileName, 'Worksheet file', 120) || 'worksheet',
        user.id,
        config.maxUploadBytes,
        ['image/', 'application/pdf'],
      );
      attachmentFileId = stored.id;
    }

    const id = crypto.randomUUID();
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO assignments (
        id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks,
        rubric_json, answer_key_text, answer_key_file_id, attachment_file_id, release_at,
        due_at, allow_late, allow_resubmission, publish_solution, solution_published, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      classId,
      cls.teacher_id,
      title,
      description,
      subject,
      topic,
      difficulty,
      maxMarks,
      JSON.stringify(rubric),
      answerKeyText,
      answerKeyFileId,
      attachmentFileId,
      releaseAt,
      dueAt,
      allowLate,
      allowResubmission,
      publishSolution,
      publishSolution === 'always' ? 1 : 0,
      createdAt,
    );

    const students = db
      .prepare('SELECT student_id FROM class_members WHERE class_id = ?')
      .all(classId) as Array<{ student_id: string }>;
    if (!releaseAt || Date.parse(releaseAt) <= Date.now()) {
      for (const s of students) {
        notifyUser(
          db,
          s.student_id,
          'new_assignment',
          `New assignment: ${title}`,
          `${subject} · ${topic}${dueAt ? ` · Due ${new Date(dueAt).toLocaleDateString()}` : ''}`,
          `#/assignments/${id}`,
        );
      }
    }

    sendJson(res, 201, {
      assignment: {
        id,
        class_id: classId,
        title,
        subject,
        topic,
        difficulty,
        max_marks: maxMarks,
        rubric,
        due_at: dueAt,
        created_at: createdAt,
      },
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/assignments\/([^/]+)$/);
  if (match && method === 'GET') {
    const user = requireAuth(db, req);
    const assignmentId = match[1];
    const row = db
      .prepare(
        `SELECT a.*, c.name as class_name, c.section as class_section, u.name as teacher_name
         FROM assignments a
         JOIN classes c ON c.id = a.class_id
         JOIN users u ON u.id = a.teacher_id
         WHERE a.id = ?`,
      )
      .get(assignmentId) as
      | {
          id: string;
          class_id: string;
          teacher_id: string;
          due_at: string | null;
          release_at: string | null;
          publish_solution: string;
          solution_published: number;
          rubric_json: string;
          answer_key_text: string;
          answer_key_file_id: string | null;
          [k: string]: unknown;
        }
      | undefined;
    if (!row) throw new HttpError(404, 'Assignment not found.', 'not_found');

    const allowed =
      user.role === 'admin' ||
      row.teacher_id === user.id ||
      (user.role === 'student' && isStudentInClass(db, row.class_id, user.id)) ||
      (user.role === 'parent' &&
        Boolean(
          db
            .prepare(
              `SELECT 1 FROM parent_student_links p JOIN class_members cm ON cm.student_id = p.student_id
               WHERE p.parent_id = ? AND cm.class_id = ? LIMIT 1`,
            )
            .get(user.id, row.class_id),
        ));
    if (!allowed) throw new HttpError(403, 'Access denied to this assignment.', 'forbidden');

    if (user.role === 'student' && row.release_at && Date.parse(row.release_at) > Date.now()) {
      throw new HttpError(403, 'This assignment has not been released yet.', 'not_released');
    }

    const showSolution = canViewSolution(db, row, user);
    let submissions: unknown[] = [];
    if (user.role === 'teacher' || user.role === 'admin') {
      submissions = db
        .prepare(
          `SELECT s.*, u.name as student_name, u.email as student_email, u.avatar_color,
             (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count,
             (SELECT COUNT(*) FROM doubt_threads dt WHERE dt.submission_id = s.id AND dt.status = 'open') as open_doubts
           FROM submissions s
           JOIN users u ON u.id = s.student_id
           WHERE s.assignment_id = ?
           ORDER BY CASE s.status WHEN 'submitted' THEN 0 WHEN 'in_review' THEN 1 WHEN 'resubmit_requested' THEN 2 ELSE 3 END, s.submitted_at ASC`,
        )
        .all(assignmentId);
    } else if (user.role === 'student') {
      submissions = db
        .prepare(
          `SELECT s.*,
             (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count,
             (SELECT COUNT(*) FROM doubt_threads dt WHERE dt.submission_id = s.id AND dt.status = 'open') as open_doubts
           FROM submissions s
           WHERE s.assignment_id = ? AND s.student_id = ?
           ORDER BY s.version DESC`,
        )
        .all(assignmentId, user.id);
    } else if (user.role === 'parent') {
      submissions = db
        .prepare(
          `SELECT s.*, u.name as student_name,
             (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count
           FROM submissions s
           JOIN parent_student_links p ON p.student_id = s.student_id
           JOIN users u ON u.id = s.student_id
           WHERE s.assignment_id = ? AND p.parent_id = ?
           ORDER BY s.version DESC`,
        )
        .all(assignmentId, user.id);
    }

    sendJson(res, 200, {
      assignment: {
        ...row,
        rubric: parseRubric(row.rubric_json),
        solutionVisible: showSolution,
        answer_key_text: showSolution ? row.answer_key_text : '',
        answer_key_file_id: showSolution ? row.answer_key_file_id : null,
      },
      submissions,
    });
    return;
  }

  if (match && method === 'PATCH') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const assignmentId = match[1];
    const row = db
      .prepare('SELECT id, teacher_id, class_id, title, solution_published, due_at, allow_late FROM assignments WHERE id = ?')
      .get(assignmentId) as
      | {
          id: string;
          teacher_id: string;
          class_id: string;
          title: string;
          solution_published: number;
          due_at: string | null;
          allow_late: number;
        }
      | undefined;
    if (!row) throw new HttpError(404, 'Assignment not found.', 'not_found');
    if (user.role === 'teacher' && row.teacher_id !== user.id) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }
    const body = await readJsonBody(req, 64 * 1024);
    const solutionPublished =
      body.solutionPublished !== undefined ? (body.solutionPublished ? 1 : 0) : row.solution_published;
    const dueAt = body.dueAt !== undefined ? isIsoDateString(body.dueAt) : row.due_at;
    const allowLate = body.allowLate !== undefined ? (body.allowLate ? 1 : 0) : row.allow_late;

    db.prepare(
      'UPDATE assignments SET solution_published = ?, due_at = ?, allow_late = ? WHERE id = ?',
    ).run(solutionPublished, dueAt, allowLate, assignmentId);

    if (solutionPublished === 1 && row.solution_published === 0) {
      const students = db
        .prepare('SELECT student_id FROM class_members WHERE class_id = ?')
        .all(row.class_id) as Array<{ student_id: string }>;
      for (const s of students) {
        notifyUser(
          db,
          s.student_id,
          'solution_published',
          `Model solution released`,
          `Reference solution is now available for "${row.title}"`,
          `#/assignments/${assignmentId}`,
        );
      }
    }

    sendJson(res, 200, { ok: true, solutionPublished: Boolean(solutionPublished), dueAt, allowLate: Boolean(allowLate) });
    return;
  }

  // ---- SUBMISSIONS ----
  match = pathname.match(/^\/api\/v1\/assignments\/([^/]+)\/submissions$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req, ['student']);
    const assignmentId = match[1];
    const assignment = db
      .prepare('SELECT * FROM assignments WHERE id = ?')
      .get(assignmentId) as
      | {
          id: string;
          class_id: string;
          teacher_id: string;
          title: string;
          due_at: string | null;
          allow_late: number;
          allow_resubmission: number;
          release_at: string | null;
        }
      | undefined;
    if (!assignment) throw new HttpError(404, 'Assignment not found.', 'not_found');
    if (!isStudentInClass(db, assignment.class_id, user.id)) {
      throw new HttpError(403, 'Join this class before submitting.', 'forbidden');
    }
    if (assignment.release_at && Date.parse(assignment.release_at) > Date.now()) {
      throw new HttpError(403, 'This assignment is not open yet.', 'not_released');
    }

    const isLate = assignment.due_at && Date.now() > Date.parse(assignment.due_at) ? 1 : 0;
    if (isLate && assignment.allow_late === 0) {
      throw new HttpError(403, 'Late submissions are closed for this assignment.', 'deadline_passed');
    }

    const body = await readJsonBody(req, config.maxUploadBytes * 4);
    const pages = Array.isArray(body.pages) ? body.pages : [];
    if (pages.length === 0) {
      throw new HttpError(400, 'Please upload at least one page.', 'validation_error');
    }
    if (pages.length > 20) {
      throw new HttpError(400, 'Maximum 20 pages per submission.', 'validation_error');
    }
    const studentNote = optionalString(body.studentNote, 'Note', 1000);

    const prev = db
      .prepare(
        `SELECT id, version FROM submissions WHERE assignment_id = ? AND student_id = ?
         ORDER BY version DESC LIMIT 1`,
      )
      .get(assignmentId, user.id) as { id: string; version: number } | undefined;

    if (prev && assignment.allow_resubmission === 0) {
      throw new HttpError(409, 'Re-submissions are disabled for this assignment.', 'resubmit_disabled');
    }

    const submissionId = crypto.randomUUID();
    const version = prev ? prev.version + 1 : 1;
    const submittedAt = nowIso();

    db.prepare(
      `INSERT INTO submissions (
        id, assignment_id, student_id, version, previous_submission_id,
        status, is_late, student_note, submitted_at
      ) VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?, ?)`,
    ).run(submissionId, assignmentId, user.id, version, prev ? prev.id : null, isLate, studentNote, submittedAt);

    let duplicateFlag = 0;
    let duplicateMatches: string[] = [];

    for (let i = 0; i < pages.length; i++) {
      const p = (pages[i] || {}) as Record<string, unknown>;
      if (typeof p.dataUrl !== 'string') {
        throw new HttpError(400, `Page ${i + 1} is missing image/PDF data.`, 'validation_error');
      }
      const stored = registerStoredFile(
        db,
        config.uploadDir,
        p.dataUrl,
        optionalString(p.name, 'Filename', 120) || `page-${i + 1}`,
        user.id,
        config.maxUploadBytes,
        ['image/', 'application/pdf'],
      );
      db.prepare(
        `INSERT INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at)
         VALUES (?, ?, ?, ?, '[]', ?, ?)`,
      ).run(crypto.randomUUID(), submissionId, i + 1, stored.id, stored.sha256, submittedAt);

      // Duplicate / copy detection across other students on the same assignment
      const matchDup = db
        .prepare(
          `SELECT DISTINCT u.name as student_name, s.id as other_sub_id
           FROM submission_pages sp
           JOIN submissions s ON s.id = sp.submission_id
           JOIN users u ON u.id = s.student_id
           WHERE s.assignment_id = ? AND s.student_id != ? AND sp.sha256 = ?`,
        )
        .all(assignmentId, user.id, stored.sha256) as Array<{ student_name: string; other_sub_id: string }>;

      if (matchDup.length > 0) {
        duplicateFlag = 1;
        for (const m of matchDup) {
          if (!duplicateMatches.includes(m.student_name)) duplicateMatches.push(m.student_name);
          db.prepare(
            `UPDATE submissions SET duplicate_flag = 1,
               duplicate_note = CASE WHEN duplicate_note = '' THEN ? ELSE duplicate_note END
             WHERE id = ?`,
          ).run(`Exact page match detected with ${user.name}`, m.other_sub_id);
        }
      }
    }

    if (duplicateFlag === 1) {
      db.prepare(
        'UPDATE submissions SET duplicate_flag = 1, duplicate_note = ? WHERE id = ?',
      ).run(`Exact page match detected with ${duplicateMatches.join(', ')}`, submissionId);
    }

    notifyUser(
      db,
      assignment.teacher_id,
      'new_submission',
      `${prev ? 'Re-submission' : 'New submission'}: ${assignment.title}`,
      `${user.name} submitted ${pages.length} page${pages.length > 1 ? 's' : ''}${isLate ? ' (Late)' : ''}${duplicateFlag ? ' · Duplicate flagged' : ''}`,
      `#/check/${submissionId}`,
    );

    sendJson(res, 201, {
      submission: {
        id: submissionId,
        assignmentId,
        version,
        status: 'submitted',
        isLate: Boolean(isLate),
        duplicateFlag: Boolean(duplicateFlag),
        submittedAt,
      },
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)$/);
  if (match && method === 'GET') {
    const user = requireAuth(db, req);
    const submissionId = match[1];
    const sub = db
      .prepare(
        `SELECT s.*, a.title as assignment_title, a.description as assignment_description,
           a.subject, a.topic, a.difficulty, a.max_marks, a.rubric_json, a.answer_key_text,
           a.answer_key_file_id, a.attachment_file_id, a.due_at, a.publish_solution,
           a.solution_published, a.teacher_id, a.class_id, a.allow_resubmission,
           c.name as class_name, c.section as class_section,
           u.name as student_name, u.email as student_email, u.avatar_color as student_avatar_color
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         JOIN classes c ON c.id = a.class_id
         JOIN users u ON u.id = s.student_id
         WHERE s.id = ?`,
      )
      .get(submissionId) as Record<string, unknown> | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');

    const allowed =
      user.role === 'admin' ||
      sub.teacher_id === user.id ||
      sub.student_id === user.id ||
      (user.role === 'parent' && isParentOf(db, user.id, String(sub.student_id)));
    if (!allowed) throw new HttpError(403, 'Access denied to this submission.', 'forbidden');

    const pages = (
      db
        .prepare(
          `SELECT sp.id, sp.page_number, sp.file_id, sp.annotations_json, sp.sha256,
             f.mime_type, f.original_name, f.byte_size
           FROM submission_pages sp
           JOIN files f ON f.id = sp.file_id
           WHERE sp.submission_id = ?
           ORDER BY sp.page_number ASC`,
        )
        .all(submissionId) as Array<Record<string, unknown>>
    ).map((p) => ({
      ...p,
      annotations: safeParseJson(String(p.annotations_json || '[]'), []),
    }));

    const questionMarks = db
      .prepare('SELECT * FROM question_marks WHERE submission_id = ? ORDER BY question_id ASC')
      .all(submissionId);

    const voiceNotes = db
      .prepare(
        `SELECT vn.*, u.name as author_name, f.mime_type
         FROM voice_notes vn
         JOIN users u ON u.id = vn.author_id
         JOIN files f ON f.id = vn.file_id
         WHERE vn.submission_id = ?
         ORDER BY vn.created_at ASC`,
      )
      .all(submissionId);

    const rawThreads = db
      .prepare(
        `SELECT dt.*, u.name as creator_name
         FROM doubt_threads dt JOIN users u ON u.id = dt.created_by
         WHERE dt.submission_id = ?
         ORDER BY dt.created_at ASC`,
      )
      .all(submissionId) as Array<Record<string, unknown>>;

    const doubts = rawThreads.map((t) => ({
      ...t,
      messages: db
        .prepare(
          `SELECT dm.*, u.name as author_name, u.role as author_role, u.avatar_color
           FROM doubt_messages dm JOIN users u ON u.id = dm.author_id
           WHERE dm.thread_id = ?
           ORDER BY dm.created_at ASC`,
        )
        .all(String(t.id)),
    }));

    const showSolution = canViewSolution(
      db,
      {
        id: String(sub.assignment_id),
        class_id: String(sub.class_id),
        teacher_id: String(sub.teacher_id),
        due_at: sub.due_at ? String(sub.due_at) : null,
        publish_solution: String(sub.publish_solution),
        solution_published: Number(sub.solution_published),
      },
      user,
    );

    let queueIds: Array<{ id: string; student_name: string; status: string }> = [];
    if (user.role === 'teacher' || user.role === 'admin') {
      queueIds = db
        .prepare(
          `SELECT s.id, u.name as student_name, s.status
           FROM submissions s JOIN users u ON u.id = s.student_id
           WHERE s.assignment_id = ?
           ORDER BY CASE s.status WHEN 'submitted' THEN 0 WHEN 'in_review' THEN 1 WHEN 'resubmit_requested' THEN 2 ELSE 3 END, s.submitted_at ASC`,
        )
        .all(String(sub.assignment_id)) as Array<{ id: string; student_name: string; status: string }>;
    }

    sendJson(res, 200, {
      submission: {
        ...sub,
        rubric: parseRubric(String(sub.rubric_json || '[]')),
        solutionVisible: showSolution,
        answer_key_text: showSolution ? sub.answer_key_text : '',
        answer_key_file_id: showSolution ? sub.answer_key_file_id : null,
        duplicate_flag:
          user.role === 'student' || user.role === 'parent' ? 0 : sub.duplicate_flag,
        duplicate_note:
          user.role === 'student' || user.role === 'parent' ? '' : sub.duplicate_note,
      },
      pages,
      questionMarks,
      voiceNotes,
      doubts,
      queue: queueIds,
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/pages\/([^/]+)\/annotations$/);
  if (match && method === 'PUT') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const [, submissionId, pageId] = match;
    const sub = db
      .prepare(
        `SELECT s.id, s.status, a.teacher_id FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         WHERE s.id = ?`,
      )
      .get(submissionId) as { id: string; status: string; teacher_id: string } | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
    if (user.role === 'teacher' && sub.teacher_id !== user.id) {
      throw new HttpError(403, 'You can only annotate submissions in your classes.', 'forbidden');
    }

    const page = db
      .prepare('SELECT id FROM submission_pages WHERE id = ? AND submission_id = ?')
      .get(pageId, submissionId);
    if (!page) throw new HttpError(404, 'Submission page not found.', 'not_found');

    const body = await readJsonBody(req, 5 * 1024 * 1024);
    const annotations = validateAnnotations(body.annotations);
    db.prepare('UPDATE submission_pages SET annotations_json = ? WHERE id = ?').run(
      JSON.stringify(annotations),
      pageId,
    );
    if (sub.status === 'submitted') {
      db.prepare("UPDATE submissions SET status = 'in_review' WHERE id = ?").run(submissionId);
    }
    sendJson(res, 200, { ok: true, count: annotations.length });
    return;
  }

  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/grade$/);
  if (match && method === 'PUT') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const submissionId = match[1];
    const sub = db
      .prepare(
        `SELECT s.id, s.student_id, s.assignment_id, a.teacher_id, a.title, a.subject, a.topic, a.rubric_json, a.max_marks
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE s.id = ?`,
      )
      .get(submissionId) as
      | {
          id: string;
          student_id: string;
          assignment_id: string;
          teacher_id: string;
          title: string;
          subject: string;
          topic: string;
          rubric_json: string;
          max_marks: number;
        }
      | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
    if (user.role === 'teacher' && sub.teacher_id !== user.id) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }

    const body = await readJsonBody(req, 512 * 1024);
    const overallRemark = optionalString(body.overallRemark, 'Overall remark', 2000);
    const requestedStatus = (body.status || 'checked') as SubmissionStatus;
    if (!['in_review', 'checked', 'resubmit_requested'].includes(requestedStatus)) {
      throw new HttpError(400, 'Invalid grading status.', 'validation_error');
    }

    const rubric = parseRubric(sub.rubric_json);
    const rawMarks = Array.isArray(body.questionMarks) ? body.questionMarks : [];
    const marksByQ = new Map<
      string,
      { marksAwarded: number; comment: string; flaggedForResubmit: boolean; addToErrorLog: boolean }
    >();

    for (const item of rawMarks) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const qid = requireString(m.questionId, 'Question ID', 1, 64);
      const q = rubric.find((r) => r.id === qid);
      const maxM = q ? q.maxMarks : sub.max_marks;
      const awarded = requireNumber(m.marksAwarded ?? 0, 'Marks awarded', 0, maxM);
      marksByQ.set(qid, {
        marksAwarded: awarded,
        comment: optionalString(m.comment, 'Question comment', 600),
        flaggedForResubmit: Boolean(m.flaggedForResubmit),
        addToErrorLog: m.addToErrorLog === undefined ? awarded < maxM : Boolean(m.addToErrorLog),
      });
    }

    let totalMarks = 0;
    const now = nowIso();
    const upsertMark = db.prepare(
      `INSERT INTO question_marks (id, submission_id, question_id, question_label, topic, max_marks, marks_awarded, comment, flagged_for_resubmit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(submission_id, question_id) DO UPDATE SET
         marks_awarded = excluded.marks_awarded,
         comment = excluded.comment,
         flagged_for_resubmit = excluded.flagged_for_resubmit`,
    );

    const upsertError = db.prepare(
      `INSERT INTO error_log (
         id, student_id, submission_id, assignment_id, question_id, question_label,
         subject, topic, marks_awarded, max_marks, teacher_note, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'to_revise', ?, ?)
       ON CONFLICT(student_id, submission_id, question_id) DO UPDATE SET
         marks_awarded = excluded.marks_awarded,
         teacher_note = excluded.teacher_note,
         updated_at = excluded.updated_at`,
    );

    for (const q of rubric) {
      const entry = marksByQ.get(q.id);
      const awarded = entry ? entry.marksAwarded : 0;
      const comment = entry ? entry.comment : '';
      const flagged = entry?.flaggedForResubmit ? 1 : 0;
      totalMarks += awarded;

      if (entry || requestedStatus !== 'in_review') {
        upsertMark.run(
          crypto.randomUUID(),
          submissionId,
          q.id,
          q.label,
          q.topic || sub.topic,
          q.maxMarks,
          awarded,
          comment,
          flagged,
        );

        // Auto-populate personal Error Log / Mistake Book when marks are lost or flagged
        if (
          requestedStatus !== 'in_review' &&
          (entry?.addToErrorLog || awarded < q.maxMarks || flagged === 1)
        ) {
          upsertError.run(
            crypto.randomUUID(),
            sub.student_id,
            submissionId,
            sub.assignment_id,
            q.id,
            q.label,
            sub.subject,
            q.topic || sub.topic,
            awarded,
            q.maxMarks,
            comment || overallRemark || 'Review the marked steps on this question.',
            now,
            now,
          );
        } else if (awarded >= q.maxMarks && flagged === 0) {
          db.prepare(
            `DELETE FROM error_log WHERE student_id = ? AND submission_id = ? AND question_id = ?`,
          ).run(sub.student_id, submissionId, q.id);
        }
      }
    }

    const finalTotal = Number(totalMarks.toFixed(2));
    const checkedAt = requestedStatus === 'in_review' ? null : now;
    db.prepare(
      `UPDATE submissions SET status = ?, total_marks = ?, overall_remark = ?, checked_by = ?, checked_at = ?
       WHERE id = ?`,
    ).run(requestedStatus, finalTotal, overallRemark, user.id, checkedAt, submissionId);

    if (requestedStatus === 'checked' || requestedStatus === 'resubmit_requested') {
      notifyUser(
        db,
        sub.student_id,
        requestedStatus === 'resubmit_requested' ? 'resubmit_requested' : 'submission_checked',
        requestedStatus === 'resubmit_requested'
          ? `Re-attempt requested: ${sub.title}`
          : `Copy checked: ${sub.title}`,
        `Score: ${finalTotal} / ${sub.max_marks}${overallRemark ? ` · ${overallRemark.slice(0, 90)}` : ''}`,
        `#/submission/${submissionId}`,
      );
    }

    sendJson(res, 200, {
      ok: true,
      status: requestedStatus,
      totalMarks: finalTotal,
      maxMarks: sub.max_marks,
      checkedAt,
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/voice-notes$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const submissionId = match[1];
    const sub = db
      .prepare(
        `SELECT s.id, s.student_id, a.teacher_id, a.title FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?`,
      )
      .get(submissionId) as { id: string; student_id: string; teacher_id: string; title: string } | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
    if (user.role === 'teacher' && sub.teacher_id !== user.id) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }
    const body = await readJsonBody(req, config.maxUploadBytes);
    const pageId = requireString(body.pageId, 'Page ID', 1, 80);
    const page = db
      .prepare('SELECT id FROM submission_pages WHERE id = ? AND submission_id = ?')
      .get(pageId, submissionId);
    if (!page) throw new HttpError(404, 'Page not found.', 'not_found');

    const x = Math.min(1, Math.max(0, Number(body.x) || 0.5));
    const y = Math.min(1, Math.max(0, Number(body.y) || 0.5));
    const durationSec = Math.min(300, Math.max(0, Number(body.durationSec) || 0));
    const label = optionalString(body.label, 'Label', 120) || 'Voice note';
    const dataUrl = requireString(body.audioDataUrl, 'Audio data', 20, config.maxUploadBytes * 2);

    const stored = registerStoredFile(
      db,
      config.uploadDir,
      dataUrl,
      'voice-note',
      user.id,
      config.maxUploadBytes,
      ['audio/'],
    );
    const id = crypto.randomUUID();
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO voice_notes (id, submission_id, page_id, author_id, file_id, x, y, duration_sec, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, submissionId, pageId, user.id, stored.id, x, y, durationSec, label, createdAt);

    notifyUser(
      db,
      sub.student_id,
      'voice_note',
      `New voice note on ${sub.title}`,
      label,
      `#/submission/${submissionId}`,
    );

    sendJson(res, 201, {
      voiceNote: {
        id,
        submission_id: submissionId,
        page_id: pageId,
        author_id: user.id,
        author_name: user.name,
        file_id: stored.id,
        x,
        y,
        duration_sec: durationSec,
        label,
        created_at: createdAt,
      },
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/export-pdf$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req);
    const submissionId = match[1];
    const sub = db
      .prepare(
        `SELECT s.id, s.student_id, a.teacher_id, a.title FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?`,
      )
      .get(submissionId) as { id: string; student_id: string; teacher_id: string; title: string } | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
    const allowed =
      user.role === 'admin' ||
      sub.teacher_id === user.id ||
      sub.student_id === user.id ||
      (user.role === 'parent' && isParentOf(db, user.id, sub.student_id));
    if (!allowed) throw new HttpError(403, 'Forbidden.', 'forbidden');

    const body = await readJsonBody(req, 40 * 1024 * 1024);
    const rawPages = Array.isArray(body.pages) ? body.pages : [];
    if (rawPages.length === 0 || rawPages.length > 25) {
      throw new HttpError(400, 'Provide between 1 and 25 rendered JPEG pages.', 'validation_error');
    }

    const jpegBuffers: Buffer[] = [];
    for (const p of rawPages) {
      if (typeof p !== 'string') {
        throw new HttpError(400, 'Each page must be a JPEG data URL.', 'validation_error');
      }
      const { mimeType, buffer } = parseDataUrl(p, 12 * 1024 * 1024, ['image/jpeg', 'image/jpg']);
      if (!mimeType.startsWith('image/jpeg') && !mimeType.startsWith('image/jpg')) {
        throw new HttpError(400, 'Export pages must be JPEG images.', 'validation_error');
      }
      jpegBuffers.push(buffer);
    }

    const pdfBuf = buildPdfFromJpegs(jpegBuffers);
    const safeTitle = sub.title.replace(/[^\w\-]+/g, '_').slice(0, 60) || 'checked-copy';
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="deriv-${safeTitle}.pdf"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(pdfBuf.length));
    res.end(pdfBuf);
    return;
  }

  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/ai-hints$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const submissionId = match[1];
    const sub = db
      .prepare(
        `SELECT s.*, a.rubric_json, a.teacher_id, a.max_marks,
           (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE s.id = ?`,
      )
      .get(submissionId) as Record<string, unknown> | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
    if (user.role === 'teacher' && sub.teacher_id !== user.id) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }

    const rubric = parseRubric(String(sub.rubric_json || '[]'));
    const hints: Array<{ severity: 'info' | 'warn'; text: string }> = [];
    const pageCount = Number(sub.page_count || 0);
    if (rubric.length > 1 && pageCount < 2) {
      hints.push({
        severity: 'warn',
        text: `Only ${pageCount} page uploaded for ${rubric.length} rubric questions — verify all questions were attempted.`,
      });
    }
    if (Number(sub.duplicate_flag) === 1) {
      hints.push({
        severity: 'warn',
        text: `Integrity alert: ${String(sub.duplicate_note || 'Matching page hash found with another student.')}`,
      });
    }
    if (Number(sub.is_late) === 1) {
      hints.push({
        severity: 'info',
        text: 'Submitted after deadline — apply late policy if configured for this class.',
      });
    }
    const existingMarks = db
      .prepare('SELECT question_id, marks_awarded FROM question_marks WHERE submission_id = ?')
      .all(submissionId) as Array<{ question_id: string; marks_awarded: number }>;
    const ungraded = rubric.filter((q) => !existingMarks.some((m) => m.question_id === q.id));
    if (ungraded.length > 0) {
      hints.push({
        severity: 'info',
        text: `Pending rubric items: ${ungraded.map((u) => `${u.label} (${u.topic})`).join(', ')}.`,
      });
    }
    hints.push({
      severity: 'info',
      text: 'Checklist: verify signs, units, boundary conditions, and final boxed answers before approving marks.',
    });

    sendJson(res, 200, {
      mode: 'rule_based_preview',
      disclaimer:
        'Advisory checklist only (no external Vision LLM configured yet). A human teacher always approves final marks.',
      hints,
    });
    return;
  }

  // ---- DOUBT THREADS ----
  match = pathname.match(/^\/api\/v1\/submissions\/([^/]+)\/doubts$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req, ['student', 'teacher', 'admin']);
    const submissionId = match[1];
    const sub = db
      .prepare(
        `SELECT s.id, s.student_id, a.teacher_id, a.title FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?`,
      )
      .get(submissionId) as { id: string; student_id: string; teacher_id: string; title: string } | undefined;
    if (!sub) throw new HttpError(404, 'Submission not found.', 'not_found');
    if (
      user.role !== 'admin' &&
      user.id !== sub.student_id &&
      user.id !== sub.teacher_id
    ) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }

    const body = await readJsonBody(req, 64 * 1024);
    const pageId = requireString(body.pageId, 'Page ID', 1, 80);
    const page = db
      .prepare('SELECT id FROM submission_pages WHERE id = ? AND submission_id = ?')
      .get(pageId, submissionId);
    if (!page) throw new HttpError(404, 'Page not found.', 'not_found');

    const message = requireString(body.body, 'Doubt message', 2, 1500);
    const x = Math.min(1, Math.max(0, Number(body.x) || 0.5));
    const y = Math.min(1, Math.max(0, Number(body.y) || 0.5));

    const threadId = crypto.randomUUID();
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO doubt_threads (id, submission_id, page_id, x, y, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
    ).run(threadId, submissionId, pageId, x, y, user.id, createdAt);
    db.prepare(
      `INSERT INTO doubt_messages (id, thread_id, author_id, body, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(crypto.randomUUID(), threadId, user.id, message, createdAt);

    const targetUser = user.id === sub.student_id ? sub.teacher_id : sub.student_id;
    notifyUser(
      db,
      targetUser,
      'doubt_opened',
      `New doubt on ${sub.title}`,
      `${user.name}: ${message.slice(0, 100)}`,
      targetUser === sub.teacher_id ? `#/check/${submissionId}` : `#/submission/${submissionId}`,
    );

    sendJson(res, 201, {
      doubt: {
        id: threadId,
        submission_id: submissionId,
        page_id: pageId,
        x,
        y,
        status: 'open',
        created_by: user.id,
        creator_name: user.name,
        created_at: createdAt,
        messages: [
          {
            author_id: user.id,
            author_name: user.name,
            author_role: user.role,
            avatar_color: user.avatarColor,
            body: message,
            created_at: createdAt,
          },
        ],
      },
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/doubts\/([^/]+)\/messages$/);
  if (match && method === 'POST') {
    const user = requireAuth(db, req, ['student', 'teacher', 'admin']);
    const threadId = match[1];
    const thread = db
      .prepare(
        `SELECT dt.id, dt.submission_id, s.student_id, a.teacher_id, a.title
         FROM doubt_threads dt
         JOIN submissions s ON s.id = dt.submission_id
         JOIN assignments a ON a.id = s.assignment_id
         WHERE dt.id = ?`,
      )
      .get(threadId) as
      | { id: string; submission_id: string; student_id: string; teacher_id: string; title: string }
      | undefined;
    if (!thread) throw new HttpError(404, 'Doubt thread not found.', 'not_found');
    if (
      user.role !== 'admin' &&
      user.id !== thread.student_id &&
      user.id !== thread.teacher_id
    ) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }
    const body = await readJsonBody(req, 64 * 1024);
    const text = requireString(body.body, 'Reply', 1, 1500);
    const createdAt = nowIso();
    db.prepare(
      'INSERT INTO doubt_messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(crypto.randomUUID(), threadId, user.id, text, createdAt);

    const recipient = user.id === thread.student_id ? thread.teacher_id : thread.student_id;
    notifyUser(
      db,
      recipient,
      'doubt_reply',
      `Reply on doubt (${thread.title})`,
      `${user.name}: ${text.slice(0, 100)}`,
      recipient === thread.teacher_id
        ? `#/check/${thread.submission_id}`
        : `#/submission/${thread.submission_id}`,
    );

    sendJson(res, 201, {
      message: {
        thread_id: threadId,
        author_id: user.id,
        author_name: user.name,
        author_role: user.role,
        avatar_color: user.avatarColor,
        body: text,
        created_at: createdAt,
      },
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/doubts\/([^/]+)$/);
  if (match && method === 'PATCH') {
    const user = requireAuth(db, req, ['student', 'teacher', 'admin']);
    const threadId = match[1];
    const thread = db
      .prepare(
        `SELECT dt.id, s.student_id, a.teacher_id FROM doubt_threads dt
         JOIN submissions s ON s.id = dt.submission_id
         JOIN assignments a ON a.id = s.assignment_id
         WHERE dt.id = ?`,
      )
      .get(threadId) as { id: string; student_id: string; teacher_id: string } | undefined;
    if (!thread) throw new HttpError(404, 'Doubt thread not found.', 'not_found');
    if (
      user.role !== 'admin' &&
      user.id !== thread.student_id &&
      user.id !== thread.teacher_id
    ) {
      throw new HttpError(403, 'Forbidden.', 'forbidden');
    }
    const body = await readJsonBody(req, 16 * 1024);
    const status = body.status === 'resolved' ? 'resolved' : 'open';
    db.prepare('UPDATE doubt_threads SET status = ?, resolved_at = ? WHERE id = ?').run(
      status,
      status === 'resolved' ? nowIso() : null,
      threadId,
    );
    sendJson(res, 200, { ok: true, status });
    return;
  }

  // ---- ERROR LOG / MISTAKE BOOK ----
  if (method === 'GET' && pathname === '/api/v1/error-log') {
    const user = requireAuth(db, req, ['student', 'parent', 'admin']);
    let studentId = user.id;
    if (user.role === 'parent') {
      const requested = url.searchParams.get('studentId');
      if (requested && isParentOf(db, user.id, requested)) {
        studentId = requested;
      } else {
        const firstLink = db
          .prepare('SELECT student_id FROM parent_student_links WHERE parent_id = ? LIMIT 1')
          .get(user.id) as { student_id: string } | undefined;
        if (!firstLink) {
          sendJson(res, 200, { entries: [], subjects: [], topics: [] });
          return;
        }
        studentId = firstLink.student_id;
      }
    } else if (user.role === 'admin' && url.searchParams.get('studentId')) {
      studentId = String(url.searchParams.get('studentId'));
    }

    const subject = url.searchParams.get('subject');
    const topic = url.searchParams.get('topic');
    const status = url.searchParams.get('status');

    const conditions = ['el.student_id = ?'];
    const params: (string | number)[] = [studentId];
    if (subject) {
      conditions.push('el.subject = ?');
      params.push(subject);
    }
    if (topic) {
      conditions.push('el.topic = ?');
      params.push(topic);
    }
    if (status === 'to_revise' || status === 'revised') {
      conditions.push('el.status = ?');
      params.push(status);
    }

    const entries = db
      .prepare(
        `SELECT el.*, a.title as assignment_title
         FROM error_log el JOIN assignments a ON a.id = el.assignment_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY el.updated_at DESC`,
      )
      .all(...params);

    const allMeta = db
      .prepare('SELECT DISTINCT subject, topic FROM error_log WHERE student_id = ?')
      .all(studentId) as Array<{ subject: string; topic: string }>;

    sendJson(res, 200, {
      entries,
      subjects: [...new Set(allMeta.map((m) => m.subject))].sort(),
      topics: [...new Set(allMeta.map((m) => m.topic))].sort(),
    });
    return;
  }

  match = pathname.match(/^\/api\/v1\/error-log\/([^/]+)$/);
  if (match && method === 'PATCH') {
    const user = requireAuth(db, req, ['student']);
    const id = match[1];
    const row = db
      .prepare('SELECT id, student_id, student_reflection, status FROM error_log WHERE id = ?')
      .get(id) as
      | { id: string; student_id: string; student_reflection: string; status: string }
      | undefined;
    if (!row) throw new HttpError(404, 'Error log entry not found.', 'not_found');
    if (row.student_id !== user.id) throw new HttpError(403, 'Forbidden.', 'forbidden');

    const body = await readJsonBody(req, 32 * 1024);
    const reflection =
      body.studentReflection !== undefined
        ? optionalString(body.studentReflection, 'Reflection', 1500)
        : row.student_reflection;
    const status =
      body.status === 'revised'
        ? 'revised'
        : body.status === 'to_revise'
          ? 'to_revise'
          : row.status;

    db.prepare(
      'UPDATE error_log SET student_reflection = ?, status = ?, updated_at = ? WHERE id = ?',
    ).run(reflection, status, nowIso(), id);

    sendJson(res, 200, { ok: true, status, studentReflection: reflection });
    return;
  }

  // ---- DASHBOARDS & ANALYTICS ----
  if (method === 'GET' && pathname === '/api/v1/dashboard/student') {
    const user = requireAuth(db, req, ['student']);
    const pendingAssignments = db
      .prepare(
        `SELECT a.id, a.title, a.subject, a.topic, a.difficulty, a.due_at, a.max_marks, c.name as class_name
         FROM class_members cm
         JOIN assignments a ON a.class_id = cm.class_id
         JOIN classes c ON c.id = a.class_id
         WHERE cm.student_id = ?
           AND (a.release_at IS NULL OR a.release_at <= ?)
           AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)
         ORDER BY COALESCE(a.due_at, '9999-12-31') ASC
         LIMIT 8`,
      )
      .all(user.id, nowIso(), user.id);

    const recentSubmissions = db
      .prepare(
        `SELECT s.id, s.assignment_id, s.status, s.total_marks, s.overall_remark, s.is_late,
           s.submitted_at, s.checked_at, s.version,
           a.title as assignment_title, a.subject, a.topic, a.max_marks, c.name as class_name
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         JOIN classes c ON c.id = a.class_id
         WHERE s.student_id = ?
         ORDER BY s.submitted_at DESC
         LIMIT 12`,
      )
      .all(user.id) as Array<Record<string, unknown>>;

    const allDates = (
      db
        .prepare('SELECT submitted_at FROM submissions WHERE student_id = ?')
        .all(user.id) as Array<{ submitted_at: string }>
    ).map((r) => r.submitted_at);

    const stats = db
      .prepare(
        `SELECT
           COUNT(*) as total_submissions,
           SUM(CASE WHEN is_late = 0 THEN 1 ELSE 0 END) as on_time_count,
           ROUND(AVG(CASE WHEN a.max_marks > 0 AND s.total_marks IS NOT NULL THEN (s.total_marks / a.max_marks) * 100 END), 1) as avg_pct
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE s.student_id = ?`,
      )
      .get(user.id) as { total_submissions: number; on_time_count: number; avg_pct: number | null };

    const topicAccuracy = db
      .prepare(
        `SELECT qm.topic,
           ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct,
           COUNT(*) as attempts
         FROM question_marks qm
         JOIN submissions s ON s.id = qm.submission_id
         WHERE s.student_id = ?
         GROUP BY qm.topic
         ORDER BY accuracy_pct ASC`,
      )
      .all(user.id);

    const errorCount = db
      .prepare("SELECT COUNT(*) as count FROM error_log WHERE student_id = ? AND status = 'to_revise'")
      .get(user.id) as { count: number };

    const announcements = db
      .prepare(
        `SELECT an.*, c.name as class_name, u.name as author_name
         FROM announcements an
         JOIN class_members cm ON cm.class_id = an.class_id
         JOIN classes c ON c.id = an.class_id
         JOIN users u ON u.id = an.author_id
         WHERE cm.student_id = ?
         ORDER BY an.created_at DESC LIMIT 5`,
      )
      .all(user.id);

    const onTimeRate =
      stats.total_submissions > 0
        ? Math.round(((stats.on_time_count || 0) / stats.total_submissions) * 100)
        : 100;

    sendJson(res, 200, {
      summary: {
        pendingCount: pendingAssignments.length,
        totalSubmissions: stats.total_submissions || 0,
        onTimeRate,
        avgScorePct: stats.avg_pct ?? 0,
        streakDays: computeStudentStreak(allDates),
        errorLogOpen: errorCount.count || 0,
      },
      pendingAssignments,
      recentSubmissions,
      topicAccuracy,
      announcements,
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/v1/dashboard/teacher') {
    const user = requireAuth(db, req, ['teacher', 'admin']);
    const isTeacher = user.role === 'teacher';
    const classWhere = isTeacher ? 'WHERE c.teacher_id = ?' : '';
    const params = isTeacher ? [user.id] : [];

    const workload = db
      .prepare(
        `SELECT c.id, c.name, c.subject, c.section, c.invite_code, c.leaderboard_enabled,
           (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count,
           (SELECT COUNT(*) FROM assignments a WHERE a.class_id = c.id) as assignment_count,
           (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
            WHERE a.class_id = c.id AND s.status IN ('submitted', 'in_review')) as pending_count,
           (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
            WHERE a.class_id = c.id AND s.status IN ('checked', 'resubmit_requested')) as checked_count
         FROM classes c
         ${classWhere}
         ORDER BY c.created_at DESC`,
      )
      .all(...params);

    const pendingQueue = db
      .prepare(
        `SELECT s.id, s.assignment_id, s.status, s.is_late, s.duplicate_flag, s.submitted_at, s.version,
           u.name as student_name, u.avatar_color,
           a.title as assignment_title, a.subject, a.topic, a.max_marks, c.name as class_name,
           (SELECT COUNT(*) FROM submission_pages sp WHERE sp.submission_id = s.id) as page_count
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         JOIN classes c ON c.id = a.class_id
         JOIN users u ON u.id = s.student_id
         WHERE s.status IN ('submitted', 'in_review') ${isTeacher ? 'AND a.teacher_id = ?' : ''}
         ORDER BY s.duplicate_flag DESC, s.submitted_at ASC
         LIMIT 20`,
      )
      .all(...params);

    const openDoubts = db
      .prepare(
        `SELECT dt.id, dt.submission_id, dt.created_at, u.name as student_name,
           a.title as assignment_title,
           (SELECT dm.body FROM doubt_messages dm WHERE dm.thread_id = dt.id ORDER BY dm.created_at ASC LIMIT 1) as question
         FROM doubt_threads dt
         JOIN submissions s ON s.id = dt.submission_id
         JOIN assignments a ON a.id = s.assignment_id
         JOIN users u ON u.id = s.student_id
         WHERE dt.status = 'open' ${isTeacher ? 'AND a.teacher_id = ?' : ''}
         ORDER BY dt.created_at DESC LIMIT 12`,
      )
      .all(...params);

    const topicWeakness = db
      .prepare(
        `SELECT qm.topic,
           ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct,
           COUNT(*) as attempts
         FROM question_marks qm
         JOIN submissions s ON s.id = qm.submission_id
         JOIN assignments a ON a.id = s.assignment_id
         ${isTeacher ? 'WHERE a.teacher_id = ?' : ''}
         GROUP BY qm.topic
         ORDER BY accuracy_pct ASC`,
      )
      .all(...params);

    const totals = db
      .prepare(
        `SELECT
           SUM(CASE WHEN s.status IN ('submitted', 'in_review') THEN 1 ELSE 0 END) as pending_total,
           SUM(CASE WHEN s.status IN ('checked', 'resubmit_requested') THEN 1 ELSE 0 END) as checked_total,
           SUM(CASE WHEN s.duplicate_flag = 1 THEN 1 ELSE 0 END) as duplicate_total
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         ${isTeacher ? 'WHERE a.teacher_id = ?' : ''}`,
      )
      .get(...params) as { pending_total: number | null; checked_total: number | null; duplicate_total: number | null };

    sendJson(res, 200, {
      summary: {
        pendingCopies: totals.pending_total || 0,
        checkedCopies: totals.checked_total || 0,
        openDoubts: openDoubts.length,
        duplicateFlags: totals.duplicate_total || 0,
      },
      workload,
      pendingQueue,
      openDoubts,
      topicWeakness,
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/v1/dashboard/parent') {
    const user = requireAuth(db, req, ['parent', 'admin']);
    const linked = db
      .prepare(
        `SELECT u.id, u.name, u.email, u.avatar_color
         FROM parent_student_links psl
         JOIN users u ON u.id = psl.student_id
         WHERE psl.parent_id = ?`,
      )
      .all(user.id) as Array<{ id: string; name: string; email: string; avatar_color: string }>;

    const reports = linked.map((student) => {
      const assigned = db
        .prepare(
          `SELECT COUNT(*) as count FROM assignments a
           JOIN class_members cm ON cm.class_id = a.class_id
           WHERE cm.student_id = ?`,
        )
        .get(student.id) as { count: number };

      const submitted = db
        .prepare(
          `SELECT COUNT(DISTINCT assignment_id) as count,
             ROUND(AVG(CASE WHEN a.max_marks > 0 AND s.total_marks IS NOT NULL THEN (s.total_marks / a.max_marks) * 100 END), 1) as avg_pct,
             SUM(CASE WHEN s.is_late = 0 THEN 1 ELSE 0 END) as on_time,
             COUNT(*) as total_rows
           FROM submissions s JOIN assignments a ON a.id = s.assignment_id
           WHERE s.student_id = ?`,
        )
        .get(student.id) as { count: number; avg_pct: number | null; on_time: number | null; total_rows: number };

      const recentRemarks = db
        .prepare(
          `SELECT s.id, a.title as assignment_title, a.subject, a.topic, a.max_marks,
             s.total_marks, s.overall_remark, s.checked_at, s.status
           FROM submissions s JOIN assignments a ON a.id = s.assignment_id
           WHERE s.student_id = ? AND s.checked_at IS NOT NULL
           ORDER BY s.checked_at DESC LIMIT 8`,
        )
        .all(student.id);

      const topics = db
        .prepare(
          `SELECT qm.topic,
             ROUND(SUM(qm.marks_awarded) * 100.0 / NULLIF(SUM(qm.max_marks), 0), 1) as accuracy_pct
           FROM question_marks qm JOIN submissions s ON s.id = qm.submission_id
           WHERE s.student_id = ?
           GROUP BY qm.topic
           ORDER BY accuracy_pct ASC`,
        )
        .all(student.id);

      return {
        student,
        submissionRate:
          assigned.count > 0 ? Math.min(100, Math.round((submitted.count / assigned.count) * 100)) : 0,
        onTimeRate:
          submitted.total_rows > 0
            ? Math.round(((submitted.on_time || 0) / submitted.total_rows) * 100)
            : 100,
        avgScorePct: submitted.avg_pct ?? 0,
        recentRemarks,
        topics,
      };
    });

    sendJson(res, 200, { reports });
    return;
  }

  // ---- ADMIN ----
  if (method === 'GET' && pathname === '/api/v1/admin/overview') {
    requireAuth(db, req, ['admin']);
    const counts = {
      users: (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c,
      classes: (db.prepare('SELECT COUNT(*) as c FROM classes').get() as { c: number }).c,
      assignments: (db.prepare('SELECT COUNT(*) as c FROM assignments').get() as { c: number }).c,
      submissions: (db.prepare('SELECT COUNT(*) as c FROM submissions').get() as { c: number }).c,
      checked: (
        db.prepare("SELECT COUNT(*) as c FROM submissions WHERE status IN ('checked', 'resubmit_requested')").get() as {
          c: number;
        }
      ).c,
    };
    const users = db
      .prepare('SELECT id, name, email, role, avatar_color, created_at FROM users ORDER BY created_at DESC')
      .all();
    const classes = db
      .prepare(
        `SELECT c.*, u.name as teacher_name,
           (SELECT COUNT(*) FROM class_members cm WHERE cm.class_id = c.id) as student_count
         FROM classes c JOIN users u ON u.id = c.teacher_id
         ORDER BY c.created_at DESC`,
      )
      .all();
    const parentLinks = db
      .prepare(
        `SELECT psl.parent_id, psl.student_id, p.name as parent_name, s.name as student_name
         FROM parent_student_links psl
         JOIN users p ON p.id = psl.parent_id
         JOIN users s ON s.id = psl.student_id`,
      )
      .all();

    sendJson(res, 200, { counts, users, classes, parentLinks });
    return;
  }

  if (method === 'POST' && pathname === '/api/v1/admin/parent-links') {
    requireAuth(db, req, ['admin']);
    const body = await readJsonBody(req, 32 * 1024);
    const parentId = requireString(body.parentId, 'Parent ID', 1, 80);
    const studentId = requireString(body.studentId, 'Student ID', 1, 80);
    db.prepare(
      'INSERT OR IGNORE INTO parent_student_links (parent_id, student_id, created_at) VALUES (?, ?, ?)',
    ).run(parentId, studentId, nowIso());
    sendJson(res, 201, { ok: true });
    return;
  }

  match = pathname.match(/^\/api\/v1\/admin\/users\/([^/]+)\/role$/);
  if (match && method === 'PATCH') {
    requireAuth(db, req, ['admin']);
    const targetId = match[1];
    const body = await readJsonBody(req, 16 * 1024);
    const newRole = requireRole(body.role, true);
    const resUpdate = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(newRole, targetId);
    if (resUpdate.changes === 0) throw new HttpError(404, 'User not found.', 'not_found');
    sendJson(res, 200, { ok: true, role: newRole });
    return;
  }

  // ---- AUTHORIZED FILE SERVING ----
  match = pathname.match(/^\/api\/v1\/files\/([^/]+)$/);
  if (match && method === 'GET') {
    const user = requireAuth(db, req);
    const fileId = match[1];
    const file = db
      .prepare('SELECT id, storage_key, original_name, mime_type, byte_size FROM files WHERE id = ?')
      .get(fileId) as
      | { id: string; storage_key: string; original_name: string; mime_type: string; byte_size: number }
      | undefined;
    if (!file) throw new HttpError(404, 'File not found.', 'not_found');

    let authorized = user.role === 'admin';

    if (!authorized) {
      const subPage = db
        .prepare(
          `SELECT s.student_id, a.teacher_id FROM submission_pages sp
           JOIN submissions s ON s.id = sp.submission_id
           JOIN assignments a ON a.id = s.assignment_id
           WHERE sp.file_id = ? LIMIT 1`,
        )
        .get(fileId) as { student_id: string; teacher_id: string } | undefined;
      if (subPage) {
        authorized =
          subPage.student_id === user.id ||
          subPage.teacher_id === user.id ||
          (user.role === 'parent' && isParentOf(db, user.id, subPage.student_id));
      }
    }

    if (!authorized) {
      const vn = db
        .prepare(
          `SELECT s.student_id, a.teacher_id FROM voice_notes vn
           JOIN submissions s ON s.id = vn.submission_id
           JOIN assignments a ON a.id = s.assignment_id
           WHERE vn.file_id = ? LIMIT 1`,
        )
        .get(fileId) as { student_id: string; teacher_id: string } | undefined;
      if (vn) {
        authorized =
          vn.student_id === user.id ||
          vn.teacher_id === user.id ||
          (user.role === 'parent' && isParentOf(db, user.id, vn.student_id));
      }
    }

    if (!authorized) {
      const asg = db
        .prepare(
          `SELECT id, class_id, teacher_id, due_at, publish_solution, solution_published,
             attachment_file_id, answer_key_file_id
           FROM assignments
           WHERE attachment_file_id = ? OR answer_key_file_id = ? LIMIT 1`,
        )
        .get(fileId, fileId) as
        | {
            id: string;
            class_id: string;
            teacher_id: string;
            due_at: string | null;
            publish_solution: string;
            solution_published: number;
            attachment_file_id: string | null;
            answer_key_file_id: string | null;
          }
        | undefined;
      if (asg) {
        if (asg.teacher_id === user.id) {
          authorized = true;
        } else if (asg.attachment_file_id === fileId) {
          authorized =
            (user.role === 'student' && isStudentInClass(db, asg.class_id, user.id)) ||
            user.role === 'parent';
        } else if (asg.answer_key_file_id === fileId) {
          authorized = canViewSolution(db, asg, user);
        }
      }
    }

    if (!authorized) throw new HttpError(403, 'Access denied to this file.', 'forbidden');

    const buf = readStoredFile(config.uploadDir, file.storage_key);
    res.statusCode = 200;
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (file.mime_type === 'image/svg+xml') {
      res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
    }
    const download = url.searchParams.get('download') === '1';
    if (download || file.mime_type === 'application/pdf') {
      res.setHeader(
        'Content-Disposition',
        `${download ? 'attachment' : 'inline'}; filename="${file.original_name.replace(/"/g, '')}"`,
      );
    }
    res.end(buf);
    return;
  }

  throw new HttpError(404, `API endpoint not found: ${method} ${pathname}`, 'not_found');
}
