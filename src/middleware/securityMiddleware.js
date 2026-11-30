import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';

export const applySecurityMiddleware = (app) => {
  if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  app.use(helmet());
  app.use(compression());

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.RATE_LIMIT_MAX) || 200,
    standardHeaders: true,
    legacyHeaders: false,
    // Render's uptime probe hits /health continuously; counting it toward the
    // per-IP cap made the probe itself receive 429 and flag the instance as failed.
    skip: (req) => req.path === '/health',
    handler: (_req, res) => res.status(429).json({ message: 'נשלחו יותר מדי בקשות. המתינו מעט ונסו שוב.' }),
  });

  app.use(limiter);
};
