// SPDX-License-Identifier: MPL-2.0
import { parseStepValue, type IfcDataStore } from '@ifc-lite/parser';
import { stepStringLiteralEnd } from '@ifc-lite/encoding';

export const headerGroups = {
  FILE_DESCRIPTION: { Description: 'Beskrivning', ImplementationLevel: 'Implementationsnivå' },
  FILE_NAME: {
    Name: 'Filnamn i Header', TimeStamp: 'Exporttid', Author: 'Författare', Organization: 'Organisation',
    PreprocessorVersion: 'Förprocessorversion', OriginatingSystem: 'Ursprungssystem', Authorization: 'Auktorisering',
  },
  FILE_SCHEMA: { SchemaIdentifiers: 'Schemaidentifierare' },
};

export type Value = { text: string; status?: string };
export type Fields = Record<string, Value[]>;
const status = (reason: string, text = ''): Value => ({ status: reason, text });
const invalid = (text: string) => status('Felaktigt värde', /#\d+/.test(text) ? '' : text);
const unavailable = () => status('Ej tillgängligt');

export function scalar(value: unknown): Value {
  if (value === '') return status('Tomt värde');
  if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return { text: String(value) };
  return unavailable();
}

// Only locate source tokens. IFClite handles STEP string decoding and entity extraction.
export function tokens(text: string, separator = ','): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0, part = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "'") {
      const end = stepStringLiteralEnd(text, i);
      if (end < 0) throw Error('Ofullständig STEP-sträng');
      i = end - 1;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) throw Error('Ofullständig STEP-kommentar');
      part += text.slice(start, i) + ' ';
      start = end + 2;
      i = end + 1;
    } else if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === separator && !depth) {
      const token = (part + text.slice(start, i)).trim();
      if (separator === ';' && /^ENDSEC$/i.test(token)) return parts;
      parts.push(token);
      start = i + 1;
      part = '';
    }
  }
  if (separator === ';' || depth) throw Error('Ofullständig post');
  if (parts.length || (part + text.slice(start)).trim()) parts.push((part + text.slice(start)).trim());
  return parts;
}

function readValue(raw: string | undefined, list: boolean, read: (token: string, i: number) => Value): Value[] {
  const item = (token: string, i: number): Value => {
    if (token === '$') return status('Ej angivet');
    if (token === '*') return status('Härlett (*)');
    if (!token) return invalid('Tom position');
    return read(token, i);
  };
  if (raw === undefined) return [unavailable()];
  if (!list || raw === '$' || raw === '*') return [item(raw, 0)];
  if (!raw.startsWith('(') || !raw.endsWith(')')) return [invalid(raw)];
  const members = tokens(raw.slice(1, -1));
  return members.length ? members.map(item) : [status('Tomt värde (tom lista)')];
}

export function literal(token: string, parsed?: unknown): Value {
  if (!token.startsWith("'") || stepStringLiteralEnd(token, 0) !== token.length) return invalid(token);
  // Reuse the parsed value when the source string already matches. Lists
  // may have lost positions and escaped literals need a source-level check.
  const decoded = parsed === token.slice(1, -1) && !token.includes('\\') ? parsed : parseStepValue(token);
  if (typeof decoded !== 'string' || decoded.includes('\uFFFD')) return invalid(token);
  return scalar(decoded);
}

function validTimeStamp(text: string) {
  const match = /^(\d{4})-(\d\d)-(\d\d)T([01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/.exec(text);
  if (!match) return false;
  const [year, month, day] = match.slice(1, 4).map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function readHeader(store: IfcDataStore) {
  const fields: Fields = {};
  const records = new Map<string, string[]>();
  try {
    const prefix = store.source.decodeUtf8(0, Math.min(256 * 1024, store.source.byteLength));
    for (const record of tokens(prefix, ';')) {
      const match = /^(!?\w+)\s*\((.*)\)$/s.exec(record);
      if (!match) continue;
      const name = match[1].toUpperCase();
      if (Object.hasOwn(headerGroups, name)) records.set(name, records.has(name) ? [] : tokens(match[2]));
    }
  } catch {
    // No reliable HEADER boundary. Never substitute the parser's default level.
    records.clear();
  }
  const header = store.sourceHeader;
  for (const [group, labels] of Object.entries(headerGroups)) {
    Object.keys(labels).forEach((key, index) => {
      const property = key[0].toLowerCase() + key.slice(1) as keyof NonNullable<typeof header>;
      const parsed = header?.[property];
      const list = ['Description', 'Author', 'Organization', 'SchemaIdentifiers'].includes(key);
      const args = records.get(group);
      if (args && index >= args.length) {
        fields[key] = [invalid('Saknad attributposition')];
        return;
      }
      fields[key] = readValue(args?.[index], list, (token, i) => {
        const value = literal(token, Array.isArray(parsed) ? parsed[i] : parsed);
        if (value.status) return value;
        if (key === 'ImplementationLevel' && !/^\d+;\d+$/.test(value.text)) return invalid(value.text);
        if (key === 'TimeStamp' && !validTimeStamp(value.text)) return invalid(value.text);
        return value;
      });
    });
  }
  return fields;
}
