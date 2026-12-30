import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  chmodSync,
  mkdirSync,
  renameSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  validateId,
  validatePositiveNumber,
  validateNonEmptyString,
  resolveOutputDir,
  resolveSafeOutputPath,
  writeWithoutOverwriting,
} from '../../utils.js';

describe('Utils', () => {
  describe('validateId', () => {
    it('should accept valid positive integers', () => {
      expect(validateId(1, 'employee')).toBe(1);
      expect(validateId(42, 'team')).toBe(42);
      expect(validateId(999999, 'location')).toBe(999999);
    });

    it('should reject zero', () => {
      expect(() => validateId(0, 'employee')).toThrow(
        'Invalid employee ID. Please provide a positive integer.'
      );
    });

    it('should reject negative numbers', () => {
      expect(() => validateId(-1, 'employee')).toThrow(
        'Invalid employee ID. Please provide a positive integer.'
      );
      expect(() => validateId(-100, 'team')).toThrow(
        'Invalid team ID. Please provide a positive integer.'
      );
    });

    it('should reject non-integers', () => {
      expect(() => validateId(1.5, 'employee')).toThrow(
        'Invalid employee ID. Please provide a positive integer.'
      );
      expect(() => validateId(3.14, 'location')).toThrow(
        'Invalid location ID. Please provide a positive integer.'
      );
    });

    it('should reject what is not an ID', () => {
      expect(() => validateId('one', 'employee')).toThrow(
        'Invalid employee ID. Please provide a positive integer.'
      );
      expect(() => validateId(null, 'team')).toThrow(
        'Invalid team ID. Please provide a positive integer.'
      );
      expect(() => validateId(undefined, 'location')).toThrow(
        'Invalid location ID. Please provide a positive integer.'
      );
      expect(() => validateId({}, 'project')).toThrow(
        'Invalid project ID. Please provide a positive integer.'
      );
      expect(() => validateId([], 'training')).toThrow(
        'Invalid training ID. Please provide a positive integer.'
      );
    });

    it('should reject NaN', () => {
      expect(() => validateId(NaN, 'employee')).toThrow(
        'Invalid employee ID. Please provide a positive integer.'
      );
    });

    it('should include resource type in error message', () => {
      expect(() => validateId(-1, 'custom_resource')).toThrow(
        'Invalid custom_resource ID. Please provide a positive integer.'
      );
    });
  });

  describe('validatePositiveNumber', () => {
    it('should accept positive integers', () => {
      expect(validatePositiveNumber(1, 'amount')).toBe(1);
      expect(validatePositiveNumber(100, 'hours')).toBe(100);
    });

    it('should accept positive decimals', () => {
      expect(validatePositiveNumber(1.5, 'amount')).toBe(1.5);
      expect(validatePositiveNumber(0.01, 'rate')).toBe(0.01);
      expect(validatePositiveNumber(3.14159, 'value')).toBe(3.14159);
    });

    it('should reject zero', () => {
      expect(() => validatePositiveNumber(0, 'amount')).toThrow(
        'Invalid amount. Please provide a positive number.'
      );
    });

    it('should reject negative numbers', () => {
      expect(() => validatePositiveNumber(-1, 'amount')).toThrow(
        'Invalid amount. Please provide a positive number.'
      );
      expect(() => validatePositiveNumber(-0.5, 'rate')).toThrow(
        'Invalid rate. Please provide a positive number.'
      );
    });

    it('should reject non-numbers', () => {
      expect(() => validatePositiveNumber('10', 'amount')).toThrow(
        'Invalid amount. Please provide a positive number.'
      );
      expect(() => validatePositiveNumber(null, 'hours')).toThrow(
        'Invalid hours. Please provide a positive number.'
      );
      expect(() => validatePositiveNumber(undefined, 'rate')).toThrow(
        'Invalid rate. Please provide a positive number.'
      );
    });

    it('should include field name in error message', () => {
      expect(() => validatePositiveNumber(-1, 'custom_field')).toThrow(
        'Invalid custom_field. Please provide a positive number.'
      );
    });
  });

  describe('validateNonEmptyString', () => {
    it('should accept non-empty strings', () => {
      expect(validateNonEmptyString('hello', 'name')).toBe('hello');
      expect(validateNonEmptyString('test value', 'description')).toBe('test value');
    });

    it('should trim whitespace and return trimmed value', () => {
      expect(validateNonEmptyString('  hello  ', 'name')).toBe('hello');
      expect(validateNonEmptyString('\tvalue\n', 'field')).toBe('value');
    });

    it('should reject empty strings', () => {
      expect(() => validateNonEmptyString('', 'name')).toThrow(
        'Invalid name. Please provide a non-empty string.'
      );
    });

    it('should reject whitespace-only strings', () => {
      expect(() => validateNonEmptyString('   ', 'name')).toThrow(
        'Invalid name. Please provide a non-empty string.'
      );
      expect(() => validateNonEmptyString('\t\n', 'description')).toThrow(
        'Invalid description. Please provide a non-empty string.'
      );
    });

    it('should reject non-strings', () => {
      expect(() => validateNonEmptyString(123, 'name')).toThrow(
        'Invalid name. Please provide a non-empty string.'
      );
      expect(() => validateNonEmptyString(null, 'field')).toThrow(
        'Invalid field. Please provide a non-empty string.'
      );
      expect(() => validateNonEmptyString(undefined, 'value')).toThrow(
        'Invalid value. Please provide a non-empty string.'
      );
      expect(() => validateNonEmptyString({}, 'data')).toThrow(
        'Invalid data. Please provide a non-empty string.'
      );
    });

    it('should include field name in error message', () => {
      expect(() => validateNonEmptyString('', 'custom_field')).toThrow(
        'Invalid custom_field. Please provide a non-empty string.'
      );
    });
  });

  it.each([
    ['~', ''],
    ['~/', ''],
    ['~/Down loads/x', 'Down loads/x'],
    ['~//x', 'x'],
    ['~\\x', 'x'],
    [' ~/x ', 'x'],
  ])('resolveOutputDir puts %j in the home directory', (given, inside) => {
    expect(resolveOutputDir(given)).toBe(path.join(homedir(), inside));
  });
  it.each(['/data/~/x', '/data', 'relative', '~other/x'])(
    'resolveOutputDir leaves %j as it is',
    given => {
      expect(resolveOutputDir(given)).toBe(path.resolve(given));
    }
  );

  describe('resolveSafeOutputPath', () => {
    const outputDir = '/tmp/downloads';
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['a long ending', `x.${'a'.repeat(250)}`, `fallback-x.${'a'.repeat(198)}.download`],
      [
        'a long ending of wide characters',
        `a.${'é'.repeat(150)}`,
        `fallback-a.${'é'.repeat(99)}.download`,
      ],
      ['characters of four bytes', `a${'😀'.repeat(60)}`, `fallback-a${'😀'.repeat(49)}`],
    ])('cuts a name with %s at a whole character and keeps its start', (_, name, expected) => {
      expect(path.basename(resolveSafeOutputPath('/tmp/out', name, 'fallback'))).toBe(expected);
    });

    it.each(['\u200b.zshenv', '\u202e.zshenv', '\u0085.zshenv', '\u2060 .zshenv'])(
      'sees the dot behind the invisible start of %j',
      name => {
        expect(path.basename(resolveSafeOutputPath('/tmp/out', name, 'fallback'))).toBe(
          'fallback-zshenv'
        );
      }
    );

    it('drops characters that reorder or break the shown name', () => {
      const name = 'p\u200ea\u2067y\u202efdp\u009b.\u0085e\u061cx\ud800e ';
      expect(path.basename(resolveSafeOutputPath('/tmp/out', name, 'fallback'))).toBe(
        'fallback-payfdp.exe.download'
      );
    });

    it('joins a plain filename onto the output directory', () => {
      expect(resolveSafeOutputPath(outputDir, 'payslip.pdf', 'fallback.pdf')).toBe(
        path.resolve(outputDir, 'payslip.pdf')
      );
    });

    it('strips traversal segments from tenant-controlled names', () => {
      expect(resolveSafeOutputPath(outputDir, '../../../.ssh/authorized_keys', 'fallback')).toBe(
        path.resolve(outputDir, 'fallback-authorized_keys')
      );
    });

    it('strips a leading absolute path', () => {
      expect(resolveSafeOutputPath(outputDir, '/etc/passwd', 'fallback')).toBe(
        path.resolve(outputDir, 'fallback-passwd')
      );
    });

    it('treats a backslash as a separator on every platform', () => {
      expect(resolveSafeOutputPath(outputDir, '..\\..\\evil.exe', 'fallback')).toBe(
        path.resolve(outputDir, 'fallback-evil.exe.download')
      );
    });

    it.each([
      ['..archive.pdf', 'archive.pdf'],
      ['.zshenv', 'fallback-zshenv'],
      [' . .npmrc', 'fallback-npmrc'],
      [`${String.fromCharCode(0)}.npmrc`, 'fallback-npmrc'],
      ['a/.git', 'fallback-git'],
      ['2026.01.pdf', '2026.01.pdf'],
      ['...', 'fallback'],
    ])('makes no hidden file of %j', (name, saved) => {
      expect(resolveSafeOutputPath(outputDir, name, 'fallback')).toBe(
        path.resolve(outputDir, saved)
      );
    });

    it.each([
      ['Makefile', ''],
      ['Ma\u212Aefile', ''],
      ['pdf', ''],
      ['Contract of Dr. No', ''],
      ['requirements.txt', ''],
      ['pac\u212Aage.json', '.download'],
      ['main.tf.json', '.download'],
      ['notes.txt.sh', '.download'],
      ['chart.svg', ''],
      ['facture.XML', ''],
      ['NOTES.md', '.download'],
      ['a/notes.MD', '.download'],
      ['.notes.md', '.download'],
      ['notes.m\u200cd', '.download'],
      ['\u017Fetup.py', '.download'],
      ['totals.test.js', '.download'],
      ['main.tf', '.download'],
      ['git.exe', '.download'],
      ['Contract.pdf.md', '.download'],
      ['Contract.pdf\u200b', '.download'],
      ['Contract.', '.download'],
    ])('puts the document before the name %j, and "%s" after it', (name, ending) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
      const saved = path.basename(name).replace(/^\./, '');
      expect(resolveSafeOutputPath(outputDir, name, 'document-7.pdf')).toBe(
        path.resolve(outputDir, `document-7-${saved}${ending}`)
      );
    });

    it('does not put the document twice before a name that it made itself', () => {
      for (const name of ['', 'document-7'])
        expect(resolveSafeOutputPath(outputDir, name, 'document-7')).toBe(
          path.resolve(outputDir, 'document-7')
        );
    });

    it('looks at the ending that is left of a long name', () => {
      const name = `${'x'.repeat(197)}.md.${'y'.repeat(40)}`;
      const saved = path.basename(resolveSafeOutputPath(outputDir, name, 'document-7.pdf'));
      expect(saved).toBe(`document-7-${'x'.repeat(197)}.md.download`);
    });

    it.each([
      'Contract.pdf',
      'Scan.JPG',
      'scan.heic',
      'con.pdf',
      'Aux. office.docx',
      '10:30 a?.pdf',
    ])('leaves the name %j as it is', name => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
      const saved = path.basename(resolveSafeOutputPath(outputDir, name, 'document-7.pdf'));
      expect(saved).toBe(name);
    });

    it.each([
      ['10:30 <a> "b" |c| d?*.pdf', '10_30 _a_ _b_ _c_ d__.pdf'],
      ['notes.pdf:hidden.exe', 'document-7-notes.pdf_hidden.exe.download'],
      ['Contract.pdf. .', 'Contract.pdf'],
      [`${'x'.repeat(196)}.md.${'y'.repeat(40)}`, `document-7-${'x'.repeat(196)}.md.download`],
      ['con.pdf', 'document-7-con.pdf'],
      ['Com1 .pdf', 'document-7-Com1 .pdf'],
      ['lpt².pdf', 'document-7-lpt².pdf'],
      ['com10.pdf', 'com10.pdf'],
      ['. .', 'document-7.pdf'],
    ])('writes %j on Windows as a name that the disk keeps', (name, saved) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      expect(path.basename(resolveSafeOutputPath(outputDir, name, 'document-7.pdf'))).toBe(saved);
    });

    it('falls back when the name sanitizes to nothing usable', () => {
      for (const name of ['..', '.', '', '   ', 'a/b/..']) {
        expect(resolveSafeOutputPath(outputDir, name, 'document-7.pdf')).toBe(
          path.resolve(outputDir, 'document-7.pdf')
        );
      }
    });

    it('drops control characters that the filesystem would reject', () => {
      const withNul = `safe${String.fromCharCode(0)}.pdf`;
      expect(resolveSafeOutputPath(outputDir, withNul, 'fallback')).toBe(
        path.resolve(outputDir, 'safe.pdf')
      );

      const withNewline = 'line\nbreak.pdf';
      expect(resolveSafeOutputPath(outputDir, withNewline, 'fallback')).toBe(
        path.resolve(outputDir, 'linebreak.pdf')
      );
    });

    it('caps names that exceed the filesystem component limit, keeping the extension', () => {
      const long = `${'a'.repeat(5000)}.pdf`;
      const result = path.basename(resolveSafeOutputPath(outputDir, long, 'fallback'));

      expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(200);
      expect(result.endsWith('.pdf')).toBe(true);
    });

    it('caps multi-byte names by bytes, not characters', () => {
      const long = `${'\u00e9'.repeat(500)}.pdf`;
      const result = path.basename(resolveSafeOutputPath(outputDir, long, 'fallback'));

      expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(200);
      expect(result.endsWith('.pdf')).toBe(true);
    });

    it('throws if the fallback name would itself escape the directory', () => {
      expect(() => resolveSafeOutputPath(outputDir, '..', '../escape')).toThrow(
        /outside the output directory/
      );
    });
  });

  describe('writeWithoutOverwriting', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'mcp-factorial-test-'));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('writes to the preferred path when nothing is there', async () => {
      const target = path.join(dir, 'payslip.pdf');
      const written = await writeWithoutOverwriting(target, Buffer.from('first'));

      expect(written).toBe(target);
      expect(readFileSync(target, 'utf8')).toBe('first');
    });

    it.skipIf(process.platform === 'win32')('writes a file only its owner can read', async () => {
      const written = await writeWithoutOverwriting(path.join(dir, 'a.pdf'), Buffer.from('a'));
      expect(statSync(written).mode & 0o777).toBe(0o600);
    });

    it('never overwrites an existing file', async () => {
      const target = path.join(dir, '.env');
      writeFileSync(target, 'SECRET=keep-me');

      const written = await writeWithoutOverwriting(target, Buffer.from('tenant content'));

      expect(written).not.toBe(target);
      expect(readFileSync(target, 'utf8')).toBe('SECRET=keep-me');
      expect(readFileSync(written, 'utf8')).toBe('tenant content');
    });

    it('keeps both documents when two share a name', async () => {
      const target = path.join(dir, 'payslip.pdf');

      const first = await writeWithoutOverwriting(target, Buffer.from('january'));
      const second = await writeWithoutOverwriting(target, Buffer.from('february'));
      const third = await writeWithoutOverwriting(target, Buffer.from('march'));

      expect([first, second, third].map(p => path.basename(p))).toEqual([
        'payslip.pdf',
        'payslip (1).pdf',
        'payslip (2).pdf',
      ]);
      expect(readFileSync(first, 'utf8')).toBe('january');
      expect(readFileSync(second, 'utf8')).toBe('february');
      expect(readFileSync(third, 'utf8')).toBe('march');
    });

    it('handles names with no extension', async () => {
      const target = path.join(dir, 'README');
      await writeWithoutOverwriting(target, Buffer.from('one'));
      const second = await writeWithoutOverwriting(target, Buffer.from('two'));

      expect(path.basename(second)).toBe('README (1)');
    });

    describe('when the disk fails in the middle', () => {
      /** Every file takes three bytes and then fails, as on a full disk */
      const handles = async () => {
        const probe = await fsPromises.open(path.join(dir, 'probe'), 'w');
        await probe.close();
        rmSync(path.join(dir, 'probe'));
        return Object.getPrototypeOf(probe) as fsPromises.FileHandle;
      };
      const fail = async (after?: (file: fsPromises.FileHandle) => void) => {
        const handle = await handles();
        vi.spyOn(handle, 'writeFile').mockImplementation(async function (
          this: fsPromises.FileHandle
        ) {
          await this.write('cut');
          after?.(this);
          throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
        });
      };

      afterEach(() => {
        vi.restoreAllMocks();
      });

      it('leaves no part of the file, and nothing else is touched', async () => {
        const target = path.join(dir, 'payslip.pdf');
        writeFileSync(target, 'an older one');
        await fail();
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          'The file could not be written to the disk (ENOSPC). Nothing was saved.'
        );
        expect(readdirSync(dir)).toEqual(['payslip.pdf']);
        expect(readFileSync(target, 'utf8')).toBe('an older one');
      });

      it('says that nothing is left when somebody else has taken the part away', async () => {
        const target = path.join(dir, 'payslip.pdf');
        await fail(() => rmSync(target));
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          'Nothing was saved.'
        );
      });

      it('does not take away a file that another program put there', async () => {
        const target = path.join(dir, 'payslip.pdf');
        await fail(() => {
          writeFileSync(path.join(dir, 'other'), 'of somebody else');
          renameSync(path.join(dir, 'other'), target);
        });
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          'A part of it may be left at'
        );
        expect(readFileSync(target, 'utf8')).toBe('of somebody else');
      });

      it('closes the file, and hides no error when that fails', async () => {
        const closed = vi.fn();
        await fail(file => {
          const close = file.close.bind(file);
          file.close = async () => {
            closed();
            await close();
            throw Object.assign(new Error('EIO'), { code: 'EIO' });
          };
        });
        const target = path.join(dir, 'payslip.pdf');
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          '(ENOSPC). Nothing was saved.'
        );
        expect(closed).toHaveBeenCalledTimes(1);
        expect(readdirSync(dir)).toEqual([]);
      });

      it('removes nothing when it cannot tell whose file is there', async () => {
        const target = path.join(dir, 'payslip.pdf');
        await fail();
        vi.spyOn(await handles(), 'stat').mockRejectedValue(new Error('EIO'));
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          `A part of it may be left at ${JSON.stringify(target)}: look at that file before you use it.`
        );
        expect(readdirSync(dir)).toEqual(['payslip.pdf']);
      });

      it('takes away a file that has another number once it holds something', async () => {
        await fail();
        const handle = await handles();
        const stat = handle.stat as (options: object) => Promise<{ size: bigint; ino: bigint }>;
        vi.spyOn(handle, 'stat').mockImplementation(async function (
          this: fsPromises.FileHandle,
          options?: object
        ) {
          const found = await stat.call(this, options ?? {});
          if (Number(found.size) === 0) found.ino = -6n;
          return found as never;
        });
        await expect(
          writeWithoutOverwriting(path.join(dir, 'payslip.pdf'), Buffer.from('whole'))
        ).rejects.toThrow('Nothing was saved.');
        expect(readdirSync(dir)).toEqual([]);
      });

      it('does not say that nothing is left on a disk that is gone', async () => {
        const target = path.join(dir, 'disk', 'payslip.pdf');
        mkdirSync(path.join(dir, 'disk'));
        await fail(() => renameSync(path.join(dir, 'disk'), path.join(dir, 'pulled')));
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          `A part of it may be left at ${JSON.stringify(target)}: `
        );
      });

      it.each([true, false])('nor when another disk is in its place, empty: %s', async empty => {
        await fail(file => {
          const stat = file.stat.bind(file) as (options: object) => Promise<{ dev: bigint }>;
          file.stat = (async (options: object) => {
            const found = await stat(options);
            found.dev += 1n;
            return found;
          }) as never;
          if (empty) rmSync(path.join(dir, 'payslip.pdf'));
        });
        await expect(
          writeWithoutOverwriting(path.join(dir, 'payslip.pdf'), Buffer.from('whole'))
        ).rejects.toThrow('A part of it may be left at');
        expect(readdirSync(dir)).toHaveLength(empty ? 0 : 1);
      });

      it('takes the file away when only its closing fails', async () => {
        const handle = await handles();
        vi.spyOn(handle, 'writeFile').mockImplementation(async function (
          this: fsPromises.FileHandle
        ) {
          await this.write('whole');
          const close = this.close.bind(this);
          this.close = async () => {
            await close();
            throw Object.assign(new Error('EDQUOT'), { code: 'EDQUOT' });
          };
        });
        await expect(
          writeWithoutOverwriting(path.join(dir, 'payslip.pdf'), Buffer.from('whole'))
        ).rejects.toThrow('(EDQUOT). Nothing was saved.');
        expect(readdirSync(dir)).toEqual([]);
      });

      // A folder that takes no change does not stop the root user, nor Windows
      const unstoppable = process.platform === 'win32' || process.getuid?.() === 0;
      it.skipIf(unstoppable)('names the part that it cannot remove', async () => {
        const target = path.join(dir, 'pay "slip".pdf');
        await fail(() => chmodSync(dir, 0o500));
        await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
          `(ENOSPC). A part of it is left at ${JSON.stringify(target)}: do not use it, and delete it.`
        );
        chmodSync(dir, 0o700);
      });

      it.skipIf(unstoppable)(
        'does not say that nothing is left when the disk is silent',
        async () => {
          const target = path.join(dir, 'payslip.pdf');
          await fail(() => chmodSync(dir, 0o000));
          await expect(writeWithoutOverwriting(target, Buffer.from('whole'))).rejects.toThrow(
            'A part of it may be left at'
          );
          chmodSync(dir, 0o700);
          expect(readdirSync(dir)).toEqual(['payslip.pdf']);
        }
      );
    });
  });
});
