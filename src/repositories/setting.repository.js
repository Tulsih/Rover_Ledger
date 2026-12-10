const { eq, inArray } = require('drizzle-orm');
const { db } = require('../db');
const { AppSettings } = require('../models');

/**
 * Repository for managing key-value settings in the `app_settings` table.
 */
class SettingRepository {
  async get(key, defaultValue = null) {
    if (!key) return defaultValue;
    const rows = await db
      .select()
      .from(AppSettings)
      .where(eq(AppSettings.key, key))
      .limit(1);

    if (!rows[0] || rows[0].value === null || rows[0].value === undefined) {
      return defaultValue;
    }
    return rows[0].value;
  }
  async getBoolean(key, defaultValue = false) {
    const val = await this.get(key, null);
    if (val === null) return defaultValue;
    return String(val).trim().toLowerCase() === 'true';
  }

  async getJson(key, defaultValue = null) {
    const raw = await this.get(key, null);
    if (raw === null) return defaultValue;
    try {
      return JSON.parse(raw);
    } catch {
      return defaultValue;
    }
  }

  async getMany(keys) {
    const map = new Map();
    if (!keys || keys.length === 0) return map;
    const rows = await db
      .select()
      .from(AppSettings)
      .where(inArray(AppSettings.key, keys));

    for (const row of rows) {
      map.set(row.key, row.value);
    }
    return map;
  }

  async set(key, value, options = {}) {
    const stringValue =
      value === null || value === undefined
        ? null
        : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);

    const now = new Date();
    const category = options.category || 'general';
    const description = options.description || null;
    const isSecret = Boolean(options.isSecret);
    const updatedBy = options.updatedBy || null;

    const updateSet = {
      value: stringValue,
      updatedAt: now,
    };
    if (options.category !== undefined) updateSet.category = category;
    if (options.description !== undefined) updateSet.description = description;
    if (options.isSecret !== undefined) updateSet.isSecret = isSecret;
    if (options.updatedBy !== undefined) updateSet.updatedBy = updatedBy;

    const result = await db
      .insert(AppSettings)
      .values({
        key,
        value: stringValue,
        category,
        description,
        isSecret,
        updatedBy,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: AppSettings.key,
        set: updateSet,
      })
      .returning();

    return result[0];
  }

  async setMany(entries = []) {
    const results = [];
    for (const entry of entries) {
      const saved = await this.set(entry.key, entry.value, entry);
      results.push(saved);
    }
    return results;
  }

  async getByCategory(category, includeSecrets = false) {
    const rows = await db
      .select()
      .from(AppSettings)
      .where(eq(AppSettings.category, category));

    return rows.map((row) => ({
      ...row,
      value: row.isSecret && !includeSecrets ? '***REDACTED***' : row.value,
    }));
  }

  async ensureDefaults(defaults = []) {
    if (!defaults.length) return;
    const existing = await this.getMany(defaults.map((d) => d.key));
    for (const item of defaults) {
      if (!existing.has(item.key)) {
        await this.set(item.key, item.value, item);
      }
    }
  }


  async deleteKey(key) {
    if (!key) return false;
    await db.delete(AppSettings).where(eq(AppSettings.key, key));
    return true;
  }
}

module.exports = new SettingRepository();
