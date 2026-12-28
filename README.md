# Deriv

> **Every step checked. Every mark earned.**

**Deriv** is an online homework, assignment, and handwritten copy-checking platform built for schools, colleges, coaching institutes, and competitive exam prep — across any subject or curriculum.

Deriv bridges the gap between handwritten student work and fast, meaningful teacher feedback. Students upload multi-page photos or PDFs of their assignments, and teachers review actual working steps—not just final answers—using a fast red-pen annotation canvas, structured partial marking, voice notes, and AI-assisted hints. Every checked sheet flows directly into anchored doubt resolution, personal error logs, and progress analytics.

## At a Glance

| Aspect | Summary |
| --- | --- |
| **Domain** | Homework, assignments, and handwritten copy-checking (all subjects & levels) |
| **Audience** | Schools, colleges, coaching institutes, and competitive exam prep |
| **Core Loop** | Assign → Upload handwritten work → Check step-by-step → Resolve doubts → Track progress |
| **Primary Users** | Students, Teachers, Parents/Guardians, Admins |
| **Status** | Working MVP + Core V1 (zero-dependency Node.js TypeScript + SQLite + Web PWA) |
| **License** | [MIT](LICENSE) |

---

## Key Problems Deriv Solves

### For Students
- **Opaque grades:** Receiving only a final score or answer key leaves students guessing *which step* went wrong.
- **Scattered feedback:** Photos sent over chat apps get buried, compressed, or separated from follow-up questions.
- **Repeated mistakes:** Without a structured way to revisit past errors, students make the same conceptual or calculation mistakes again.
- **Slow doubt resolution:** Describing a line of handwritten work over text is frustrating and loses context.
- **Bandwidth & device friction:** Heavy portals fail on slower mobile connections or phone-only workflows.

### For Teachers
- **Slow, repetitive checking:** Opening files one by one, marking externally, and re-uploading kills grading speed.
- **Hard to reward process:** Binary right/wrong grading misses partial credit for valid reasoning and method.
- **No context during review:** Switching tabs between student submissions, answer keys, and rosters breaks focus.
- **Repeated explanations:** Typing the same comments (*"sign error"*, *"missing unit"*, *"check formula"*) dozens of times wastes hours.
- **Poor visibility:** Hard to tell who is consistently late, which topic tripped up the whole class, or how many copies are still pending.

---

## Planned Feature Set

### 1. Submissions & Student Workflow
- **Handwritten Copy Upload:** Multi-page photo capture or PDF upload with auto-crop and brightness/contrast cleanup.
- **Assignments & Worksheets View:** Students see assigned homework, worksheets, and problem sets (e.g., DPPs) with deadlines, subject/topic tags, and reference files.
- **Guided Re-submissions:** Students can re-attempt and re-upload corrected steps for flagged questions.
- **Personal Error Log / Mistake Book:** Automatically saves marked-wrong solutions into a revisitable notebook tagged by subject and chapter/topic.
- **Submission History & Archive:** Searchable timeline of every checked copy and teacher remark.

### 2. Teacher Checking & Grading
- **Red-Pen Annotation Canvas:** Draw, highlight, tick, cross, and write directly over student images/PDFs using mouse, touch, or stylus.
- **Step-by-Step Partial Marking:** Award marks per step or question instead of just right/wrong.
- **Pinned Comments & Stamps:** Reusable feedback stamps (e.g., *Silly Error*, *Formula Mistake*, *Good Approach*) plus inline text notes.
- **Voice Note Feedback:** Record short audio explanations pinned directly to a confusing step.
- **Split-Screen Answer Key:** View the official solution/rubric side-by-side while checking a student's copy.
- **Fast Checking Queue:** Keyboard-friendly next/previous flow to review an entire batch quickly.
- **Duplicate / Copy Detection:** Flag suspiciously identical submissions across students.

