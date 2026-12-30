/**
 * Documents tool registration
 */

import { withField } from '../api/filtered-list.js';
import { ownEmployeeHint } from '../attendance/identity.js';
import { basename, isAbsolute, resolve } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  dayAdded,
  inTime,
  MISLEADING_CHARACTERS,
  resolveOutputDir,
  validateId,
  withoutAccents,
  type Id,
  plainLine,
} from '../utils.js';
import * as z from 'zod';
import type { Document, Employee } from '../schemas.js';
import { byAccess, whoIs } from './with-people.js';
import { peopleAsNamed } from './people-named.js';
import { displayName } from '../time-off/approver.js';
import { buildPaginationParams, formatPaginationInfo, sliceForPagination } from '../pagination.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import {
  listFolders,
  getFolder,
  listDocuments,
  listEmployeeDocuments,
  getDocument,
  getPeople,
  leftUnsaid,
  downloadEmployeePayslips,
  downloadEmployeeDocument,
  searchEmployees,
  type DownloadedDocument,
  getUnknownIdNote,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';

/** A name stays on its line and reads in its own order */
const quoted = (name: string | null | undefined) =>
  JSON.stringify((name ?? '').replace(MISLEADING_CHARACTERS, ' '));

/** Which document a file is, when it is not saved under its name in Factorial */
function renamedNote(saved: { path: string; document: Document }[]): string {
  const renamed = saved
    .filter(r => basename(r.path) !== r.document.filename)
    .map(
      r => `document ${r.document.id}, ${quoted(r.document.filename)}: ${quoted(basename(r.path))}`
    );
  if (renamed.length === 0) return '';
  return `\n\nSaved under another name than in Factorial:\n${renamed.join('\n')}`;
}

/** A folder that is not named from the root is one of the server's own, which the caller cannot know */
function folderNote(outputDir: string): string {
  const folder = resolveOutputDir(outputDir);
  // One in the home directory resolves to another place than its text does
  if (isAbsolute(outputDir) || folder !== resolve(outputDir)) return '';
  return `\n\noutput_dir ${quoted(outputDir)} is not an absolute path. It was taken as relative to the folder that the server runs in, and became ${quoted(folder)}.`;
}

/**
 * Files whose size is not the one Factorial lists, and empty ones whose size it
 * does not list. They are kept, because neither proves that a file is cut short.
 */
function sizeNote(saved: DownloadedDocument[]): string {
  const other = saved
    .filter(r => typeof r.document.file_size === 'number' && r.document.file_size !== r.bytes)
    .map(
      r =>
        `document ${r.document.id}, ${quoted(basename(r.path))}: ${r.bytes} bytes, Factorial lists ${r.document.file_size}`
    );
  const empty = saved
    .filter(r => r.bytes === 0 && typeof r.document.file_size !== 'number')
    .map(r => `document ${r.document.id}, ${quoted(basename(r.path))}`);
  return (
    (other.length > 0
      ? `\n\nOf another size than Factorial lists, so perhaps not complete. Open to check:\n${other.join('\n')}`
      : '') +
    (empty.length > 0
      ? `\n\nSaved, but empty, and Factorial lists no size to compare with:\n${empty.join('\n')}`
      : '')
  );
}

/** Files that begin as a web page or an error does. They are kept, because that is no proof */
function otherPageNote(saved: DownloadedDocument[]): string {
  const other = saved
    .filter(r => r.maybeOtherPage)
    .map(r => `document ${r.document.id}, ${quoted(basename(r.path))}`);
  return other.length > 0
    ? `\n\nPerhaps not the document: begins as a web page or an error message does. Open to check:\n${other.join('\n')}`
    : '';
}

/** Files of documents that were deleted in Factorial, which goes on giving them */
function deletedNote(saved: DownloadedDocument[]): string {
  const deleted = saved
    .filter(r => r.document.deleted_at)
    .map(
      r =>
        `document ${r.document.id}, ${quoted(basename(r.path))}: deleted ${quoted(r.document.deleted_at)}`
    );
  return deleted.length > 0
    ? `\n\nDeleted in Factorial, so perhaps replaced or wrong:\n${deleted.join('\n')}`
    : '';
}

/** Longest wait for what only helps the reader */
const EXTRA_READ_MS = 5_000;

/** Under an empty list: a folder that is not there reads like an empty one */
async function unknownFolder(id: Id | undefined): Promise<string> {
  const read = async () => withField(await listFolders(), 'id');
  const folders = id === undefined ? [] : await inTime(read(), EXTRA_READ_MS).catch(() => []);
  return folders.length > 0 && !folders.some(folder => String(folder.id) === String(id))
    ? `\n\nThere is no folder ${id} in the list.`
    : '';
}

