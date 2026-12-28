import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return db;
}

function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('student', 'teacher', 'parent', 'admin')),
      avatar_color TEXT NOT NULL DEFAULT '#1f4e5f',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS parent_student_links (
      parent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (parent_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      section TEXT NOT NULL DEFAULT '',
      academic_year TEXT NOT NULL DEFAULT '2026-27',
      invite_code TEXT NOT NULL UNIQUE,
      teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      leaderboard_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS class_members (
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (class_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      storage_key TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assignments (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL,
      topic TEXT NOT NULL,
      difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
      max_marks REAL NOT NULL DEFAULT 10,
      rubric_json TEXT NOT NULL DEFAULT '[]',
      answer_key_text TEXT NOT NULL DEFAULT '',
      answer_key_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      attachment_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      release_at TEXT,
      due_at TEXT,
      allow_late INTEGER NOT NULL DEFAULT 1,
      allow_resubmission INTEGER NOT NULL DEFAULT 1,
      publish_solution TEXT NOT NULL DEFAULT 'after_check' CHECK (publish_solution IN ('after_deadline', 'after_check', 'manual', 'always')),
      solution_published INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
      student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 1,
      previous_submission_id TEXT REFERENCES submissions(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'in_review', 'checked', 'resubmit_requested')),
      is_late INTEGER NOT NULL DEFAULT 0,
      student_note TEXT NOT NULL DEFAULT '',
      total_marks REAL,
      overall_remark TEXT NOT NULL DEFAULT '',
      duplicate_flag INTEGER NOT NULL DEFAULT 0,
      duplicate_note TEXT NOT NULL DEFAULT '',
      checked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      submitted_at TEXT NOT NULL,
      checked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS submission_pages (
      id TEXT PRIMARY KEY,
      submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      annotations_json TEXT NOT NULL DEFAULT '[]',
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (submission_id, page_number)
    );

    CREATE TABLE IF NOT EXISTS question_marks (
      id TEXT PRIMARY KEY,
      submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL,
      question_label TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'General',
      max_marks REAL NOT NULL,
      marks_awarded REAL NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      flagged_for_resubmit INTEGER NOT NULL DEFAULT 0,
      UNIQUE (submission_id, question_id)
    );

    CREATE TABLE IF NOT EXISTS voice_notes (
      id TEXT PRIMARY KEY,
      submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      page_id TEXT NOT NULL REFERENCES submission_pages(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      x REAL NOT NULL,
      y REAL NOT NULL,
      duration_sec REAL NOT NULL DEFAULT 0,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doubt_threads (
      id TEXT PRIMARY KEY,
      submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      page_id TEXT NOT NULL REFERENCES submission_pages(id) ON DELETE CASCADE,
      x REAL NOT NULL,
      y REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS doubt_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES doubt_threads(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_log (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL,
      question_label TEXT NOT NULL,
      subject TEXT NOT NULL,
      topic TEXT NOT NULL,
      marks_awarded REAL NOT NULL,
      max_marks REAL NOT NULL,
      teacher_note TEXT NOT NULL DEFAULT '',
      student_reflection TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'to_revise' CHECK (status IN ('to_revise', 'revised')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (student_id, submission_id, question_id)
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      link_hash TEXT NOT NULL DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_assignments_class ON assignments(class_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_assignment ON submissions(assignment_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
    CREATE INDEX IF NOT EXISTS idx_error_log_student ON error_log(student_id);
    CREATE INDEX IF NOT EXISTS idx_doubts_submission ON doubt_threads(submission_id);
  `);
}
