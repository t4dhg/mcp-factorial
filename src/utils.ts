/**
 * Shared utilities for MCP FactorialHR
 *
 * Provides common validation and helper functions used across the codebase.
 */

import { homedir } from 'node:os';
import * as path from 'node:path';
import type { BigIntStats } from 'node:fs';

/**
 * The ID of a record: a number when that holds it exactly, or else its digits.
 * Factorial gives new databases IDs from 18446744073709550, which a number would
 * round to the ID of another record. One ID has one form, so two can be compared
 * with `===`; `toId` gives that form to what Factorial or a caller sends.
 */
export type Id = number | string;

const DIGITS = /^[1-9]\d*$/;

/** The one form of an ID; what cannot be an ID comes back as it is, for `validateId` */
export function toId(value: Id): Id {
  // `007` was always read as 7
  const text = String(value)
    .trim()
    .replace(/^0+(?=[1-9])/, '');
  if (typeof value === 'number' || !DIGITS.test(text)) return value;
  const id = Number(text);
  return Number.isSafeInteger(id) ? id : text;
}

/** Why a number above 2^53 is refused as an ID */
export const ID_TOO_LARGE =
  'too large for a number, which would round it to the ID of another record. ' +
  'Give it as text, in quotes, with every digit as Factorial wrote it';

/** Whether an ID came as a number so large that it may have been rounded */
export const isRoundedId = (id: unknown): boolean =>
  typeof id === 'number' && id > Number.MAX_SAFE_INTEGER;

/** Whether a record can have this ID: a whole number above 0, or the digits of one */
export const isPossibleId = (id: unknown): id is Id =>
  typeof id === 'string' ? DIGITS.test(id) : Number.isInteger(id) && (id as number) > 0;

/**
 * Validate that a value is a positive integer ID
 *
 * @param id - The value to validate
 * @param resourceType - The type of resource for error messages (e.g., "employee", "team")
 * @returns The validated ID
 * @throws Error if the ID is invalid
 */
export function validateId(id: unknown, resourceType: string): Id {
  if (!isPossibleId(id)) {
    throw new Error(`Invalid ${resourceType} ID. Please provide a positive integer.`);
  }
  if (isRoundedId(id)) throw new Error(`The ${resourceType} ID is ${ID_TOO_LARGE}.`);
  return id;
}

/**
 * Validate that a value is a positive number
 *
 * @param value - The value to validate
 * @param fieldName - The field name for error messages
 * @returns The validated number
 * @throws Error if the value is invalid
 */
export function validatePositiveNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || value <= 0) {
    throw new Error(`Invalid ${fieldName}. Please provide a positive number.`);
  }
  return value;
}

/**
 * Validate that a value is a non-empty string
 *
 * @param value - The value to validate
 * @param fieldName - The field name for error messages
 * @returns The validated string
 * @throws Error if the value is invalid
 */
