import { defineConfig } from '@prisma/config';

export default defineConfig({
  // Path to the Prisma schema
  schema: './prisma/schema.prisma',

  // Datasource configuration for Prisma Migrate (migrations)
  datasource: {
    provider: 'postgresql',
    url: { fromEnvVar: 'DATABASE_URL' },
  },
});
