import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation'

/** Archived winner quote payload captured before the cutoff timestamp. */
export default defineModel({
  name: 'WinnerQuoteArchive',
  table: 'winner_quote_archives',
  primaryKey: 'id',
  autoIncrement: true,

  traits: {
    useTimestamps: false,
  },

  indexes: [
    {
      name: 'winner_quote_archives_ticker_source_cutoff_unique',
      columns: ['ticker', 'source', 'cutoff_at_ms'],
      unique: true,
    },
    {
      name: 'winner_quote_archives_cutoff',
      columns: ['cutoff_at_ms'],
    },
  ],

  attributes: {
    ticker: { type: 'string', required: true, fillable: true, validation: { rule: schema.string() } },
    source: { type: 'string', required: true, fillable: true, validation: { rule: schema.string() } },
    cutoffAtMs: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
    league: { type: 'string', required: true, fillable: true, validation: { rule: schema.string() } },
    payload: { type: 'text', required: true, fillable: true, validation: { rule: schema.string() } },
    importedAtMs: { type: 'integer', required: true, fillable: true, validation: { rule: schema.number().integer() } },
  },
} as const)
