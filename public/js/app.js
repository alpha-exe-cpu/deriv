import { api, esc, formatDate, initials, toast } from './api.js';
import { renderAdminDashboard, renderParentDashboard } from './views-other.js';
import {
  renderAssignmentsList,
  renderCheckedSubmissionViewer,
  renderErrorLog,
  renderStudentAssignmentDetail,
  renderStudentClasses,
  renderStudentDashboard,
  renderSubmissionArchive,
} from './views-student.js';
import {
  renderClassDetail,
  renderTeacherAssignmentDetail,
  renderTeacherCheckingWorkbench,
  renderTeacherClasses,
  renderTeacherDashboard,
} from './views-teacher.js';

let currentUser = null;
let unreadCount = 0;
let currentCleanup = null;
let notifOpen = false;

const DEMO_ACCOUNTS = [
  { label: 'Teacher', sub: 'Meera Nair', email: 'teacher@deriv.local' },
  { label: 'Student', sub: 'Aarav Sharma', email: 'aarav@deriv.local' },
  { label: 'Parent', sub: 'Rohan Sharma', email: 'parent@deriv.local' },
  { label: 'Admin', sub: 'Deriv Admin', email: 'admin@deriv.local' },
];

function defaultRouteFor(user) {
  if (!user) return '#/login';
  if (user.role === 'parent') return '#/parent';
  if (user.role === 'admin') return '#/admin';
  return '#/dashboard';
}

function navItemsFor(user) {
  if (user.role === 'teacher') {
    return [
      { hash: '#/dashboard', label: 'Workload & Queue' },
      { hash: '#/classes', label: 'Classes & Batches' },
      { hash: '#/assignments', label: 'Assignments' },
    ];
  }
  if (user.role === 'parent') {
    return [{ hash: '#/parent', label: 'Weekly Summary' }];
  }
  if (user.role === 'admin') {
    return [
      { hash: '#/admin', label: 'Admin Oversight' },
      { hash: '#/dashboard', label: 'Teacher Queue' },
      { hash: '#/classes', label: 'All Classes' },
      { hash: '#/assignments', label: 'All Assignments' },
    ];
  }
  return [
    { hash: '#/dashboard', label: 'Dashboard' },
    { hash: '#/assignments', label: 'Assignments' },
    { hash: '#/classes', label: 'My Classes' },
    { hash: '#/error-log', label: 'Error Log' },
    { hash: '#/archive', label: 'Archive' },
  ];
}