/** The folder a list was narrowed to, for its heading */
const inFolder = (id: Id | undefined): string => (id === undefined ? '' : ` in folder ${id}`);

export function registerDocumentsTool(server: McpServer) {
  server.registerTool(
    'factorial_documents',
    {
      title: 'FactorialHR Documents',
      description:
        'Document management: list folders, list/get documents, search, download (needs a user login or OAuth2). Lists give the day each document was added (created_on), not the month a payslip is for',
      inputSchema: {
        action: z
          .enum([
            'list_folders',
            'get_folder',
            'list',
            'get',
            'get_by_employee',
            'search',
            'download_payslips',
            'download',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Folder/document ID'),
        employee_id: idParam
          .optional()
          .describe(
            'Employee ID. If you leave it out where it is needed, the answer says which is yours, if the server knows'
          ),
        folder_id: idParam
          .optional()
          .describe(
            'Only what is directly in this folder: documents (list, get_by_employee, search) or folders (list_folders)'
          ),
        employee_name: z
          .string()
          .optional()
          .describe(
            'search, required: words of the name of an employee, or the email (domain only with the @)'
          ),
        document_pattern: z
          .string()
          .optional()
          .describe(
            'Part of the file name; capitals and accents do not count (for search and download_payslips)'
          ),
        added_from: z
          .string()
          .optional()
          .describe(
            'First day in UTC, YYYY-MM-DD, on which a payslip was added: created_on of the lists, not the month it is for (download_payslips)'
          ),
        added_to: z
          .string()
          .optional()
          .describe(
            'Last day in UTC, YYYY-MM-DD, on which a payslip was added (download_payslips)'
          ),
        output_dir: z
          .string()
          .optional()
          .describe(
            'Folder to save downloads in, on the computer the server runs on: an absolute path, or one that starts with ~/'
          ),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
      },
    },
    async args => {
      try {
        switch (args.action) {
          case 'list_folders': {
            const folders = await listFolders(args.folder_id);
            const summary = folders.map(f => ({
              id: f.id,
              name: f.name,
              parent_folder_id: f.parent_folder_id,
              ...(f.active === false && { active: false }),
            }));
            // None inside a folder reads like "it is empty", also when there is no such folder
            const unknown =
              args.folder_id !== undefined &&
              folders.length === 0 &&
              !(await listFolders()).some(f => String(f.id) === String(args.folder_id));
            const note = unknown ? `\n\nThere is no folder ${args.folder_id} in the list.` : '';
            return textResponse(
              `Found ${folders.length} folders${inFolder(args.folder_id)}:\n\n${asJson(summary, { of: folders, fields: ['active'] })}${note}`
            );
          }

          case 'get_folder': {
            if (!args.id) return textResponse('Error: id is required');
            const folder = await getFolder(args.id);
            return textResponse(`Folder details:\n\n${asJson(folder)}`);
          }

          case 'list': {
            const result = await listDocuments({
              folder_id: args.folder_id,
              employee_id: args.employee_id,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(d => ({
              id: d.id,
              name: d.filename,
              folder_id: d.folder_id,
              employee_id: d.employee_id,
              mime_type: d.content_type,
              created_on: dayAdded(d),
              ...(d.deleted_at && { deleted_at: d.deleted_at }),
            }));
            return textResponse(
              `Found ${result.data.length} documents${narrowedBy({ folder_id: args.folder_id, employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['deleted_at'] })}${result.data.length === 0 ? (await getUnknownIdNote(args.employee_id)) + (await unknownFolder(args.folder_id)) : ''}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const doc = await getDocument(args.id);
            const { author_id, signees, employee_id } = doc;
            const named = [author_id, employee_id, ...(signees ?? [])].some(id => id != null);
            const people = named ? await getPeople() : new Map<string, Employee>();
            const who = byAccess(people);
            const owner = people.get(String(employee_id));
            const whom = {
              ...(employee_id != null && {
                employee: owner ? whoIs(owner) : { employee_id, name: null },
              }),
              ...(author_id != null && { author: who(author_id) }),
              ...(signees?.length && { signees: signees.map(who) }),
            };
            return textResponse(
              `Document details:\n\n${asJson(doc)}` +
                (named
                  ? `\n\nWho the IDs are (author_id and signees hold the access_id of a person, which is not their employee ID; a name that is null could not be read or is not on record):\n\n${asJson(whom)}`
                  : '')
            );
          }

          case 'get_by_employee': {
            if (!args.employee_id)
              return textResponse(
                `Error: employee_id is required.${ownEmployeeHint(args.employee_id)}`
              );
            const result = await listDocuments({
              employee_id: args.employee_id,
              folder_id: args.folder_id,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(d => ({
              id: d.id,
              name: d.filename,
              folder_id: d.folder_id,
              mime_type: d.content_type,
              created_on: dayAdded(d),
              ...(d.deleted_at && { deleted_at: d.deleted_at }),
            }));
            return textResponse(
              `Found ${result.data.length} documents for employee ${args.employee_id}${inFolder(args.folder_id)} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['deleted_at'] })}${result.data.length === 0 ? (await getUnknownIdNote(args.employee_id)) + (await unknownFolder(args.folder_id)) : ''}`
            );
          }

          case 'search': {
            if (!args.employee_name) return textResponse('Error: employee_name is required');
            const folder = args.folder_id;
            if (folder !== undefined) validateId(folder, 'folder');
            const employees = await searchEmployees(args.employee_name);
            if (employees.length === 0) {
              return textResponse(`No employees found matching "${args.employee_name}"`);
            }
            const found = new Map(withField(employees, 'id').map(e => [String(e.id), e]));
            const pattern = withoutAccents(args.document_pattern ?? '');
            const documents = await listEmployeeDocuments([...found.keys()]);
            if (folder !== undefined) withField(documents, 'folder_id');
            if (pattern) withField(documents, 'filename');
            const result = sliceForPagination(
              documents.filter(
                d =>
                  withoutAccents(d.filename ?? '').includes(pattern) &&
                  (folder === undefined || String(d.folder_id) === String(folder))
              ),
              buildPaginationParams(args)
            );
            const summary = result.data.map(d => ({
              id: d.id,
              name: d.filename,
              employee: displayName(found.get(String(d.employee_id))),
              employee_id: d.employee_id,
              ...(found.get(String(d.employee_id))?.active === false && { employee_active: false }),
              ...(leftUnsaid(found.get(String(d.employee_id))) && { employee_has_left: true }),
              folder_id: d.folder_id,
              created_on: dayAdded(d),
              ...(d.deleted_at && { deleted_at: d.deleted_at }),
            }));
            const shown = result.data.map(d => ({
              deleted_at: d.deleted_at,
              employee_active: found.get(String(d.employee_id))?.active,
            }));
            // Two people can share a name: say how many were looked at.
            const people = `${employees.length} ${employees.length === 1 ? 'employee matches' : 'employees match'} "${args.employee_name}".`;
            return textResponse(
              `${people} Found ${result.data.length} documents${inFolder(folder)}${narrowedBy({ document_pattern: args.document_pattern })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: shown, fields: ['deleted_at', 'employee_active'] })}${result.data.length === 0 ? await unknownFolder(folder) : ''}`
            );
          }

          case 'download_payslips': {
            if (!args.employee_id)
              return textResponse(
                `Error: employee_id is required.${ownEmployeeHint(args.employee_id)}`
              );
            if (!args.output_dir)
              return textResponse('Error: output_dir is required for downloads');
            const chosen = {
              document_pattern: args.document_pattern,
              added_from: args.added_from,
              added_to: args.added_to,
            };
            const { downloaded, failures, found } = await downloadEmployeePayslips(
              args.employee_id,
              args.output_dir,
              chosen
            );
            const only = narrowedBy(chosen);
            const paths = asJson(downloaded.map(r => r.path));
            const failureNote =
              failures.length > 0
                ? `\n\n${failures.length} payslip(s) were not saved:\n${failures.join('\n')}`
                : '';
            return textResponse(
              `Downloaded ${downloaded.length} payslips${only && `${only}, of the ${found} there are`}:\n\n${paths}${renamedNote(downloaded)}${sizeNote(downloaded)}${otherPageNote(downloaded)}${deletedNote(downloaded)}${folderNote(args.output_dir)}${failureNote}`
            );
          }

          case 'download': {
            if (!args.id) return textResponse('Error: id (document ID) is required');
            if (!args.output_dir)
              return textResponse('Error: output_dir is required for downloads');
            const saved = await downloadEmployeeDocument(args.id, args.output_dir);
            // The ID alone does not say it, and neither may the name of the file
            const owner = saved.document.employee_id;
            const name = owner ? (await peopleAsNamed()).get(String(owner)) : '';
            const whose = owner
              ? `\n\nIt is a document of employee ${plainLine(String(owner))}${name ? `, ${name}` : ''}.`
              : '';
            return textResponse(
              `Downloaded document to: ${saved.path}${whose}${renamedNote([saved])}${sizeNote([saved])}${otherPageNote([saved])}${deletedNote([saved])}${folderNote(args.output_dir)}`
            );
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
