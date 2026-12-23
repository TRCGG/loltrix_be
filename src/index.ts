import express from 'express';
import dotenv from 'dotenv';
import path, { dirname } from 'path';
import { fileURLToPath } from 'url';
import compression from 'compression';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import swaggerUi from 'swagger-ui-express';
import { createRequire } from 'module';
import { initConnectionPool } from './init.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { notFoundHandler } from './middlewares/notFoundHandler.js';
import apiRoutes from './routes/index.js';
import { startTournamentPolling } from './jobs/tournamentPolling.job.js';
import { startRiotLinkPolling } from './jobs/riotLinkPolling.job.js';
import { startRiotRankRefresh } from './jobs/riotRankRefresh.job.js';
import { startRecruitSchedule } from './jobs/recruitSchedule.job.js';

// Define currentDirname for ES modules
const currentFilename = fileURLToPath(import.meta.url);
const currentDirname = dirname(currentFilename);

const require = createRequire(import.meta.url);
const swaggerDocument = require('./swagger-output.json');

// Load environment-specific .env file first
const nodeEnv = process.env.NODE_ENV || 'development';
const envFile = `.env.${nodeEnv}`;
dotenv.config({ path: envFile });

// initialize database connection
try {
  // DB Connection Check
  const isConnected = await initConnectionPool();
  if (!isConnected) {
    throw new Error('Database connection failed');
  }
  console.log('Database connection successful');
} catch (error) {
  console.error(error);
  process.exit(1);
}
const app: express.Application = express();
app.set('port', process.env.PORT || 3000);

// middlewares
app.use(morgan('dev')); // HTTP request logger
app.use(helmet()); // Set security-related HTTP headers
app.use(express.static(path.join(currentDirname, '../loltrix'))); // set static resources
app.use(express.json()); // Parse JSON request body
app.use(express.urlencoded({ extended: true })); // Parse URL-encoded request body
app.use(cookieParser(process.env.COOKIE_SECRET)); // Parse Cookie info
app.use(compression()); // Compress all routes
// Enable CORS
app.use(
  cors({
    origin: ['https://gmok.kr', 'https://dev.gmok.kr'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Origin',
      'X-Requested-With',
      'Accept',
      'x-discord-bot',
    ],
    // 페이지네이션 헤더를 프론트 JS가 읽을 수 있도록 노출 (목록 API 공통)
    exposedHeaders: ['X-Total-Count', 'X-Page', 'X-Limit', 'X-Total-Pages'],
  }),
);

// API routes
app.use('/api', apiRoutes);

// Swagger documentation (only in development)
if (nodeEnv === 'development') {
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
}

app.get('/', (req, res) => {
  res.sendFile(path.join(currentDirname, './loltrix/index.html'));
});

// Error handlers
app.use(notFoundHandler);
app.use(errorHandler);

// Start Express server
app.listen(app.get('port'), () => {
  console.log(`Server running at http://localhost:${app.get('port')}`);
});

// Riot API를 쓰는 폴링 잡 — RIOT_API_KEY 있을 때만 기동(서버 기동은 깨지 않음).
if (process.env.RIOT_API_KEY) {
  startTournamentPolling();
  startRiotLinkPolling().catch((error) => console.error('[riotLinkPolling] 기동 실패', error));
  startRiotRankRefresh().catch((error) => console.error('[riotRankRefresh] 기동 실패', error));
} else {
  console.warn('RIOT_API_KEY 미설정 — 토너먼트·롤 계정 연동·티어 갱신 잡을 시작하지 않습니다.');
}

startRecruitSchedule();

export default app;
