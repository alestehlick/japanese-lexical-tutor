import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const collections = sqliteTable('jlt_collections', {
  id: text('id').primaryKey(),
  bootstrapComplete: integer('bootstrap_complete', { mode: 'boolean' }).notNull().default(false),
  generation: integer('generation').notNull().default(1),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const entities = sqliteTable('jlt_entities', {
  collectionId: text('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  revision: integer('revision').notNull(),
  payload: text('payload').notNull(),
  deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  updatedAt: text('updated_at').notNull(),
}, (table) => [primaryKey({ columns: [table.collectionId, table.entityType, table.entityId] })])

export const reviewEvents = sqliteTable('jlt_review_events', {
  collectionId: text('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
  eventId: text('event_id').notNull(),
  cardId: text('card_id').notNull(),
  reviewedAt: text('reviewed_at').notNull(),
  payload: text('payload').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.collectionId, table.eventId] }),
  index('jlt_review_events_card_time_idx').on(table.collectionId, table.cardId, table.reviewedAt, table.eventId),
])

export const changes = sqliteTable('jlt_changes', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  collectionId: text('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
  changeType: text('change_type').notNull(),
  entityType: text('entity_type'),
  entityId: text('entity_id').notNull(),
  revision: integer('revision'),
  payload: text('payload').notNull(),
  deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
}, (table) => [index('jlt_changes_collection_sequence_idx').on(table.collectionId, table.sequence)])

export const mutationReceipts = sqliteTable('jlt_mutation_receipts', {
  collectionId: text('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
  mutationId: text('mutation_id').notNull(),
  deviceId: text('device_id').notNull(),
  result: text('result').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [primaryKey({ columns: [table.collectionId, table.mutationId] })])

export const mutationGuards = sqliteTable('jlt_mutation_guards', {
  id: text('id').primaryKey(),
  ok: integer('ok').notNull(),
})
