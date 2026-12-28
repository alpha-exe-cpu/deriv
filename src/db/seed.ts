import crypto from 'node:crypto';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../config.ts';
import { hashPassword } from '../lib/auth.ts';
import { saveBuffer } from '../lib/storage.ts';
import type { AnnotationItem, RubricQuestion } from '../types.ts';
import { openDatabase } from './database.ts';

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
): Buffer {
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
  return Buffer.from(svg, 'utf8');
}

function storeSeedFile(
  db: DatabaseSync,
  uploadDir: string,
  buffer: Buffer,
  originalName: string,
  uploadedBy: string,
  mimeType = 'image/svg+xml',
): { id: string; sha256: string } {
  const saved = saveBuffer(uploadDir, buffer, mimeType);
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO files (id, storage_key, original_name, mime_type, byte_size, sha256, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    saved.storageKey,
    originalName,
    saved.mimeType,
    saved.byteSize,
    saved.sha256,
    uploadedBy,
    new Date().toISOString(),
  );
  return { id, sha256: saved.sha256 };
}

function daysFromNow(offsetDays: number, hour = 18): string {
  const d = new Date();
  d.setUTCHours(hour, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString();
}

export function seedDatabaseIfEmpty(db: DatabaseSync, uploadDir: string): boolean {
  const countRow = db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  if (countRow.c > 0) return false;

  const pwHash = hashPassword('deriv123');
  const created = daysFromNow(-14);

  const teacherId = 'usr_teacher_1';
  const studentAarav = 'usr_student_1';
  const studentDiya = 'usr_student_2';
  const studentKabir = 'usr_student_3';
  const parentId = 'usr_parent_1';
  const adminId = 'usr_admin_1';

  const insertUser = db.prepare(
    `INSERT INTO users (id, name, email, password_hash, role, avatar_color, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insertUser.run(teacherId, 'Meera Nair', 'teacher@deriv.local', pwHash, 'teacher', '#1f4e5f', created);
  insertUser.run(studentAarav, 'Aarav Sharma', 'aarav@deriv.local', pwHash, 'student', '#2b5944', created);
  insertUser.run(studentDiya, 'Diya Patel', 'diya@deriv.local', pwHash, 'student', '#7b3f2f', created);
  insertUser.run(studentKabir, 'Kabir Verma', 'kabir@deriv.local', pwHash, 'student', '#3c4f76', created);
  insertUser.run(parentId, 'Rohan Sharma', 'parent@deriv.local', pwHash, 'parent', '#6b4c7b', created);
  insertUser.run(adminId, 'Deriv Admin', 'admin@deriv.local', pwHash, 'admin', '#263238', created);

  // Link parent -> Aarav
  db.prepare(
    'INSERT INTO parent_student_links (parent_id, student_id, created_at) VALUES (?, ?, ?)',
  ).run(parentId, studentAarav, created);

  // Classes / Batches
  const classMath = 'cls_math_10a';
  const classPhysics = 'cls_phys_11b';
  const insertClass = db.prepare(
    `INSERT INTO classes (id, name, subject, section, academic_year, invite_code, teacher_id, leaderboard_enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertClass.run(classMath, 'Mathematics Foundations', 'Mathematics', 'Batch A', '2026-27', 'MTH10A', teacherId, 1, daysFromNow(-13));
  insertClass.run(classPhysics, 'Applied Physics & Mechanics', 'Physics', 'Section B', '2026-27', 'PHY11B', teacherId, 0, daysFromNow(-12));

  const enroll = db.prepare(
    'INSERT INTO class_members (class_id, student_id, joined_at) VALUES (?, ?, ?)',
  );
  for (const sid of [studentAarav, studentDiya, studentKabir]) {
    enroll.run(classMath, sid, daysFromNow(-11));
  }
  enroll.run(classPhysics, studentAarav, daysFromNow(-10));
  enroll.run(classPhysics, studentDiya, daysFromNow(-10));

  // Announcements
  db.prepare(
    'INSERT INTO announcements (id, class_id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    'ann_1',
    classMath,
    teacherId,
    'Show intermediate algebra steps',
    'Please write every factoring and discriminant step clearly. Partial marks are awarded for correct method even if the final arithmetic slips.',
    daysFromNow(-4),
  );
  db.prepare(
    'INSERT INTO announcements (id, class_id, author_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    'ann_2',
    classPhysics,
    teacherId,
    'Always include SI units',
    'Starting this week, every numerical final answer must include proper SI units (m/s, m/s², N) for full credit.',
    daysFromNow(-2),
  );

  // Assignments
  const rubricQuad: RubricQuestion[] = [
    {
      id: 'q1',
      label: 'Q1',
      prompt: 'Solve x² - 5x + 6 = 0 by factoring and verify both roots.',
      maxMarks: 4,
      topic: 'Factorization',
    },
    {
      id: 'q2',
      label: 'Q2',
      prompt: 'Find the roots of 2x² - 7x + 3 = 0 using the quadratic formula.',
      maxMarks: 6,
      topic: 'Quadratic Formula',
    },
  ];
  const asgQuad = 'asg_quad_01';
  const quadKeySvg = buildNotebookSvg(
    'Answer Key',
    'Model Solution · Quadratic Equations',
    'Official Rubric',
    'Key 1 / 1',
    [
      { text: 'Q1.  x² - 5x + 6 = 0   (4 marks)', bold: true },
      { text: '(x - 2)(x - 3) = 0   [2 marks for correct factors]', indent: 20 },
      { text: 'Roots: x = 2, x = 3   [1 mark]', indent: 20 },
      { text: 'Verify: 2² - 10 + 6 = 0; 3² - 15 + 6 = 0   [1 mark]', indent: 20 },
      { text: 'Q2.  2x² - 7x + 3 = 0   (6 marks)', bold: true, gap: 36 },
      { text: 'Here a = 2, b = -7, c = 3   [1 mark]', indent: 20 },
      { text: 'D = b² - 4ac = (-7)² - 4(2)(3) = 49 - 24 = 25   [2 marks]', indent: 20 },
      { text: 'x = (-b ± √D) / 2a = (7 ± 5) / 4   [2 marks]', indent: 20 },
      { text: 'Roots: x = 12/4 = 3  and  x = 2/4 = 1/2   [1 mark]', indent: 20, ink: '#15803d' },
    ],
  );
  const quadKeyFile = storeSeedFile(db, uploadDir, quadKeySvg, 'quadratic-key.svg', teacherId);

  db.prepare(
    `INSERT INTO assignments (
      id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks,
      rubric_json, answer_key_text, answer_key_file_id, due_at, allow_late, allow_resubmission,
      publish_solution, solution_published, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'after_check', 0, ?)`,
  ).run(
    asgQuad,
    classMath,
    teacherId,
    'Problem Set 04: Quadratic Equations',
    'Solve both problems neatly on ruled paper showing every intermediate step and verification.',
    'Mathematics',
    'Quadratic Equations',
    'medium',
    10,
    JSON.stringify(rubricQuad),
    'Q1: x² - 5x + 6 = (x - 2)(x - 3) = 0 -> x = 2, 3 (4 marks).\nQ2: a=2, b=-7, c=3 -> D = 49 - 24 = 25 -> x = (7 ± 5)/4 -> x = 3 or x = 1/2 (6 marks). Watch the sign of -b!',
    quadKeyFile.id,
    daysFromNow(-2),
    daysFromNow(-6),
  );

  const rubricKinematics: RubricQuestion[] = [
    {
      id: 'q1',
      label: 'Q1',
      prompt: 'A car accelerates uniformly from 5 m/s to 25 m/s in 4 s. Find acceleration and distance covered.',
      maxMarks: 5,
      topic: 'Equations of Motion',
    },
    {
      id: 'q2',
      label: 'Q2',
      prompt: 'Sketch velocity-time interpretation and state physical meaning of its slope and area.',
      maxMarks: 5,
      topic: 'Motion Graphs',
    },
  ];
  const asgKin = 'asg_kin_01';
  db.prepare(
    `INSERT INTO assignments (
      id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks,
      rubric_json, answer_key_text, due_at, allow_late, allow_resubmission,
      publish_solution, solution_published, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'after_deadline', 0, ?)`,
  ).run(
    asgKin,
    classPhysics,
    teacherId,
    'Worksheet 02: Uniform Acceleration',
    'Upload clear photos of your complete numerical working with SI units.',
    'Physics',
    'Kinematics',
    'medium',
    10,
    JSON.stringify(rubricKinematics),
    'Q1: a = (v - u)/t = (25 - 5)/4 = 5 m/s². s = ut + ½at² = 20 + 40 = 60 m.\nQ2: Slope of v-t graph = acceleration; Area under v-t graph = displacement.',
    daysFromNow(2),
    daysFromNow(-3),
  );

  // Pending assignment for Aarav to experience student upload flow
  const rubricDeriv: RubricQuestion[] = [
    {
      id: 'q1',
      label: 'Q1',
      prompt: 'Evaluate the derivative of f(x) = 3x³ - 4x + 7 from power rule.',
      maxMarks: 5,
      topic: 'Power Rule',
    },
    {
      id: 'q2',
      label: 'Q2',
      prompt: 'Find the slope of the tangent line at x = 2 and write its equation.',
      maxMarks: 5,
      topic: 'Tangent Lines',
    },
  ];
  const asgCalc = 'asg_calc_01';
  db.prepare(
    `INSERT INTO assignments (
      id, class_id, teacher_id, title, description, subject, topic, difficulty, max_marks,
      rubric_json, answer_key_text, due_at, allow_late, allow_resubmission,
      publish_solution, solution_published, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'after_check', 0, ?)`,
  ).run(
    asgCalc,
    classMath,
    teacherId,
    'DPP 05: Intro to Differentiation',
    'Practice differentiating polynomial functions and finding tangent slopes.',
    'Mathematics',
    'Calculus Basics',
    'hard',
    10,
    JSON.stringify(rubricDeriv),
    "Q1: f'(x) = 9x² - 4.\nQ2: At x = 2, slope = 9(4) - 4 = 32, f(2) = 23 -> y - 23 = 32(x - 2).",
    daysFromNow(3),
    daysFromNow(-1),
  );

  // ---- Seed Submission 1: Aarav's CHECKED Quadratic Equations copy (with real red-pen annotations!) ----
  const aaravPageSvg = buildNotebookSvg(
    'Aarav Sharma',
    'Problem Set 04: Quadratic Equations',
    'Dec 26, 2026',
    'Page 1 / 1',
    [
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
    ],
  );
  const aaravFile = storeSeedFile(db, uploadDir, aaravPageSvg, 'aarav-quadratic-p1.svg', studentAarav);
  const subAaravQuad = 'sub_aarav_quad';
  const pageAaravQuad = 'pg_aarav_quad_1';

  db.prepare(
    `INSERT INTO submissions (
      id, assignment_id, student_id, version, status, is_late, student_note,
      total_marks, overall_remark, checked_by, submitted_at, checked_at
    ) VALUES (?, ?, ?, 1, 'checked', 0, 'Tried verification on Q1 too!', 7.5, ?, ?, ?, ?)`,
  ).run(
    subAaravQuad,
    asgQuad,
    studentAarav,
    'Clean factoring on Q1! On Q2 your discriminant was right, just flipped the sign of -b in the formula. Re-check that line.',
    teacherId,
    daysFromNow(-3, 14),
    daysFromNow(-2, 19),
  );

  const sampleAnnotations: AnnotationItem[] = [
    {
      id: 'ann_tick_q1',
      type: 'tick',
      color: '#15803d',
      size: 4,
      x: 0.72,
      y: 0.28,
      authorId: teacherId,
      createdAt: daysFromNow(-2, 19),
    },
    {
      id: 'ann_note_q1',
      type: 'stamp',
      color: '#15803d',
      size: 3,
      x: 0.75,
      y: 0.21,
      stamp: 'Good Approach',
      authorId: teacherId,
      createdAt: daysFromNow(-2, 19),
    },
    {
      id: 'ann_circle_sign',
      type: 'stroke',
      color: '#c82829',
      size: 4,
      points: [
        { x: 0.16, y: 0.56 },
        { x: 0.24, y: 0.55 },
        { x: 0.29, y: 0.57 },
        { x: 0.28, y: 0.60 },
        { x: 0.20, y: 0.61 },
        { x: 0.15, y: 0.59 },
        { x: 0.16, y: 0.56 },
      ],
      authorId: teacherId,
      createdAt: daysFromNow(-2, 19),
    },
    {
      id: 'ann_cross_q2',
      type: 'cross',
      color: '#c82829',
      size: 4,
      x: 0.74,
      y: 0.61,
      authorId: teacherId,
      createdAt: daysFromNow(-2, 19),
    },
    {
      id: 'ann_stamp_q2',
      type: 'stamp',
      color: '#c82829',
      size: 3,
      x: 0.66,
      y: 0.53,
      stamp: 'Sign Error',
      authorId: teacherId,
      createdAt: daysFromNow(-2, 19),
    },
    {
      id: 'ann_text_q2',
      type: 'text',
      color: '#c82829',
      size: 3,
      x: 0.15,
      y: 0.67,
      text: 'Formula is (-b ± √D)/2a, so -(-7) = +7',
      authorId: teacherId,
      createdAt: daysFromNow(-2, 19),
    },
  ];

  db.prepare(
    `INSERT INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at)
     VALUES (?, ?, 1, ?, ?, ?, ?)`,
  ).run(pageAaravQuad, subAaravQuad, aaravFile.id, JSON.stringify(sampleAnnotations), aaravFile.sha256, daysFromNow(-3, 14));

  db.prepare(
    `INSERT INTO question_marks (id, submission_id, question_id, question_label, topic, max_marks, marks_awarded, comment, flagged_for_resubmit)
     VALUES (?, ?, 'q1', 'Q1', 'Factorization', 4, 4, 'Perfect steps and verification.', 0)`,
  ).run(crypto.randomUUID(), subAaravQuad);
  db.prepare(
    `INSERT INTO question_marks (id, submission_id, question_id, question_label, topic, max_marks, marks_awarded, comment, flagged_for_resubmit)
     VALUES (?, ?, 'q2', 'Q2', 'Quadratic Formula', 6, 3.5, 'Used b instead of -b; discriminant 25 is correct.', 1)`,
  ).run(crypto.randomUUID(), subAaravQuad);

  // Auto error log entry for Aarav
  db.prepare(
    `INSERT INTO error_log (
       id, student_id, submission_id, assignment_id, question_id, question_label,
       subject, topic, marks_awarded, max_marks, teacher_note, student_reflection,
       status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'q2', 'Q2', 'Mathematics', 'Quadratic Formula', 3.5, 6, ?, ?, 'to_revise', ?, ?)`,
  ).run(
    'err_aarav_1',
    studentAarav,
    subAaravQuad,
    asgQuad,
    'Used +b instead of -b in the quadratic formula. Since b = -7, -b = +7 -> roots are 3 and 1/2.',
    'Write parentheses around (-b) whenever b is negative.',
    daysFromNow(-2, 19),
    daysFromNow(-2, 19),
  );

  // Anchored doubt thread on Aarav's sheet
  const doubtId = 'dbt_1';
  db.prepare(
    `INSERT INTO doubt_threads (id, submission_id, page_id, x, y, status, created_by, created_at)
     VALUES (?, ?, ?, 0.34, 0.58, 'open', ?, ?)`,
  ).run(doubtId, subAaravQuad, pageAaravQuad, studentAarav, daysFromNow(-1, 10));
  db.prepare(
    `INSERT INTO doubt_messages (id, thread_id, author_id, body, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    doubtId,
    studentAarav,
    "Ma'am, if I rewrite 2x² - 7x + 3 = 0 by factoring instead, do I still lose marks for the sign slip above?",
    daysFromNow(-1, 10),
  );
  db.prepare(
    `INSERT INTO doubt_messages (id, thread_id, author_id, body, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    doubtId,
    teacherId,
    'You already earned 3.5/6 for the right discriminant! Re-submit Q2 using either factoring or the corrected formula and I will review it.',
    daysFromNow(-1, 12),
  );

  // ---- Seed Submission 2: Diya's UNCHECKED copy (waiting in teacher queue) ----
  const diyaPageSvg = buildNotebookSvg(
    'Diya Patel',
    'Problem Set 04: Quadratic Equations',
    'Dec 26, 2026',
    'Page 1 / 1',
    [
      { text: 'Q1.  x² - 5x + 6 = 0', bold: true },
      { text: 'x² - 2x - 3x + 6 = 0', indent: 20 },
      { text: '(x - 2)(x - 3) = 0  =>  x = 2, 3', indent: 20 },
      { text: 'Q2.  2x² - 7x + 3 = 0', bold: true, gap: 40 },
      { text: 'a = 2, b = -7, c = 3', indent: 20 },
      { text: 'D = (-7)² - 4(2)(3) = 49 - 24 = 25', indent: 20 },
      { text: 'x = (7 ± √25) / 4 = (7 ± 5) / 4', indent: 20 },
      { text: 'x = 12/4 = 3   and   x = 2/4 = 0.5', indent: 20 },
    ],
  );
  const diyaFile = storeSeedFile(db, uploadDir, diyaPageSvg, 'diya-quadratic-p1.svg', studentDiya);
  const subDiyaQuad = 'sub_diya_quad';
  db.prepare(
    `INSERT INTO submissions (id, assignment_id, student_id, version, status, is_late, student_note, submitted_at)
     VALUES (?, ?, ?, 1, 'submitted', 0, 'Completed both using exact steps.', ?)`,
  ).run(subDiyaQuad, asgQuad, studentDiya, daysFromNow(-2, 16));
  db.prepare(
    `INSERT INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at)
     VALUES (?, ?, 1, ?, '[]', ?, ?)`,
  ).run(crypto.randomUUID(), subDiyaQuad, diyaFile.id, diyaFile.sha256, daysFromNow(-2, 16));

  // ---- Seed Submission 3: Aarav's Physics worksheet (unchecked in queue) ----
  const aaravKinSvg = buildNotebookSvg(
    'Aarav Sharma',
    'Worksheet 02: Uniform Acceleration',
    'Dec 27, 2026',
    'Page 1 / 1',
    [
      { text: 'Q1. Given: u = 5 m/s, v = 25 m/s, t = 4 s', bold: true },
      { text: 'a = (v - u) / t = (25 - 5) / 4 = 5', indent: 20 },
      { text: 's = ut + ½at² = 5(4) + 0.5(5)(16) = 20 + 40 = 60', indent: 20 },
      { text: 'Q2. Velocity-time graph', bold: true, gap: 40 },
      { text: 'Slope of v-t line gives uniform acceleration.', indent: 20 },
      { text: 'Area under the curve gives displacement.', indent: 20 },
    ],
  );
  const aaravKinFile = storeSeedFile(db, uploadDir, aaravKinSvg, 'aarav-kinematics-p1.svg', studentAarav);
  const subAaravKin = 'sub_aarav_kin';
  db.prepare(
    `INSERT INTO submissions (id, assignment_id, student_id, version, status, is_late, student_note, submitted_at)
     VALUES (?, ?, ?, 1, 'submitted', 0, '', ?)`,
  ).run(subAaravKin, asgKin, studentAarav, daysFromNow(-1, 17));
  db.prepare(
    `INSERT INTO submission_pages (id, submission_id, page_number, file_id, annotations_json, sha256, created_at)
     VALUES (?, ?, 1, ?, '[]', ?, ?)`,
  ).run(crypto.randomUUID(), subAaravKin, aaravKinFile.id, aaravKinFile.sha256, daysFromNow(-1, 17));

  // ---- Seed Notifications ----
  const insertNotif = db.prepare(
    `INSERT INTO notifications (id, user_id, kind, title, body, link_hash, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
  );
  insertNotif.run(
    crypto.randomUUID(),
    studentAarav,
    'submission_checked',
    'Copy checked: Problem Set 04: Quadratic Equations',
    'Score: 7.5 / 10 · Clean factoring on Q1! Check the sign of -b on Q2.',
    `#/submission/${subAaravQuad}`,
    daysFromNow(-2, 19),
  );
  insertNotif.run(
    crypto.randomUUID(),
    studentAarav,
    'new_assignment',
    'New assignment: DPP 05: Intro to Differentiation',
    'Mathematics · Calculus Basics · Due in 3 days',
    `#/assignments/${asgCalc}`,
    daysFromNow(-1, 9),
  );
  insertNotif.run(
    crypto.randomUUID(),
    teacherId,
    'new_submission',
    '2 copies waiting to be checked',
    'Diya Patel (Quadratic Equations) and Aarav Sharma (Uniform Acceleration)',
    `#/check/${subDiyaQuad}`,
    daysFromNow(-1, 17),
  );
  insertNotif.run(
    crypto.randomUUID(),
    teacherId,
    'doubt_opened',
    'Open doubt on Quadratic Equations',
    'Aarav Sharma asked a follow-up question on Q2.',
    `#/check/${subAaravQuad}`,
    daysFromNow(-1, 10),
  );

  return true;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  const cfg = loadConfig();
  const db = openDatabase(cfg.dbPath);
  const seeded = seedDatabaseIfEmpty(db, cfg.uploadDir);
  db.close();
  console.log(seeded ? 'Seeded Deriv demo database successfully.' : 'Database already contains data; skipping seed.');
}
