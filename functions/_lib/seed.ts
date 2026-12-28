import { bytesToBase64, hashPassword, randomId, sha256Hex } from './crypto.ts';
import type { CloudflareEnv, D1Database } from './types.ts';

const encoder = new TextEncoder();

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildNotebookSvg(
  studentName: string,
  title: string,
  dateLabel: string,
  pageLabel: string,
  lines: Array<{ text: string; indent?: number; ink?: string; bold?: boolean; gap?: number }>,
): Uint8Array {
  const width = 900;
  const height = 1200;
  const ruledLines: string[] = [];
  for (let y = 132; y < height - 40; y += 44) {
    ruledLines.push(
      `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#dbe6f2" stroke-width="1.3"/>`,
    );
  }
  const holes = [220, 600, 980]
    .map(
      (cy) =>
        `<circle cx="34" cy="${cy}" r="13" fill="#e9e4d8" stroke="#cfc8b8" stroke-width="1.5"/>`,
    )
    .join('');

  let cursorY = 170;
  const contentNodes: string[] = [];
  for (const line of lines) {
    if (line.gap) cursorY += line.gap;
    const x = 112 + (line.indent ?? 0);
    const fill = line.ink ?? '#1c2b48';
    const weight = line.bold ? '700' : '400';
    const size = line.bold ? 24 : 23;
    contentNodes.push(
      `<text x="${x}" y="${cursorY}" fill="${fill}" font-size="${size}" font-weight="${weight}" font-family="Georgia, 'Times New Roman', serif" letter-spacing="0.2">${escapeXml(line.text)}</text>`,
    );
    cursorY += 44;
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#fffdf7"/>
  ${ruledLines.join('\n  ')}
  <line x1="90" y1="0" x2="90" y2="${height}" stroke="#e7a5a5" stroke-width="2"/>
  <line x1="96" y1="0" x2="96" y2="${height}" stroke="#e7a5a5" stroke-width="1"/>
  <line x1="0" y1="88" x2="${width}" y2="88" stroke="#c98d8d" stroke-width="1.8"/>
  <line x1="0" y1="93" x2="${width}" y2="93" stroke="#c98d8d" stroke-width="1"/>
  ${holes}
  <text x="112" y="54" fill="#23324d" font-size="25" font-weight="700" font-family="Georgia, serif">${escapeXml(title)}</text>
  <text x="112" y="80" fill="#526076" font-size="16" font-family="Arial, sans-serif">Name: ${escapeXml(studentName)}   |   Date: ${escapeXml(dateLabel)}</text>
  <text x="860" y="56" text-anchor="end" fill="#64748b" font-size="16" font-family="Arial, sans-serif">${escapeXml(pageLabel)}</text>
  ${contentNodes.join('\n  ')}
  <text x="860" y="1172" text-anchor="end" fill="#94a3b8" font-size="13" font-family="Arial, sans-serif">Sample Handwritten Sheet · Deriv</text>
</svg>`;
  return encoder.encode(svg);
}

function daysFromNow(offsetDays: number, hour = 18): string {
  const d = new Date();
  d.setUTCHours(hour, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString();
}

export async function putBlob(
  env: CloudflareEnv,
  db: D1Database,
  bytes: Uint8Array,
  mimeType: string,
  ext: string,
): Promise<{ storageKey: string; sha256: string; byteSize: number }> {
  const storageKey = `${randomId()}${ext}`;
  const sha256 = await sha256Hex(bytes);
  if (env.UPLOADS) {
    await env.UPLOADS.put(storageKey, bytes, { httpMetadata: { contentType: mimeType } });
  } else {
    if (bytes.length > 1400 * 1024) {
      throw new Error(
        'File exceeds 1.4 MB D1 fallback limit. Bind an R2 bucket named UPLOADS for larger files.',
      );
    }
    await db
      .prepare('INSERT INTO file_blobs (storage_key, content_b64, created_at) VALUES (?, ?, ?)')
      .bind(storageKey, bytesToBase64(bytes), new Date().toISOString())
      .run();
  }
  return { storageKey, sha256, byteSize: bytes.length };
}

async function seedFile(
  env: CloudflareEnv,
  db: D1Database,
  bytes: Uint8Array,
  name: string,
  uploadedBy: string,
): Promise<{ id: string; sha256: string }> {
  const stored = await putBlob(env, db, bytes, 'image/svg+xml', '.svg');
  const id = randomId();
  await db
    .prepare(
      `INSERT INTO files (id, storage_key, original_name, mime_type, byte_size, sha256, uploaded_by, created_at)
       VALUES (?, ?, ?, 'image/svg+xml', ?, ?, ?, ?)`,
    )
    .bind(id, stored.storageKey, name, stored.byteSize, stored.sha256, uploadedBy, new Date().toISOString())
    .run();
  return { id, sha256: stored.sha256 };
}

export async function seedD1IfEmpty(env: CloudflareEnv, db: D1Database): Promise<void> {
  if (env.AUTO_SEED_DEMO === 'false') return;
  const row = await db.prepare('SELECT COUNT(*) as c FROM users').first<{ c: number }>();
  if (row && Number(row.c) > 0) return;

  const pwHash = await hashPassword('deriv123');
  const created = daysFromNow(-14);

  const teacherId = 'usr_teacher_1';
  const studentAarav = 'usr_student_1';
  const studentDiya = 'usr_student_2';
  const studentKabir = 'usr_student_3';
  const parentId = 'usr_parent_1';
  const adminId = 'usr_admin_1';

  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(teacherId, 'Meera Nair', 'teacher@deriv.local', pwHash, 'teacher', '#1f4e5f', created),
    db.prepare(`INSERT OR IGNORE INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(studentAarav, 'Aarav Sharma', 'aarav@deriv.local', pwHash, 'student', '#2b5944', created),
    db.prepare(`INSERT OR IGNORE INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(studentDiya, 'Diya Patel', 'diya@deriv.local', pwHash, 'student', '#7b3f2f', created),
    db.prepare(`INSERT OR IGNORE INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(studentKabir, 'Kabir Verma', 'kabir@deriv.local', pwHash, 'student', '#3c4f76', created),
    db.prepare(`INSERT OR IGNORE INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(parentId, 'Rohan Sharma', 'parent@deriv.local', pwHash, 'parent', '#6b4c7b', created),
    db.prepare(`INSERT OR IGNORE INTO users (id, name, email, password_hash, role, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(adminId, 'Deriv Admin', 'admin@deriv.local', pwHash, 'admin', '#263238', created),
    db.prepare(`INSERT OR IGNORE INTO parent_student_links (parent_id, student_id, created_at) VALUES (?, ?, ?)`).bind(parentId, studentAarav, created),
    db.prepare(`INSERT OR IGNORE INTO classes (id, name, subject, section, academic_year, invite_code, teacher_id, leaderboard_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind('cls_math_10a', 'Mathematics Foundations', 'Mathematics', 'Batch A', '2026-27', 'MTH10A', teacherId, 1, daysFromNow(-13)),
    db.prepare(`INSERT OR IGNORE INTO classes (id, name, subject, section, academic_year, invite_code, teacher_id, leaderboard_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind('cls_phys_11b', 'Applied Physics & Mechanics', 'Physics', 'Section B', '2026-27', 'PHY11B', teacherId, 0, daysFromNow(-12)),
    db.prepare(`INSERT OR IGNORE INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)`).bind('cls_math_10a', studentAarav, daysFromNow(-11)),
    db.prepare(`INSERT OR IGNORE INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)`).bind('cls_math_10a', studentDiya, daysFromNow(-11)),
    db.prepare(`INSERT OR IGNORE INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)`).bind('cls_math_10a', studentKabir, daysFromNow(-11)),
    db.prepare(`INSERT OR IGNORE INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)`).bind('cls_phys_11b', studentAarav, daysFromNow(-10)),
    db.prepare(`INSERT OR IGNORE INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)`).bind('cls_phys_11b', studentDiya, daysFromNow(-10)),
    db.prepare(`INSERT OR IGNORE INTO announcements (id, class_id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`).bind('ann_1', 'cls_math_10a', teacherId, 'Show intermediate algebra steps', 'Please write every factoring and discriminant step clearly. Partial marks are awarded for correct method even if the final arithmetic slips.', daysFromNow(-4)),
    db.prepare(`INSERT OR IGNORE INTO announcements (id, class_id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`).bind('ann_2', 'cls_phys_11b', teacherId, 'Always include SI units', 'Starting this week, every numerical final answer must include proper SI units (m/s, m/s², N) for full credit.', daysFromNow(-2)),
  ]);

  const quadKeyFile = await seedFile(
    env,
    db,
    buildNotebookSvg('Answer Key', 'Model Solution · Quadratic Equations', 'Official Rubric', 'Key 1 / 1', [
      { text: 'Q1.  x² - 5x + 6 = 0   (4 marks)', bold: true },
      { text: '(x - 2)(x - 3) = 0   [2 marks for correct factors]', indent: 20 },
      { text: 'Roots: x = 2, x = 3   [1 mark]', indent: 20 },
      { text: 'Verify: 2² - 10 + 6 = 0; 3² - 15 + 6 = 0   [1 mark]', indent: 20 },
      { text: 'Q2.  2x² - 7x + 3 = 0   (6 marks)', bold: true, gap: 36 },
      { text: 'Here a = 2, b = -7, c = 3   [1 mark]', indent: 20 },
      { text: 'D = b² - 4ac = (-7)² - 4(2)(3) = 49 - 24 = 25   [2 marks]', indent: 20 },
      { text: 'x = (-b ± √D) / 2a = (7 ± 5) / 4   [2 marks]', indent: 20 },
      { text: 'Roots: x = 12/4 = 3  and  x = 2/4 = 1/2   [1 mark]', indent: 20, ink: '#15803d' },
    ]),
    'quadratic-key.svg',
    teacherId,
  );

  const aaravFile = await seedFile(
    env,
    db,
    buildNotebookSvg('Aarav Sharma', 'Problem Set 04: Quadratic Equations', 'Dec 26, 2026', 'Page 1 / 1', [
      { text: 'Q1.  x² - 5x + 6 = 0', bold: true },
      { text: 'Splitting middle term: -5x = -2x - 3x', indent: 20 },
      { text: 'x² - 2x - 3x + 6 = 0', indent: 20 },
      { text: 'x(x - 2) - 3(x - 2) = 0', indent: 20 },
      { text: '(x - 2)(x - 3) = 0  =>  x = 2, x = 3', indent: 20 },
      { text: 'Check: 4 - 10 + 6 = 0   ✓', indent: 20 },
      { text: 'Q2.  2x² - 7x + 3 = 0', bold: true, gap: 40 },
      { text: 'a = 2,   b = -7,   c = 3', indent: 20 },
      { text: 'D = b² - 4ac = 49 - 24 = 25', indent: 20 },
      { text: 'x = (b ± √D) / 2a = (-7 ± 5) / 4', indent: 20 },
      { text: 'x = -2/4 = -1/2   or   x = -12/4 = -3', indent: 20 },
    ]),
    'aarav-quadratic-p1.svg',
    studentAarav,
  );

  const diyaFile = await seedFile(
    env,
    db,
    buildNotebookSvg('Diya Patel', 'Problem Set 04: Quadratic Equations', 'Dec 26, 2026', 'Page 1 / 1', [
      { text: 'Q1.  x² - 5x + 6 = 0', bold: true },
      { text: 'x² - 2x - 3x + 6 = 0', indent: 20 },
      { text: '(x - 2)(x - 3) = 0  =>  x = 2, 3', indent: 20 },
      { text: 'Q2.  2x² - 7x + 3 = 0', bold: true, gap: 40 },
      { text: 'a = 2, b = -7, c = 3', indent: 20 },
      { text: 'D = (-7)² - 4(2)(3) = 49 - 24 = 25', indent: 20 },
      { text: 'x = (7 ± √25) / 4 = (7 ± 5) / 4', indent: 20 },
      { text: 'x = 12/4 = 3   and   x = 2/4 = 0.5', indent: 20 },
    ]),
    'diya-quadratic-p1.svg',
    studentDiya,
  );

  const aaravKinFile = await seedFile(
    env,
    db,
    buildNotebookSvg('Aarav Sharma', 'Worksheet 02: Uniform Acceleration', 'Dec 27, 2026', 'Page 1 / 1', [
      { text: 'Q1. Given: u = 5 m/s, v = 25 m/s, t = 4 s', bold: true },
      { text: 'a = (v - u) / t = (25 - 5) / 4 = 5', indent: 20 },
      { text: 's = ut + ½at² = 5(4) + 0.5(5)(16) = 20 + 40 = 60', indent: 20 },
      { text: 'Q2. Velocity-time graph', bold: true, gap: 40 },
      { text: 'Slope of v-t line gives uniform acceleration.', indent: 20 },
      { text: 'Area under the curve gives displacement.', indent: 20 },
    ]),
    'aarav-kinematics-p1.svg',
    studentAarav,
  );

  const sampleAnnotations = JSON.stringify([
    { id: 'ann_tick_q1', type: 'tick', color: '#15803d', size: 4, x: 0.72, y: 0.28, authorId: teacherId, createdAt: daysFromNow(-2, 19) },
    { id: 'ann_note_q1', type: 'stamp', color: '#15803d', size: 3, x: 0.75, y: 0.21, stamp: 'Good Approach', authorId: teacherId, createdAt: daysFromNow(-2, 19) },
    { id: 'ann_circle_sign', type: 'stroke', color: '#c82829', size: 4, points: [{ x: 0.16, y: 0.56 }, { x: 0.24, y: 0.55 }, { x: 0.29, y: 0.57 }, { x: 0.28, y: 0.6 }, { x: 0.2, y: 0.61 }, { x: 0.15, y: 0.59 }, { x: 0.16, y: 0.56 }], authorId: teacherId, createdAt: daysFromNow(-2, 19) },
    { id: 'ann_cross_q2', type: 'cross', color: '#c82829', size: 4, x: 0.74, y: 0.61, authorId: teacherId, createdAt: daysFromNow(-2, 19) },
    { id: 'ann_stamp_q2', type: 'stamp', color: '#c82829', size: 3, x: 0.66, y: 0.53, stamp: 'Sign Error', authorId: teacherId, createdAt: daysFromNow(-2, 19) },
    { id: 'ann_text_q2', type: 'text', color: '#c82829', size: 3, x: 0.15, y: 0.67, text: 'Formula is (-b ± √D)/2a, so -(-7) = +7', authorId: teacherId, createdAt: daysFromNow(-2, 19) },
  ]);

  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO assignments (id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks, rubric_json, answer_key_text, answer_key_file_id, due_at, allow_late, allow_resubmission, publish_solution, solution_published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'after_check', 0, ?)`).bind('asg_quad_01', 'cls_math_10a', teacherId, 'Problem Set 04: Quadratic Equations', 'Solve both problems neatly on ruled paper showing every intermediate step and verification.', 'Mathematics', 'Quadratic Equations', 'medium', 10, JSON.stringify([{ id: 'q1', label: 'Q1', prompt: 'Solve x² - 5x + 6 = 0 by factoring and verify both roots.', maxMarks: 4, topic: 'Factorization' }, { id: 'q2', label: 'Q2', prompt: 'Find the roots of 2x² - 7x + 3 = 0 using the quadratic formula.', maxMarks: 6, topic: 'Quadratic Formula' }]), 'Q1: x² - 5x + 6 = (x - 2)(x - 3) = 0 -> x = 2, 3 (4 marks).\nQ2: a=2, b=-7, c=3 -> D = 49 - 24 = 25 -> x = (7 ± 5)/4 -> x = 3 or x = 1/2 (6 marks). Watch the sign of -b!', quadKeyFile.id, daysFromNow(-2), daysFromNow(-6)),
    db.prepare(`INSERT OR IGNORE INTO assignments (id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks, rubric_json, answer_key_text, due_at, allow_late, allow_resubmission, publish_solution, solution_published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'after_deadline', 0, ?)`).bind('asg_kin_01', 'cls_phys_11b', teacherId, 'Worksheet 02: Uniform Acceleration', 'Upload clear photos of your complete numerical working with SI units.', 'Physics', 'Kinematics', 'medium', 10, JSON.stringify([{ id: 'q1', label: 'Q1', prompt: 'A car accelerates uniformly from 5 m/s to 25 m/s in 4 s. Find acceleration and distance covered.', maxMarks: 5, topic: 'Equations of Motion' }, { id: 'q2', label: 'Q2', prompt: 'Sketch velocity-time interpretation and state physical meaning of its slope and area.', maxMarks: 5, topic: 'Motion Graphs' }]), 'Q1: a = (v - u)/t = (25 - 5)/4 = 5 m/s². s = ut + ½at² = 20 + 40 = 60 m.\nQ2: Slope of v-t graph = acceleration; Area under v-t graph = displacement.', daysFromNow(2), daysFromNow(-3)),
    db.prepare(`INSERT OR IGNORE INTO assignments (id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks, rubric_json, answer_key_text, due_at, allow_late, allow_resubmission, publish_solution, solution_published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'after_check', 0, ?)`).bind('asg_calc_01', 'cls_math_10a', teacherId, 'DPP 05: Intro to Differentiation', 'Practice differentiating polynomial functions and finding tangent slopes.', 'Mathematics', 'Calculus Basics', 'hard', 10, JSON.stringify([{ id: 'q1', label: 'Q1', prompt: 'Evaluate the derivative of f(x) = 3x³ - 4x + 7 from power rule.', maxMarks: 5, topic: 'Power Rule' }, { id: 'q2', label: 'Q2', prompt: 'Find the slope of the tangent line at x = 2 and write its equation.', maxMarks: 5, topic: 'Tangent Lines' }]), "Q1: f'(x) = 9x² - 4.\nQ2: At x = 2, slope = 9(4) - 4 = 32, f(2) = 23 -> y - 23 = 32(x - 2).", daysFromNow(3), daysFromNow(-1)),
    db.prepare(`INSERT OR IGNORE INTO submissions (id, assignment_id, student_id, version, status, is_late, student_note, total_marks, overall_remark, checked_by, submitted_at, checked_at) VALUES (?, ?, ?, 1, 'checked', 0, 'Tried verification on Q1 too!', 7.5, ?, ?, ?, ?)`).bind('sub_aarav_quad', 'asg_quad_01', studentAarav, 'Clean factoring on Q1! On Q2 your discriminant was right, just flipped the sign of -b in the formula. Re-check that line.', teacherId, daysFromNow(-3, 14), daysFromNow(-2, 19)),
    db.prepare(`INSERT OR IGNORE INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)`).bind('pg_aarav_quad_1', 'sub_aarav_quad', aaravFile.id, sampleAnnotations, aaravFile.sha256, daysFromNow(-3, 14)),
    db.prepare(`INSERT OR IGNORE INTO question_marks (id, submission_id, question_id, question_label, topic, max_marks, marks_awarded, comment, flagged_for_resubmit) VALUES (?, ?, 'q1', 'Q1', 'Factorization', 4, 4, 'Perfect steps and verification.', 0)`).bind(randomId(), 'sub_aarav_quad'),
    db.prepare(`INSERT OR IGNORE INTO question_marks (id, submission_id, question_id, question_label, topic, max_marks, marks_awarded, comment, flagged_for_resubmit) VALUES (?, ?, 'q2', 'Q2', 'Quadratic Formula', 6, 3.5, 'Used b instead of -b; discriminant 25 is correct.', 1)`).bind(randomId(), 'sub_aarav_quad'),
    db.prepare(`INSERT OR IGNORE INTO error_log (id, student_id, submission_id, assignment_id, question_id, question_label, subject, topic, marks_awarded, max_marks, teacher_note, student_reflection, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'q2', 'Q2', 'Mathematics', 'Quadratic Formula', 3.5, 6, ?, ?, 'to_revise', ?, ?)`).bind('err_aarav_1', studentAarav, 'sub_aarav_quad', 'asg_quad_01', 'Used +b instead of -b in the quadratic formula. Since b = -7, -b = +7 -> roots are 3 and 1/2.', 'Write parentheses around (-b) whenever b is negative.', daysFromNow(-2, 19), daysFromNow(-2, 19)),
    db.prepare(`INSERT OR IGNORE INTO doubt_threads (id, submission_id, page_id, x, y, status, created_by, created_at) VALUES (?, ?, ?, 0.34, 0.58, 'open', ?, ?)`).bind('dbt_1', 'sub_aarav_quad', 'pg_aarav_quad_1', studentAarav, daysFromNow(-1, 10)),
    db.prepare(`INSERT OR IGNORE INTO doubt_messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)`).bind(randomId(), 'dbt_1', studentAarav, "Ma'am, if I rewrite 2x² - 7x + 3 = 0 by factoring instead, do I still lose marks for the sign slip above?", daysFromNow(-1, 10)),
    db.prepare(`INSERT OR IGNORE INTO doubt_messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)`).bind(randomId(), 'dbt_1', teacherId, 'You already earned 3.5/6 for the right discriminant! Re-submit Q2 using either factoring or the corrected formula and I will review it.', daysFromNow(-1, 12)),
    db.prepare(`INSERT OR IGNORE INTO submissions (id, assignment_id, student_id, version, status, is_late, student_note, submitted_at) VALUES (?, ?, ?, 1, 'submitted', 0, 'Completed both using exact steps.', ?)`).bind('sub_diya_quad', 'asg_quad_01', studentDiya, daysFromNow(-2, 16)),
    db.prepare(`INSERT OR IGNORE INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at) VALUES (?, ?, 1, ?, '[]', ?, ?)`).bind(randomId(), 'sub_diya_quad', diyaFile.id, diyaFile.sha256, daysFromNow(-2, 16)),
    db.prepare(`INSERT OR IGNORE INTO submissions (id, assignment_id, student_id, version, status, is_late, student_note, submitted_at) VALUES (?, ?, ?, 1, 'submitted', 0, '', ?)`).bind('sub_aarav_kin', 'asg_kin_01', studentAarav, daysFromNow(-1, 17)),
    db.prepare(`INSERT OR IGNORE INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at) VALUES (?, ?, 1, ?, '[]', ?, ?)`).bind(randomId(), 'sub_aarav_kin', aaravKinFile.id, aaravKinFile.sha256, daysFromNow(-1, 17)),
    db.prepare(`INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`).bind(randomId(), studentAarav, 'submission_checked', 'Copy checked: Problem Set 04: Quadratic Equations', 'Score: 7.5 / 10 · Clean factoring on Q1! Check the sign of -b on Q2.', '#/submission/sub_aarav_quad', daysFromNow(-2, 19)),
    db.prepare(`INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`).bind(randomId(), studentAarav, 'new_assignment', 'New assignment: DPP 05: Intro to Differentiation', 'Mathematics · Calculus Basics · Due in 3 days', '#/assignments/asg_calc_01', daysFromNow(-1, 9)),
    db.prepare(`INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`).bind(randomId(), teacherId, 'new_submission', '2 copies waiting to be checked', 'Diya Patel (Quadratic Equations) and Aarav Sharma (Uniform Acceleration)', '#/check/sub_diya_quad', daysFromNow(-1, 17)),
    db.prepare(`INSERT OR IGNORE INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`).bind(randomId(), teacherId, 'doubt_opened', 'Open doubt on Quadratic Equations', 'Aarav Sharma asked a follow-up question on Q2.', '#/check/sub_aarav_quad', daysFromNow(-1, 10)),
  ]);
}
