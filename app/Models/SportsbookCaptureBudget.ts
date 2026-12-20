import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'

/** Per-bucket request counter for sportsbook quote capture rate budgeting. */
export default defineModel({
  name: 'SportsbookCaptureBudget',
  table: 'sportsbook_capture_budget',
  primaryKey: 'id',
  autoIncrement: true,

  traits: {
    useTimestamps: false,
  },

  indexes: [
    {
      name: 'sportsbook_capture_budget_bucket_ms_unique',
      columns: ['bucket_ms'],
      unique: true,
    },
  ],

  attributes: {
    bucketMs: { type: 'integer', required: true, unique: true, fillable: true, validation: { rule: schema.number().integer() } },
    requests: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
  },
} as const)