### 3. Assignments, Classes & Content Management
- **Class / Batch Management:** Organize students by class, section, batch, target year, or subject.
- **Scheduled Assignments & Deadlines:** Auto-release homework at a set time with optional late-submission flags.
- **Subject, Topic & Difficulty Tagging:** Tag assignments by subject, chapter/topic, and difficulty level.
- **Reference Solution Publishing:** Release model solutions automatically after the deadline or once checked.

### 4. Doubts & Communication
- **Anchored Doubt Threads:** Students ask follow-up questions directly on a specific marked line in their checked copy.
- **Reminders & Notifications:** Alerts for new assignments, approaching deadlines, and newly checked copies.
- **Class Announcements:** One-way teacher updates for schedules, hints, or corrections.

### 5. Progress & Analytics
- **Submission & Consistency Tracking:** Track on-time rates, pending copies, and daily streaks.
- **Topic-Wise Accuracy & Weak Areas:** Show teachers and students which topics need revision based on checked mistakes.
- **Teacher Workload Dashboard:** Pending vs. checked counts per class and assignment.
- **Parent / Guardian Summary:** Optional weekly progress report covering submission rate, scores, and teacher remarks.
- **Leaderboards / Gamification:** Optional ranking by consistency or points (configurable on/off per class).

### 6. Smart & Platform Features
- **AI Step-Check Assistant:** Suggests likely errors or flags missing steps to speed up grading (a human teacher always approves final marks).
- **Export Checked Copies as PDF:** Download fully annotated sheets for offline revision or printing.
- **Low-Bandwidth / Mobile-First Mode:** Optimized image compression for slower connections and phone-first students.
- **Native Android Client (Future):** Dedicated Android app for camera-first multi-page uploads, smoother touch/stylus red-pen checking on tablets, push notifications, and offline revision.

---

## Planned User Roles

| Role | Primary Responsibilities & Access |
| --- | --- |
| **Student** | Join classes/batches, view assignments, upload handwritten submissions, view checked copies and remarks, ask anchored doubts, submit re-attempts, review personal Error Log, track streaks and progress, export checked PDFs. |
| **Teacher** | Create/manage classes and assignments, upload answer keys/rubrics, check copies on the annotation canvas, award partial marks, record voice notes, resolve doubts, post announcements, view workload and topic-weakness analytics, approve/override any AI suggestions. |
| **Parent / Guardian** | View read-only progress summaries (submission rates, scores, remarks) and optional weekly digest reports for linked students. |
| **Admin** | Manage institution-level settings, user accounts, roles, class rosters, storage limits, feature toggles (e.g., leaderboards, AI assistant), and oversight across teachers and batches. |

---

## Architecture & Tech Stack

The current runnable build uses a **zero-dependency, API-first TypeScript stack** powered by Node.js (native TypeScript execution + built-in `node:sqlite`) and a modular ES-module web client/PWA — so it runs locally with no package install, Docker, or external API keys. The table below also notes the planned production/scale upgrades.

```mermaid
flowchart LR
    Client["Web App / PWA (Next.js + Annotation Canvas)"]
    Android["Future Android App (Kotlin / React Native)"]
    API["API & Auth Layer (Route Handlers / REST)"]
    DB["PostgreSQL (Core Data, Marks, Threads, Analytics)"]
    Storage["Object Storage (S3 / R2 for Pages, Audio, PDFs)"]
    Jobs["Background Worker (Image Cleanup, PDF Export, Duplicate Check, AI Hints)"]

    Client --> API
    Android -.-> API
    API --> DB
    API --> Storage
    API --> Jobs
    Jobs --> Storage
    Jobs --> DB
```

