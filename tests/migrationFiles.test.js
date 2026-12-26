import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { MIGRATION_FILES } from '../src/lib/migrationFiles.js'
import { render, currentList, OUT } from '../scripts/list-migrations.mjs'

// The app names "Database behind: 057_net_position" by comparing this list
// with the database's ledger. A migration added without regenerating it
// would be invisible to that check, so the committed file must match.
describe('src/lib/migrationFiles.js', () => {
  it('lists exactly the files in supabase/migrations, in order', () => {
    expect(MIGRATION_FILES).toEqual(currentList())
  })

  it('is byte-for-byte what scripts/list-migrations.mjs writes (npm run migrations:list)', () => {
    expect(readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n')).toBe(render(currentList()))
  })

  it('includes the ledger migration itself', () => {
    expect(MIGRATION_FILES).toContain('056_migration_ledger.sql')
  })
})
