export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return (parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '');
}

export function formatDate(iso, includeTime = false) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(includeTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

export function dueBadge(iso) {
  if (!iso) return '<span class="badge badge-neutral">No deadline</span>';
  const diffMs = Date.parse(iso) - Date.now();
  const diffHours = diffMs / 3600000;
  if (diffMs < 0) return `<span class="badge badge-red">Past due · ${esc(formatDate(iso))}</span>`;
  if (diffHours <= 24) return `<span class="badge badge-amber">Due soon · ${esc(formatDate(iso))}</span>`;
  return `<span class="badge badge-neutral">Due ${esc(formatDate(iso))}</span>`;
}

export function statusBadge(status) {
  const map = {
    submitted: ['badge-blue', 'Waiting to check'],
    in_review: ['badge-amber', 'In review'],
    checked: ['badge-green', 'Checked'],
    resubmit_requested: ['badge-red', 'Re-attempt requested'],
  };
  const [cls, label] = map[status] || ['badge-neutral', status || 'Pending'];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

export function difficultyBadge(diff) {
  const map = {
    easy: ['badge-green', 'Easy'],
    medium: ['badge-amber', 'Medium'],
    hard: ['badge-red', 'Hard'],
  };
  const [cls, label] = map[diff] || ['badge-neutral', diff || 'Medium'];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

export function toast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

export function openModal(title, bodyHtml, onMount) {
  const root = document.getElementById('modal-root');
  if (!root) return () => {};
  root.innerHTML = `
    <div class="modal-backdrop" id="active-modal-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head">
          <h2>${esc(title)}</h2>
          <button class="btn btn-ghost btn-icon" id="active-modal-close" aria-label="Close">✕</button>
        </div>
        <div id="active-modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  const close = () => {
    root.innerHTML = '';
  };
  document.getElementById('active-modal-close')?.addEventListener('click', close);
  document.getElementById('active-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'active-modal-backdrop') close();
  });
  if (typeof onMount === 'function') {
    onMount(document.getElementById('active-modal-body'), close);
  }
  return close;
}

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const res = await fetch(path, {
    ...options,
    headers,
    body,
    credentials: 'same-origin',
  });

  if (options.rawResponse) {
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return res;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

export function accuracyClass(pct) {
  if (pct >= 75) return 'good';
  if (pct >= 50) return 'warn';
  return 'weak';
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}
