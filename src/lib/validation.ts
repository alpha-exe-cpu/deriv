import { HttpError } from './http.ts';
import type {
  AnnotationItem,
  AnnotationType,
  Difficulty,
  PublishSolutionMode,
  RubricQuestion,
  UserRole,
} from '../types.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_ROLES = new Set<UserRole>(['student', 'teacher', 'parent', 'admin']);
const VALID_DIFFICULTIES = new Set<Difficulty>(['easy', 'medium', 'hard']);
const VALID_PUBLISH_MODES = new Set<PublishSolutionMode>([
  'after_deadline',
  'after_check',
  'manual',
  'always',
]);
const VALID_ANNOTATION_TYPES = new Set<AnnotationType>([
  'stroke',
  'highlighter',
  'tick',
  'cross',
  'text',
  'stamp',
]);

export function requireString(
  value: unknown,
  field: string,
  min = 1,
  max = 200,
): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, `${field} must be a string.`, 'validation_error');
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpError(
      400,
      `${field} must be between ${min} and ${max} characters.`,
      'validation_error',
    );
  }
  return trimmed;
}

export function optionalString(value: unknown, field: string, max = 2000): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') {
    throw new HttpError(400, `${field} must be a string.`, 'validation_error');
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new HttpError(400, `${field} must be at most ${max} characters.`, 'validation_error');
  }
  return trimmed;
}

export function requireEmail(value: unknown): string {
  const email = requireString(value, 'Email', 5, 180).toLowerCase();
  if (!EMAIL_RE.test(email)) {
    throw new HttpError(400, 'Please enter a valid email address.', 'validation_error');
  }
  return email;
}

export function requireRole(value: unknown, allowAdmin = false): UserRole {
  if (typeof value !== 'string' || !VALID_ROLES.has(value as UserRole)) {
    throw new HttpError(400, 'Invalid user role.', 'validation_error');
  }
  const role = value as UserRole;
  if (!allowAdmin && role === 'admin') {
    throw new HttpError(403, 'Admin accounts cannot self-register.', 'forbidden');
  }
  return role;
}

export function requireDifficulty(value: unknown): Difficulty {
  if (value === undefined || value === null || value === '') return 'medium';
  if (typeof value !== 'string' || !VALID_DIFFICULTIES.has(value as Difficulty)) {
    throw new HttpError(400, 'Difficulty must be easy, medium, or hard.', 'validation_error');
  }
  return value as Difficulty;
}

export function requirePublishMode(value: unknown): PublishSolutionMode {
  if (value === undefined || value === null || value === '') return 'after_check';
  if (
    typeof value !== 'string' ||
    !VALID_PUBLISH_MODES.has(value as PublishSolutionMode)
  ) {
    throw new HttpError(400, 'Invalid solution publish mode.', 'validation_error');
  }
  return value as PublishSolutionMode;
}

export function requireNumber(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new HttpError(
      400,
      `${field} must be a number between ${min} and ${max}.`,
      'validation_error',
    );
  }
  return num;
}

export function validateRubricQuestions(input: unknown): RubricQuestion[] {
  if (!Array.isArray(input) || input.length === 0) {
    return [
      {
        id: 'q1',
        label: 'Q1',
        prompt: 'Complete solution',
        maxMarks: 10,
        topic: 'General',
      },
    ];
  }
  if (input.length > 50) {
    throw new HttpError(400, 'Maximum 50 questions per assignment.', 'validation_error');
  }
  return input.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new HttpError(400, `Question ${idx + 1} is invalid.`, 'validation_error');
    }
    const item = raw as Record<string, unknown>;
    const id = optionalString(item.id, 'Question ID', 64) || `q${idx + 1}`;
    const label = optionalString(item.label, 'Question label', 40) || `Q${idx + 1}`;
    const prompt = optionalString(item.prompt, 'Question prompt', 1000) || '';
    const maxMarks = requireNumber(item.maxMarks ?? item.max_marks ?? 1, 'Max marks', 0.5, 200);
    const topic = optionalString(item.topic, 'Question topic', 120) || 'General';
    return { id, label, prompt, maxMarks, topic };
  });
}

function clampUnit(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return Number(n.toFixed(5));
}

export function validateAnnotations(input: unknown): AnnotationItem[] {
  if (!Array.isArray(input)) {
    throw new HttpError(400, 'Annotations must be an array.', 'validation_error');
  }
  if (input.length > 1500) {
    throw new HttpError(400, 'Too many annotations on a single page.', 'validation_error');
  }
  return input.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new HttpError(400, `Annotation ${idx + 1} is invalid.`, 'validation_error');
    }
    const a = raw as Record<string, unknown>;
    const type = a.type as AnnotationType;
    if (!VALID_ANNOTATION_TYPES.has(type)) {
      throw new HttpError(400, `Invalid annotation type: ${String(a.type)}`, 'validation_error');
    }
    const color =
      typeof a.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(a.color)
        ? a.color
        : '#c82829';
    const size = Math.min(40, Math.max(1, Number(a.size) || 3));
    const id = optionalString(a.id, 'Annotation ID', 80) || `ann_${idx}_${Date.now()}`;

    const item: AnnotationItem = { id, type, color, size };

    if (type === 'stroke' || type === 'highlighter') {
      const rawPts = Array.isArray(a.points) ? a.points : [];
      item.points = rawPts.slice(0, 4000).map((pt) => {
        const p = (pt || {}) as Record<string, unknown>;
        const out: { x: number; y: number; p?: number } = {
          x: clampUnit(p.x),
          y: clampUnit(p.y),
        };
        if (typeof p.p === 'number' && Number.isFinite(p.p)) {
          out.p = clampUnit(p.p, 0.5);
        }
        return out;
      });
    } else {
      item.x = clampUnit(a.x);
      item.y = clampUnit(a.y);
      if (type === 'text') {
        item.text = optionalString(a.text, 'Annotation text', 500);
      }
      if (type === 'stamp') {
        item.stamp = optionalString(a.stamp, 'Stamp label', 80);
      }
    }

    if (typeof a.authorId === 'string') item.authorId = a.authorId.slice(0, 80);
    if (typeof a.createdAt === 'string') item.createdAt = a.createdAt.slice(0, 40);
    return item;
  });
}

export function isIsoDateString(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Date value must be an ISO string.', 'validation_error');
  }
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) {
    throw new HttpError(400, 'Invalid date value.', 'validation_error');
  }
  return new Date(ts).toISOString();
}