| Layer | Current Runnable Build | Future Production / Scale Path |
| --- | --- | --- |
| **Frontend / App Framework** | Zero-build responsive ES Modules + CSS + PWA manifest (`public/`) | Optional migration to Next.js / React + Tailwind CSS |
| **Annotation Canvas** | Native HTML5 Canvas with Pointer Events (mouse, touch, stylus) & normalized `[0..1]` vectors | Same normalized JSON vector schema shared across web & Android |
| **Backend & API** | Native TypeScript HTTP server (`src/server.ts`, REST `/api/v1/*`) | Same API contract extracted behind a load-balanced Node service |
| **Database** | Built-in `node:sqlite` (WAL mode, foreign keys, relational schema) | PostgreSQL + Prisma/Drizzle |
| **Auth & Roles** | `scrypt` password hashes + DB-backed session tokens (HttpOnly cookie **and** `Bearer` token) | Same contract with OAuth / SSO / refresh tokens |
| **File & Media Storage** | Local path-safe object store (`data/uploads/`) with authorized `/api/v1/files/:id` streaming | S3-compatible object storage (Cloudflare R2 / AWS S3) with signed URLs |
| **Image & PDF Processing** | Client-side Canvas brightness/contrast/rotate/low-bandwidth JPEG compression + pure-TS JPEG-to-PDF builder (`src/lib/pdf.ts`) | Server-side Sharp + PDF.js worker pipeline |
| **AI Step-Check Assistant** | Rule-based advisory checklist preview (`/api/v1/submissions/:id/ai-hints`) | Multimodal Vision LLM behind a provider-agnostic adapter |
| **Android Client (Future)** | REST API ready with `Bearer` token auth & normalized annotations | Kotlin + Jetpack Compose or React Native / Expo |

### Key Design Decisions
- **API-first for multi-client readiness:** Core business logic lives behind clean REST endpoints and token/session auth so a future Android app can plug into the same backend without rewriting domain rules.
- **Non-destructive annotations:** Marks, strokes, stamps, comments, and voice pins are stored as structured vector overlays keyed to normalized page coordinates `(x, y)` so they stay aligned across desktop, tablet, and mobile screens.
- **Mobile-first upload pipeline:** Compress and resize photos client-side before upload to support slower connections and reduce storage cost.
- **Role-scoped access & signed media:** Student sheets and voice notes are served via short-lived signed URLs authorized strictly by class/role membership.

---

## Project Folder Structure

```text
deriv/
├── public/
│   ├── index.html              # SPA shell & PWA links
│   ├── manifest.webmanifest    # Installable mobile-first manifest
│   ├── styles.css              # Academic-editorial responsive design system
│   ├── assets/icon.svg         # App icon
│   └── js/
│       ├── api.js              # Fetch client, escaping helpers, modals, toasts
│       ├── app.js              # Auth screens, role shell, notifications, router
│       ├── canvas.js           # Red-pen vector annotation canvas & PDF flattener
│       ├── uploader.js         # Multi-page image cleanup, rotate & compression
│       ├── views-student.js    # Dashboard, classes, upload, viewer, error log, archive
│       ├── views-teacher.js    # Workload, class/assignment builders, checking workbench
│       └── views-other.js      # Parent summary & Admin oversight views
├── src/
│   ├── server.ts               # HTTP server, security headers, static + API routing
│   ├── config.ts               # Env-backed runtime configuration
│   ├── types.ts                # Shared TypeScript domain types
│   ├── api/routes.ts           # Full REST API v1 (/api/v1/*) with strict RBAC
│   ├── db/
│   │   ├── database.ts         # SQLite schema migrations (WAL + foreign keys)
│   │   └── seed.ts             # Idempotent demo data + sample notebook sheets
│   └── lib/
│       ├── auth.ts             # scrypt hashing & cookie/Bearer session tokens
│       ├── http.ts             # JSON parser, security headers, error handling
│       ├── storage.ts          # Safe local object store + SHA-256 hashing
│       ├── pdf.ts              # Zero-dependency multi-page JPEG-to-PDF generator
│       └── validation.ts       # Runtime request & annotation validation
├── tests/
│   └── api.test.ts             # Automated integration test suite (node:test)
├── .env.example                # Environment variable template
├── package.json                # Scripts (start, dev, seed, test)
├── tsconfig.json               # Strict TypeScript config
├── LICENSE                     # MIT License
└── README.md
```

