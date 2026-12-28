import {
  accuracyClass,
  api,
  difficultyBadge,
  dueBadge,
  esc,
  fileToDataUrl,
  formatDate,
  openModal,
  statusBadge,
  toast,
} from './api.js';
import { AnnotationController, FEEDBACK_STAMPS, flattenPageToJpeg } from './canvas.js';

export function openCreateClassModal(onCreated) {
  openModal(
    'Create Class / Batch',
    `
      <form id="create-class-form">
        <div class="field">
          <label>Class Name</label>
          <input id="cls-name" required placeholder="e.g. Organic Chemistry Lab" />
        </div>
        <div class="grid grid-2">
          <div class="field">
            <label>Subject</label>
            <input id="cls-subject" required placeholder="e.g. Chemistry" />
          </div>
          <div class="field">
            <label>Section / Batch</label>
            <input id="cls-section" placeholder="e.g. Batch B" />
          </div>
        </div>
        <div class="field">
          <label>Academic Year</label>
          <input id="cls-year" value="2026-27" />
        </div>
        <label style="display:flex;align-items:center;gap:8px;margin-bottom:16px;font-size:13.5px;cursor:pointer">
          <input type="checkbox" id="cls-lb" />
          Enable optional consistency leaderboard for this class
        </label>
        <div class="inline-row" style="justify-content:flex-end">
          <button type="submit" class="btn btn-primary">Create Class</button>
        </div>
      </form>
    `,
    (body, close) => {
      body.querySelector('#create-class-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/v1/classes', {
            method: 'POST',
            body: {
              name: body.querySelector('#cls-name').value.trim(),
              subject: body.querySelector('#cls-subject').value.trim(),
              section: body.querySelector('#cls-section').value.trim(),
              academicYear: body.querySelector('#cls-year').value.trim(),
              leaderboardEnabled: body.querySelector('#cls-lb').checked,
            },
          });
          toast(`Created "${res.class.name}" (Code: ${res.class.invite_code})`, 'success');
          close();
          onCreated?.(res.class);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },
  );
}

export async function openCreateAssignmentModal(onCreated, defaultClassId = '') {
  const { classes } = await api('/api/v1/classes');
  if (!classes || classes.length === 0) {
    toast('Create a class first before adding an assignment.', 'error');
    return;
  }

  let rubricRows = [
    { label: 'Q1', prompt: '', maxMarks: 5, topic: '' },
    { label: 'Q2', prompt: '', maxMarks: 5, topic: '' },
  ];

  openModal(
    'Create Assignment',
    `
      <form id="create-asg-form">
        <div class="field">
          <label>Class / Batch</label>
          <select id="asg-class" required>
            ${classes
              .map(
                (c) => `<option value="${esc(c.id)}" ${c.id === defaultClassId ? 'selected' : ''}>${esc(c.name)} (${esc(c.subject)})</option>`,
              )
              .join('')}
          </select>
        </div>
        <div class="field">
          <label>Assignment Title</label>
          <input id="asg-title" required placeholder="e.g. Worksheet 03: Linear Equations" />
        </div>
        <div class="grid grid-3">
          <div class="field">
            <label>Subject</label>
            <input id="asg-subject" required value="${esc(classes[0].subject)}" />
          </div>
          <div class="field">
            <label>Chapter / Topic</label>
            <input id="asg-topic" required placeholder="e.g. Algebra" />
          </div>
          <div class="field">
            <label>Difficulty</label>
            <select id="asg-diff">
              <option value="easy">Easy</option>
              <option value="medium" selected>Medium</option>
              <option value="hard">Hard</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label>Instructions</label>
          <textarea id="asg-desc" placeholder="Remind students to show intermediate steps and units…"></textarea>
        </div>
        <div class="grid grid-2">
          <div class="field">
            <label>Deadline</label>
            <input id="asg-due" type="datetime-local" />
          </div>
          <div class="field">
            <label>Scheduled Release (optional)</label>
            <input id="asg-release" type="datetime-local" />
          </div>
        </div>
        <div class="grid grid-2">
          <div class="field">
            <label>Publish Model Solution</label>
            <select id="asg-publish">
              <option value="after_check">After copy is checked</option>
              <option value="after_deadline">After deadline</option>
              <option value="manual">Manually by teacher</option>
              <option value="always">Always visible</option>
            </select>
          </div>
          <div class="field">
            <label>Options</label>
            <div style="display:flex;flex-direction:column;gap:5px;padding-top:6px;font-size:13px">
              <label style="font-weight:400;display:flex;gap:6px;align-items:center"><input type="checkbox" id="asg-late" checked /> Allow late submissions (flagged)</label>
              <label style="font-weight:400;display:flex;gap:6px;align-items:center"><input type="checkbox" id="asg-resub" checked /> Allow guided re-submissions</label>
            </div>
          </div>
        </div>

        <div class="card card-compact mb-3" style="background:var(--surface-subtle)">
          <div class="card-title">
            <span>Rubric Questions (Partial Marking)</span>
            <button type="button" class="btn btn-sm" id="btn-add-rubric">+ Add Q</button>
          </div>
          <div id="rubric-rows"></div>
        </div>

        <div class="field">
          <label>Answer Key / Rubric Notes</label>
          <textarea id="asg-key" placeholder="Step-by-step official solution shown side-by-side while checking…"></textarea>
        </div>
        <div class="field">
          <label>Optional Answer Key File (Image or PDF)</label>
          <input id="asg-key-file" type="file" accept="image/*,application/pdf" />
        </div>
        <div class="inline-row" style="justify-content:flex-end">
          <button type="submit" class="btn btn-primary">Publish Assignment</button>
        </div>
      </form>
    `,
    (body, close) => {
      const renderRubric = () => {
        const root = body.querySelector('#rubric-rows');
        root.innerHTML = rubricRows
          .map(
            (r, i) => `
          <div style="display:grid;grid-template-columns:60px 1fr 110px 72px 32px;gap:6px;margin-bottom:8px;align-items:center">
            <input data-r-idx="${i}" data-r-key="label" value="${esc(r.label)}" placeholder="Q1" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px" />
            <input data-r-idx="${i}" data-r-key="prompt" value="${esc(r.prompt)}" placeholder="Question prompt" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px" />
            <input data-r-idx="${i}" data-r-key="topic" value="${esc(r.topic)}" placeholder="Topic" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px" />
            <input data-r-idx="${i}" data-r-key="maxMarks" type="number" step="0.5" min="0.5" value="${r.maxMarks}" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px" />
            <button type="button" class="btn btn-ghost btn-sm" data-r-del="${i}">✕</button>
          </div>
        `,
          )
          .join('');
        root.querySelectorAll('input').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.rIdx);
            const k = inp.dataset.rKey;
            rubricRows[idx][k] = k === 'maxMarks' ? Number(inp.value) : inp.value;
          });
        });
        root.querySelectorAll('[data-r-del]').forEach((btn) =>
          btn.addEventListener('click', () => {
            if (rubricRows.length > 1) {
              rubricRows.splice(Number(btn.dataset.rDel), 1);
              renderRubric();
            }
          }),
        );
      };
      renderRubric();

      body.querySelector('#btn-add-rubric').addEventListener('click', () => {
        rubricRows.push({ label: `Q${rubricRows.length + 1}`, prompt: '', maxMarks: 5, topic: '' });
        renderRubric();
      });

      body.querySelector('#asg-class').addEventListener('change', (e) => {
        const picked = classes.find((c) => c.id === e.target.value);
        if (picked) body.querySelector('#asg-subject').value = picked.subject;
      });

      body.querySelector('#create-asg-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const defaultTopic = body.querySelector('#asg-topic').value.trim();
        const keyFileInput = body.querySelector('#asg-key-file');
        let answerKeyDataUrl = '';
        let answerKeyFileName = '';
        if (keyFileInput.files?.[0]) {
          answerKeyDataUrl = await fileToDataUrl(keyFileInput.files[0]);
          answerKeyFileName = keyFileInput.files[0].name;
        }
        const dueVal = body.querySelector('#asg-due').value;
        const relVal = body.querySelector('#asg-release').value;

        try {
          await api('/api/v1/assignments', {
            method: 'POST',
            body: {
              classId: body.querySelector('#asg-class').value,
              title: body.querySelector('#asg-title').value.trim(),
              subject: body.querySelector('#asg-subject').value.trim(),
              topic: defaultTopic,
              difficulty: body.querySelector('#asg-diff').value,
              description: body.querySelector('#asg-desc').value.trim(),
              dueAt: dueVal ? new Date(dueVal).toISOString() : null,
              releaseAt: relVal ? new Date(relVal).toISOString() : null,
              publishSolution: body.querySelector('#asg-publish').value,
              allowLate: body.querySelector('#asg-late').checked,
              allowResubmission: body.querySelector('#asg-resub').checked,
              answerKeyText: body.querySelector('#asg-key').value.trim(),
              answerKeyDataUrl,
              answerKeyFileName,
              rubric: rubricRows.map((r, i) => ({
                id: `q${i + 1}`,
                label: r.label.trim() || `Q${i + 1}`,
                prompt: r.prompt.trim(),
                maxMarks: Number(r.maxMarks) || 1,
                topic: r.topic.trim() || defaultTopic,
              })),
            },
          });
          toast('Assignment published!', 'success');
          close();
          onCreated?.();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    },
  );
}

