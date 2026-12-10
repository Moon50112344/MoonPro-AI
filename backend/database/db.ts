import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PATHS, ensureRuntimeDirectories } from '../config/env.ts';

let dbInstance: Database.Database | null = null;

const MIGRATIONS: Array<{ version: number; name: string; sql: string }> = [
  {
    version: 1,
    name: 'initial_moonpro_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        user_agent TEXT,
        ip_address TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL DEFAULT 'chat,files,projects',
        rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS custom_assistants (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        model_id TEXT,
        is_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS assistant_tools (
        id TEXT PRIMARY KEY,
        assistant_id TEXT NOT NULL REFERENCES custom_assistants(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        is_allowed INTEGER NOT NULL DEFAULT 1,
        UNIQUE(assistant_id, tool_name)
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        assistant_id TEXT REFERENCES custom_assistants(id) ON DELETE SET NULL,
        title TEXT NOT NULL DEFAULT 'New Conversation',
        version_tier TEXT NOT NULL DEFAULT 'moonpro',
        model_id TEXT,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
        content TEXT NOT NULL,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        feedback TEXT CHECK (feedback IN ('up', 'down', NULL)),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS uploaded_files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        extracted_text TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS project_files (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        file_id TEXT NOT NULL REFERENCES uploaded_files(id) ON DELETE CASCADE,
        added_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(project_id, file_id)
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        category TEXT NOT NULL DEFAULT 'preference',
        content TEXT NOT NULL,
        embedding_json TEXT,
        source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS generated_assets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        asset_type TEXT NOT NULL CHECK (asset_type IN ('file', 'image', 'video', 'audio')),
        file_name TEXT NOT NULL,
        format TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        expires_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        modality TEXT NOT NULL DEFAULT 'text',
        file_path TEXT,
        endpoint_url TEXT,
        context_length INTEGER NOT NULL DEFAULT 8192,
        ram_required_mb INTEGER NOT NULL DEFAULT 4096,
        is_installed INTEGER NOT NULL DEFAULT 0,
        is_loaded INTEGER NOT NULL DEFAULT 0,
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS model_configs (
        id TEXT PRIMARY KEY,
        model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
        temperature REAL NOT NULL DEFAULT 0.7,
        top_p REAL NOT NULL DEFAULT 0.9,
        max_tokens INTEGER NOT NULL DEFAULT 2048,
        context_length INTEGER NOT NULL DEFAULT 8192,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        job_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
        progress INTEGER NOT NULL DEFAULT 0,
        input_json TEXT NOT NULL DEFAULT '{}',
        result_json TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        theme TEXT NOT NULL DEFAULT 'dark',
        language TEXT NOT NULL DEFAULT 'en',
        preferred_model_id TEXT,
        memory_enabled INTEGER NOT NULL DEFAULT 1,
        memory_privacy_mode TEXT NOT NULL DEFAULT 'standard',
        voice_input_enabled INTEGER NOT NULL DEFAULT 1,
        voice_tts_enabled INTEGER NOT NULL DEFAULT 0,
        preferred_voice TEXT DEFAULT 'default',
        conversation_privacy TEXT NOT NULL DEFAULT 'private',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
        endpoint TEXT NOT NULL,
        action_type TEXT NOT NULL,
        tokens_estimate INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        status_code INTEGER NOT NULL DEFAULT 200,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS admin_logs (
        id TEXT PRIMARY KEY,
        admin_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS version_entitlements (
        version_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        badge_label TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('available', 'locked', 'coming_soon', 'disabled_by_admin')),
        description TEXT NOT NULL,
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS workspace_files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'markdown',
        mode TEXT NOT NULL DEFAULT 'code' CHECK (mode IN ('code', 'document')),
        content TEXT NOT NULL DEFAULT '',
        version_history_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS capability_overrides (
        capability_id TEXT PRIMARY KEY,
        admin_disabled INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_files_user ON uploaded_files(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, is_active);
      CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_records(user_id, created_at DESC);
    `,
  },
  {
    version: 2,
    name: 'add_session_bearer_hash',
    sql: `
      ALTER TABLE sessions ADD COLUMN bearer_hash TEXT;
      CREATE INDEX IF NOT EXISTS idx_sessions_bearer ON sessions(bearer_hash);
    `,
  },
  {
    version: 3,
    name: 'api_keys_lifecycle_and_version_copy',
    sql: `
      ALTER TABLE api_keys ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'deleted'));
      ALTER TABLE api_keys ADD COLUMN deleted_at TEXT;
      UPDATE api_keys SET status = 'revoked' WHERE revoked_at IS NOT NULL AND status = 'active';
      CREATE INDEX IF NOT EXISTS idx_api_keys_user_status ON api_keys(user_id, status, created_at DESC);

      UPDATE version_entitlements
      SET badge_label = 'Available',
          description = 'The main MoonPro AI experience.'
      WHERE version_id = 'moonpro';

      UPDATE version_entitlements
      SET badge_label = 'Coming Soon / Locked',
          description = 'An upcoming expanded AI experience.'
      WHERE version_id = 'moonpro_plus';

      UPDATE version_entitlements
      SET badge_label = 'Coming Soon / Locked',
          description = 'An upcoming advanced multimodal AI experience.'
      WHERE version_id = 'moonpro_plusplus';
    `,
  },
  {
    version: 4,
    name: 'add_ai_mode_to_settings_and_conversations',
    sql: `
      ALTER TABLE user_settings ADD COLUMN ai_mode TEXT NOT NULL DEFAULT 'fast' CHECK (ai_mode IN ('fast', 'thinking'));
      ALTER TABLE conversations ADD COLUMN ai_mode TEXT CHECK (ai_mode IN ('fast', 'thinking'));
    `,
  },
  {
    version: 5,
    name: 'add_ai_version_to_settings_and_conversations',
    sql: `
      ALTER TABLE user_settings ADD COLUMN ai_version TEXT NOT NULL DEFAULT 'moonpro-1.0.0';
      ALTER TABLE conversations ADD COLUMN ai_version TEXT;
    `,
  },
  {
    version: 6,
    name: 'add_message_branching',
    sql: `
      ALTER TABLE messages ADD COLUMN branch_id TEXT;
      ALTER TABLE messages ADD COLUMN parent_message_id TEXT;
      ALTER TABLE messages ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE IF NOT EXISTS conversation_branches (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        parent_message_id TEXT,
        label TEXT,
        archived_messages_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conv_active ON messages(conversation_id, is_active, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_conv_branches_conv ON conversation_branches(conversation_id, created_at DESC);
    `,
  },
];

export function initDatabase(customDbPath?: string): Database.Database {
  if (dbInstance && !customDbPath) return dbInstance;
  if (dbInstance && customDbPath) {
    dbInstance.close();
    dbInstance = null;
  }

  ensureRuntimeDirectories();
  const targetPath = customDbPath ? path.resolve(customDbPath) : PATHS.dbFile;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const integrity = db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
  if (integrity?.quick_check !== 'ok') {
    throw new Error(`SQLite integrity check failed on ${targetPath}: ${integrity?.quick_check || 'unknown'}`);
  }

  const tableExists = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
    .get();

  const currentVersion = tableExists
    ? ((db.prepare('SELECT MAX(version) as maxv FROM schema_migrations').get() as { maxv: number | null })?.maxv ?? 0)
    : 0;

  for (const migration of MIGRATIONS) {
    if (migration.version > currentVersion) {
      const runMigration = db.transaction(() => {
        db.exec(migration.sql);
        db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
          migration.version,
          migration.name
        );
      });
      runMigration();
    }
  }

  // Seed official product version tiers if empty
  const versionCount = (db.prepare('SELECT COUNT(*) as c FROM version_entitlements').get() as { c: number }).c;
  if (versionCount === 0) {
    const insertVersion = db.prepare(`
      INSERT INTO version_entitlements (version_id, display_name, badge_label, status, description, capabilities_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertVersion.run(
      'moonpro',
      'MoonPro',
      'Available',
      'available',
      'The main MoonPro AI experience.',
      JSON.stringify([
        'chat_inference',
        'conversation_history',
        'coding_assistance',
        'file_upload',
        'document_analysis',
        'vision_understanding',
        'data_analysis',
        'file_generation',
        'projects',
        'memory',
        'workspace',
        'custom_assistants',
        'web_research',
        'developer_api',
      ])
    );
    insertVersion.run(
      'moonpro_plus',
      'MoonPro+',
      'Coming Soon / Locked',
      'locked',
      'An upcoming expanded AI experience.',
      JSON.stringify([
        'advanced_reasoning',
        'image_generation',
        'advanced_vision',
        'expanded_context',
        'advanced_data_analysis',
      ])
    );
    insertVersion.run(
      'moonpro_plusplus',
      'MoonPro++',
      'Coming Soon / Locked',
      'locked',
      'An upcoming advanced multimodal AI experience.',
      JSON.stringify([
        'video_generation',
        'advanced_video_understanding',
        'realtime_voice',
        'multimodal_workflows',
      ])
    );
  }

  dbInstance = db;
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function closeDatabase(): void {
  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore if read-only or closing
    }
    dbInstance.close();
    dbInstance = null;
  }
}