---

## Roadmap

### Phase 1 — MVP (Core Submission & Checking Loop)
Goal: Enable a teacher to assign work, a student to submit handwritten pages, and the teacher to check and return them step-by-step.
- [x] Authentication & RBAC (Student, Teacher, Parent, Admin)
- [x] Class / batch creation and student enrollment (6-char invite code)
- [x] Assignments with deadlines, subject/topic/difficulty tags, and reference files/answer keys
- [x] Multi-page image & PDF upload with client-side brightness/contrast cleanup, rotation, and low-bandwidth compression
- [x] Red-pen annotation canvas (draw, highlight, tick, cross, text note, eraser, undo/redo) with mouse, touch, and stylus support
- [x] Step-by-step partial marking and reusable feedback stamps
- [x] Split-screen answer key view and keyboard-friendly checking queue (`J`/`K`, `1`–`7`, `Ctrl+Z`, `Ctrl+S`)
- [x] Checked copy viewer for students, submission history/archive, and in-app notifications
- [x] Annotated PDF export

### Phase 2 — V1 (Feedback Depth, Doubts & Progress)
Goal: Turn checked copies into a continuous learning and revision loop.
- [x] Voice note feedback pinned to specific steps (`MediaRecorder` + audio upload fallback)
- [x] Anchored doubt threads directly on marked lines (with reply & resolve)
- [x] Guided re-submissions for flagged questions (`version` history)
- [x] Personal Error Log / Mistake Book auto-populated from wrong/flagged items
- [x] Scheduled assignment auto-release, late-submission flags, and automated reference solution publishing
- [x] Class announcements and in-app notifications
- [x] Consistency/streak tracking, topic-wise accuracy & weak-area views, and teacher workload dashboard
- [x] Parent / Guardian role with weekly progress summary

### Phase 3 — V2 (Intelligence, Integrity & Scale)
Goal: Reduce grading overhead further and support larger institutions.
- [x] Exact-hash duplicate / copy detection across submissions
- [x] Optional leaderboards / gamification (toggleable per class)
- [x] Advisory step-check checklist preview (human teacher approves final marks)
- [ ] Vision LLM integration for AI Step-Check Assistant
- [ ] Perceptual similarity (near-duplicate) copy detection
- [ ] Perspective-warp auto-crop & offline background sync queue
- [ ] Institution-wide Admin bulk CSV roster import and multi-campus controls
- [ ] Native Android client (camera-first upload, touch/stylus checking, push notifications, and offline sync)

---

## Local Setup

Requires **Node.js 22+** (tested on Node `v26.15.1` with native TypeScript execution and built-in `node:sqlite`). No `npm install` is required.

```bash
# 1. Start the server (auto-creates SQLite DB & seeds demo data on first run)
node src/server.ts

# 2. Open in your browser
# http://127.0.0.1:3000

# 3. Run the automated integration tests
node --test tests/api.test.ts

# 4. (Optional) Run the seed script manually (idempotent)
node src/db/seed.ts
```

Environment variables (see `.env.example`): `PORT`, `HOST`, `DB_PATH`, `UPLOAD_DIR`, `SESSION_TTL_HOURS`, `MAX_UPLOAD_MB`, `AUTO_SEED_DEMO`.

### Local Demo Accounts

On first launch, `src/db/seed.ts` creates sample classes (`MTH10A`, `PHY11B`), notebook-paper submissions, a pre-checked copy with red-pen annotations, an open doubt thread, and an Error Log entry. All demo accounts use password **`deriv123`**:

| Role | Name | Email |
| --- | --- | --- |
| **Teacher** | Meera Nair | `teacher@deriv.local` |
| **Student** | Aarav Sharma | `aarav@deriv.local` |
| **Student** | Diya Patel | `diya@deriv.local` |
| **Student** | Kabir Verma | `kabir@deriv.local` |
| **Parent / Guardian** | Rohan Sharma | `parent@deriv.local` |
| **Admin** | Deriv Admin | `admin@deriv.local` |

### Key REST API Endpoints (`/api/v1`)

All endpoints accept either the HttpOnly web session cookie or `Authorization: Bearer <token>` (for the future Android client):

- `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`
- `GET/POST /api/v1/classes`, `POST /api/v1/classes/join`, `GET/PATCH /api/v1/classes/:id`, `POST /api/v1/classes/:id/announcements`
- `GET/POST /api/v1/assignments`, `GET/PATCH /api/v1/assignments/:id`, `POST /api/v1/assignments/:id/submissions`
- `GET /api/v1/submissions/:id`, `PUT .../pages/:pageId/annotations`, `PUT .../grade`, `POST .../voice-notes`, `POST .../export-pdf`, `POST .../ai-hints`
- `POST /api/v1/submissions/:id/doubts`, `POST /api/v1/doubts/:threadId/messages`, `PATCH /api/v1/doubts/:threadId`
- `GET /api/v1/error-log`, `PATCH /api/v1/error-log/:id`
- `GET /api/v1/dashboard/student`, `GET /api/v1/dashboard/teacher`, `GET /api/v1/dashboard/parent`, `GET /api/v1/admin/overview`
- `GET /api/v1/files/:id` (role- and membership-authorized streaming)

---

## Deploy to Cloudflare Pages

Deriv includes a zero-dependency **Cloudflare Pages Functions** backend (`functions/api/[[path]].ts`) backed by **Cloudflare D1** (SQLite) and optional **Cloudflare R2** object storage — so you can host it directly from this GitHub repo with no build step.

1. In the **Cloudflare Dashboard**, go to **Workers & Pages → Create → Pages → Connect to Git** and select `alpha-exe-cpu/deriv`.
2. Use these build settings:
   - **Framework preset:** `None`
   - **Build command:** *(leave empty)*
   - **Build output directory:** `public`
3. Create a free **D1 database** (e.g., `deriv-db`) under **Storage & Databases → D1**.
4. Go to your Pages project → **Settings → Bindings** (or **Functions → Bindings**):
   - Add a **D1 database** binding named **`DB`** → select `deriv-db`.
   - *(Optional)* Add an **R2 bucket** binding named **`UPLOADS`** for large uploads (`> 1.4 MB`). Without R2, Deriv automatically stores smaller uploaded files inside D1 (`file_blobs`) so it runs cleanly on a D1-only free account.
5. *(Optional)* Under **Settings → Environment variables**, set `AUTO_SEED_DEMO=false` if you want an empty production database instead of the demo accounts (`deriv123`).
6. Trigger a **Retry deployment** (or push to `main`). The database schema (`cloudflare/schema.sql`) and optional demo seed initialize automatically on the first API request.

*(If deploying via Wrangler CLI instead, copy `wrangler.toml.example` to `wrangler.toml` and fill in your D1 `database_id`.)*

---

## Contributing

Contributions will be welcome once the initial project scaffold is in place. Expected guidelines:

1. **Discuss before large changes:** Open an issue or note in planning docs before adding major features or changing the schema.
2. **Keep PRs focused:** One feature, fix, or refactor per branch with a clear description and screenshots/recordings for UI changes.
3. **Branching & commits:** Use descriptive branch names (e.g., `feat/annotation-stamps`, `fix/pdf-export-scale`) and concise commit messages.
4. **Quality checks:** Ensure linting, type-checking, and relevant tests pass before requesting review.
5. **Accessibility & bandwidth:** Favor mobile-first layouts, keyboard navigation (especially in the checking queue), and optimized assets.

---

## License

This project is licensed under the [MIT License](LICENSE).
