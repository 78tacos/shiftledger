import './load-env-file.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { loadEnv } from './env.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { authPlugin } from './auth/routes.js';
import { shiftRoutes } from './routes/shifts.js';
import { tipPoolRoutes } from './routes/tipPools.js';
import { sideworkRoutes } from './routes/sidework.js';
import { laborRoutes } from './routes/labor.js';
import { staffRoutes } from './routes/staff.js';
import { apiErrorHandler } from './errorHandler.js';

const env = loadEnv();
const db = createPool(env.DATABASE_URL);

await migrate(db, env.MIGRATIONS_DIR);

const app = Fastify({
  logger: true,
});

await app.register(cors, { origin: true });
await app.register(jwt, { secret: env.JWT_SECRET });
await app.register(authPlugin, { db });
await app.register(shiftRoutes, { db });
await app.register(tipPoolRoutes, { db });
await app.register(sideworkRoutes, { db });
await app.register(laborRoutes, { db });
await app.register(staffRoutes, { db });

app.setErrorHandler(apiErrorHandler);

app.get('/health', async () => ({ ok: true, service: 'shiftledger-api' }));

const shutdown = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: env.PORT, host: env.HOST });
