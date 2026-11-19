import { z } from 'zod';
import type { Fact as FactRow } from './bridge';

/** Code-driving facts extracted from a project description. Every fact quotes the user's words. */
const fact = <T extends z.ZodType>(value: T) =>
  z.object({
    id: z.string().trim().min(1).max(40),
    value: value.nullable(),
    unknown: z.boolean().optional(),
    source_quote: z.string().max(400).optional(),
    confidence: z.enum(['stated', 'inferred', 'unknown']),
  });
const text = z.string().max(400);
const flag = z.boolean();

export const projectFactsSchema = z.object({
  project_name: z.string().max(200).optional(),
  location: z.object({
    address: fact(text).optional(),
    city: fact(text).optional(),
    county: fact(text).optional(),
    state: fact(text).optional(),
    country: fact(text).optional(),
    authority_having_jurisdiction: fact(text).optional(),
  }),
  adopted_codes: z
    .array(
      fact(
        z.object({
          code_name: z.string().max(160),
          edition: z.string().max(20).optional(),
          jurisdiction: z.string().max(80).optional(),
          local_amendments_mentioned: flag.optional(),
        }),
      ),
    )
    .max(40),
  occupancy: z.object({
    groups: fact(z.array(z.string().max(40)).max(12)).optional(),
    description: fact(text).optional(),
    change_of_occupancy: fact(flag).optional(),
  }),
  building: z.object({
    stories: fact(z.number()).optional(),
    height_ft: fact(z.number()).optional(),
    area_sf: fact(z.number()).optional(),
    construction_type: fact(text).optional(),
    new_or_existing: fact(z.enum(['new', 'existing', 'addition', 'alteration'])).optional(),
  }),
  fire_protection: z.object({
    sprinklers: fact(
      z.object({ present: flag, standard: text.optional(), type: text.optional() }),
    ).optional(),
    standpipes: fact(flag).optional(),
    fire_alarm: fact(z.object({ present: flag, notes: text.optional() })).optional(),
    fire_pump: fact(
      z.object({
        present: flag,
        driver: z.enum(['electric', 'diesel', 'unknown']).optional(),
        jockey_pump: flag.optional(),
      }),
    ).optional(),
    smoke_control: fact(flag).optional(),
    special_suppression: fact(text).optional(),
    water_supply: fact(text).optional(),
  }),
  electrical: z.object({
    generators: fact(
      z.object({
        present: flag,
        fuel: text.optional(),
        purpose: z.enum(['emergency', 'standby', 'unknown']).optional(),
      }),
    ).optional(),
    ess_batteries: fact(
      z.object({
        present: flag,
        chemistry: text.optional(),
        kwh: z.number().optional(),
        location: z.enum(['indoor', 'outdoor', 'unknown']).optional(),
      }),
    ).optional(),
    solar_pv: fact(flag).optional(),
    service_voltage: fact(text).optional(),
    transfer_switches: fact(flag).optional(),
  }),
  hazardous: z.object({
    hazardous_materials: fact(z.array(z.string().max(120)).max(30)).optional(),
    flammable_liquids: fact(flag).optional(),
    high_piled_storage: fact(flag).optional(),
    lithium_batteries: fact(flag).optional(),
  }),
  mechanical_plumbing: z
    .object({
      fuel_gas: fact(flag).optional(),
      medical_gas: fact(flag).optional(),
      kitchen_hood: fact(flag).optional(),
    })
    .optional(),
  other: z.array(fact(text)).max(40),
  open_questions: z.array(z.string().max(300)).max(20),
});
export type ProjectFacts = z.infer<typeof projectFactsSchema>;

const labels: Record<string, string> = {
  location: 'Location',
  adopted_codes: 'Adopted code',
  occupancy: 'Occupancy',
  building: 'Building',
  fire_protection: 'Fire protection',
  electrical: 'Electrical',
  hazardous: 'Hazardous materials',
  mechanical_plumbing: 'Mechanical and plumbing',
  other: 'Other',
};
function words(key: string) {
  const spaced = key.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
function display(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(display).join(', ');
  if (typeof value === 'object')
    return Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => words(k) + ': ' + display(v))
      .join('; ');
  return String(value);
}
interface AnyFact {
  id: string;
  value: unknown;
  unknown?: boolean;
  source_quote?: string;
  confidence: FactRow['confidence'];
}
const isFact = (v: unknown): v is AnyFact =>
  !!v && typeof v === 'object' && 'id' in v && 'confidence' in v && 'value' in v;

const spaces = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Flatten the structured facts into the rows shown for review. A quote counts only when it
 * occurs in the user's own text: one that does not is dropped, never shown as their words, and a
 * fact that claimed to be `stated` on the strength of it is downgraded to `inferred`.
 */
export function flattenFacts(facts: ProjectFacts, sourceText: string): FactRow[] {
  const rows: FactRow[] = [];
  const seen = new Set<string>();
  const source = spaces(sourceText);
  const add = (group: string, key: string, f: AnyFact) => {
    let id = f.id;
    for (let n = 2; seen.has(id); n++) id = f.id + '-' + n;
    seen.add(id);
    const claimed = f.source_quote?.trim() ?? '';
    const quote = claimed && source.includes(spaces(claimed)) ? claimed : '';
    const unknown = f.unknown || f.value === null || f.confidence === 'unknown';
    rows.push({
      id,
      label: [labels[group] ?? words(group), key && words(key)].filter(Boolean).join(' · '),
      value: unknown ? '' : display(f.value),
      quote,
      confidence: unknown ? 'unknown' : f.confidence === 'stated' && !quote ? 'inferred' : f.confidence,
    });
  };
  for (const [group, value] of Object.entries(facts)) {
    if (Array.isArray(value)) {
      for (const entry of value) if (isFact(entry)) add(group, '', entry);
    } else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) if (isFact(entry)) add(group, key, entry);
    }
  }
  return rows;
}
