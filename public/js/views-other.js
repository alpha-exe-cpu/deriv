import { accuracyClass, api, esc, formatDate, statusBadge, toast } from './api.js';

export async function renderParentDashboard(container) {
  const data = await api('/api/v1/dashboard/parent');
  const reports = data.reports || [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Parent / Guardian Summary</h1>
        <p>Weekly progress report covering submission consistency, checked scores, and teacher remarks.</p>
      </div>
    </div>

    ${
      reports.length === 0
        ? '<div class="card empty-state"><strong>No linked students yet</strong>Ask your school admin to link your account to your student profile.</div>'
        : reports
            .map(
              (r) => `
          <div class="card mb-4">
            <div class="card-title">
              <span>${esc(r.student.name)} <span class="soft" style="font-weight:400;font-size:13px">(${esc(r.student.email)})</span></span>
              <span class="badge badge-primary">Weekly Digest</span>
            </div>

            <div class="grid grid-3 mb-4">
              <div class="stat-card" style="background:var(--surface-subtle)">
                <div class="stat-label">Submission Rate</div>
                <div class="stat-value primary">${r.submissionRate}%</div>
              </div>
              <div class="stat-card" style="background:var(--surface-subtle)">
                <div class="stat-label">On-Time Rate</div>
                <div class="stat-value">${r.onTimeRate}%</div>
              </div>
              <div class="stat-card" style="background:var(--surface-subtle)">
                <div class="stat-label">Average Score</div>
                <div class="stat-value green">${r.avgScorePct}%</div>
              </div>
            </div>

            <div class="grid grid-2">
              <div>
                <strong style="font-size:13.5px">Recent Teacher Remarks</strong>
                ${
                  (r.recentRemarks || []).length === 0
                    ? '<div class="muted mt-2" style="font-size:13px">No checked copies yet.</div>'
                    : `<div class="list-stack mt-2">
                        ${r.recentRemarks
                          .map(
                            (m) => `
                          <a class="list-row" href="#/submission/${esc(m.id)}">
                            <div class="list-row-main">
                              <strong>${esc(m.assignment_title)}</strong>
                              <div class="list-row-meta">
                                ${statusBadge(m.status)}
                                <span class="badge badge-primary">${m.total_marks} / ${m.max_marks}</span>
                                <span class="soft">${esc(formatDate(m.checked_at))}</span>
                              </div>
                              ${m.overall_remark ? `<div class="muted" style="font-size:12.5px;margin-top:4px">"${esc(m.overall_remark)}"</div>` : ''}
                            </div>
                          </a>
                        `,
                          )
                          .join('')}
                      </div>`
                }
              </div>

              <div>
                <strong style="font-size:13.5px">Topic Focus Areas</strong>
                ${
                  (r.topics || []).length === 0
                    ? '<div class="muted mt-2" style="font-size:13px">Topic analytics will appear once copies are graded.</div>'
                    : `<div class="list-stack mt-2">
                        ${r.topics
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
            </div>
          </div>
        `,
            )
            .join('')
    }
  `;
}

export async function renderAdminDashboard(container) {
  const data = await api('/api/v1/admin/overview');
  const { counts, users, classes, parentLinks } = data;
  const parents = users.filter((u) => u.role === 'parent');
  const students = users.filter((u) => u.role === 'student');

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Admin Oversight</h1>
        <p>Manage institution accounts, classes, feature toggles, and parent-student links.</p>
      </div>
    </div>

    <div class="grid grid-4 mb-4">
      <div class="stat-card"><div class="stat-label">Users</div><div class="stat-value primary">${counts.users}</div></div>
      <div class="stat-card"><div class="stat-label">Classes</div><div class="stat-value">${counts.classes}</div></div>
      <div class="stat-card"><div class="stat-label">Assignments</div><div class="stat-value">${counts.assignments}</div></div>
      <div class="stat-card"><div class="stat-label">Checked / Total</div><div class="stat-value green">${counts.checked} <span class="soft" style="font-size:16px">/ ${counts.submissions}</span></div></div>
    </div>

    <div class="grid grid-main-side mb-4">
      <div class="card">
        <div class="card-title"><span>Users & Roles</span></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
            <tbody>
              ${users
                .map(
                  (u) => `
                <tr>
                  <td><strong>${esc(u.name)}</strong></td>
                  <td class="muted">${esc(u.email)}</td>
                  <td>
                    <select class="btn btn-sm" data-user-role="${esc(u.id)}">
                      ${['student', 'teacher', 'parent', 'admin']
                        .map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`)
                        .join('')}
                    </select>
                  </td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>Link Parent to Student</span></div>
        <form id="parent-link-form" class="mb-3">
          <div class="field">
            <label>Parent Account</label>
            <select id="link-parent" required>
              ${parents.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.email)})</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Student Account</label>
            <select id="link-student" required>
              ${students.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.email)})</option>`).join('')}
            </select>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Link Accounts</button>
        </form>
        <div class="list-stack">
          ${parentLinks
            .map(
              (l) => `<div class="list-row" style="padding:8px 10px"><span><strong>${esc(l.parent_name)}</strong> → ${esc(l.student_name)}</span></div>`,
            )
            .join('')}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span>Classes & Leaderboard Toggles</span></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Class</th><th>Subject</th><th>Teacher</th><th>Students</th><th>Invite</th><th>Leaderboard</th></tr></thead>
          <tbody>
            ${classes
              .map(
                (c) => `
              <tr>
                <td><a href="#/classes/${esc(c.id)}"><strong>${esc(c.name)}</strong></a></td>
                <td>${esc(c.subject)}</td>
                <td>${esc(c.teacher_name)}</td>
                <td>${c.student_count}</td>
                <td class="mono">${esc(c.invite_code)}</td>
                <td>
                  <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
                    <input type="checkbox" data-toggle-lb="${esc(c.id)}" ${c.leaderboard_enabled ? 'checked' : ''} />
                    ${c.leaderboard_enabled ? 'On' : 'Off'}
                  </label>
                </td>
              </tr>
            `,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-user-role]').forEach((sel) =>
    sel.addEventListener('change', async () => {
      try {
        await api(`/api/v1/admin/users/${encodeURIComponent(sel.dataset.userRole)}/role`, {
          method: 'PATCH',
          body: { role: sel.value },
        });
        toast('Role updated.', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    }),
  );

  container.querySelector('#parent-link-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/v1/admin/parent-links', {
        method: 'POST',
        body: {
          parentId: container.querySelector('#link-parent').value,
          studentId: container.querySelector('#link-student').value,
        },
      });
      toast('Parent-student link added.', 'success');
      renderAdminDashboard(container);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-toggle-lb]').forEach((cb) =>
    cb.addEventListener('change', async () => {
      try {
        await api(`/api/v1/classes/${encodeURIComponent(cb.dataset.toggleLb)}`, {
          method: 'PATCH',
          body: { leaderboardEnabled: cb.checked },
        });
        toast('Leaderboard setting updated.', 'success');
        renderAdminDashboard(container);
      } catch (err) {
        toast(err.message, 'error');
      }
    }),
  );
}
