import {
  accuracyClass,
  api,
  difficultyBadge,
  dueBadge,
  esc,
  formatDate,
  initials,
  openModal,
  statusBadge,
  toast,
} from './api.js';
import { AnnotationController, flattenPageToJpeg } from './canvas.js';
import { createPageItemFromFile, formatKb, processImagePage } from './uploader.js';

export async function renderStudentDashboard(container) {
  container.innerHTML = '<div class="muted">Loading your dashboard…</div>';
  const data = await api('/api/v1/dashboard/student');
  const { summary, pendingAssignments, recentSubmissions, topicAccuracy, announcements } = data;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Student Dashboard</h1>
        <p>Track pending homework, checked copies, and topics to revise.</p>
      </div>
      <div class="inline-row">
        <a class="btn" href="#/error-log">Error Log (${summary.errorLogOpen})</a>
        <a class="btn btn-primary" href="#/assignments">View Assignments</a>
      </div>
    </div>

    <div class="grid grid-4 mb-4">
      <div class="stat-card">
        <div class="stat-label">Pending Copies</div>
        <div class="stat-value ${summary.pendingCount > 0 ? 'red' : 'green'}">${summary.pendingCount}</div>
        <div class="stat-sub">Assignments awaiting upload</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">On-Time Rate</div>
        <div class="stat-value primary">${summary.onTimeRate}%</div>
        <div class="stat-sub">${summary.totalSubmissions} total submitted</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Average Score</div>
        <div class="stat-value green">${summary.avgScorePct}%</div>
        <div class="stat-sub">Across checked copies</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Study Streak</div>
        <div class="stat-value">${summary.streakDays} <span style="font-size:15px;font-weight:600;color:var(--ink-muted)">day${summary.streakDays === 1 ? '' : 's'}</span></div>
        <div class="stat-sub">${summary.errorLogOpen} mistake${summary.errorLogOpen === 1 ? '' : 's'} to revise</div>
      </div>
    </div>

    <div class="grid grid-main-side">
      <div class="grid">
        <div class="card">
          <div class="card-title">
            <span>Pending Assignments</span>
            <a class="btn btn-ghost btn-sm" href="#/assignments">All →</a>
          </div>
          ${
            pendingAssignments.length === 0
              ? '<div class="empty-state"><strong>All caught up</strong>No pending homework right now.</div>'
              : `<div class="list-stack">
                  ${pendingAssignments
                    .map(
                      (a) => `
                    <a class="list-row" href="#/assignments/${esc(a.id)}">
                      <div class="list-row-main">
                        <strong>${esc(a.title)}</strong>
                        <div class="list-row-meta">
                          <span>${esc(a.class_name)}</span>
                          <span>·</span>
                          <span>${esc(a.topic)}</span>
                          ${difficultyBadge(a.difficulty)}
                          ${dueBadge(a.due_at)}
                        </div>
                      </div>
                      <span class="btn btn-primary btn-sm">Upload</span>
                    </a>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div class="card">
          <div class="card-title">
            <span>Recent Checked & Submitted Copies</span>
            <a class="btn btn-ghost btn-sm" href="#/archive">Archive →</a>
          </div>
          ${
            recentSubmissions.length === 0
              ? '<div class="empty-state"><strong>No submissions yet</strong>Open an assignment to upload your first handwritten copy.</div>'
              : `<div class="list-stack">
                  ${recentSubmissions
                    .map(
                      (s) => `
                    <a class="list-row" href="#/submission/${esc(s.id)}">
                      <div class="list-row-main">
                        <strong>${esc(s.assignment_title)}${s.version > 1 ? ` <span class="badge badge-neutral">v${s.version}</span>` : ''}</strong>
                        <div class="list-row-meta">
                          <span>${esc(s.subject)} · ${esc(s.topic)}</span>
                          ${statusBadge(s.status)}
                          ${s.total_marks !== null && s.total_marks !== undefined ? `<span class="badge badge-primary">${s.total_marks} / ${s.max_marks}</span>` : ''}
                        </div>
                      </div>
                      <span class="soft" style="font-size:12px">${esc(formatDate(s.submitted_at))}</span>
                    </a>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <div class="card-title"><span>Topic-Wise Accuracy</span></div>
          ${
            topicAccuracy.length === 0
              ? '<div class="muted" style="font-size:13px">Checked question marks will populate your weak-area chart here.</div>'
              : `<div class="list-stack">
                  ${topicAccuracy
                    .map((t) => {
                      const pct = Math.round(Number(t.accuracy_pct) || 0);
                      return `
                        <div>
                          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
                            <strong>${esc(t.topic)}</strong>
                            <span class="muted">${pct}%</span>
                          </div>
                          <div class="bar-track"><div class="bar-fill ${accuracyClass(pct)}" style="width:${pct}%"></div></div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </div>

        <div class="card">
          <div class="card-title"><span>Class Announcements</span></div>
          ${
            announcements.length === 0
              ? '<div class="muted" style="font-size:13px">No announcements yet.</div>'
              : `<div class="list-stack">
                  ${announcements
                    .map(
                      (an) => `
                    <div style="padding-bottom:10px;border-bottom:1px solid var(--border)">
                      <strong style="font-size:13.5px">${esc(an.title)}</strong>
                      <div class="muted" style="font-size:12.5px;margin-top:2px">${esc(an.body)}</div>
                      <div class="soft" style="font-size:11.5px;margin-top:4px">${esc(an.class_name)} · ${esc(an.author_name)} · ${esc(formatDate(an.created_at))}</div>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
          }
        </div>
      </div>
    </div>
  `;
}

export async function renderStudentClasses(container) {
  const data = await api('/api/v1/classes');
  const classes = data.classes || [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>My Classes & Batches</h1>
        <p>Join a class using your teacher's 6-character invite code.</p>
      </div>
      <button class="btn btn-primary" id="btn-join-class">+ Join Class</button>
    </div>

    ${
      classes.length === 0
        ? '<div class="card empty-state"><strong>No classes joined yet</strong>Ask your teacher for an invite code (demo codes: <span class="mono">MTH10A</span>, <span class="mono">PHY11B</span>).</div>'
        : `<div class="grid grid-3">
            ${classes
              .map(
                (c) => `
              <a class="card" href="#/classes/${esc(c.id)}" style="color:inherit;display:flex;flex-direction:column;gap:8px">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <span class="badge badge-primary">${esc(c.subject)}</span>
                  <span class="soft mono" style="font-size:12px">${esc(c.invite_code)}</span>
                </div>
                <strong style="font-size:17px">${esc(c.name)}</strong>
                <div class="muted" style="font-size:13px">${esc(c.section || 'General')} · ${esc(c.teacher_name)}</div>
                <div class="soft" style="font-size:12.5px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border)">
                  ${c.assignment_count || 0} assignments · ${c.student_count || 0} students
                </div>
              </a>
            `,
              )
              .join('')}
          </div>`
    }
  `;

  document.getElementById('btn-join-class')?.addEventListener('click', () => {
    openModal(
      'Join a Class',
      `
        <form id="join-class-form">
          <div class="field">
            <label for="invite-code-input">Invite Code</label>
            <input id="invite-code-input" placeholder="e.g. MTH10A" maxlength="12" required style="text-transform:uppercase;letter-spacing:0.1em;font-weight:700" />
          </div>
          <div class="inline-row" style="justify-content:flex-end">
            <button type="submit" class="btn btn-primary">Join Class</button>
          </div>
        </form>
      `,
      (body, close) => {
        body.querySelector('#join-class-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const code = body.querySelector('#invite-code-input').value.trim();
          try {
            const res = await api('/api/v1/classes/join', {
              method: 'POST',
              body: { inviteCode: code },
            });
            toast(
              res.alreadyEnrolled
                ? `You are already in ${res.class.name}.`
                : `Joined ${res.class.name}!`,
              'success',
            );
            close();
            renderStudentClasses(container);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      },
    );
  });
}

export async function renderAssignmentsList(container, user) {
  const data = await api('/api/v1/assignments');
  const list = data.assignments || [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Assignments & Worksheets</h1>
        <p>${user.role === 'teacher' ? 'Manage worksheets, deadlines, and checking queues.' : 'Open any assignment to upload your handwritten pages or view feedback.'}</p>
      </div>
      ${user.role === 'teacher' || user.role === 'admin' ? '<button class="btn btn-primary" id="btn-new-asg-list">+ New Assignment</button>' : ''}
    </div>

    ${
      list.length === 0
        ? '<div class="card empty-state"><strong>No assignments found</strong>Assignments will appear here once published to your classes.</div>'
        : `<div class="list-stack">
            ${list
              .map(
                (a) => `
              <a class="list-row" href="#/assignments/${esc(a.id)}">
                <div class="list-row-main">
                  <strong>${esc(a.title)}</strong>
                  <div class="list-row-meta">
                    <span class="badge badge-primary">${esc(a.subject)}</span>
                    <span>${esc(a.topic)}</span>
                    <span>·</span>
                    <span>${esc(a.class_name)}</span>
                    ${difficultyBadge(a.difficulty)}
                    ${dueBadge(a.due_at)}
                  </div>
                </div>
                <div class="inline-row">
                  ${
                    user.role === 'student'
                      ? a.my_submission_id
                        ? `${statusBadge(a.my_submission_status)} ${a.my_total_marks !== null && a.my_total_marks !== undefined ? `<span class="badge badge-neutral">${a.my_total_marks}/${a.max_marks}</span>` : ''}`
                        : '<span class="btn btn-primary btn-sm">Submit Copy</span>'
                      : `<span class="badge badge-amber">${a.pending_count || 0} pending</span><span class="badge badge-green">${a.checked_count || 0} checked</span>`
                  }
                </div>
              </a>
            `,
              )
              .join('')}
          </div>`
    }
  `;

  if (user.role === 'teacher' || user.role === 'admin') {
    const btn = document.getElementById('btn-new-asg-list');
    btn?.addEventListener('click', async () => {
      const mod = await import('./views-teacher.js');
      mod.openCreateAssignmentModal(() => renderAssignmentsList(container, user));
    });
  }
}

export async function renderStudentAssignmentDetail(container, assignmentId) {
  const data = await api(`/api/v1/assignments/${encodeURIComponent(assignmentId)}`);
  const { assignment: a, submissions } = data;
  const rubric = a.rubric || [];

  let stagedPages = [];
  let lowBandwidth = false;

  const render = () => {
    const totalSavedBytes = stagedPages.reduce(
      (acc, p) => acc + Math.max(0, (p.originalBytes || 0) - (p.approxBytes || 0)),
      0,
    );
    const totalOutBytes = stagedPages.reduce((acc, p) => acc + (p.approxBytes || 0), 0);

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
      </div>

      <div class="grid grid-main-side">
        <div class="grid">
          <div class="card">
            <div class="card-title"><span>Instructions & Questions</span></div>
            <p class="muted" style="margin-top:0">${esc(a.description || 'Complete all questions neatly on paper showing every step.')}</p>
            ${
              a.attachment_file_id
                ? `<a class="btn btn-sm mb-3" href="/api/v1/files/${esc(a.attachment_file_id)}" target="_blank" rel="noopener">Open Attached Worksheet</a>`
                : ''
            }
            <div class="list-stack">
              ${rubric
                .map(
                  (q) => `
                <div class="rubric-box" style="margin-bottom:0">
                  <div class="rubric-box-head">
                    <strong>${esc(q.label)} · ${esc(q.topic)}</strong>
                    <span class="badge badge-primary">${q.maxMarks} mark${q.maxMarks === 1 ? '' : 's'}</span>
                  </div>
                  <div class="muted" style="font-size:13.5px">${esc(q.prompt || 'Show complete working steps.')}</div>
                </div>
              `,
                )
                .join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-title">
              <span>${submissions.length > 0 ? 'Upload Guided Re-submission' : 'Upload Handwritten Copy'}</span>
              <label style="font-size:12.5px;font-weight:500;display:flex;align-items:center;gap:6px;cursor:pointer">
                <input type="checkbox" id="toggle-low-bw" ${lowBandwidth ? 'checked' : ''} />
                Low-bandwidth mode
              </label>
            </div>

            ${
              submissions.length > 0 && !a.allow_resubmission
                ? '<div class="muted">Re-submissions are disabled for this assignment.</div>'
                : `
              <div class="dropzone" id="upload-dropzone">
                <input type="file" id="upload-file-input" accept="image/*,application/pdf" multiple capture="environment" style="display:none" />
                <strong style="display:block;margin-bottom:4px">Tap to capture photo, select images, or attach PDF</strong>
                <span class="muted" style="font-size:12.5px">Supports multi-page photos with brightness cleanup & compression</span>
              </div>

              ${
                stagedPages.length > 0
                  ? `
                <div class="inline-row mt-3" style="justify-content:space-between;font-size:12.5px">
                  <span class="muted">${stagedPages.length} page${stagedPages.length > 1 ? 's' : ''} ready · Total ${formatKb(totalOutBytes)}${totalSavedBytes > 1024 ? ` (saved ${formatKb(totalSavedBytes)})` : ''}</span>
                  <button class="btn btn-sm" id="btn-enhance-all">Auto-Enhance All</button>
                </div>
                <div class="upload-pages-grid">
                  ${stagedPages
                    .map(
                      (p, idx) => `
                    <div class="upload-page-card" data-idx="${idx}">
                      ${
                        p.isPdf
                          ? `<div style="height:190px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#f4f0e8;padding:12px;text-align:center"><strong class="mono">PDF</strong><span class="soft" style="font-size:11.5px;margin-top:4px">${esc(p.name)}</span></div>`
                          : `<img src="${p.dataUrl}" alt="Page ${idx + 1}" />`
                      }
                      <div class="upload-page-meta">
                        <div style="display:flex;justify-content:space-between;align-items:center">
                          <strong>Page ${idx + 1}</strong>
                          <span class="soft">${formatKb(p.approxBytes)}</span>
                        </div>
                        ${
                          p.isPdf
                            ? ''
                            : `
                          <label class="soft" style="font-size:11px">Brightness ${p.brightness}%
                            <input type="range" min="70" max="150" value="${p.brightness}" data-action="brightness" data-idx="${idx}" style="width:100%" />
                          </label>
                          <label class="soft" style="font-size:11px">Contrast ${p.contrast}%
                            <input type="range" min="80" max="190" value="${p.contrast}" data-action="contrast" data-idx="${idx}" style="width:100%" />
                          </label>
                        `
                        }
                        <div class="inline-row" style="gap:4px">
                          ${p.isPdf ? '' : `<button type="button" class="btn btn-sm" data-action="rotate" data-idx="${idx}" title="Rotate 90°">↻</button>`}
                          ${idx > 0 ? `<button type="button" class="btn btn-sm" data-action="up" data-idx="${idx}" title="Move earlier">←</button>` : ''}
                          ${idx < stagedPages.length - 1 ? `<button type="button" class="btn btn-sm" data-action="down" data-idx="${idx}" title="Move later">→</button>` : ''}
                          <button type="button" class="btn btn-sm" data-action="remove" data-idx="${idx}" style="margin-left:auto;color:var(--red)">✕</button>
                        </div>
                      </div>
                    </div>
                  `,
                    )
                    .join('')}
                </div>
              `
                  : ''
              }

              <div class="field mt-3">
                <label for="submission-note">Optional note for teacher</label>
                <textarea id="submission-note" placeholder="Mention any question where you tried an alternate method or had a doubt…"></textarea>
              </div>
              <button class="btn btn-primary" id="btn-submit-pages" ${stagedPages.length === 0 ? 'disabled' : ''}>
                ${submissions.length > 0 ? 'Submit Re-attempt' : 'Submit Assignment'}
              </button>
            `
            }
          </div>
        </div>

        <div class="grid">
          <div class="card">
            <div class="card-title"><span>Your Submissions</span></div>
            ${
              submissions.length === 0
                ? '<div class="muted" style="font-size:13px">No copy submitted yet.</div>'
                : `<div class="list-stack">
                    ${submissions
                      .map(
                        (s) => `
                      <a class="list-row" href="#/submission/${esc(s.id)}">
                        <div class="list-row-main">
                          <strong>Attempt v${s.version}</strong>
                          <div class="list-row-meta">
                            ${statusBadge(s.status)}
                            ${s.total_marks !== null && s.total_marks !== undefined ? `<span class="badge badge-primary">${s.total_marks}/${a.max_marks}</span>` : ''}
                          </div>
                        </div>
                        <span class="soft" style="font-size:12px">${esc(formatDate(s.submitted_at))}</span>
                      </a>
                    `,
                      )
                      .join('')}
                  </div>`
            }
          </div>

          <div class="card">
            <div class="card-title"><span>Reference Solution</span></div>
            ${
              a.solutionVisible
                ? `
                  ${a.answer_key_text ? `<div class="answer-key-box">${esc(a.answer_key_text)}</div>` : '<div class="muted">No text key provided.</div>'}
                  ${a.answer_key_file_id ? `<a class="btn btn-sm mt-3" href="/api/v1/files/${esc(a.answer_key_file_id)}" target="_blank" rel="noopener">Open Solution Sheet</a>` : ''}
                `
                : `<div class="muted" style="font-size:13px">Model solution will unlock automatically (${esc(String(a.publish_solution).replace('_', ' '))}).</div>`
            }
          </div>
        </div>
      </div>
    `;

    // Bind uploader events
    const dz = container.querySelector('#upload-dropzone');
    const fileInput = container.querySelector('#upload-file-input');
    const handleFiles = async (fileList) => {
      const files = [...fileList].slice(0, 20 - stagedPages.length);
      if (files.length === 0) return;
      for (const f of files) {
        try {
          const item = await createPageItemFromFile(f, lowBandwidth);
          stagedPages.push(item);
        } catch (err) {
          toast(`Skipped ${f.name}: ${err.message}`, 'error');
        }
      }
      render();
    };

    dz?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', (e) => handleFiles(e.target.files));
    dz?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    });
    dz?.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz?.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      handleFiles(e.dataTransfer.files);
    });

    container.querySelector('#toggle-low-bw')?.addEventListener('change', async (e) => {
      lowBandwidth = e.target.checked;
      for (const p of stagedPages) {
        if (!p.isPdf) {
          const res = await processImagePage(p.rawDataUrl, {
            rotation: p.rotation,
            brightness: p.brightness,
            contrast: p.contrast,
            lowBandwidth,
          });
          p.dataUrl = res.dataUrl;
          p.approxBytes = res.approxBytes;
        }
      }
      render();
    });

    container.querySelector('#btn-enhance-all')?.addEventListener('click', async () => {
      for (const p of stagedPages) {
        if (!p.isPdf) {
          p.brightness = 116;
          p.contrast = 142;
          const res = await processImagePage(p.rawDataUrl, {
            rotation: p.rotation,
            brightness: p.brightness,
            contrast: p.contrast,
            lowBandwidth,
          });
          p.dataUrl = res.dataUrl;
          p.approxBytes = res.approxBytes;
        }
      }
      toast('Enhanced handwriting clarity across all pages.', 'success');
      render();
    });

    container.querySelectorAll('[data-action]').forEach((el) => {
      const idx = Number(el.dataset.idx);
      const act = el.dataset.action;
      if (act === 'brightness' || act === 'contrast') {
        el.addEventListener('change', async () => {
          const p = stagedPages[idx];
          p[act] = Number(el.value);
          const res = await processImagePage(p.rawDataUrl, {
            rotation: p.rotation,
            brightness: p.brightness,
            contrast: p.contrast,
            lowBandwidth,
          });
          p.dataUrl = res.dataUrl;
          p.approxBytes = res.approxBytes;
          render();
        });
      } else {
        el.addEventListener('click', async () => {
          if (act === 'remove') stagedPages.splice(idx, 1);
          if (act === 'up' && idx > 0) {
            [stagedPages[idx - 1], stagedPages[idx]] = [stagedPages[idx], stagedPages[idx - 1]];
          }
          if (act === 'down' && idx < stagedPages.length - 1) {
            [stagedPages[idx + 1], stagedPages[idx]] = [stagedPages[idx], stagedPages[idx + 1]];
          }
          if (act === 'rotate') {
            const p = stagedPages[idx];
            p.rotation = (p.rotation + 90) % 360;
            const res = await processImagePage(p.rawDataUrl, {
              rotation: p.rotation,
              brightness: p.brightness,
              contrast: p.contrast,
              lowBandwidth,
            });
            p.dataUrl = res.dataUrl;
            p.approxBytes = res.approxBytes;
          }
          render();
        });
      }
    });

    container.querySelector('#btn-submit-pages')?.addEventListener('click', async () => {
      const btn = container.querySelector('#btn-submit-pages');
      btn.disabled = true;
      btn.textContent = 'Uploading…';
      try {
        const studentNote = container.querySelector('#submission-note')?.value || '';
        const res = await api(`/api/v1/assignments/${encodeURIComponent(assignmentId)}/submissions`, {
          method: 'POST',
          body: {
            studentNote,
            pages: stagedPages.map((p) => ({ name: p.name, dataUrl: p.dataUrl })),
          },
        });
        toast('Assignment submitted successfully!', 'success');
        window.location.hash = `#/submission/${res.submission.id}`;
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Submit Assignment';
      }
    });
  };

  render();
}

export async function renderCheckedSubmissionViewer(container, submissionId, user) {
  const data = await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}`);
  const { submission: s, pages, questionMarks, voiceNotes, doubts } = data;
  let activePageIdx = 0;
  let sideTab = 'feedback';
  let controller = null;

  const render = () => {
    controller?.destroy();
    const page = pages[activePageIdx];
    const pageDoubts = doubts.filter((d) => d.page_id === page?.id);
    const pageVoices = voiceNotes.filter((v) => v.page_id === page?.id);
    const isPdf = page?.mime_type === 'application/pdf';

    container.innerHTML = `
      <div class="workbench-header">
        <div>
          <a href="${user.role === 'parent' ? '#/parent' : '#/archive'}" class="soft" style="font-size:12.5px">← Back</a>
          <strong style="margin-left:10px;font-size:16px">${esc(s.assignment_title)}</strong>
          <span class="badge badge-neutral" style="margin-left:8px">v${s.version}</span>
          ${statusBadge(s.status)}
        </div>
        <div class="inline-row">
          ${s.total_marks !== null && s.total_marks !== undefined ? `<span class="badge badge-primary" style="font-size:13.5px;padding:5px 12px">${s.total_marks} / ${s.max_marks} marks</span>` : ''}
          ${
            s.status === 'resubmit_requested' || (s.allow_resubmission && user.role === 'student')
              ? `<a class="btn btn-sm" href="#/assignments/${esc(s.assignment_id)}">Re-attempt</a>`
              : ''
          }
          ${
            user.role === 'student' && !isPdf
              ? `<button class="btn btn-sm" id="btn-ask-doubt">Ask Doubt on Copy</button>`
              : ''
          }
          <button class="btn btn-primary btn-sm" id="btn-export-pdf">Export PDF</button>
        </div>
      </div>

      <div class="workbench-grid">
        <div class="canvas-panel">
          <div class="canvas-toolbar" style="justify-content:space-between">
            <div class="inline-row">
              ${pages
                .map(
                  (p, i) => `
                <button class="tool-btn ${i === activePageIdx ? 'active-blue' : ''}" data-page-idx="${i}">Page ${p.page_number}</button>
              `,
                )
                .join('')}
            </div>
            <span class="soft" id="viewer-hint" style="font-size:12px">
              ${isPdf ? 'PDF submission' : 'Red-pen annotations synced to original step positions'}
            </span>
          </div>
          <div class="canvas-stage">
            ${
              !page
                ? '<div class="muted">No page attached.</div>'
                : isPdf
                  ? `<div class="card" style="text-align:center;max-width:500px">
                      <strong>PDF Document Attached</strong>
                      <p class="muted">${esc(page.original_name)}</p>
                      <a class="btn btn-primary" href="/api/v1/files/${esc(page.file_id)}" target="_blank" rel="noopener">Open PDF</a>
                    </div>`
                  : `<div class="paper-frame" id="student-paper-frame">
                      <img class="page-img" id="student-page-img" src="/api/v1/files/${esc(page.file_id)}" alt="Submission page ${page.page_number}" />
                      <canvas class="annot-canvas" id="student-annot-canvas"></canvas>
                      <div class="pin-layer">
                        ${pageDoubts
                          .map(
                            (d, i) => `
                          <button type="button" class="pin-marker pin-doubt ${d.status === 'resolved' ? 'resolved' : ''}" style="left:${d.x * 100}%;top:${d.y * 100}%" title="Doubt thread #${i + 1}" data-open-doubt="${esc(d.id)}">?</button>
                        `,
                          )
                          .join('')}
                        ${pageVoices
                          .map(
                            (v) => `
                          <button type="button" class="pin-marker pin-voice" style="left:${v.x * 100}%;top:${v.y * 100}%" title="${esc(v.label)}" data-play-voice="${esc(v.file_id)}">♪</button>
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
              <button class="side-tab ${sideTab === 'feedback' ? 'active' : ''}" data-side="feedback">Marks & Feedback</button>
              <button class="side-tab ${sideTab === 'doubts' ? 'active' : ''}" data-side="doubts">Doubts (${doubts.length})</button>
              <button class="side-tab ${sideTab === 'key' ? 'active' : ''}" data-side="key">Solution</button>
            </div>

            ${
              sideTab === 'feedback'
                ? `
                  ${
                    s.overall_remark
                      ? `<div class="rubric-box" style="background:var(--red-soft);border-color:#f3c4c4">
                          <strong style="font-size:12px;text-transform:uppercase;color:var(--red)">Teacher Remark</strong>
                          <div class="mt-2" style="font-size:13.5px">${esc(s.overall_remark)}</div>
                        </div>`
                      : ''
                  }
                  ${
                    questionMarks.length === 0
                      ? '<div class="muted" style="font-size:13px">Your teacher has not finalized marks yet.</div>'
                      : questionMarks
                          .map(
                            (qm) => `
                        <div class="rubric-box">
                          <div class="rubric-box-head">
                            <strong>${esc(qm.question_label)} · ${esc(qm.topic)}</strong>
                            <span class="badge ${qm.marks_awarded >= qm.max_marks ? 'badge-green' : 'badge-amber'}">${qm.marks_awarded} / ${qm.max_marks}</span>
                          </div>
                          ${qm.comment ? `<div class="muted" style="font-size:13px">${esc(qm.comment)}</div>` : ''}
                          ${qm.flagged_for_resubmit ? '<div class="mt-2"><span class="badge badge-red">Flagged for re-attempt</span></div>' : ''}
                        </div>
                      `,
                          )
                          .join('')
                  }
                  ${
                    voiceNotes.length > 0
                      ? `<div class="mt-3">
                          <strong style="font-size:13px">Voice Feedback</strong>
                          ${voiceNotes
                            .map(
                              (v) => `
                            <div class="rubric-box mt-2">
                              <div style="font-size:12.5px;font-weight:600;margin-bottom:6px">${esc(v.label)} · ${esc(v.author_name)}</div>
                              <audio controls src="/api/v1/files/${esc(v.file_id)}" style="width:100%;height:34px"></audio>
                            </div>
                          `,
                            )
                            .join('')}
                        </div>`
                      : ''
                  }
                `
                : ''
            }

            ${
              sideTab === 'doubts'
                ? `
                  ${
                    doubts.length === 0
                      ? '<div class="muted" style="font-size:13px">No doubts pinned yet. Click <strong>Ask Doubt on Copy</strong> and tap a marked line on your sheet.</div>'
                      : doubts
                          .map(
                            (d) => `
                        <div class="doubt-card">
                          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                            <span class="badge ${d.status === 'resolved' ? 'badge-green' : 'badge-blue'}">${esc(d.status)}</span>
                            <button class="btn btn-ghost btn-sm" data-toggle-doubt="${esc(d.id)}" data-status="${d.status === 'resolved' ? 'open' : 'resolved'}">
                              ${d.status === 'resolved' ? 'Reopen' : 'Mark Resolved'}
                            </button>
                          </div>
                          ${(d.messages || [])
                            .map(
                              (m) => `
                            <div class="doubt-msg">
                              <strong>${esc(m.author_name)}</strong> <span class="soft" style="font-size:11.5px">${esc(m.author_role)}</span>
                              <div class="mt-1">${esc(m.body)}</div>
                            </div>
                          `,
                            )
                            .join('')}
                          <form class="inline-row mt-2" data-reply-doubt="${esc(d.id)}">
                            <input name="reply" placeholder="Reply in thread…" required style="flex:1;padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px" />
                            <button type="submit" class="btn btn-sm btn-primary">Send</button>
                          </form>
                        </div>
                      `,
                          )
                          .join('')
                  }
                `
                : ''
            }

            ${
              sideTab === 'key'
                ? s.solutionVisible
                  ? `
                      ${s.answer_key_text ? `<div class="answer-key-box">${esc(s.answer_key_text)}</div>` : '<div class="muted">No text key provided.</div>'}
                      ${s.answer_key_file_id ? `<a class="btn btn-sm mt-3" href="/api/v1/files/${esc(s.answer_key_file_id)}" target="_blank" rel="noopener">Open Solution Sheet</a>` : ''}
                    `
                  : '<div class="muted" style="font-size:13px">The model solution has not been released yet.</div>'
                : ''
            }
          </div>
        </div>
      </div>
    `;

    // Initialize read-only canvas
    if (page && !isPdf) {
      const img = container.querySelector('#student-page-img');
      const canvas = container.querySelector('#student-annot-canvas');
      controller = new AnnotationController({
        canvas,
        img,
        initialAnnotations: page.annotations || [],
        readOnly: true,
        onPinClick: async (kind, x, y) => {
          if (kind === 'doubt') {
            controller.setTool('pen');
            openModal(
              'Pin a Doubt on This Line',
              `
                <form id="new-doubt-form">
                  <div class="field">
                    <label>Your follow-up question</label>
                    <textarea id="doubt-text" required placeholder="Explain what confused you about this marked step…"></textarea>
                  </div>
                  <button type="submit" class="btn btn-primary">Post Doubt</button>
                </form>
              `,
              (body, close) => {
                body.querySelector('#new-doubt-form').addEventListener('submit', async (e) => {
                  e.preventDefault();
                  try {
                    const msg = body.querySelector('#doubt-text').value.trim();
                    const res = await api(`/api/v1/submissions/${encodeURIComponent(submissionId)}/doubts`, {
                      method: 'POST',
                      body: { pageId: page.id, x, y, body: msg },
                    });
                    doubts.push(res.doubt);
                    sideTab = 'doubts';
                    toast('Doubt pinned for your teacher!', 'success');
                    close();
                    render();
                  } catch (err) {
                    toast(err.message, 'error');
                  }
                });
              },
            );
          }
        },
      });
    }

    container.querySelector('#btn-ask-doubt')?.addEventListener('click', () => {
      if (!controller) return;
      controller.setTool('doubt');
      const hint = container.querySelector('#viewer-hint');
      if (hint) hint.textContent = 'Click directly on any line of the sheet to pin your doubt.';
      toast('Tap the spot on your sheet where you have a doubt.', 'info');
    });

    container.querySelectorAll('[data-page-idx]').forEach((btn) =>
      btn.addEventListener('click', () => {
        activePageIdx = Number(btn.dataset.pageIdx);
        render();
      }),
    );

    container.querySelectorAll('[data-side]').forEach((btn) =>
      btn.addEventListener('click', () => {
        sideTab = btn.dataset.side;
        render();
      }),
    );

    container.querySelectorAll('[data-open-doubt]').forEach((btn) =>
      btn.addEventListener('click', () => {
        sideTab = 'doubts';
        render();
      }),
    );

    container.querySelectorAll('[data-play-voice]').forEach((btn) =>
      btn.addEventListener('click', () => {
        sideTab = 'feedback';
        render();
      }),
    );

    container.querySelectorAll('[data-reply-doubt]').forEach((form) =>
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const tid = form.dataset.replyDoubt;
        const text = form.querySelector('input[name="reply"]').value.trim();
        if (!text) return;
        try {
          const res = await api(`/api/v1/doubts/${encodeURIComponent(tid)}/messages`, {
            method: 'POST',
            body: { body: text },
          });
          const thread = doubts.find((d) => d.id === tid);
          if (thread) thread.messages.push(res.message);
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      }),
    );

    container.querySelectorAll('[data-toggle-doubt]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const tid = btn.dataset.toggleDoubt;
        const newStatus = btn.dataset.status;
        try {
          await api(`/api/v1/doubts/${encodeURIComponent(tid)}`, {
            method: 'PATCH',
            body: { status: newStatus },
          });
          const thread = doubts.find((d) => d.id === tid);
          if (thread) thread.status = newStatus;
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      }),
    );

    container.querySelector('#btn-export-pdf')?.addEventListener('click', async () => {
      const btn = container.querySelector('#btn-export-pdf');
      const imgPages = pages.filter((p) => p.mime_type !== 'application/pdf');
      if (imgPages.length === 0) {
        toast('This submission is already a PDF.', 'info');
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Exporting…';
      try {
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
        link.download = `deriv-checked-${s.assignment_title.replace(/[^\w\-]+/g, '_')}.pdf`;
        link.click();
        URL.revokeObjectURL(url);
        toast('Checked copy exported as PDF.', 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Export PDF';
      }
    });
  };

  render();
  return () => controller?.destroy();
}

export async function renderErrorLog(container) {
  let subjectFilter = '';
  let statusFilter = '';

  const render = async () => {
    const params = new URLSearchParams();
    if (subjectFilter) params.set('subject', subjectFilter);
    if (statusFilter) params.set('status', statusFilter);
    const data = await api(`/api/v1/error-log?${params.toString()}`);
    const entries = data.entries || [];

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Error Log & Mistake Book</h1>
          <p>Questions where you lost marks are saved automatically for targeted revision.</p>
        </div>
        <div class="inline-row">
          <select id="err-subject" class="btn btn-sm">
            <option value="">All subjects</option>
            ${(data.subjects || [])
              .map((s) => `<option value="${esc(s)}" ${s === subjectFilter ? 'selected' : ''}>${esc(s)}</option>`)
              .join('')}
          </select>
          <select id="err-status" class="btn btn-sm">
            <option value="">All statuses</option>
            <option value="to_revise" ${statusFilter === 'to_revise' ? 'selected' : ''}>To Revise</option>
            <option value="revised" ${statusFilter === 'revised' ? 'selected' : ''}>Revised</option>
          </select>
        </div>
      </div>

      ${
        entries.length === 0
          ? '<div class="card empty-state"><strong>Your Mistake Book is clear</strong>Any marked-wrong or flagged questions will appear here automatically.</div>'
          : `<div class="list-stack">
              ${entries
                .map(
                  (e) => `
                <div class="card card-compact">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
                    <div>
                      <strong>${esc(e.assignment_title)} · ${esc(e.question_label)}</strong>
                      <div class="list-row-meta">
                        <span class="badge badge-primary">${esc(e.subject)}</span>
                        <span class="badge badge-neutral">${esc(e.topic)}</span>
                        <span class="badge badge-amber">${e.marks_awarded} / ${e.max_marks} marks</span>
                        <span class="badge ${e.status === 'revised' ? 'badge-green' : 'badge-red'}">${e.status === 'revised' ? 'Revised' : 'To Revise'}</span>
                      </div>
                    </div>
                    <div class="inline-row">
                      <a class="btn btn-sm" href="#/submission/${esc(e.submission_id)}">Open Sheet</a>
                      <button class="btn btn-sm ${e.status === 'revised' ? '' : 'btn-primary'}" data-toggle-err="${esc(e.id)}" data-next="${e.status === 'revised' ? 'to_revise' : 'revised'}">
                        ${e.status === 'revised' ? 'Move to Revise' : 'Mark Revised'}
                      </button>
                    </div>
                  </div>
                  ${e.teacher_note ? `<div class="mt-2 muted" style="font-size:13.5px"><strong>Teacher note:</strong> ${esc(e.teacher_note)}</div>` : ''}
                  <div class="field mt-2" style="margin-bottom:0">
                    <label style="font-size:11.5px;color:var(--ink-soft)">My takeaway / reflection</label>
                    <div class="inline-row">
                      <input type="text" value="${esc(e.student_reflection || '')}" data-refl-input="${esc(e.id)}" placeholder="Write how to avoid this mistake next time…" style="flex:1" />
                      <button class="btn btn-sm" data-save-refl="${esc(e.id)}">Save</button>
                    </div>
                  </div>
                </div>
              `,
                )
                .join('')}
            </div>`
      }
    `;

    container.querySelector('#err-subject')?.addEventListener('change', (e) => {
      subjectFilter = e.target.value;
      render();
    });
    container.querySelector('#err-status')?.addEventListener('change', (e) => {
      statusFilter = e.target.value;
      render();
    });
    container.querySelectorAll('[data-toggle-err]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        await api(`/api/v1/error-log/${encodeURIComponent(btn.dataset.toggleErr)}`, {
          method: 'PATCH',
          body: { status: btn.dataset.next },
        });
        toast('Error log updated.', 'success');
        render();
      }),
    );
    container.querySelectorAll('[data-save-refl]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const id = btn.dataset.saveRefl;
        const val = container.querySelector(`[data-refl-input="${id}"]`)?.value || '';
        await api(`/api/v1/error-log/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: { studentReflection: val },
        });
        toast('Reflection saved.', 'success');
      }),
    );
  };

  render();
}

export async function renderSubmissionArchive(container) {
  const data = await api('/api/v1/dashboard/student');
  const items = data.recentSubmissions || [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Submission Archive</h1>
        <p>Searchable timeline of every submitted and checked copy.</p>
      </div>
      <input type="search" id="archive-search" placeholder="Search title, subject, topic…" class="btn" style="text-align:left;min-width:240px;font-weight:400" />
    </div>
    <div id="archive-list"></div>
  `;

  const paint = (q) => {
    const query = q.trim().toLowerCase();
    const filtered = items.filter((s) =>
      !query ||
      `${s.assignment_title} ${s.subject} ${s.topic} ${s.class_name}`.toLowerCase().includes(query),
    );
    const root = container.querySelector('#archive-list');
    root.innerHTML =
      filtered.length === 0
        ? '<div class="card empty-state"><strong>No matching copies</strong></div>'
        : `<div class="list-stack">
            ${filtered
              .map(
                (s) => `
              <a class="list-row" href="#/submission/${esc(s.id)}">
                <div class="list-row-main">
                  <strong>${esc(s.assignment_title)} <span class="badge badge-neutral">v${s.version}</span></strong>
                  <div class="list-row-meta">
                    <span>${esc(s.subject)} · ${esc(s.topic)}</span>
                    ${statusBadge(s.status)}
                    ${s.is_late ? '<span class="badge badge-amber">Late</span>' : ''}
                    ${s.total_marks !== null && s.total_marks !== undefined ? `<span class="badge badge-primary">${s.total_marks} / ${s.max_marks}</span>` : ''}
                  </div>
                  ${s.overall_remark ? `<div class="soft" style="font-size:12.5px;margin-top:4px">"${esc(s.overall_remark)}"</div>` : ''}
                </div>
                <span class="soft" style="font-size:12px">${esc(formatDate(s.submitted_at))}</span>
              </a>
            `,
              )
              .join('')}
          </div>`;
  };

  paint('');
  container.querySelector('#archive-search')?.addEventListener('input', (e) => paint(e.target.value));
}
