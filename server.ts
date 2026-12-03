import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ensureRuntimeDirectories, getConfig } from './backend/config/env.ts';
import { closeDatabase, initDatabase } from './backend/database/db.ts';
import adminRoutes from './backend/routes/adminRoutes.ts';
import apiV1Routes from './backend/routes/apiV1Routes.ts';
import assistantRoutes from './backend/routes/assistantRoutes.ts';
import authRoutes from './backend/routes/authRoutes.ts';
import chatRoutes from './backend/routes/chatRoutes.ts';
import conversationRoutes from './backend/routes/conversationRoutes.ts';
import dataRoutes from './backend/routes/dataRoutes.ts';
import fileRoutes from './backend/routes/fileRoutes.ts';
import memoryRoutes from './backend/routes/memoryRoutes.ts';
import multimodalRoutes from './backend/routes/multimodalRoutes.ts';
import projectRoutes from './backend/routes/projectRoutes.ts';
import researchRoutes from './backend/routes/researchRoutes.ts';
import settingsRoutes from './backend/routes/settingsRoutes.ts';
import toolsRoutes from './backend/routes/toolsRoutes.ts';
import workspaceRoutes from './backend/routes/workspaceRoutes.ts';
import { getCapabilitySnapshot } from './backend/services/capabilityService.ts';
import { createDatabaseBackup, startScheduledBackups, stopScheduledBackups } from './backend/services/backupService.ts';
import { writeLog } from './backend/services/logger.ts';
import { initializeModelBootstrap, stopManagedEngine } from './backend/services/modelBootstrapService.ts';
import { loadSystemPrompt } from './backend/services/promptService.ts';
import { cleanupExpiredTemporaryFiles } from './backend/services/storageService.ts';

export function createApp(options?: { dbPath?: string; promptPath?: string }) {
  ensureRuntimeDirectories();
  initDatabase(options?.dbPath);
  loadSystemPrompt(options?.promptPath);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const origin = req.headers.origin;
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const appUrlOrigin = (() => {
      try {
        return process.env.APP_URL ? new URL(process.env.APP_URL).origin : null;
      } catch {
        return null;
      }
    })();

    if (origin) {
      let allowed = false;
      try {
        const parsedOrigin = new URL(origin);
        if (rawHost && (parsedOrigin.host === rawHost || parsedOrigin.hostname === rawHost.split(':')[0])) {
          allowed = true;
        } else if (appUrlOrigin && origin === appUrlOrigin) {
          allowed = true;
        } else if (
          parsedOrigin.hostname === 'localhost' ||
          parsedOrigin.hostname === '127.0.0.1'
        ) {
          allowed = true;
        }
      } catch {
        allowed = false;
      }

      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  });

  app.use(cookieParser());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: false, limit: '2mb' }));

  // Internal & public capability snapshot
  app.get('/api/capabilities', async (_req, res) => {
    const snapshot = await getCapabilitySnapshot();
    res.json(snapshot);
  });

  // Modular API routes
  app.use('/api/auth', authRoutes);
  app.use('/api/conversations', conversationRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/files', fileRoutes);
  app.use('/api/projects', projectRoutes);
  app.use('/api/memories', memoryRoutes);
  app.use('/api/assistants', assistantRoutes);
  app.use('/api/workspace', workspaceRoutes);
  app.use('/api/data', dataRoutes);
  app.use('/api/multimodal', multimodalRoutes);
  app.use('/api/research', researchRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/tools', toolsRoutes);
  app.use('/api/admin', adminRoutes);

  // MoonPro Developer API v1
  app.use('/api/v1', apiV1Routes);

  // Unknown API routes return clean JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  // Centralized error handler (never leaks stack traces to clients)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    writeLog('ERROR', 'Unhandled Express error', { message });
    if (res.headersSent) return;
    res.status(500).json({
      error: 'An internal server error occurred. Details have been recorded in server logs.',
      code: 'INTERNAL_ERROR',
    });
  });

  return app;
}

async function startServer() {
  const cfg = getConfig();
  const app = createApp();

  if (cfg.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(cfg.port, '0.0.0.0', () => {
    writeLog('INFO', `MoonPro server started on port ${cfg.port}`, { env: cfg.nodeEnv });
    console.log(`MoonPro server listening on http://localhost:${cfg.port}`);

    // Clean only expired temporary artifacts (> 24h) and schedule verified SQLite backups
    cleanupExpiredTemporaryFiles();
    if (process.env.MOONPRO_DISABLE_AUTO_BACKUP !== 'true') {
      void createDatabaseBackup().catch((err) => {
        writeLog('WARN', 'Startup database backup failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      startScheduledBackups();
    }

    // Initialize local AI model & inference engine non-blockingly in the background
    if (process.env.MOONPRO_DISABLE_AUTO_MODEL_INIT !== 'true') {
      void initializeModelBootstrap();
    }
  });

  const shutdown = () => {
    stopScheduledBackups();
    stopManagedEngine();
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMainEntry =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  startServer().catch((err) => {
    console.error('Failed to start MoonPro server:', err);
    process.exit(1);
  });
}