export async function renderTeacherDashboard(container) {
  const data = await api('/api/v1/dashboard/teacher');
  const { summary, workload, pendingQueue, openDoubts, topicWeakness } = data;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Teacher Workload Dashboard</h1>
        <p>Jump straight into the checking queue, review doubts, and spot weak topics.</p>
      </div>
      <div class="inline-row">
        <button class="btn" id="btn-t-new-class">+ New Class</button>
        <button class="btn btn-primary" id="btn-t-new-asg">+ New Assignment</button>
      </div>
    </div>

    <div class="grid grid-4 mb-4">
      <div class="stat-card">
        <div class="stat-label">Pending Copies</div>
        <div class="stat-value ${summary.pendingCopies > 0 ? 'red' : 'green'}">${summary.pendingCopies}</div>
        <div class="stat-sub">Waiting in checking queue</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Checked Copies</div>
        <div class="stat-value green">${summary.checkedCopies}</div>
        <div class="stat-sub">Returned with feedback</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Open Doubts</div>
        <div class="stat-value primary">${summary.openDoubts}</div>
        <div class="stat-sub">Anchored student questions</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Integrity Flags</div>
        <div class="stat-value ${summary.duplicateFlags > 0 ? 'red' : ''}">${summary.duplicateFlags}</div>
        <div class="stat-sub">Duplicate page hash matches</div>
      </div>
    </div>

    <div class="grid grid-main-side">
      <div class="grid">
        <div class="card">
          <div class="card-title">
            <span>Fast Checking Queue</span>
            ${pendingQueue[0] ? `<a class="btn btn-red btn-sm" href="#/check/${esc(pendingQueue[0].id)}">Start Checking →</a>` : ''}
          </div>
          ${
            pendingQueue.length === 0
              ? '<div class="empty-state"><strong>Queue cleared</strong>Every submitted copy has been checked.</div>'
              : `<div class="list-stack">
                  ${pendingQueue
                    .map(
                      (s) => `
                    <a class="list-row" href="#/check/${esc(s.id)}">
                      <div class="list-row-main">
                        <strong>${esc(s.student_name)} — ${esc(s.assignment_title)}</strong>
                        <div class="list-row-meta">
                          <span>${esc(s.class_name)}</span>
                          <span>·</span>
                          <span>${s.page_count} page${s.page_count === 1 ? '' : 's'}</span>
                          ${s.is_late ? '<span class="badge badge-amber">Late</span>' : ''}
                          ${s.duplicate_flag ? '<span class="badge badge-red">Duplicate match</span>' : ''}
                          ${statusBadge(s.status)}
                        </div>
                      </div>
                      <span class="btn btn-primary btn-sm">Check</span>
                    </a>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div class="card">
          <div class="card-title"><span>Workload by Class / Batch</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Class</th><th>Invite</th><th>Students</th><th>Pending</th><th>Checked</th></tr></thead>
              <tbody>
                ${workload
                  .map(
                    (c) => `
                  <tr>
                    <td><a href="#/classes/${esc(c.id)}"><strong>${esc(c.name)}</strong></a><div class="soft" style="font-size:12px">${esc(c.subject)} · ${esc(c.section || 'General')}</div></td>
                    <td class="mono">${esc(c.invite_code)}</td>
                    <td>${c.student_count}</td>
                    <td><span class="badge ${c.pending_count > 0 ? 'badge-red' : 'badge-neutral'}">${c.pending_count}</span></td>
                    <td><span class="badge badge-green">${c.checked_count}</span></td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <div class="card-title"><span>Open Anchored Doubts</span></div>
          ${
            openDoubts.length === 0
              ? '<div class="muted" style="font-size:13px">No unanswered doubts right now.</div>'
              : `<div class="list-stack">
                  ${openDoubts
                    .map(
                      (d) => `
                    <a class="list-row" href="#/check/${esc(d.submission_id)}">
                      <div class="list-row-main">
                        <strong>${esc(d.student_name)} · ${esc(d.assignment_title)}</strong>
                        <div class="muted" style="font-size:12.5px;margin-top:2px">${esc(d.question || 'Open thread')}</div>
                      </div>
                    </a>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div class="card">
          <div class="card-title"><span>Class Topic Accuracy</span></div>
          ${
            topicWeakness.length === 0
              ? '<div class="muted" style="font-size:13px">Grade a few copies to view topic-wise weakness bars.</div>'
              : `<div class="list-stack">
                  ${topicWeakness
                    .map((t) => {
                      const pct = Math.round(Number(t.accuracy_pct) || 0);
                      return `
                        <div>
                          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
                            <strong>${esc(t.topic)}</strong>
                            <span class="muted">${pct}% (${t.attempts} graded)</span>
                          </div>
                          <div class="bar-track"><div class="bar-fill ${accuracyClass(pct)}" style="width:${pct}%"></div></div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-t-new-class')?.addEventListener('click', () =>
    openCreateClassModal(() => renderTeacherDashboard(container)),
  );
  document.getElementById('btn-t-new-asg')?.addEventListener('click', () =>
    openCreateAssignmentModal(() => renderTeacherDashboard(container)),
  );
}

export async function renderTeacherClasses(container) {
  const { classes } = await api('/api/v1/classes');
  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Classes & Batches</h1>
        <p>Share the invite code so students can join instantly.</p>
      </div>
      <button class="btn btn-primary" id="btn-classes-create">+ Create Class</button>
    </div>
    ${
      classes.length === 0
        ? '<div class="card empty-state"><strong>No classes yet</strong>Create your first batch to start assigning homework.</div>'
        : `<div class="grid grid-3">
            ${classes
              .map(
                (c) => `
              <a class="card" href="#/classes/${esc(c.id)}" style="color:inherit;display:flex;flex-direction:column;gap:8px">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <span class="badge badge-primary">${esc(c.subject)}</span>
                  <span class="badge badge-neutral mono">${esc(c.invite_code)}</span>
                </div>
                <strong style="font-size:17px">${esc(c.name)}</strong>
                <div class="muted" style="font-size:13px">${esc(c.section || 'General')} · ${esc(c.academic_year)}</div>
                <div class="inline-row" style="margin-top:auto;padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;justify-content:space-between">
                  <span class="soft">${c.student_count || 0} students · ${c.assignment_count || 0} tasks</span>
                  ${c.pending_count ? `<span class="badge badge-red">${c.pending_count} pending</span>` : ''}
                </div>
              </a>
            `,
              )
              .join('')}
          </div>`
    }
  `;
  document.getElementById('btn-classes-create')?.addEventListener('click', () =>
    openCreateClassModal(() => renderTeacherClasses(container)),
  );
}

export async function renderClassDetail(container, classId, user) {
  const data = await api(`/api/v1/classes/${encodeURIComponent(classId)}`);
  const { class: c, roster, announcements, assignments, leaderboard } = data;
  const isManager = user.role === 'teacher' || user.role === 'admin';

  container.innerHTML = `
    <div class="page-header">
      <div>
        <a href="#/classes" class="soft" style="font-size:13px">← Back to Classes</a>
        <h1 class="mt-2">${esc(c.name)}</h1>
        <div class="list-row-meta mt-2">
          <span class="badge badge-primary">${esc(c.subject)}</span>
          <span class="badge badge-neutral">${esc(c.section || 'General')}</span>
          <span class="badge badge-neutral mono">Code: ${esc(c.invite_code)}</span>
          <span class="muted">${esc(c.teacher_name)}</span>
        </div>
      </div>
      ${
        isManager
          ? `<div class="inline-row">
              <label style="font-size:13px;display:flex;align-items:center;gap:6px;cursor:pointer">
                <input type="checkbox" id="cls-toggle-lb" ${c.leaderboard_enabled ? 'checked' : ''} /> Leaderboard
              </label>
              <button class="btn" id="btn-post-ann">+ Announcement</button>
              <button class="btn btn-primary" id="btn-cls-new-asg">+ Assignment</button>
            </div>`
          : ''
      }
    </div>

    <div class="grid grid-main-side">
      <div class="grid">
        <div class="card">
          <div class="card-title"><span>Assignments</span></div>
          ${
            assignments.length === 0
              ? '<div class="muted" style="font-size:13px">No assignments posted yet.</div>'
              : `<div class="list-stack">
                  ${assignments
                    .map(
                      (a) => `
                    <a class="list-row" href="#/assignments/${esc(a.id)}">
                      <div class="list-row-main">
                        <strong>${esc(a.title)}</strong>
                        <div class="list-row-meta">
                          <span>${esc(a.topic)}</span>
                          ${difficultyBadge(a.difficulty)}
                          ${dueBadge(a.due_at)}
                        </div>
                      </div>
                      ${isManager ? `<span class="badge badge-amber">${a.pending_count || 0} pending</span>` : `<span class="badge badge-primary">${a.max_marks} marks</span>`}
                    </a>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div class="card">
          <div class="card-title"><span>Announcements</span></div>
          ${
            announcements.length === 0
              ? '<div class="muted" style="font-size:13px">No announcements yet.</div>'
              : `<div class="list-stack">
                  ${announcements
                    .map(
                      (an) => `
                    <div class="rubric-box" style="margin-bottom:0">
                      <strong>${esc(an.title)}</strong>
                      <div class="muted mt-2" style="font-size:13.5px">${esc(an.body)}</div>
                      <div class="soft mt-2" style="font-size:11.5px">${esc(an.author_name)} · ${esc(formatDate(an.created_at, true))}</div>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>
      </div>

      <div class="grid">
        ${
          c.leaderboard_enabled && leaderboard.length > 0
            ? `<div class="card">
                <div class="card-title"><span>Consistency Leaderboard</span></div>
                <div class="list-stack">
                  ${leaderboard
                    .map(
                      (l, i) => `
                    <div class="list-row" style="padding:8px 12px">
                      <span><strong>#${i + 1}</strong> ${esc(l.name)}</span>
                      <span class="badge badge-primary">${l.points || 0} pts</span>
                    </div>
                  `,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }

        <div class="card">
          <div class="card-title"><span>Class Roster (${roster.length})</span></div>
          <div class="list-stack">
            ${roster
              .map(
                (r) => `
              <div class="list-row" style="padding:8px 12px">
                <div>
                  <strong style="font-size:13.5px">${esc(r.name)}</strong>
                  ${isManager && r.email ? `<div class="soft" style="font-size:11.5px">${esc(r.email)} · ${r.submission_count || 0} submitted</div>` : ''}
                </div>
                ${isManager && r.avg_pct !== null && r.avg_pct !== undefined ? `<span class="badge badge-primary">${r.avg_pct}%</span>` : ''}
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
      </div>
    </div>
  `;

  if (isManager) {
    container.querySelector('#cls-toggle-lb')?.addEventListener('change', async (e) => {
      await api(`/api/v1/classes/${encodeURIComponent(classId)}`, {
        method: 'PATCH',
        body: { leaderboardEnabled: e.target.checked },
      });
      toast(`Leaderboard ${e.target.checked ? 'enabled' : 'disabled'}.`, 'success');
      renderClassDetail(container, classId, user);
    });
    container.querySelector('#btn-cls-new-asg')?.addEventListener('click', () =>
      openCreateAssignmentModal(() => renderClassDetail(container, classId, user), classId),
    );
    container.querySelector('#btn-post-ann')?.addEventListener('click', () => {
      openModal(
        'Post Class Announcement',
        `
          <form id="ann-form">
            <div class="field"><label>Title</label><input id="ann-title" required placeholder="e.g. Hint for Question 2" /></div>
            <div class="field"><label>Message</label><textarea id="ann-body" required placeholder="Share hints, schedule changes, or reminders…"></textarea></div>
            <button type="submit" class="btn btn-primary">Post to Class</button>
          </form>
        `,
        (body, close) => {
          body.querySelector('#ann-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              await api(`/api/v1/classes/${encodeURIComponent(classId)}/announcements`, {
                method: 'POST',
                body: {
                  title: body.querySelector('#ann-title').value.trim(),
                  body: body.querySelector('#ann-body').value.trim(),
                },
              });
              toast('Announcement posted!', 'success');
              close();
              renderClassDetail(container, classId, user);
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      );
    });
  }
}

export async function renderTeacherAssignmentDetail(container, assignmentId) {
  const data = await api(`/api/v1/assignments/${encodeURIComponent(assignmentId)}`);
  const { assignment: a, submissions } = data;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <a href="#/assignments" class="soft" style="font-size:13px">← Back to Assignments</a>
        <h1 class="mt-2">${esc(a.title)}</h1>
        <div class="list-row-meta mt-2">
          <span class="badge badge-primary">${esc(a.subject)}</span>
          <span class="badge badge-neutral">${esc(a.topic)}</span>
          ${difficultyBadge(a.difficulty)}
          ${dueBadge(a.due_at)}
          <span class="badge badge-neutral">${a.max_marks} marks</span>
        </div>
      </div>
      <div class="inline-row">
        <button class="btn" id="btn-pub-sol">${a.solution_published ? 'Solution Published' : 'Publish Solution Now'}</button>
        ${submissions[0] ? `<a class="btn btn-red" href="#/check/${esc(submissions[0].id)}">Open Checking Queue →</a>` : ''}
      </div>
    </div>

    <div class="grid grid-main-side">
      <div class="card">
        <div class="card-title"><span>Submissions (${submissions.length})</span></div>
        ${
          submissions.length === 0
            ? '<div class="empty-state"><strong>No submissions yet</strong>Students enrolled in this class will appear here as soon as they upload their work.</div>'
            : `<div class="list-stack">
                ${submissions
                  .map(
                    (s) => `
                  <a class="list-row" href="#/check/${esc(s.id)}">
                    <div class="list-row-main">
                      <strong>${esc(s.student_name)} <span class="badge badge-neutral">v${s.version}</span></strong>
                      <div class="list-row-meta">
                        ${statusBadge(s.status)}
                        <span>${s.page_count} page${s.page_count === 1 ? '' : 's'}</span>
                        ${s.is_late ? '<span class="badge badge-amber">Late</span>' : ''}
                        ${s.duplicate_flag ? '<span class="badge badge-red">Duplicate match</span>' : ''}
                        ${s.open_doubts > 0 ? `<span class="badge badge-blue">${s.open_doubts} doubt</span>` : ''}
                        ${s.total_marks !== null && s.total_marks !== undefined ? `<span class="badge badge-primary">${s.total_marks} / ${a.max_marks}</span>` : ''}
                      </div>
                    </div>
                    <span class="btn btn-sm btn-primary">${s.status === 'checked' ? 'Review' : 'Check'}</span>
                  </a>
                `,
                  )
                  .join('')}
              </div>`
        }
      </div>

      <div class="grid">
        <div class="card">
          <div class="card-title"><span>Rubric Breakdown</span></div>
          ${(a.rubric || [])
            .map(
              (q) => `
            <div class="rubric-box">
              <div class="rubric-box-head">
                <strong>${esc(q.label)} · ${esc(q.topic)}</strong>
                <span class="badge badge-primary">${q.maxMarks} m</span>
              </div>
              <div class="muted" style="font-size:13px">${esc(q.prompt || 'Complete solution')}</div>
            </div>
          `,
            )
            .join('')}
        </div>

        <div class="card">
          <div class="card-title"><span>Answer Key</span></div>
          ${a.answer_key_text ? `<div class="answer-key-box">${esc(a.answer_key_text)}</div>` : '<div class="muted" style="font-size:13px">No text key added.</div>'}
          ${a.answer_key_file_id ? `<a class="btn btn-sm mt-3" href="/api/v1/files/${esc(a.answer_key_file_id)}" target="_blank" rel="noopener">Open Key File</a>` : ''}
        </div>
      </div>
    </div>
  `;

  container.querySelector('#btn-pub-sol')?.addEventListener('click', async () => {
    await api(`/api/v1/assignments/${encodeURIComponent(assignmentId)}`, {
      method: 'PATCH',
      body: { solutionPublished: !a.solution_published },
    });
    toast(a.solution_published ? 'Solution hidden.' : 'Model solution released to students!', 'success');
    renderTeacherAssignmentDetail(container, assignmentId);
  });
}

export async function renderTeacherCheckingWorkbench(container, submissionId) {
  const data = await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}`);
  const { submission: s, pages, questionMarks, voiceNotes, doubts, queue } = data;
  const rubric = s.rubric || [];

  let activePageIdx = 0;
  let sideTab = 'grade';
  let activeTool = 'pen';
  let activeColor = '#c82829';
  let activeSize = 3;
  let activeStamp = FEEDBACK_STAMPS[0];
  let dirtyAnnotations = false;
  let controller = null;
  let aiResult = null;
  let mediaRecorder = null;
  let recordingChunks = [];

  // Local marks state
  const marksMap = {};
  for (const q of rubric) {
    const existing = questionMarks.find((m) => m.question_id === q.id);
    marksMap[q.id] = {
      marksAwarded: existing ? existing.marks_awarded : 0,
      comment: existing ? existing.comment : '',
      flaggedForResubmit: existing ? Boolean(existing.flagged_for_resubmit) : false,
    };
  }
  let overallRemark = s.overall_remark || '';

  const qIdx = queue.findIndex((item) => item.id === s.id);
  const prevSub = qIdx > 0 ? queue[qIdx - 1] : null;
  const nextSub = qIdx !== -1 && qIdx < queue.length - 1 ? queue[qIdx + 1] : null;

  const saveAnnotations = async (silent = false) => {
    const page = pages[activePageIdx];
    if (!page || !controller) return;
    const list = controller.getAnnotations();
    page.annotations = structuredClone(list);
    await api(
      `/api/v1/submissions/${encodeURIComponent(submissionId)}/pages/${encodeURIComponent(page.id)}/annotations`,
      { method: 'PUT', body: { annotations: list } },
    );
    dirtyAnnotations = false;
    if (!silent) toast('Annotations saved.', 'success');
  };

  const sumMarks = () =>
    Number(
      rubric.reduce((acc, q) => acc + (Number(marksMap[q.id]?.marksAwarded) || 0), 0).toFixed(2),
    );

  const openVoiceRecordModal = (page, x, y) => {
    openModal(
      'Pin Voice Note Feedback',
      `
        <div class="field">
          <label>Label for this step</label>
          <input id="vn-label" value="Explanation at marked step" maxlength="100" />
        </div>
        <div class="card card-compact mb-3" style="background:var(--surface-subtle);text-align:center">
          <div id="vn-status" class="muted mb-2">Ready to record short audio explanation.</div>
          <div class="inline-row" style="justify-content:center">
            <button type="button" class="btn btn-red" id="vn-start">● Start Recording</button>
            <button type="button" class="btn" id="vn-stop" disabled>■ Stop</button>
          </div>
          <audio id="vn-preview" controls style="width:100%;margin-top:10px;display:none"></audio>
        </div>
        <div class="inline-row" style="justify-content:space-between">
          <span class="soft" style="font-size:12px">Or upload an audio file: <input type="file" id="vn-file" accept="audio/*" /></span>
          <button type="button" class="btn btn-primary" id="vn-save" disabled>Pin Voice Note</button>
        </div>
      `,
      (body, close) => {
        let recordedDataUrl = '';
        let durationSec = 0;
        let startedAt = 0;
        const statusEl = body.querySelector('#vn-status');
        const preview = body.querySelector('#vn-preview');
        const saveBtn = body.querySelector('#vn-save');

        body.querySelector('#vn-start').addEventListener('click', async () => {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            recordingChunks = [];
            mediaRecorder = new MediaRecorder(stream);
            mediaRecorder.ondataavailable = (ev) => {
              if (ev.data.size > 0) recordingChunks.push(ev.data);
            };
            mediaRecorder.onstop = async () => {
              stream.getTracks().forEach((t) => t.stop());
              const blob = new Blob(recordingChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
              recordedDataUrl = await fileToDataUrl(blob);
              durationSec = Math.round((Date.now() - startedAt) / 1000);
              preview.src = URL.createObjectURL(blob);
              preview.style.display = 'block';
              statusEl.textContent = `Recorded ${durationSec}s audio note.`;
              saveBtn.disabled = false;
            };
            startedAt = Date.now();
            mediaRecorder.start();
            statusEl.textContent = 'Recording… click Stop when done.';
            body.querySelector('#vn-start').disabled = true;
            body.querySelector('#vn-stop').disabled = false;
          } catch {
            statusEl.textContent = 'Microphone unavailable here — you can upload an audio clip instead.';
          }
        });

        body.querySelector('#vn-stop').addEventListener('click', () => {
          if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop();
          body.querySelector('#vn-start').disabled = false;
          body.querySelector('#vn-stop').disabled = true;
        });

        body.querySelector('#vn-file').addEventListener('change', async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          recordedDataUrl = await fileToDataUrl(f);
          preview.src = URL.createObjectURL(f);
          preview.style.display = 'block';
          statusEl.textContent = `Attached ${f.name}`;
          saveBtn.disabled = false;
        });

        saveBtn.addEventListener('click', async () => {
          try {
            const res = await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}/voice-notes`, {
              method: 'POST',
              body: {
                pageId: page.id,
                x,
                y,
                durationSec,
                label: body.querySelector('#vn-label').value.trim() || 'Voice note',
                audioDataUrl: recordedDataUrl,
              },
            });
            voiceNotes.push(res.voiceNote);
            toast('Voice note pinned to sheet!', 'success');
            close();
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      },
    );
  };

  const submitGrade = async (status) => {
    try {
      if (dirtyAnnotations) await saveAnnotations(true);
      await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}/grade`, {
        method: 'PUT',
        body: {
          status,
          overallRemark,
          questionMarks: rubric.map((q) => ({
            questionId: q.id,
            marksAwarded: Number(marksMap[q.id]?.marksAwarded) || 0,
            comment: marksMap[q.id]?.comment || '',
            flaggedForResubmit: Boolean(marksMap[q.id]?.flaggedForResubmit),
            addToErrorLog:
              (Number(marksMap[q.id]?.marksAwarded) || 0) < q.maxMarks ||
              Boolean(marksMap[q.id]?.flaggedForResubmit),
          })),
        },
      });
      s.status = status;
      s.total_marks = sumMarks();
      toast(
        status === 'resubmit_requested'
          ? 'Returned copy with re-attempt request.'
          : status === 'checked'
            ? `Checked & returned (${s.total_marks}/${s.max_marks}).`
            : 'Grading draft saved.',
        'success',
      );
      if (status === 'checked' && nextSub) {
        window.location.hash = `#/check/${nextSub.id}`;
      } else {
        render();
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const onKeyDown = (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveAnnotations(false);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      controller?.undo();
    } else if (e.key.toLowerCase() === 'j' && nextSub) {
      window.location.hash = `#/check/${nextSub.id}`;
    } else if (e.key.toLowerCase() === 'k' && prevSub) {
      window.location.hash = `#/check/${prevSub.id}`;
    } else if (['1', '2', '3', '4', '5', '6', '7'].includes(e.key)) {
      const map = { 1: 'pen', 2: 'highlighter', 3: 'tick', 4: 'cross', 5: 'text', 6: 'stamp', 7: 'eraser' };
      activeTool = map[e.key];
      controller?.setTool(activeTool);
      renderToolbarActiveState();
    }
  };

  const renderToolbarActiveState = () => {
    container.querySelectorAll('[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === activeTool);
    });
  };

  window.addEventListener('keydown', onKeyDown);

  const render = () => {
    controller?.destroy();
    const page = pages[activePageIdx];
    const pageDoubts = doubts.filter((d) => d.page_id === page?.id);
    const pageVoices = voiceNotes.filter((v) => v.page_id === page?.id);
    const isPdf = page?.mime_type === 'application/pdf';

    container.innerHTML = `
      <div class="workbench-header">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <a href="#/assignments/${esc(s.assignment_id)}" class="btn btn-ghost btn-sm">← Batch</a>
          <strong>${esc(s.student_name)}</strong>
          <span class="soft">·</span>
          <span class="muted">${esc(s.assignment_title)}</span>
          ${statusBadge(s.status)}
          ${s.is_late ? '<span class="badge badge-amber">Late</span>' : ''}
          ${s.duplicate_flag ? `<span class="badge badge-red" title="${esc(s.duplicate_note)}">⚠ Duplicate match</span>` : ''}
        </div>
        <div class="inline-row">
          <span class="soft" style="font-size:12px">Queue ${qIdx + 1}/${queue.length} <span class="mono">(K / J)</span></span>
          <button class="btn btn-sm" id="btn-q-prev" ${!prevSub ? 'disabled' : ''}>← Prev</button>
          <button class="btn btn-sm" id="btn-q-next" ${!nextSub ? 'disabled' : ''}>Next →</button>
          <button class="btn btn-sm" id="btn-t-export-pdf">Export PDF</button>
        </div>
      </div>

      ${
        s.duplicate_flag
          ? `<div class="card card-compact mb-3" style="background:var(--red-soft);border-color:#efb8b8;color:var(--red);font-size:13px">
              <strong>Duplicate / Copy Alert:</strong> ${esc(s.duplicate_note)}
            </div>`
          : ''
      }

      <div class="workbench-grid">
        <div class="canvas-panel">
          <div class="canvas-toolbar">
            ${pages
              .map(
                (p, i) => `
              <button class="tool-btn ${i === activePageIdx ? 'active-blue' : ''}" data-pg-switch="${i}">P${p.page_number}</button>
            `,
              )
              .join('')}
            <span style="width:1px;height:22px;background:var(--border);margin:0 2px"></span>
            <button class="tool-btn ${activeTool === 'pen' ? 'active' : ''}" data-tool="pen" title="Pen (1)">Pen</button>
            <button class="tool-btn ${activeTool === 'highlighter' ? 'active' : ''}" data-tool="highlighter" title="Highlighter (2)">Highlight</button>
            <button class="tool-btn ${activeTool === 'tick' ? 'active' : ''}" data-tool="tick" title="Tick (3)">✓</button>
            <button class="tool-btn ${activeTool === 'cross' ? 'active' : ''}" data-tool="cross" title="Cross (4)">✗</button>
            <button class="tool-btn ${activeTool === 'text' ? 'active' : ''}" data-tool="text" title="Inline note (5)">Note</button>
            <button class="tool-btn ${activeTool === 'eraser' ? 'active' : ''}" data-tool="eraser" title="Eraser (7)">Erase</button>
            <button class="tool-btn ${activeTool === 'voice' ? 'active' : ''}" data-tool="voice" title="Pin voice note">♪ Voice</button>
            <span style="width:1px;height:22px;background:var(--border);margin:0 2px"></span>
            ${['#c82829', '#1d4ed8', '#15803d', '#b45309']
              .map(
                (col) => `<button type="button" class="color-swatch ${activeColor === col ? 'active' : ''}" data-color="${col}" style="background:${col}" aria-label="Color ${col}"></button>`,
              )
              .join('')}
            <select id="stroke-size" class="tool-btn" style="padding:4px 6px">
              <option value="2" ${activeSize === 2 ? 'selected' : ''}>Fine</option>
              <option value="3" ${activeSize === 3 ? 'selected' : ''}>Med</option>
              <option value="6" ${activeSize === 6 ? 'selected' : ''}>Thick</option>
            </select>
            <button class="tool-btn" id="btn-undo" title="Undo (Ctrl+Z)">↶</button>
            <button class="tool-btn" id="btn-redo" title="Redo">↷</button>
            <button class="tool-btn" id="btn-clear-pg" title="Clear page">Clear</button>
            <button class="btn btn-sm btn-primary" id="btn-save-ann" style="margin-left:auto">Save Ink</button>
          </div>

          <div class="stamp-bar">
            <span class="soft" style="font-size:11.5px;align-self:center;font-weight:600">Stamps:</span>
            ${FEEDBACK_STAMPS.map(
              (st) => `<button type="button" class="stamp-chip ${activeTool === 'stamp' && activeStamp === st ? 'active' : ''}" data-stamp="${esc(st)}">${esc(st)}</button>`,
            ).join('')}
          </div>

          <div class="canvas-stage">
            ${
              !page
                ? '<div class="muted">No page uploaded.</div>'
                : isPdf
                  ? `<div class="card" style="text-align:center;max-width:480px">
                      <strong>PDF Submission</strong>
                      <p class="muted">${esc(page.original_name)}</p>
                      <a class="btn btn-primary" href="/api/v1/files/${esc(page.file_id)}" target="_blank" rel="noopener">Open PDF in New Tab</a>
                    </div>`
                  : `<div class="paper-frame">
                      <img class="page-img" id="t-page-img" src="/api/v1/files/${esc(page.file_id)}" alt="Student page ${page.page_number}" />
                      <canvas class="annot-canvas" id="t-annot-canvas"></canvas>
                      <div class="pin-layer">
                        ${pageDoubts
                          .map(
                            (d) => `
                          <button type="button" class="pin-marker pin-doubt ${d.status === 'resolved' ? 'resolved' : ''}" style="left:${d.x * 100}%;top:${d.y * 100}%" data-goto-doubts="1">?</button>
                        `,
                          )
                          .join('')}
                        ${pageVoices
                          .map(
                            (v) => `
                          <button type="button" class="pin-marker pin-voice" style="left:${v.x * 100}%;top:${v.y * 100}%" title="${esc(v.label)}">♪</button>
                        `,
                          )
                          .join('')}
                      </div>
                    </div>`
            }
          </div>
        </div>

        <div class="side-panel">
          <div class="card card-compact">
            <div class="side-tabs mb-3">
              <button class="side-tab ${sideTab === 'grade' ? 'active' : ''}" data-side="grade">Marks</button>
              <button class="side-tab ${sideTab === 'key' ? 'active' : ''}" data-side="key">Answer Key</button>
              <button class="side-tab ${sideTab === 'doubts' ? 'active' : ''}" data-side="doubts">Doubts (${doubts.length})</button>
              <button class="side-tab ${sideTab === 'assist' ? 'active' : ''}" data-side="assist">Assist</button>
            </div>

            ${
              sideTab === 'grade'
                ? `
                  <div class="score-summary">
                    <span>Total Partial Marks</span>
                    <strong id="live-total">${sumMarks()} / ${s.max_marks}</strong>
                  </div>

                  ${
                    s.student_note
                      ? `<div class="rubric-box" style="background:#f3f6fb;font-size:12.5px"><strong>Student note:</strong> ${esc(s.student_note)}</div>`
                      : ''
                  }

                  ${rubric
                    .map((q) => {
                      const entry = marksMap[q.id];
                      return `
                        <div class="rubric-box">
                          <div class="rubric-box-head">
                            <div>
                              <strong>${esc(q.label)}</strong>
                              <span class="soft" style="font-size:12px"> · ${esc(q.topic)}</span>
                            </div>
                            <div class="inline-row" style="gap:4px">
                              <input type="number" step="0.5" min="0" max="${q.maxMarks}" value="${entry.marksAwarded}" class="mark-input" data-q-mark="${esc(q.id)}" />
                              <span class="soft">/ ${q.maxMarks}</span>
                            </div>
                          </div>
                          ${q.prompt ? `<div class="soft" style="font-size:12px;margin-bottom:6px">${esc(q.prompt)}</div>` : ''}
                          <input type="text" value="${esc(entry.comment)}" data-q-comment="${esc(q.id)}" placeholder="Step remark (auto-saved to Mistake Book if < full marks)…" style="width:100%;padding:6px 8px;border:1px solid var(--border);border-radius:6px;font-size:12.5px" />
                          <label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;color:var(--ink-muted);cursor:pointer">
                            <input type="checkbox" data-q-flag="${esc(q.id)}" ${entry.flaggedForResubmit ? 'checked' : ''} />
                            Flag for student re-attempt
                          </label>
                        </div>
                      `;
                    })
                    .join('')}

                  <div class="field">
                    <label>Overall Teacher Remark</label>
                    <textarea id="overall-remark" placeholder="Summarize strengths and next steps…">${esc(overallRemark)}</textarea>
                  </div>

                  <div class="grid grid-2" style="gap:8px">
                    <button class="btn" id="btn-save-draft">Save Draft</button>
                    <button class="btn" id="btn-req-resub" style="color:var(--red);border-color:#ebb5b5">Ask Re-attempt</button>
                  </div>
                  <button class="btn btn-red mt-2" id="btn-mark-checked" style="width:100%">
                    Mark Checked & Return ${nextSub ? '→ Next' : ''}
                  </button>

                  ${
                    voiceNotes.length > 0
                      ? `<div class="mt-3">
                          <strong style="font-size:12.5px">Pinned Voice Notes (${voiceNotes.length})</strong>
                          ${voiceNotes
                            .map(
                              (v) => `<div class="mt-2"><div class="soft" style="font-size:11.5px">${esc(v.label)}</div><audio controls src="/api/v1/files/${esc(v.file_id)}" style="width:100%;height:32px"></audio></div>`,
                            )
                            .join('')}
                        </div>`
                      : ''
                  }
                `
                : ''
            }

            ${
              sideTab === 'key'
                ? `
                  <div class="muted" style="font-size:12.5px;margin-bottom:8px">Side-by-side official rubric & solution:</div>
                  ${s.answer_key_text ? `<div class="answer-key-box">${esc(s.answer_key_text)}</div>` : '<div class="muted">No text answer key provided.</div>'}
                  ${
                    s.answer_key_file_id
                      ? `<div class="mt-3"><img src="/api/v1/files/${esc(s.answer_key_file_id)}" alt="Answer key" style="width:100%;border:1px solid var(--border);border-radius:8px" /></div>`
                      : ''
                  }
                `
                : ''
            }

            ${
              sideTab === 'doubts'
                ? doubts.length === 0
                  ? '<div class="muted" style="font-size:13px">No doubts pinned on this submission yet.</div>'
                  : doubts
                      .map(
                        (d) => `
                    <div class="doubt-card">
                      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                        <span class="badge ${d.status === 'resolved' ? 'badge-green' : 'badge-blue'}">${esc(d.status)}</span>
                        <button class="btn btn-ghost btn-sm" data-t-resolve="${esc(d.id)}" data-status="${d.status === 'resolved' ? 'open' : 'resolved'}">${d.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>
                      </div>
                      ${(d.messages || [])
                        .map(
                          (m) => `<div class="doubt-msg"><strong>${esc(m.author_name)}</strong><div>${esc(m.body)}</div></div>`,
                        )
                        .join('')}
                      <form class="inline-row mt-2" data-t-reply="${esc(d.id)}">
                        <input name="reply" placeholder="Reply…" required style="flex:1;padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px" />
                        <button type="submit" class="btn btn-sm btn-primary">Send</button>
                      </form>
                    </div>
                  `,
                      )
                      .join('')
                : ''
            }

            ${
              sideTab === 'assist'
                ? `
                  <p class="muted" style="font-size:12.5px;margin-top:0">Advisory step-check assistant (human teacher always approves final marks).</p>
                  <button class="btn btn-sm btn-primary mb-3" id="btn-run-assist">Run Check Hints</button>
                  ${
                    aiResult
                      ? `
                        <div class="soft" style="font-size:11.5px;margin-bottom:8px">${esc(aiResult.disclaimer)}</div>
                        <div class="list-stack">
                          ${aiResult.hints
                            .map(
                              (h) => `<div class="rubric-box" style="margin-bottom:0;border-left:3px solid ${h.severity === 'warn' ? 'var(--red)' : 'var(--primary)'};font-size:13px">${esc(h.text)}</div>`,
                            )
                            .join('')}
                        </div>
                      `
                      : ''
                  }
                `
                : ''
            }
          </div>
        </div>
      </div>
    `;

    // Initialize interactive canvas
    if (page && !isPdf) {
      const img = container.querySelector('#t-page-img');
      const canvas = container.querySelector('#t-annot-canvas');
      controller = new AnnotationController({
        canvas,
        img,
        initialAnnotations: page.annotations || [],
        readOnly: false,
        onChange: () => {
          dirtyAnnotations = true;
          const btn = container.querySelector('#btn-save-ann');
          if (btn) btn.textContent = 'Save Ink *';
        },
        onPinClick: (kind, x, y) => {
          if (kind === 'voice') {
            activeTool = 'pen';
            controller.setTool('pen');
            openVoiceRecordModal(page, x, y);
          }
        },
      });
      controller.setColor(activeColor);
      controller.setSize(activeSize);
      controller.setStamp(activeStamp);
      controller.setTool(activeTool);
    }

    container.querySelector('#btn-q-prev')?.addEventListener('click', () => {
      if (prevSub) window.location.hash = `#/check/${prevSub.id}`;
    });
    container.querySelector('#btn-q-next')?.addEventListener('click', () => {
      if (nextSub) window.location.hash = `#/check/${nextSub.id}`;
    });

    container.querySelectorAll('[data-pg-switch]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        if (dirtyAnnotations) await saveAnnotations(true);
        activePageIdx = Number(btn.dataset.pgSwitch);
        render();
      }),
    );

    container.querySelectorAll('[data-tool]').forEach((btn) =>
      btn.addEventListener('click', () => {
        activeTool = btn.dataset.tool;
        controller?.setTool(activeTool);
        if (activeTool === 'voice') {
          toast('Tap any spot on the sheet to pin a voice note.', 'info');
        }
        container.querySelectorAll('[data-stamp]').forEach((c) => c.classList.remove('active'));
        renderToolbarActiveState();
      }),
    );

    container.querySelectorAll('[data-stamp]').forEach((chip) =>
      chip.addEventListener('click', () => {
        activeStamp = chip.dataset.stamp;
        activeTool = 'stamp';
        controller?.setStamp(activeStamp);
        container.querySelectorAll('[data-stamp]').forEach((c) => c.classList.toggle('active', c === chip));
        renderToolbarActiveState();
      }),
    );

    container.querySelectorAll('[data-color]').forEach((sw) =>
      sw.addEventListener('click', () => {
        activeColor = sw.dataset.color;
        controller?.setColor(activeColor);
        container.querySelectorAll('[data-color]').forEach((el) => el.classList.toggle('active', el === sw));
      }),
    );

    container.querySelector('#stroke-size')?.addEventListener('change', (e) => {
      activeSize = Number(e.target.value);
      controller?.setSize(activeSize);
    });

    container.querySelector('#btn-undo')?.addEventListener('click', () => controller?.undo());
    container.querySelector('#btn-redo')?.addEventListener('click', () => controller?.redo());
    container.querySelector('#btn-clear-pg')?.addEventListener('click', () => {
      if (confirm('Clear all ink annotations on this page?')) controller?.clear();
    });
    container.querySelector('#btn-save-ann')?.addEventListener('click', () => saveAnnotations(false));

    container.querySelectorAll('[data-side]').forEach((btn) =>
      btn.addEventListener('click', () => {
        sideTab = btn.dataset.side;
        render();
      }),
    );

    container.querySelectorAll('[data-goto-doubts]').forEach((btn) =>
      btn.addEventListener('click', () => {
        sideTab = 'doubts';
        render();
      }),
    );

    container.querySelectorAll('[data-q-mark]').forEach((inp) =>
      inp.addEventListener('input', () => {
        const qid = inp.dataset.qMark;
        marksMap[qid].marksAwarded = Number(inp.value) || 0;
        const tot = container.querySelector('#live-total');
        if (tot) tot.textContent = `${sumMarks()} / ${s.max_marks}`;
      }),
    );

    container.querySelectorAll('[data-q-comment]').forEach((inp) =>
      inp.addEventListener('input', () => {
        marksMap[inp.dataset.qComment].comment = inp.value;
      }),
    );

    container.querySelectorAll('[data-q-flag]').forEach((cb) =>
      cb.addEventListener('change', () => {
        marksMap[cb.dataset.qFlag].flaggedForResubmit = cb.checked;
      }),
    );

    container.querySelector('#overall-remark')?.addEventListener('input', (e) => {
      overallRemark = e.target.value;
    });

    container.querySelector('#btn-save-draft')?.addEventListener('click', () => submitGrade('in_review'));
    container.querySelector('#btn-req-resub')?.addEventListener('click', () => submitGrade('resubmit_requested'));
    container.querySelector('#btn-mark-checked')?.addEventListener('click', () => submitGrade('checked'));

    container.querySelector('#btn-run-assist')?.addEventListener('click', async () => {
      aiResult = await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}/ai-hints`, {
        method: 'POST',
      });
      render();
    });

    container.querySelectorAll('[data-t-reply]').forEach((form) =>
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const tid = form.dataset.tReply;
        const text = form.querySelector('input[name="reply"]').value.trim();
        if (!text) return;
        const res = await api(`/api/v1/doubts/${encodeURIComponent(tid)}/messages`, {
          method: 'POST',
          body: { body: text },
        });
        const t = doubts.find((d) => d.id === tid);
        if (t) t.messages.push(res.message);
        render();
      }),
    );

    container.querySelectorAll('[data-t-resolve]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const tid = btn.dataset.tResolve;
        await api(`/api/v1/doubts/${encodeURIComponent(tid)}`, {
          method: 'PATCH',
          body: { status: btn.dataset.status },
        });
        const t = doubts.find((d) => d.id === tid);
        if (t) t.status = btn.dataset.status;
        render();
      }),
    );

    container.querySelector('#btn-t-export-pdf')?.addEventListener('click', async () => {
      const btn = container.querySelector('#btn-t-export-pdf');
      const imgPages = pages.filter((p) => p.mime_type !== 'application/pdf');
      if (imgPages.length === 0) return toast('Already a PDF.', 'info');
      btn.disabled = true;
      btn.textContent = 'Exporting…';
      try {
        if (dirtyAnnotations) await saveAnnotations(true);
        const jpegs = [];
        for (const p of imgPages) {
          jpegs.push(await flattenPageToJpeg(`/api/v1/files/${p.file_id}`, p.annotations || []));
        }
        const res = await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}/export-pdf`, {
          method: 'POST',
          body: { pages: jpegs },
          rawResponse: true,
        });
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `deriv-${s.student_name.replace(/[^\w\-]+/g, '_')}-${s.assignment_title.replace(/[^\w\-]+/g, '_')}.pdf`;
        link.click();
        URL.revokeObjectURL(url);
        toast('Exported checked copy PDF.', 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Export PDF';
      }
    });
  };

  render();
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    controller?.destroy();
  };
}
