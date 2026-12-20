import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'

/** Point-in-time sportsbook quote observation for a selection and bookmaker. */
export default defineModel({
  name: 'SportsbookQuoteObservation',
  table: 'sportsbook_quote_observations',
  primaryKey: 'id',
  autoIncrement: true,

  traits: {
    useTimestamps: false,
  },

  indexes: [
    {
      name: 'sportsbook_quote_observations_sel_book_checked_unique',
      columns: ['selection_id', 'bookmaker_id', 'checked_at_ms'],
      unique: true,
    },
    {
      name: 'sportsbook_quote_observations_checked',
      columns: ['checked_at_ms'],
    },
  ],

  attributes: {
    selectionId: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
    bookmakerId: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
    checkedAtMs: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
    observedAt: { type: 'string', required: false, nullable: true, fillable: true, validation: { rule: schema.string().optional() } },
    price: { type: 'float', required: true, fillable: true, validation: { rule: schema.number() } },
    point: { type: 'float', required: false, nullable: true, fillable: true, validation: { rule: schema.number().optional() } },
    available: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
    source: { type: 'string', required: true, fillable: true, validation: { rule: schema.string() } },
  },
} as const)
