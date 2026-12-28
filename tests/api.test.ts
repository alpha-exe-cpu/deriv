import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildPdfFromJpegs } from '../src/lib/pdf.ts';
import { createDerivServer, type DerivServer } from '../src/server.ts';

// Minimal valid 1x1 JPEG buffer for upload & PDF export tests
const TINY_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const TINY_JPEG_DATA_URL = `data:image/jpeg;base64,${TINY_JPEG_B64}`;
const ALT_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';
const ALT_JPEG_DATA_URL = `data:image/jpeg;base64,${ALT_JPEG_B64}`;

describe('Deriv API & Core Platform Integration', () => {
  let app: DerivServer;
  let baseUrl: string;
  let tmpDir: string;

  let teacherToken = '';
  let student1Token = '';
  let student2Token = '';
  let parentToken = '';
  let adminToken = '';

  let createdClassId = '';
  let inviteCode = '';
  let createdAssignmentId = '';
  let sub1Id = '';
  let sub1PageId = '';
  let sub2Id = '';
  let doubtThreadId = '';

  async function req(
    pathname: string,
    opts: { method?: string; token?: string; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {};
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: opts.method || 'GET',
      headers,
      body,
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, headers: res.headers, data };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deriv-test-'));
    app = createDerivServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: path.join(tmpDir, 'test.db'),
      uploadDir: path.join(tmpDir, 'uploads'),
      autoSeedDemo: true,
    });
    await new Promise<void>((resolve) => {
      app.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves health check and static SPA shell', async () => {
    const h = await req('/api/v1/health');
    assert.equal(h.status, 200);
    assert.equal(h.data.status, 'ok');

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Deriv'));
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
  });

  it('authenticates seeded users and blocks invalid passwords & self-admin registration', async () => {
    const bad = await req('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'teacher@deriv.local', password: 'wrong' },
    });
    assert.equal(bad.status, 401);

    const selfAdmin = await req('/api/v1/auth/register', {
      method: 'POST',
      body: {
        name: 'Sneaky',
        email: 'sneaky@deriv.local',
        password: 'password123',
        role: 'admin',
      },
    });
    assert.equal(selfAdmin.status, 403);

    teacherToken = (
      await req('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'teacher@deriv.local', password: 'deriv123' },
      })
    ).data.token;
    student1Token = (
      await req('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'aarav@deriv.local', password: 'deriv123' },
      })
    ).data.token;
    student2Token = (
      await req('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'diya@deriv.local', password: 'deriv123' },
      })
    ).data.token;
    parentToken = (
      await req('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'parent@deriv.local', password: 'deriv123' },
      })
    ).data.token;
    adminToken = (
      await req('/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'admin@deriv.local', password: 'deriv123' },
      })
    ).data.token;

    assert.ok(teacherToken && student1Token && student2Token && parentToken && adminToken);
  });

  it('enforces RBAC on teacher and admin routes', async () => {
    const sCreateClass = await req('/api/v1/classes', {
      method: 'POST',
      token: student1Token,
      body: { name: 'Nope', subject: 'Math' },
    });
    assert.equal(sCreateClass.status, 403);

    const tAdmin = await req('/api/v1/admin/overview', { token: teacherToken });
    assert.equal(tAdmin.status, 403);

    const okAdmin = await req('/api/v1/admin/overview', { token: adminToken });
    assert.equal(okAdmin.status, 200);
    assert.ok(okAdmin.data.counts.users >= 6);
  });

  it('runs full class -> assignment -> submit -> duplicate detect -> annotate -> grade -> error log loop', async () => {
    // 1. Teacher creates a class
    const clsRes = await req('/api/v1/classes', {
      method: 'POST',
      token: teacherToken,
      body: {
        name: 'Calculus Honors',
        subject: 'Mathematics',
        section: 'Section C',
        leaderboardEnabled: true,
      },
    });
    assert.equal(clsRes.status, 201);
    createdClassId = clsRes.data.class.id;
    inviteCode = clsRes.data.class.invite_code;
    assert.equal(inviteCode.length, 6);

    // 2. Two students join via invite code
    const j1 = await req('/api/v1/classes/join', {
      method: 'POST',
      token: student1Token,
      body: { inviteCode },
    });
    assert.equal(j1.status, 200);
    const j2 = await req('/api/v1/classes/join', {
      method: 'POST',
      token: student2Token,
      body: { inviteCode },
    });
    assert.equal(j2.status, 200);

    // 3. Teacher creates assignment with rubric & answer key
    const asgRes = await req('/api/v1/assignments', {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: createdClassId,
        title: 'Limits Practice Sheet',
        subject: 'Mathematics',
        topic: 'Limits',
        difficulty: 'medium',
        publishSolution: 'after_check',
        answerKeyText: 'Q1: Factor (x-2)(x+2)/(x-2) = x+2 -> 4.',
        rubric: [
          { id: 'q1', label: 'Q1', prompt: 'Evaluate limit as x->2', maxMarks: 4, topic: 'Factoring Limits' },
          { id: 'q2', label: 'Q2', prompt: 'Evaluate trig limit', maxMarks: 6, topic: 'Trig Limits' },
        ],
      },
    });
    assert.equal(asgRes.status, 201);
    createdAssignmentId = asgRes.data.assignment.id;
    assert.equal(asgRes.data.assignment.max_marks, 10);

    // Student cannot view answer key before checking
    const sAsg = await req(`/api/v1/assignments/${createdAssignmentId}`, { token: student1Token });
    assert.equal(sAsg.status, 200);
    assert.equal(sAsg.data.assignment.solutionVisible, false);
    assert.equal(sAsg.data.assignment.answer_key_text, '');

    // 4. Student 1 uploads a page
    const sub1Res = await req(`/api/v1/assignments/${createdAssignmentId}/submissions`, {
      method: 'POST',
      token: student1Token,
      body: {
        studentNote: 'Checked my limit steps twice',
        pages: [{ name: 'p1.jpg', dataUrl: TINY_JPEG_DATA_URL }],
      },
    });
    assert.equal(sub1Res.status, 201);
    sub1Id = sub1Res.data.submission.id;
    assert.equal(sub1Res.data.submission.duplicateFlag, false);

    // 5. Student 2 uploads the exact same image -> duplicate detected!
    const sub2Res = await req(`/api/v1/assignments/${createdAssignmentId}/submissions`, {
      method: 'POST',
      token: student2Token,
      body: {
        pages: [{ name: 'copy.jpg', dataUrl: TINY_JPEG_DATA_URL }],
      },
    });
    assert.equal(sub2Res.status, 201);
    sub2Id = sub2Res.data.submission.id;
    assert.equal(sub2Res.data.submission.duplicateFlag, true);

    // Student 2 cannot access Student 1's submission
    const snoop = await req(`/api/v1/submissions/${sub1Id}`, { token: student2Token });
    assert.equal(snoop.status, 403);

    // Teacher sees duplicate flag on Student 1's submission now too
    const tSub1 = await req(`/api/v1/submissions/${sub1Id}`, { token: teacherToken });
    assert.equal(tSub1.status, 200);
    assert.equal(tSub1.data.submission.duplicate_flag, 1);
    sub1PageId = tSub1.data.pages[0].id;

    // 6. Teacher saves vector red-pen annotations
    const annRes = await req(`/api/v1/submissions/${sub1Id}/pages/${sub1PageId}/annotations`, {
      method: 'PUT',
      token: teacherToken,
      body: {
        annotations: [
          {
            id: 'a1',
            type: 'tick',
            color: '#15803d',
            size: 4,
            x: 0.7,
            y: 0.3,
          },
          {
            id: 'a2',
            type: 'stamp',
            color: '#c82829',
            size: 3,
            x: 0.65,
            y: 0.6,
            stamp: 'Formula Mistake',
          },
        ],
      },
    });
    assert.equal(annRes.status, 200);
    assert.equal(annRes.data.count, 2);

    // 7. Teacher grades with partial marks -> Q2 loses marks -> auto-added to Error Log
    const gradeRes = await req(`/api/v1/submissions/${sub1Id}/grade`, {
      method: 'PUT',
      token: teacherToken,
      body: {
        status: 'checked',
        overallRemark: 'Great factoring on Q1; revisit trig limit identity on Q2.',
        questionMarks: [
          { questionId: 'q1', marksAwarded: 4, comment: 'Spot on' },
          { questionId: 'q2', marksAwarded: 3.5, comment: 'Check sin(x)/x identity', flaggedForResubmit: true },
        ],
      },
    });
    assert.equal(gradeRes.status, 200);
    assert.equal(gradeRes.data.totalMarks, 7.5);

    // Solution is now unlocked for Student 1
    const sAsgAfter = await req(`/api/v1/assignments/${createdAssignmentId}`, { token: student1Token });
    assert.equal(sAsgAfter.data.assignment.solutionVisible, true);
    assert.ok(sAsgAfter.data.assignment.answer_key_text.includes('Factor'));

    // Error log auto-populated for Student 1
    const errLog = await req('/api/v1/error-log', { token: student1Token });
    assert.equal(errLog.status, 200);
    const limitEntry = errLog.data.entries.find(
      (e: { assignment_id: string }) => e.assignment_id === createdAssignmentId,
    );
    assert.ok(limitEntry);
    assert.equal(limitEntry.marks_awarded, 3.5);
    assert.equal(limitEntry.status, 'to_revise');

    // Student updates reflection & marks revised
    const updErr = await req(`/api/v1/error-log/${limitEntry.id}`, {
      method: 'PATCH',
      token: student1Token,
      body: { studentReflection: 'Memorize standard trig limits.', status: 'revised' },
    });
    assert.equal(updErr.status, 200);
    assert.equal(updErr.data.status, 'revised');

    // 8. Student opens anchored doubt thread, teacher replies & resolves
    const dRes = await req(`/api/v1/submissions/${sub1Id}/doubts`, {
      method: 'POST',
      token: student1Token,
      body: { pageId: sub1PageId, x: 0.4, y: 0.55, body: 'Should I use L-Hopital here?' },
    });
    assert.equal(dRes.status, 201);
    doubtThreadId = dRes.data.doubt.id;

    const rRes = await req(`/api/v1/doubts/${doubtThreadId}/messages`, {
      method: 'POST',
      token: teacherToken,
      body: { body: 'Stick with the standard sin(x)/x identity first.' },
    });
    assert.equal(rRes.status, 201);

    const resolveRes = await req(`/api/v1/doubts/${doubtThreadId}`, {
      method: 'PATCH',
      token: teacherToken,
      body: { status: 'resolved' },
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.data.status, 'resolved');

    // 9. Parent can read linked student's report & checked submission, not Student 2's
    const pDash = await req('/api/v1/dashboard/parent', { token: parentToken });
    assert.equal(pDash.status, 200);
    assert.ok(pDash.data.reports.length >= 1);
    assert.equal((await req(`/api/v1/submissions/${sub1Id}`, { token: parentToken })).status, 200);
    assert.equal((await req(`/api/v1/submissions/${sub2Id}`, { token: parentToken })).status, 403);

    // 10. Export PDF endpoint returns valid PDF bytes
    const pdfRes = await req(`/api/v1/submissions/${sub1Id}/export-pdf`, {
      method: 'POST',
      token: student1Token,
      body: { pages: [TINY_JPEG_DATA_URL, ALT_JPEG_DATA_URL] },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = Buffer.from(pdfRes.data as ArrayBuffer);
    assert.ok(pdfBytes.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'));
    assert.ok(pdfBytes.includes(Buffer.from('%%EOF')));

    // 11. Guided re-submission increments version
    const resub = await req(`/api/v1/assignments/${createdAssignmentId}/submissions`, {
      method: 'POST',
      token: student1Token,
      body: {
        studentNote: 'Fixed Q2 with standard identity',
        pages: [{ name: 'fixed.jpg', dataUrl: ALT_JPEG_DATA_URL }],
      },
    });
    assert.equal(resub.status, 201);
    assert.equal(resub.data.submission.version, 2);

    // 12. AI hints endpoint returns advisory checklist
    const aiRes = await req(`/api/v1/submissions/${sub1Id}/ai-hints`, {
      method: 'POST',
      token: teacherToken,
    });
    assert.equal(aiRes.status, 200);
    assert.equal(aiRes.data.mode, 'rule_based_preview');
    assert.ok(aiRes.data.hints.length > 0);
  });

  it('builds a valid multi-page PDF buffer directly', () => {
    const buf = buildPdfFromJpegs([
      Buffer.from(TINY_JPEG_B64, 'base64'),
      Buffer.from(ALT_JPEG_B64, 'base64'),
    ]);
    assert.ok(buf.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'));
    assert.ok(buf.toString('ascii').includes('/Count 2'));
    assert.ok(buf.toString('ascii').includes('xref'));
  });
});