export function validateNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid ${fieldName}. Please provide a non-empty string.`);
  }
  return value.trim();
}

/**
 * Shorten a filename to a byte budget, keeping its extension
 *
 * Counts bytes rather than characters, since the filesystem limit is in bytes
 * and a name can be entirely multi-byte.
 */
function truncateFilename(name: string, maxBytes: number): string {
  if (Buffer.byteLength(name, 'utf8') <= maxBytes) return name;

  // What follows the last dot of a long name can be most of the name. Kept as an
  // extension it would leave nothing before the dot, or not fit at all.
  const ending = path.extname(name);
  const extension = Buffer.byteLength(ending, 'utf8') <= 32 ? ending : '';
  let budget = maxBytes - Buffer.byteLength(extension, 'utf8');

  // Whole characters, so that the name on the disk is the name that is reported
  let stem = '';
  for (const character of name.slice(0, name.length - extension.length)) {
    budget -= Buffer.byteLength(character, 'utf8');
    if (budget < 0) break;
    stem += character;
  }

  return `${stem}${extension}`;
}

/**
 * The endings of a document that is only opened and read. Programs and assistants
 * obey or run many other files where they find them (build files, scripts, notes
 * in Markdown), and a list of those would never be complete.
 */
const DOCUMENT_ENDING =
  /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|pages|numbers|csv|tsv|png|jpe?g|gif|webp|tiff?|bmp|hei[cf]|mp[34]|m4a|mov|zip|rar|7z|eml|msg|p7m|p7s)$/i;

/** Endings of text that a program obeys only under certain names, `requirements.txt` for example */
const TEXT_ENDING = /\.(?:txt|xml|html?|svg|log)$/i;

/** Names of devices for Windows, with any ending */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])\s*(?:\.|$)/i;

/**
 * A name that a Windows disk keeps as it is. It refuses some characters, puts what
 * follows a colon into a hidden part of the file, and drops dots at the end.
 */
const forWindows = (name: string): string => name.replace(/[<>:"|?*]/g, '_').replace(/[\s.]+$/, '');

/**
 * The folder a download goes to. A shell turns ~ into the home directory; here
 * nothing else does, and a folder named "~" would be made where the server runs.
 */
export function resolveOutputDir(outputDir: string): string {
  const inHome = /^~(?:[/\\]+(.*))?$/s.exec(outputDir.trim());
  return inHome ? path.join(homedir(), inHome[1] ?? '') : path.resolve(outputDir);
}

/**
 * Characters that end a line or reorder the text, so that a name with them does
 * not look like what it is, and halves of a character, which no disk can keep
 */
export const MISLEADING_CHARACTERS = /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/gu;

/** A value in a line that a person reads: text stays between its quotes, on its line, in its order */
export const quotedValue = (value: unknown): string =>
  (
    JSON.stringify(value, (_, inside: unknown) =>
      typeof inside === 'string' ? inside.replace(MISLEADING_CHARACTERS, ' ') : inside
    ) ?? 'undefined'
  ).replace(MISLEADING_CHARACTERS, ' '); // The names of fields

/**
 * A value in a question that a confirmation answers. Two values are never written the
 * same: what would mislead is written as its code, not left out.
 */
export const exactValue = (value: unknown): string =>
  (JSON.stringify(value) ?? 'undefined').replace(
    MISLEADING_CHARACTERS,
    one => `\\u${one.charCodeAt(0).toString(16).padStart(4, '0')}`
  );

/**
 * A name or other text from Factorial inside a sentence, without quotes. With a
 * line break in it, it would read as a line of the text around it: in a prompt,
 * as an instruction.
 */
export const plainLine = (text: string): string =>
  text.replace(MISLEADING_CHARACTERS, ' ').replace(/ {2,}/g, ' ').trim();

/**
 * Build a safe output path for a file downloaded from the Factorial API
 *
 * Document names come from Factorial metadata and can be set by anyone with
 * document-upload rights in the tenant, so they are untrusted input. Only the
 * final path segment is kept, and the resolved path is checked to make sure it
 * stays inside the output directory.
 *
 * Both `/` and `\` are treated as separators on every platform. A backslash is
 * a legal character in a POSIX filename, so a document genuinely named
 * `report\final.pdf` is saved as `final.pdf` on Linux and macOS. That is a
 * deliberate trade: downloaded files get carried onto other systems, and losing
 * part of a rare filename is cheaper than honouring a separator somewhere else.
 *
 * @param outputDir - Directory the file must be written into
 * @param filename - Untrusted filename taken from API metadata
 * @param fallbackName - Name to use when the filename sanitizes to nothing usable
 *   and, without its ending, before one that is not known as a document's,
 *   which also gets an ending that no program obeys
 * @returns An absolute path inside outputDir
 * @throws Error if the resolved path would escape outputDir
 */
export function resolveSafeOutputPath(
  outputDir: string,
  filename: string,
  fallbackName: string
): string {
  const lastSegment = filename.split(/[/\\]/).pop() ?? '';

  // Drop control characters, which the filesystem rejects outright (a NUL makes
  // fs.writeFile throw), and cap the length, since most filesystems limit a
  // single path component to 255 bytes and reject anything longer.
  const printable = lastSegment.replace(MISLEADING_CHARACTERS, '');

  // A name that begins with a dot is hidden, and some programs run or obey such
  // a file where they find it, .zshenv or .npmrc for example.
  const visible = printable.replace(/^[\s.\p{Cf}]+/u, '').trim();
  const cut = truncateFilename(visible, 200);
  const windows = process.platform === 'win32';
  const kept = windows ? forWindows(cut) : cut;
  const known = DOCUMENT_ENDING.test(kept) && !(windows && DEVICE.test(kept));
  // Many tools take every file with an ending of theirs, whatever comes before it
  const inert = DOCUMENT_ENDING.test(kept) || TEXT_ENDING.test(kept) || !/\.[^\s.]*$/.test(kept);
  const stem = path.parse(fallbackName).name;
  const renamed = `${stem}-${kept}${inert ? '' : '.download'}`;
  const safeName = !kept || kept === fallbackName ? fallbackName : known ? kept : renamed;

  const baseDir = path.resolve(outputDir);
  const outputPath = path.resolve(baseDir, safeName);
  const relative = path.relative(baseDir, outputPath);

  // Compare whole path segments
  const escapesOutputDir =
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative);

  if (escapesOutputDir) {
    throw new Error(`Refusing to write a document outside the output directory: ${filename}`);
  }

  return outputPath;
}

/**
 * Take away the start of a file that a full disk cut short, unless another
 * program has put a file of its own under the name, and say in a sentence what
 * is there now.
 */
async function removePart(file: string, made: BigIntStats | null): Promise<string> {
  const fs = await import('fs/promises');
  const doubt = `A part of it may be left at ${quotedValue(file)}: look at that file before you use it.`;
  if (!made) return doubt;
  try {
    const there = await fs.lstat(file, { bigint: true });
    if (there.ino !== made.ino || there.dev !== made.dev) return doubt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return doubt;
    // Of a disk that was pulled out nothing is there either, and the part is still on it
    const folder = await fs.stat(path.dirname(file), { bigint: true }).catch(() => null);
    return folder?.dev === made.dev ? 'Nothing was saved.' : doubt;
  }
  return fs.rm(file, { force: true }).then(
    () => 'Nothing was saved.',
    () => `A part of it is left at ${quotedValue(file)}: do not use it, and delete it.`
  );
}

/**
 * Write a file, picking a free name rather than replacing an existing one
 *
 * Downloaded filenames come from tenant-controlled metadata, so a download can
 * otherwise land on an existing file the caller cares about, and two documents
 * sharing a name would silently collapse into one. The `wx` flag fails if the
 * path already exists, so the loop settles on the first free "name (n).ext".
 *
 * @param preferredPath - Where the file should go if nothing is there
 * @param buffer - File contents
 * @returns The path actually written
 * @throws Error if no free name is found, or on any other failure. What was
 *   written of the file by then is removed.
 */
export async function writeWithoutOverwriting(
  preferredPath: string,
  buffer: Buffer
): Promise<string> {
  const fs = await import('fs/promises');

  const directory = path.dirname(preferredPath);
  const extension = path.extname(preferredPath);
  const stem = path.basename(preferredPath, extension);

  for (let attempt = 0; attempt < 100; attempt++) {
    const candidate =
      attempt === 0 ? preferredPath : path.join(directory, `${stem} (${attempt})${extension}`);

    let file;
    try {
      // A payslip or a contract is for the person who asked for it, and not for
      // every account of the computer.
      file = await fs.open(candidate, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      continue;
    }

    // Which file it is. Asked again after each step, because some disks (exFAT)
    // give a file another number once it holds something, and a closed one says nothing.
    let made: BigIntStats | null = null;
    const identify = async () => {
      made = await file.stat({ bigint: true }).catch(() => made);
    };
    try {
      await file.writeFile(buffer);
      await identify();
      await file.close();
      return candidate;
    } catch (error) {
      // A full disk leaves the start of the file under the name of the whole one.
      // It was made here, by this call, so it is this call that takes it away,
      // unless another program has put a file of its own under the name.
      await identify();
      await file.close().catch(() => undefined);
      const left = await removePart(candidate, made);
      const { code = 'unknown error' } = error as NodeJS.ErrnoException;
      throw new Error(`The file could not be written to the disk (${code}). ${left}`, {
        cause: error,
      });
    }
  }

  throw new Error(
    `Could not find a free filename for ${preferredPath} after 100 attempts. ` +
      'Choose a different output_dir or clear the existing files.'
  );
}

/** Whether the text is a day that exists, written YYYY-MM-DD: 2026-02-30 is not */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Whether the text is such a day with a time after it, as in 2026-03-02T09:00 or 2026-03-02T09:00:00+01:00 */
export const isDayWithTime = (value: string): boolean =>
  /^.{10}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.test(value) &&
  isCalendarDate(value.slice(0, 10));

/** The day of a date from Factorial, also when a time follows it; undefined when there is none that can be read */
export function dayIn(value: string | null | undefined): string | undefined {
  // Typed as text by the reference, and not checked in every record
  const day = typeof value === 'string' ? value.slice(0, 10) : undefined;
  return day && isCalendarDate(day) ? day : undefined;
}

/**
 * How long a prompt waits for one read. Most clients give up on a request after
 * a minute, and one that is never answered tells the person nothing.
 */
export const PROMPT_WAIT_MS = 20_000;

/** The result of a read, or an error when it takes longer than `longest` milliseconds */
export async function inTime<T>(read: Promise<T>, longest: number, what = ''): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Factorial took too long${what && ` to give ${what}`}.`)),
      longest
    );
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The day a document was added, in UTC. It is not the month that a payslip is about. */
export const dayAdded = ({
  created_at,
}: {
  created_at?: string | null;
}): string | null | undefined => {
  // Left out, not null, so that the list can say that Factorial does not send it
  if (created_at === undefined) return undefined;
  if (typeof created_at !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(created_at)) return null;
  const time = Date.parse(created_at);
  if (Number.isNaN(time)) return null;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(created_at);
  return hasZone ? new Date(time).toISOString().slice(0, 10) : created_at.slice(0, 10);
};

