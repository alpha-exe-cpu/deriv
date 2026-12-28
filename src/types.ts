export type UserRole = 'student' | 'teacher' | 'parent' | 'admin';

export type Difficulty = 'easy' | 'medium' | 'hard';

export type PublishSolutionMode = 'after_deadline' | 'after_check' | 'manual' | 'always';

export type SubmissionStatus = 'submitted' | 'in_review' | 'checked' | 'resubmit_requested';

export type AnnotationType =
  | 'stroke'
  | 'highlighter'
  | 'tick'
  | 'cross'
  | 'text'
  | 'stamp';

export interface UserPublic {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarColor: string;
  createdAt: string;
}

export interface RubricQuestion {
  id: string;
  label: string;
  prompt: string;
  maxMarks: number;
  topic: string;
}

export interface AnnotationPoint {
  x: number;
  y: number;
  p?: number;
}

export interface AnnotationItem {
  id: string;
  type: AnnotationType;
  color: string;
  size: number;
  points?: AnnotationPoint[];
  x?: number;
  y?: number;
  text?: string;
  stamp?: string;
  authorId?: string;
  createdAt?: string;
}

export interface QuestionMarkInput {
  questionId: string;
  marksAwarded: number;
  comment?: string;
  flaggedForResubmit?: boolean;
  addToErrorLog?: boolean;
}
