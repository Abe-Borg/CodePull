// A workspace database as CodePull 0.1.3 left it: that version's three migrations, then rows it
// wrote. The rows in workspace-0.1.3.json come from a real 0.1.3 run against invented pages: two
// accounts, a captured pull and a copy narrowed from it, five plans (a draft, one waiting in the
// queue, one cancelled, two done), a bundle, a paused queue, and five planner runs, one of them
// waiting on a question and one cut off mid-run. Its dates are in September 2026.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const rows = require('./workspace-0.1.3.json');

// Parents before the rows that point at them.
const order = [
  'accounts',
  'pulls',
  'artifacts',
  'plans',
  'pull_items',
  'queue_jobs',
  'job_items',
  'bundles',
  'settings',
  'agent_runs',
];

/**
 * Creates the database at `file`. `tables` limits which tables are filled; all of them by default.
 * @param {string} file
 * @param {string} migrations the folder of migration scripts
 * @param {string[]} [tables]
 */
function createOldWorkspace(file, migrations, tables = order) {
  const db = new DatabaseSync(file);
  try {
    const scripts = fs
      .readdirSync(migrations)
      .filter((name) => /^000[123]_.+\.sql$/.test(name))
      .sort();
    if (scripts.length !== 3) throw Error('The three 0.1.3 migrations are not all there.');
    for (const script of scripts) {
      db.exec(fs.readFileSync(path.join(migrations, script), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(
        parseInt(script),
        '2026-11-01T00:00:00.000Z',
      );
    }
    for (const table of order.filter((name) => tables.includes(name)))
      for (const row of rows[table]) {
        const columns = Object.keys(row);
        db.prepare(
          `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
        ).run(...columns.map((column) => row[column]));
      }
  } finally {
    db.close();
  }
}

module.exports = { createOldWorkspace, rows };