/** Letters that are not a plain letter and an accent, but are typed as one */
const TYPED_AS: Record<string, string> = {
  ł: 'l',
  ø: 'o',
  đ: 'd',
  ð: 'd',
  ı: 'i',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  þ: 'th',
  ё: 'е', // both Cyrillic
};

/** Text to compare: without upper case or the accents of Latin and Greek letters */
export const withoutAccents = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/(?<=[\p{Script=Latin}\p{Script=Greek}])[\u0300-\u036f]+/gu, '')
    .normalize('NFC')
    .replace(/[łøđðıßæœþё]/g, letter => TYPED_AS[letter]);

/** Text as two records are compared by it: capitals and spaces at the ends or in a row do not count */
export const sameText = (value: unknown): string =>
  typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase() : '';

/** The part of a day as Factorial writes it, also when it spells the first half right */
export const halfDayIn = (half: string | null | undefined): string | null | undefined =>
  half === 'beginning_of_day' ? 'beggining_of_day' : half;

/** The month and day of a date, MM-DD: of a birthday, without the year that says how old somebody is */
export const monthAndDay = (date?: string | null): string | undefined =>
  /^\d{4}-((?:0[1-9]|1[0-2])-\d{2})/.exec(date ?? '')?.[1];

/** The days of a leave in words. One of a type that allows it can have no end. */
export function leaveDays(leave: { start_on: string; finish_on: string | null }): string {
  const { start_on, finish_on } = leave;
  if (finish_on === null) return `from ${start_on} with no end date`;
  return start_on === finish_on ? start_on : `${start_on} to ${finish_on}`;
}
