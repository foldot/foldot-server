import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createService } from './server.js';

const { DATA_DIR = 'data', HOST = '127.0.0.1', PORT = '8787', ORIGIN } = process.env;
mkdirSync(DATA_DIR, { recursive: true });
const service = createService(join(DATA_DIR, 'boards.db'), ORIGIN);
service.server.listen(Number(PORT), HOST, () => console.log('Pinraft sync listening on port', PORT));
process.on('SIGINT', service.close);
process.on('SIGTERM', service.close);
