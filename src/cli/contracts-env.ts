// Imported first by contracts-build: the OpenAPI build needs no database, but env() requires a URL.
import 'dotenv/config';

process.env.DATABASE_URL ??= 'postgresql://contracts:contracts@localhost:5432/contracts';
process.env.NODE_ENV ??= 'production';
process.env.LOG_LEVEL ??= 'error';