function renderAuthScreen() {
  const root = document.getElementById('app');
  let mode = 'login';

  const paint = () => {
    root.innerHTML = `
      <div class="auth-shell">
        <div class="auth-hero">
          <div class="brand-mark">
            <img src="/assets/icon.svg" alt="Deriv logo" />
            <span>Deriv</span>
          </div>
          <div class="auth-hero-copy">
            <h1>Every step checked.<br /><em>Every mark earned.</em></h1>
            <p>Online homework, assignments, and handwritten copy-checking for schools, colleges, coaching institutes, and exam prep.</p>
            <ul class="hero-points">
              <li><span class="hero-dot"></span>Multi-page photo/PDF upload with cleanup & low-bandwidth compression</li>
              <li><span class="hero-dot"></span>Fast red-pen vector canvas with partial marking, stamps & voice notes</li>
              <li><span class="hero-dot"></span>Anchored doubt threads, auto Mistake Book & PDF export</li>
              <li><span class="hero-dot"></span>API-first backend ready for the future native Android app</li>
            </ul>
          </div>
          <div class="auth-hero-foot">Deriv Platform · Open-source MIT License</div>
        </div>

        <div class="auth-panel">
          <div class="auth-card">
            <div class="auth-tabs">
              <button type="button" class="auth-tab ${mode === 'login' ? 'active' : ''}" id="tab-login">Sign In</button>
              <button type="button" class="auth-tab ${mode === 'register' ? 'active' : ''}" id="tab-reg">Create Account</button>
            </div>

            ${
              mode === 'login'
                ? `
                  <form id="auth-form">
                    <div class="field">
                      <label>Email</label>
                      <input type="email" id="auth-email" required placeholder="you@school.edu" />
                    </div>
                    <div class="field">
                      <label>Password</label>
                      <input type="password" id="auth-password" required placeholder="••••••••" />
                    </div>
                    <button type="submit" class="btn btn-primary" style="width:100%">Sign In to Deriv</button>
                  </form>
                `
                : `
                  <form id="auth-form">
                    <div class="field">
                      <label>Full Name</label>
                      <input type="text" id="auth-name" required placeholder="Your full name" />
                    </div>
                    <div class="field">
                      <label>Email</label>
                      <input type="email" id="auth-email" required placeholder="you@school.edu" />
                    </div>
                    <div class="field">
                      <label>Password</label>
                      <input type="password" id="auth-password" required minlength="6" placeholder="At least 6 characters" />
                    </div>
                    <div class="field">
                      <label>I am joining as a</label>
                      <select id="auth-role">
                        <option value="student">Student</option>
                        <option value="teacher">Teacher</option>
                        <option value="parent">Parent / Guardian</option>
                      </select>
                    </div>
                    <button type="submit" class="btn btn-primary" style="width:100%">Create Account</button>
                  </form>
                `
            }

            <div class="demo-grid">
              <div class="demo-grid-title">Quick Local Demo Sign-In (pw: deriv123)</div>
              <div class="demo-buttons">
                ${DEMO_ACCOUNTS.map(
                  (d) => `
                  <button type="button" class="demo-btn" data-demo-email="${esc(d.email)}">
                    <strong>${esc(d.label)}</strong>
                    <span>${esc(d.sub)}</span>
                  </button>
                `,
                ).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    root.querySelector('#tab-login').addEventListener('click', () => {
      mode = 'login';
      paint();
    });
    root.querySelector('#tab-reg').addEventListener('click', () => {
      mode = 'register';
      paint();
    });

    root.querySelector('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload =
          mode === 'login'
            ? {
                email: root.querySelector('#auth-email').value.trim(),
                password: root.querySelector('#auth-password').value,
              }
            : {
                name: root.querySelector('#auth-name').value.trim(),
                email: root.querySelector('#auth-email').value.trim(),
                password: root.querySelector('#auth-password').value,
                role: root.querySelector('#auth-role').value,
              };
        const res = await api(mode === 'login' ? '/api/v1/auth/login' : '/api/v1/auth/register', {
          method: 'POST',
          body: payload,
        });
        currentUser = res.user;
        unreadCount = 0;
        await refreshMe();
        window.location.hash = defaultRouteFor(currentUser);
        await route();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    root.querySelectorAll('[data-demo-email]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        try {
          const res = await api('/api/v1/auth/login', {
            method: 'POST',
            body: { email: btn.dataset.demoEmail, password: 'deriv123' },
          });
          currentUser = res.user;
          await refreshMe();
          window.location.hash = defaultRouteFor(currentUser);
          await route();
        } catch (err) {
          toast(err.message, 'error');
        }
      }),
    );
  };

  paint();
}

function renderAppShell(activeHash, title, fullBleed = false) {
  const root = document.getElementById('app');
  const nav = navItemsFor(currentUser);

  root.innerHTML = `
    <div class="app-shell">
      <div class="sidebar-overlay" id="sidebar-overlay"></div>
      <aside class="sidebar" id="app-sidebar">
        <a class="sidebar-brand" href="${defaultRouteFor(currentUser)}">
          <img src="/assets/icon.svg" alt="Deriv" />
          <div class="sidebar-brand-text">
            <strong>Deriv</strong>
            <span>Step-by-step</span>
          </div>
        </a>
        <nav class="nav-list">
          ${nav
            .map((item) => {
              const isActive =
                activeHash === item.hash ||
                (item.hash !== '#/dashboard' && activeHash.startsWith(item.hash + '/'));
              return `<a class="nav-item ${isActive ? 'active' : ''}" href="${item.hash}">${esc(item.label)}</a>`;
            })
            .join('')}
        </nav>
        <div class="sidebar-user">
          <div class="avatar" style="background:${esc(currentUser.avatarColor || '#1d4e5f')}">${esc(initials(currentUser.name))}</div>
          <div class="sidebar-user-meta">
            <strong>${esc(currentUser.name)}</strong>
            <span>${esc(currentUser.role)}</span>
          </div>
          <button class="btn btn-ghost btn-sm" id="btn-logout" title="Sign out">Exit</button>
        </div>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <button class="mobile-menu-btn" id="mobile-menu-btn" aria-label="Menu">☰</button>
            <div class="topbar-title">${esc(title)}</div>
          </div>
          <div class="topbar-right">
            <button class="btn btn-sm notif-btn" id="btn-notifs">
              Alerts ${unreadCount > 0 ? `<span class="badge badge-red">${unreadCount}</span>` : ''}
            </button>
          </div>
        </header>
        <div id="notif-slot"></div>
        <main class="page-content ${fullBleed ? 'full-bleed' : ''}" id="page-main"></main>
      </div>
    </div>
  `;

  const sidebar = document.getElementById('app-sidebar');
  const overlay = document.getElementById('sidebar-overlay');
  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
    sidebar.classList.toggle('open');
    overlay.classList.toggle('open');
  });
  overlay?.addEventListener('click', () => {
    sidebar.classList.remove('open');
    overlay.classList.remove('open');
  });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    await api('/api/v1/auth/logout', { method: 'POST' });
    currentUser = null;
    unreadCount = 0;
    notifOpen = false;
    window.location.hash = '#/login';
    renderAuthScreen();
  });

  document.getElementById('btn-notifs')?.addEventListener('click', async () => {
    notifOpen = !notifOpen;
    const slot = document.getElementById('notif-slot');
    if (!notifOpen) {
      slot.innerHTML = '';
      return;
    }
    const { notifications } = await api('/api/v1/notifications');
    slot.innerHTML = `
      <div class="notif-popover">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <strong>Notifications</strong>
          <button class="btn btn-ghost btn-sm" id="btn-read-all">Mark all read</button>
        </div>
        ${
          notifications.length === 0
            ? '<div class="muted" style="padding:12px;text-align:center;font-size:13px">No notifications yet.</div>'
            : notifications
                .map(
                  (n) => `
                <div class="notif-item ${n.is_read ? '' : 'unread'}" data-n-id="${esc(n.id)}" data-n-link="${esc(n.link_hash || '')}">
                  <strong style="font-size:13px">${esc(n.title)}</strong>
                  ${n.body ? `<div class="muted" style="font-size:12px;margin-top:2px">${esc(n.body)}</div>` : ''}
                  <div class="soft" style="font-size:11px;margin-top:3px">${esc(formatDate(n.created_at, true))}</div>
                </div>
              `,
                )
                .join('')
        }
      </div>
    `;
    slot.querySelector('#btn-read-all')?.addEventListener('click', async () => {
      await api('/api/v1/notifications/read-all', { method: 'POST' });
      unreadCount = 0;
      notifOpen = false;
      slot.innerHTML = '';
      document.getElementById('btn-notifs').innerHTML = 'Alerts';
    });
    slot.querySelectorAll('[data-n-id]').forEach((el) =>
      el.addEventListener('click', async () => {
        await api(`/api/v1/notifications/${encodeURIComponent(el.dataset.nId)}/read`, {
          method: 'POST',
        });
        notifOpen = false;
        slot.innerHTML = '';
        await refreshMe();
        if (el.dataset.nLink) window.location.hash = el.dataset.nLink;
        else route();
      }),
    );
  });

  return document.getElementById('page-main');
}

async function refreshMe() {
  const data = await api('/api/v1/auth/me');
  currentUser = data.user;
  unreadCount = data.unreadNotifications || 0;
}

async function route() {
  if (typeof currentCleanup === 'function') {
    currentCleanup();
    currentCleanup = null;
  }
  notifOpen = false;

  if (!currentUser) {
    renderAuthScreen();
    return;
  }

  let hash = window.location.hash || defaultRouteFor(currentUser);
  if (hash === '#/login' || hash === '#/' || hash === '') {
    hash = defaultRouteFor(currentUser);
    window.location.hash = hash;
    return;
  }

  try {
    let m;
    if (hash === '#/dashboard') {
      if (currentUser.role === 'teacher' || currentUser.role === 'admin') {
        const main = renderAppShell(hash, 'Workload & Queue');
        await renderTeacherDashboard(main);
      } else if (currentUser.role === 'parent') {
        window.location.hash = '#/parent';
      } else {
        const main = renderAppShell(hash, 'Student Dashboard');
        await renderStudentDashboard(main);
      }
      return;
    }

    if (hash === '#/classes') {
      const main = renderAppShell(hash, 'Classes & Batches');
      if (currentUser.role === 'teacher' || currentUser.role === 'admin') {
        await renderTeacherClasses(main);
      } else {
        await renderStudentClasses(main);
      }
      return;
    }

    m = hash.match(/^#\/classes\/([^/]+)$/);
    if (m) {
      const main = renderAppShell('#/classes', 'Class Details');
      await renderClassDetail(main, decodeURIComponent(m[1]), currentUser);
      return;
    }

    if (hash === '#/assignments') {
      const main = renderAppShell(hash, 'Assignments & Worksheets');
      await renderAssignmentsList(main, currentUser);
      return;
    }

    m = hash.match(/^#\/assignments\/([^/]+)$/);
    if (m) {
      const main = renderAppShell('#/assignments', 'Assignment Details');
      if (currentUser.role === 'teacher' || currentUser.role === 'admin') {
        await renderTeacherAssignmentDetail(main, decodeURIComponent(m[1]));
      } else {
        await renderStudentAssignmentDetail(main, decodeURIComponent(m[1]));
      }
      return;
    }

    m = hash.match(/^#\/check\/([^/]+)$/);
    if (m) {
      if (currentUser.role !== 'teacher' && currentUser.role !== 'admin') {
        window.location.hash = `#/submission/${m[1]}`;
        return;
      }
      const main = renderAppShell('#/dashboard', 'Red-Pen Checking Workbench', true);
      currentCleanup = await renderTeacherCheckingWorkbench(main, decodeURIComponent(m[1]));
      return;
    }

    m = hash.match(/^#\/submission\/([^/]+)$/);
    if (m) {
      const main = renderAppShell('#/archive', 'Checked Copy Viewer', true);
      currentCleanup = await renderCheckedSubmissionViewer(
        main,
        decodeURIComponent(m[1]),
        currentUser,
      );
      return;
    }

    if (hash === '#/error-log') {
      const main = renderAppShell(hash, 'Error Log & Mistake Book');
      await renderErrorLog(main);
      return;
    }

    if (hash === '#/archive') {
      const main = renderAppShell(hash, 'Submission Archive');
      await renderSubmissionArchive(main);
      return;
    }

    if (hash === '#/parent') {
      const main = renderAppShell(hash, 'Parent / Guardian Summary');
      await renderParentDashboard(main);
      return;
    }

    if (hash === '#/admin') {
      const main = renderAppShell(hash, 'Admin Oversight');
      await renderAdminDashboard(main);
      return;
    }

    window.location.hash = defaultRouteFor(currentUser);
  } catch (err) {
    console.error('[deriv] route error:', err);
    if (err.status === 401) {
      currentUser = null;
      renderAuthScreen();
      return;
    }
    const main = document.getElementById('page-main');
    if (main) {
      main.innerHTML = `<div class="card empty-state"><strong>Could not load view</strong><p class="muted">${esc(err.message)}</p><a class="btn btn-primary mt-3" href="${defaultRouteFor(currentUser)}">Go Home</a></div>`;
    } else {
      toast(err.message, 'error');
    }
  }
}

async function boot() {
  window.addEventListener('hashchange', () => route());
  try {
    await refreshMe();
  } catch {
    currentUser = null;
  }
  await route();
}

boot();
