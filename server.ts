import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import auditHandler from './api/audit';
import assistantHandler from './api/assistant';
import regulationsHandler from './api/regulations';

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '2mb' }));

  // Live Regulation Verification & Grounded Official Legal Database Endpoint
  app.all('/api/regulations', async (req, res) => {
    try {
      await regulationsHandler(req, res);
    } catch (err) {
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({
          verified: false,
          liveVerified: false,
          reason: 'GROUNDING_UNAVAILABLE',
          modelUsed: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
          attemptedModels: [],
          lastVerifiedAt: null,
          errorMessage:
            err instanceof Error
              ? err.message.slice(0, 180)
              : 'Kesalahan internal endpoint /api/regulations.',
        });
      }
    }
  });

  // Serverless-compatible AI & Deterministic Audit Endpoint
  app.all('/api/audit', async (req, res) => {
    await auditHandler(req, res);
  });

  // Serverless-compatible AI Assistant Chat & Estimator Endpoint
  app.all('/api/assistant', async (req, res) => {
    await assistantHandler(req, res);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AURA-SOFTWARE Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
