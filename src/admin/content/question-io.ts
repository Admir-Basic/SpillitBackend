import type { TemplateOption } from '../../questions/render.js';

/**
 * CSV / JSON (de)serialisation for question import/export (PLAN §10.4). Pure functions.
 * CSV columns: type,text_en,text_bs,options (JSON),isAnonymous,minMembers,ageRating,weight,tone
 * (`tone` may be missing or empty on import → NORMAL; optional extra input columns: allowSelf, tags — `;`-separated). JSON: an array of questions in the
 * content/packs/*.json format, or a whole pack file `{ questions: [...] }`.
 */

export const CSV_COLUMNS = ['type', 'text_en', 'text_bs', 'options', 'isAnonymous', 'minMembers', 'ageRating', 'weight', 'tone'] as const;

export class ImportFormatError extends Error {}

/** A parsed input row: `raw` goes through QuestionImportRow; `error` = the row couldn't even be read. */
export interface RawRow {
  row: number;
  raw: Record<string, unknown>;
  error?: { path: string; message: string };
}

/** RFC 4180: quoted fields, "" escapes, commas / newlines inside quotes, CRLF or LF. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new ImportFormatError('Unterminated quoted field');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const csvField = (value: string): string => (/[",\r\n]/.test(value) || value !== value.trim() ? `"${value.replace(/"/g, '""')}"` : value);

export function toCsv(rows: string[][]): string {
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

function csvBool(value: string): boolean | string | undefined {
  const v = value.trim().toLowerCase();
  if (v === '') return undefined;
  if (['true', '1', 'yes', 'y', 'da'].includes(v)) return true;
  if (['false', '0', 'no', 'n', 'ne'].includes(v)) return false;
  return value; // let zod report it
}

function csvNumber(value: string): number | string | undefined {
  const v = value.trim();
  if (v === '') return undefined;
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? n : value;
}

/** CSV → raw rows (row 1 = the first line after the header). */
export function csvRows(content: string): RawRow[] {
  const table = parseCsv(content);
  if (table.length === 0) throw new ImportFormatError('The file is empty');
  const header = table[0]!.map((h) => h.trim());
  for (const col of ['type', 'text_en']) {
    if (!header.includes(col)) throw new ImportFormatError(`Missing column "${col}" (expected: ${CSV_COLUMNS.join(',')})`);
  }
  return table.slice(1).map((cells, i): RawRow => {
    const get = (col: string) => {
      const idx = header.indexOf(col);
      return idx === -1 ? '' : (cells[idx] ?? '');
    };
    const raw: Record<string, unknown> = {
      type: get('type').trim().toUpperCase(),
      text: { en: get('text_en'), ...(get('text_bs').trim() ? { bs: get('text_bs') } : {}) },
      isAnonymous: csvBool(get('isAnonymous')),
      allowSelf: csvBool(get('allowSelf')),
      minMembers: csvNumber(get('minMembers')),
      ageRating: get('ageRating').trim() ? get('ageRating').trim().toUpperCase() : undefined,
      weight: csvNumber(get('weight')),
      tone: get('tone').trim() ? get('tone').trim().toUpperCase() : undefined,
      tags: get('tags').trim()
        ? get('tags')
            .split(';')
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined,
    };
    const options = get('options').trim();
    if (options) {
      try {
        raw.options = JSON.parse(options);
      } catch {
        return { row: i + 1, raw, error: { path: 'options', message: 'options must be a JSON array' } };
      }
    }
    return { row: i + 1, raw };
  });
}

/** JSON → raw rows (row 1 = the first question). */
export function jsonRows(content: string): RawRow[] {
  let data: unknown;
  try {
    data = JSON.parse(content.replace(/^﻿/, ''));
  } catch (err) {
    throw new ImportFormatError(`Invalid JSON: ${(err as Error).message}`);
  }
  const list = Array.isArray(data) ? data : (data as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) throw new ImportFormatError('Expected an array of questions or { "questions": [...] }');
  return list.map((raw, i): RawRow =>
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? { row: i + 1, raw: raw as Record<string, unknown> }
      : { row: i + 1, raw: {}, error: { path: '', message: 'Each question must be an object' } },
  );
}

export interface ExportQuestion {
  type: string;
  text: Record<string, string>;
  options: TemplateOption[] | null;
  isAnonymous: boolean;
  allowSelf: boolean;
  minMembers: number;
  ageRating: string;
  tone: string;
  tags: string[];
  weight: number;
  isActive: boolean;
}

export function questionsToCsv(questions: ExportQuestion[]): string {
  return toCsv([
    [...CSV_COLUMNS],
    ...questions.map((q) => [
      q.type,
      q.text.en ?? '',
      q.text.bs ?? '',
      q.options?.length ? JSON.stringify(q.options) : '',
      String(q.isAnonymous),
      String(q.minMembers),
      q.ageRating,
      String(q.weight),
      q.tone,
    ]),
  ]);
}

export function questionsToJson(questions: ExportQuestion[]): string {
  return (
    JSON.stringify(
      questions.map((q) => ({ ...q, options: q.options ?? undefined })),
      null,
      2,
    ) + '\n'
  );
}
