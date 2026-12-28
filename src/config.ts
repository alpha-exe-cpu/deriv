import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface AppConfig {
  port: number;
  host: string;
  dbPath: string;
  uploadDir: string;
  publicDir: string;
  sessionTtlHours: number;
  maxUploadBytes: number;
  autoSeedDemo: boolean;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const maxUploadMb = parsePositiveInt(process.env.MAX_UPLOAD_MB, 15);
  return {
    port: overrides.port ?? parsePositiveInt(process.env.PORT, 3000),
    host: overrides.host ?? (process.env.HOST || '127.0.0.1'),
    dbPath:
      overrides.dbPath ??
      path.resolve(ROOT_DIR, process.env.DB_PATH || './data/deriv.db'),
    uploadDir:
      overrides.uploadDir ??
      path.resolve(ROOT_DIR, process.env.UPLOAD_DIR || './data/uploads'),
    publicDir: overrides.publicDir ?? path.join(ROOT_DIR, 'public'),
    sessionTtlHours:
      overrides.sessionTtlHours ?? parsePositiveInt(process.env.SESSION_TTL_HOURS, 168),
    maxUploadBytes: overrides.maxUploadBytes ?? maxUploadMb * 1024 * 1024,
    autoSeedDemo:
      overrides.autoSeedDemo ?? (process.env.AUTO_SEED_DEMO !== 'false'),
  };
}
