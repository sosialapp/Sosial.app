import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Test helper: the database schema (supabase/migrations/20261206000000_init.sql)
 * and small readers for it, so tests can check the app and the database agree.
 * The file is pg_dump output: function bodies are as written, while tables,
 * constraints and grants come in pg_dump's own formatting.
 */
export const schemaSql = readFileSync(
  fileURLToPath(new URL('../../../../supabase/migrations/20261206000000_init.sql', import.meta.url)),
  'utf8',
);

/** One object's section: from its CREATE line to the next `-- Name:` header. */
function section(start: RegExp): string {
  const m = start.exec(schemaSql);
  if (!m) throw new Error(`not in the schema: ${start}`);
  const rest = schemaSql.slice(m.index);
  const end = rest.search(/\n--\n-- Name: /);
  return end < 0 ? rest : rest.slice(0, end);
}

/** A function's whole definition (CREATE FUNCTION public.name(...) ... $$;). */
export const functionSql = (name: string) => section(new RegExp(`CREATE FUNCTION public\\.${name}\\(`));

/** A table's CREATE TABLE statement, its columns and check constraints. */
export const tableSql = (name: string) => section(new RegExp(`CREATE TABLE public\\.${name} \\(`));

/** The values a check constraint allows: `col = ANY (ARRAY['a'::text, ...])`. */
export function checkValues(constraint: string): string[] {
  const line = new RegExp(`CONSTRAINT ${constraint} CHECK \\((.*)\\),?\\n`).exec(schemaSql)?.[1];
  if (!line) throw new Error(`no constraint ${constraint}`);
  return [...line.matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
}

/** One plan_limits column per plan (null = no limit). */
export function planLimits(column: string): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const m of schemaSql.matchAll(/INSERT INTO public\.plan_limits \(([^)]*)\) VALUES \(([^)]*)\)/g)) {
    const cols = m[1].split(',').map((c) => c.trim());
    const vals = m[2].split(',').map((v) => v.trim());
    const plan = vals[cols.indexOf('plan')].replace(/'/g, '');
    const raw = vals[cols.indexOf(column)];
    if (raw === undefined) throw new Error(`plan_limits has no ${column}`);
    out[plan] = raw === 'NULL' ? null : Number(raw);
  }
  return out;
}

/** The GRANT lines on a table or function for one role. */
export function grantsTo(object: string, role: string): string[] {
  return schemaSql.split('\n').filter((l) => l.startsWith('GRANT ') && l.includes(` ON ${object}`) && l.endsWith(` TO ${role};`));
}
