const { pgTable, uuid, varchar, text, boolean, timestamp, index } = require('drizzle-orm/pg-core');

/**
 * AppSettings Table Schema
 * Key-value configuration store for folder structures, cached OneDrive folder IDs,
 * CA sharing state, and third-party API configuration.
 */
const AppSettings = pgTable(
  'app_settings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    key: varchar('key', { length: 150 }).notNull().unique(),
    value: text('value'),
    category: varchar('category', { length: 50 }).default('general').notNull(),
    description: text('description'),
    isSecret: boolean('isSecret').default(false).notNull(),
    updatedBy: uuid('updatedBy'),
    createdAt: timestamp('createdAt').defaultNow().notNull(),
    updatedAt: timestamp('updatedAt').defaultNow().notNull(),
  },
  (table) => [index('idx_app_settings_category').on(table.category)]
);

module.exports = {
  AppSettings,
};
