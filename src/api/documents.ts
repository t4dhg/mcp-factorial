/**
 * Document API endpoints: Folders, Documents, Downloads
 */

import { withField } from './filtered-list.js';
import { getUnknownIdNote } from './names.js';
import { credentialedFetch } from '../credentialed-fetch.js';
import {
  assertSendable,
  reasonInText,
  fetchList,
  fetchOne,
  fetchPage,
  getRetryDelay,
  retryAfterSeconds,
  sleep,
} from '../http-client.js';
import { cached, CACHE_TTL } from '../cache.js';
import {
  debug,
  endpointUrl,
  getApiVersion,
  getRequestSettings,
  loginUnusedNote,
} from '../config.js';
import { assertCallLogin, callHasEnded } from '../auth/attribution.js';
import {
  getAuthMode,
  getUserLogin,
  LOGIN_COMMAND,
  loginChanged,
  LoginRequiredError,
} from '../auth/mode.js';
import { readStoredLogin } from '../auth/token-store.js';
import {
  isOAuth2Configured,
  getOAuth2AccessToken,
  OAUTH_ENV_ORIGIN,
  TokenRefusedError,
} from '../oauth.js';
import {
  buildPaginationParams,
  paginateResponse,
  sliceForPagination,
  type PaginatedResponse,
} from '../pagination.js';
import type { Folder, Document } from '../schemas.js';
import { narrowedBy } from '../tool-utils.js';
import {
  dayAdded,
  isCalendarDate,
  validateId,
  withoutAccents,
  quotedValue,
  resolveOutputDir,
  resolveSafeOutputPath,
  writeWithoutOverwriting,
  type Id,
} from '../utils.js';
import { LoginNotRenewedError, OAuthTokenError } from '../auth/user-token.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import {
  FactorialError,
  NetworkError,
  noAnswer,
  NotFoundError,
  ValidationError,
  quote,
  RateLimitError,
  withReason,
} from '../errors.js';
import type { ListDocumentsOptions } from '../types.js';

/**
 * List all folders
 */
export async function listFolders(parentId?: Id): Promise<Folder[]> {
  if (parentId !== undefined) validateId(parentId, 'folder');
  const all = await cached(
    'folders:all',
    () => fetchList<Folder>(ENDPOINTS.folders),
    CACHE_TTL.default
  );
  if (parentId === undefined) return all;
  // Factorial has no filter for it, and answers one that it does not know with every folder
  return withField(all, 'parent_folder_id').filter(
    folder => String(folder.parent_folder_id) === String(parentId)
  );
}

/**
 * Get a specific folder by ID
 */
export async function getFolder(id: Id): Promise<Folder> {
  validateId(id, 'folder');

  return fetchOne<Folder>(endpointWithId(ENDPOINTS.folders, id));
}

/** Employees named in one request, so that its address stays short */
const EMPLOYEES_PER_REQUEST = 50;

/**
 * Every document of these employees, whatever the number of pages.
 *
 * The owner is checked on each record as well as asked for: a filter Factorial
 * did not apply must not show one person's documents as another's.
 */
export async function listEmployeeDocuments(
  employeeIds: ReadonlyArray<number | string>
): Promise<Document[]> {
  const ids = [...new Set(employeeIds.map(String))];
  const documents: Document[] = [];
  for (let i = 0; i < ids.length; i += EMPLOYEES_PER_REQUEST) {
    // Checked per request: if the filter was ignored, every request returns
    // everything, and checking against all of `ids` would repeat documents.
    const asked = new Set(ids.slice(i, i + EMPLOYEES_PER_REQUEST));
    const answer = await fetchList<Document>(ENDPOINTS.documents, {
      params: { employee_ids: [...asked] },
    });
    documents.push(
      ...withField(answer, 'employee_id').filter(
        d => d.employee_id != null && asked.has(String(d.employee_id))
      )
    );
  }
  return documents;
}

/**
 * List documents, optionally those of one folder, one employee or both
 *
 * With a filter every page is read and each record is checked, so the total is
 * the total of the filter. Without one only the page asked for is read.
 */
export async function listDocuments(
  options?: ListDocumentsOptions
): Promise<PaginatedResponse<Document>> {
  const params = buildPaginationParams(options);
  const { folder_id: folderId, employee_id: employeeId } = options ?? {};
  if (folderId !== undefined) validateId(folderId, 'folder');
  if (employeeId !== undefined) validateId(employeeId, 'employee');

  if (folderId === undefined && employeeId === undefined) {
    const page = await fetchPage<Document>(ENDPOINTS.documents, {
      params: { page: params.page, limit: params.limit },
    });
    debug(`listDocuments returned ${page.data.length} documents`);
    return paginateResponse(
      page.data,
      params.page,
      params.limit,
      page.meta?.total,
      page.meta?.has_next_page
    );
  }

  const documents = await fetchList<Document>(ENDPOINTS.documents, {
    params: {
      folder_id: folderId,
      employee_ids: employeeId === undefined ? undefined : [employeeId],
    },
  });
  if (folderId !== undefined) withField(documents, 'folder_id');
  if (employeeId !== undefined) withField(documents, 'employee_id');
  const matching = documents.filter(
    d =>
      (folderId === undefined || String(d.folder_id) === String(folderId)) &&
      (employeeId === undefined || String(d.employee_id) === String(employeeId))
  );
  debug(`listDocuments kept ${matching.length} of ${documents.length} documents`);
  return sliceForPagination(matching, params);
}

/**
 * Get a specific document by ID
 *
 * The direct endpoint is tried first; if it answers 404 the function falls back
 * to listing all documents and filtering. (Until 10.0.0 the direct endpoint always
 * appeared to return nothing, because the client unwrapped a `data` envelope the
 * API does not send for single records; the fallback was masking that bug.)
 *
 * IMPORTANT: Due to Factorial API limitations, this function may not find employee-specific
 * documents that were returned by listDocuments({ employee_id }). This is because
 * the fallback query cannot access all employee documents. For download operations,
 * prefer using the document object directly (from listDocuments) rather than re-fetching by ID.
 *
 * @param id - The document ID
 * @returns The document object
 * @throws Error if document is not found
 */
export async function getDocument(id: Id): Promise<Document> {
  validateId(id, 'document');

  // Try the direct endpoint first
  let refused = '';
  try {
    return await fetchOne<Document>(endpointWithId(ENDPOINTS.documents, id));
  } catch (error) {
    // Factorial answers 400, and not 404, for a document that is not there
    if (!(error instanceof NotFoundError || error instanceof ValidationError)) {
      throw error;
    }
    // A 400 can have another cause, and then only Factorial's own words tell it
    if (error instanceof ValidationError) refused = `\n\n${error.message}`;
    debug(`getDocument(${id}) - direct endpoint failed, using fallback`);
  }

  // Fallback: Fetch all documents and filter by ID
  // Note: This may not return employee-specific documents due to API access limitations
  const allDocuments = await fetchList<Document>(ENDPOINTS.documents);

  const document = allDocuments.find(doc => String(doc.id) === String(id));

  if (!document) {
    throw new Error(
      `Document with ID ${id} not found, so check the ID.\n\n` +
        'This may happen when trying to access employee-specific documents. ' +
        'The Factorial API has limitations retrieving individual documents by ID.\n\n' +
        'Workaround: find it with get_by_employee and the employee ID, and save that ' +
        "person's payslips with download_payslips, which does not read them one by one. " +
        'Another document that cannot be read by its ID has to be saved from Factorial itself.' +
        refused
    );
  }

  return document;
}

/** A document and the temporary link its contents can be fetched from */
interface DownloadUrlResponse {
  id: string;
  url: string;
}

/** Without OAuth2 no document can be downloaded, whichever it is */
function assertCanDownload(): void {
  if (!isOAuth2Configured()) {
    // After a logout in the middle of a call, that is the reason
    assertCallLogin();
    // Nor is it known that nobody has logged in, when the file cannot be looked at
    if (getAuthMode() !== 'api_key') readStoredLogin();
    throw new Error(
      'Document download requires OAuth2 authentication.\n\n' +
        'The Factorial API does not support document downloads with API key authentication.\n' +
        'This is a Factorial API limitation, not an MCP server limitation.\n\n' +
        'To enable document downloads, log in as yourself:\n' +
        '  1. Create an OAuth application in Factorial (Settings, Advanced configuration,\n' +
        '     OAuth applications) and set FACTORIAL_OAUTH_CLIENT_ID to its client id\n' +
        '  2. Run `npx -y @t4dhg/mcp-factorial login` in a terminal\n' +
        (loginUnusedNote() && `  3.${loginUnusedNote()}\n`) +
        '\n' +
        'The older route still works: FACTORIAL_OAUTH_CLIENT_ID, FACTORIAL_OAUTH_CLIENT_SECRET\n' +
        'and FACTORIAL_OAUTH_REFRESH_TOKEN in the environment.\n\n' +
        'See the README for detailed OAuth2 setup instructions.'
    );
  }
}

/** Stops a download that nobody waits for any more: its files would be found by surprise */
function assertStillAsked(): void {
  if (!callHasEnded()) return;
  throw new Error(
    'The download was stopped: the client had already ended the call, or this server was told to stop.'
  );
}

/**
 * Get download URLs for documents using the download_urls/bulk_create endpoint
 *
 * IMPORTANT: This endpoint requires OAuth2 authentication. API key authentication
 * does not work for document downloads - this is a Factorial API limitation.
 *
 * @param documentIds - Array of document IDs to get download URLs for
 * @returns Array of document IDs with their signed download URLs
 * @throws Error if OAuth2 is not configured or authentication fails
 */
export async function getDocumentDownloadUrls(
  documentIds: string[]
): Promise<DownloadUrlResponse[]> {
  assertCanDownload();

  // This request does not go through factorialRequest, which would choose the
  // API key when there is no login. A login's token goes to the configured
  // address, which getOAuth2AccessToken checks against the one it was issued
  // for; a token of the older route goes only to the host that issued it.
  const { timeout, maxRetries } = getRequestSettings();
  const hasLogin = getUserLogin() !== undefined;
  const endpoint = ENDPOINTS.documentDownloadUrls;
  const address = hasLogin
    ? endpointUrl(endpoint).toString()
    : `${OAUTH_ENV_ORIGIN}/api/${getApiVersion()}/resources${endpoint}`;

  debug('Requesting document download URLs with OAuth2', { documentIds });

  const request = async (accessToken: string): Promise<Response | NetworkError> => {
    assertStillAsked();
    const headers = { Authorization: `Bearer ${accessToken}` };
    assertSendable({ kind: 'user', headers });
    return credentialedFetch(address, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ids: documentIds }),
      signal: AbortSignal.timeout(timeout),
    }).catch((error: unknown) => {
      // One of our own, such as a redirect that was not followed, says enough
      if (error instanceof FactorialError) throw error;
      const failed = noAnswer('Factorial gave no download link', error, timeout);
      // Asking again after a full wait would outlast the patience of most clients
      if ((error as { name?: string }).name === 'TimeoutError') throw failed;
      return failed;
    });
  };

  let accessToken = await getOAuth2AccessToken();
  let response = await request(accessToken);
  let refreshed = false;
  let attempt = 1;
  for (;;) {
    if (response instanceof NetworkError) {
      // Asking for a link changes nothing, so it can be asked for again
      const delay = attempt < maxRetries ? getRetryDelay(attempt++) : undefined;
      if (delay === undefined) throw response;
      await sleep(delay);
      if ((getUserLogin() !== undefined) !== hasLogin) throw loginChanged();
      accessToken = await getOAuth2AccessToken(accessToken);
    } else if (response.status === 401 && !refreshed) {
      // As for every other request: one more try with a fresh token.
      refreshed = true;
      if ((getUserLogin() !== undefined) !== hasLogin) throw loginChanged();
      accessToken = await getOAuth2AccessToken(undefined, accessToken);
    } else if (response.status === 429 && attempt < maxRetries) {
      // Many payslips are many requests, and Factorial limits those
      const delay = getRetryDelay(attempt++, retryAfterSeconds(response));
      if (delay === undefined) break;
      await sleep(delay);
      // A login or logout meanwhile: the address was chosen for the other token
      if ((getUserLogin() !== undefined) !== hasLogin) throw loginChanged();
      // The one from before the wait may have expired
      accessToken = await getOAuth2AccessToken(accessToken);
    } else {
      break;
    }
    response = await request(accessToken);
  }

  if (!response.ok) {
    if (response.status === 401 && hasLogin) {
      throw new LoginRequiredError(
        'Factorial rejected your login (HTTP 401), and a freshly refreshed token as well. ' +
          `Run \`${LOGIN_COMMAND}\` in a terminal to log in again, then try again.`
      );
    }
    if (response.status === 401) {
      throw new Error(
        'OAuth2 authentication failed. The access token may have expired or been revoked.\n' +
          'Try re-authorizing the OAuth2 application to get a new refresh token.'
      );
    }

    // The status says enough when the text never arrives
    const message = reasonInText(await response.text().catch(() => ''));

    if (response.status === 429) {
      throw new RateLimitError(
        ENDPOINTS.documentDownloadUrls,
        retryAfterSeconds(response),
        undefined,
        message
      );
    }

    if (message?.includes('not found')) {
      throw new Error(
        withReason(
          `Documents not found or not accessible (HTTP ${response.status}). Document IDs: ${documentIds.join(', ')}.`,
          message
        )
      );
    }

    throw new Error(
      `Failed to get download URLs: HTTP ${response.status}` +
        (message ? `, ${quote(message)}` : '')
    );
  }

  // The reference documents a bare array, not the `data` envelope of the lists.
  // An error of the JSON parser would quote the body, which holds the links.
  const links = (await response.json().catch(() => undefined)) as DownloadUrlResponse[] | undefined;
  if (!Array.isArray(links)) {
    throw new Error('Factorial answered the request for a download link in an unexpected form.');
  }
  debug('Document download URLs retrieved successfully', { count: links.length });
  return links;
}

const isHttps = (link: string): boolean =>
  URL.canParse(link) && new URL(link).protocol === 'https:';

const MAX_REDIRECTS = 5;

/** Kinds of document that never begin as a web page does */
const NO_PAGE = /^(?:application\/(?:pdf|zip|vnd\.openxmlformats-.*)|image\/(?!svg).*)$/i;

/** Whether a web page came, of an error or a login for example, in place of the document */
const isOtherPage = ({ content_type }: Document, file: Buffer): boolean =>
  NO_PAGE.test(content_type ?? '') &&
  /^\ufeff?\s*<(?:!doctype\s+html|html)\b/i.test(file.toString('utf8', 0, 512));

/** Kinds of document that can begin as a web page or an error does */
const CAN_BE_TEXT = /html|[/+]xml|json|markdown/i;
const TEXT_ENDING = /\.(?:html?|xhtml|xml|xsig|svg|json|md|mht(?:ml)?)$/i;

/**
 * Whether a file begins as a web page, or an error in XML or JSON, though its
 * document is not listed as one. One of the size that Factorial lists is the
 * document. This proves nothing, so it is for a remark, not for a refusal.
 */
const maybeOtherPage = ({ content_type, file_size, filename }: Document, file: Buffer): boolean =>
  file_size !== file.length &&
  !CAN_BE_TEXT.test(content_type ?? '') &&
  !TEXT_ENDING.test(filename ?? '') &&
  /^\ufeff?\s*(?:<[!?a-z]|\{\s*["}]|\[\s*[[{"\]])/i.test(file.toString('utf8', 0, 512));

/**
 * Fetch the contents behind a signed link
 *
 * Whoever holds the link can read the file, so the link and every redirect it
 * leads to are followed only over https, and no error repeats them.
 */
async function fetchSignedFile(link: string, id: string): Promise<Buffer> {
  const { timeout } = getRequestSettings();
  const signal = AbortSignal.timeout(timeout);
  let next = link;
  let failure = 'was redirected too many times';

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isHttps(next)) {
      failure = 'was not fetched, because its link is not https';
      break;
    }
    try {
      const response = await fetch(next, { signal, redirect: 'manual' });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        next = URL.canParse(location, next) ? new URL(location, next).href : '';
        continue;
      }
      // Never asked for in parts, so this is not the whole file
      if (response.status === 206) {
        failure = 'arrived only in part (HTTP 206). Nothing of it was saved';
        break;
      }
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      failure = `could not be fetched: HTTP ${response.status}`;
    } catch {
      // The error of a failed fetch can name the link, so it is not passed on.
      failure = signal.aborted ? `did not arrive within ${timeout} ms` : 'could not be fetched';
    }
    break;
  }
  throw new Error(`The file of document ${id} ${failure}.`);
}

/** A document saved to the disk */
export interface DownloadedDocument {
  path: string;
  document: Document;
  /** The size of the file as it arrived */
  bytes: number;
  /** It begins as a web page or an error does, and is not listed as one */
  maybeOtherPage: boolean;
}

/**
 * Download a document by getting its signed URL and fetching the content
 * @param idOrDocument - The document ID or a Document object (to avoid re-fetching metadata)
 * @param outputDir - Directory to save the file to
 * @returns Path to the downloaded file and metadata
 */
export async function downloadDocument(
  idOrDocument: Id | Document,
  outputDir: string
): Promise<DownloadedDocument> {
  // Use provided document or fetch it
  const document: Document =
    typeof idOrDocument === 'object' ? idOrDocument : await getDocument(idOrDocument);
  const id = document.id;

  // Get the signed download URL
  const downloadUrls = await getDocumentDownloadUrls([id]);
  const urlInfo = downloadUrls.find(u => String(u.id) === String(id));

  if (!urlInfo?.url) {
    throw new Error(`No download URL returned for document ${id}`);
  }

  // Ensure output directory exists
  const fs = await import('fs/promises');
  const directory = resolveOutputDir(outputDir);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 }).catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'EEXIST' && code !== 'ENOTDIR') throw error;
    throw new Error(
      `output_dir ${quotedValue(outputDir)} cannot be used: it, or a part of its path, is not a folder. Nothing was saved there.`
    );
  });

  // Generate filename from document name or ID with appropriate extension.
  // The document name is tenant-controlled metadata, so it is sanitized before
  // being joined onto the output directory.
  const ext = document.content_type === 'application/pdf' ? '.pdf' : '';
  const fallbackName = `document-${id}${ext}`;
  const outputPath = resolveSafeOutputPath(
    directory,
    document.filename || fallbackName,
    fallbackName
  );

  // Download the file from the signed URL
  assertStillAsked();
  const buffer = await fetchSignedFile(urlInfo.url, id);
  if (buffer.length === 0 && document.file_size) {
    throw new Error(
      `The file of document ${id} arrived empty, and Factorial lists ${document.file_size} bytes. ` +
        'Nothing was saved.'
    );
  }

  if (isOtherPage(document, buffer)) {
    throw new Error(
      `A web page arrived in place of the file of document ${id}, which Factorial lists as ` +
        `${quotedValue(document.content_type)}. Nothing was saved.`
    );
  }

  // Never overwrite. The document name is tenant-controlled, so a download can
  // otherwise land on an existing file the caller cares about, and two documents
  // sharing a name would silently collapse into one. The `wx` flag fails if the
  // path exists, so the loop settles on the first free "name (n).ext".
  assertStillAsked();
  const writtenPath = await writeWithoutOverwriting(outputPath, buffer);

  // The name of the file is often the name of a person
  debug(`Downloaded document ${id}`, {
    size: buffer.length,
    mime: document.content_type,
  });

  return {
    path: writtenPath,
    document,
    bytes: buffer.length,
    maybeOtherPage: maybeOtherPage(document, buffer),
  };
}

/**
 * Outcome of a bulk payslip download
 *
 * Failures are returned rather than swallowed, so a partial download cannot be
 * reported as a complete one.
 */
export interface PayslipDownloadResult {
  downloaded: DownloadedDocument[];
  failures: string[];
  /** How many payslips the person has, chosen or not */
  found: number;
}

/** Which payslips to download; all of them when nothing is given */
export interface PayslipChoice {
  /** Part of the file name */
  document_pattern?: string;
  /** First and last day on which the document was added, YYYY-MM-DD */
  added_from?: string;
  added_to?: string;
}

/** Stops a range of days that cannot be used, before anything is read or saved */
function assertDays({ added_from, added_to }: PayslipChoice): void {
  for (const [name, day] of Object.entries({ added_from, added_to })) {
    if (day !== undefined && !isCalendarDate(day)) {
      throw new Error(`${name} must be a day that exists, YYYY-MM-DD. Nothing was downloaded.`);
    }
  }
  if (added_from !== undefined && added_to !== undefined && added_from > added_to) {
    throw new Error(
      `added_from ${added_from} is after added_to ${added_to}. Nothing was downloaded.`
    );
  }
}

/** Nómina, nominas, Payslips..., on its own or among other words: "Nóminas 2025" */
const PAYSLIP_FOLDER = /(?<!\p{L})(?:n[oó]minas?|payslips?)(?!\p{L})/iu;

/** The ids of the payslip folders and of every folder inside them */
function payslipFolderIds(folders: Folder[]): Set<string> {
  // An accent can be stored as one character or two, which compare as different.
  const ids = new Set(
    folders.filter(f => PAYSLIP_FOLDER.test((f.name ?? '').normalize('NFC'))).map(f => String(f.id))
  );
  let before: number;
  do {
    before = ids.size;
    for (const f of folders) {
      if (f.parent_folder_id != null && ids.has(String(f.parent_folder_id))) ids.add(String(f.id));
    }
  } while (ids.size > before);
  return ids;
}

/**
 * Download all payslips for an employee
 * @param employeeId - The employee ID
 * @param outputDir - Directory to save files to
 * @param choice - Which of them; all when left out
 * @returns The payslips downloaded, and a description of any that failed
 */
export async function downloadEmployeePayslips(
  employeeId: Id,
  outputDir: string,
  choice: PayslipChoice = {}
): Promise<PayslipDownloadResult> {
  assertDays(choice);
  assertCanDownload();

  // Read fresh: a folder made since the last read would be left out in silence.
  const payslipFolders = payslipFolderIds(
    withField(await fetchList<Folder>(ENDPOINTS.folders), 'parent_folder_id')
  );

  if (payslipFolders.size === 0) {
    throw new Error('Could not find payslip folder (Nómina) in Factorial');
  }

  // Every page: one page is 100 documents, and the payslips can come after it.
  // The owner is checked here too, so that a filter Factorial did not apply
  // cannot save somebody else's payslips.
  const allDocs = await fetchList<Document>(ENDPOINTS.documents, {
    params: { employee_ids: [employeeId] },
  });
  const inPayslipFolders = withField(allDocs, 'folder_id').filter(
    d => d.folder_id !== null && payslipFolders.has(String(d.folder_id))
  );
  const ofPerson = inPayslipFolders.filter(
    d => d.employee_id != null && String(d.employee_id) === String(employeeId)
  );
  // Three answers: a document that may be one of those asked for is named, not dropped
  const pattern = withoutAccents(choice.document_pattern ?? '');
  const { added_from, added_to } = choice;
  const asked = (d: Document): boolean | string => {
    const name = d.filename as string | null | undefined;
    const day = dayAdded(d);
    const byDay = added_from !== undefined || added_to !== undefined;
    if (pattern && name != null && !withoutAccents(name).includes(pattern)) return false;
    if (day && (day < (added_from ?? day) || day > (added_to ?? day))) return false;
    if (pattern && name == null) return 'it has no file name';
    return byDay && !day ? 'the day it was added is not known' : true;
  };
  const payslipDocs = ofPerson.filter(d => asked(d) === true);
  const ownerUnknown = inPayslipFolders.filter(d => d.employee_id == null && asked(d) !== false);
  const failures = ownerUnknown.map(
    d => `document ${d.id}: not saved, because Factorial does not say which employee it belongs to`
  );
  for (const d of ofPerson) {
    const reason = asked(d);
    if (typeof reason === 'string') failures.push(`document ${d.id}: not saved, because ${reason}`);
  }

  if (payslipDocs.length === 0 && ofPerson.length > 0) {
    const days = ofPerson.flatMap(d => dayAdded(d) ?? []).sort();
    throw new Error(
      `None of the ${ofPerson.length} payslips of employee ${employeeId} is ${failures.length > 0 ? 'known to be ' : ''}one that was asked for` +
        `${narrowedBy({ ...choice })}, so nothing was downloaded.` +
        (days.length > 0 ? ` They were added from ${days[0]} to ${days[days.length - 1]}.` : '') +
        (days.length < ofPerson.length
          ? ` The day is not known for ${ofPerson.length - days.length} of them.`
          : '') +
        ' get_by_employee lists their names and the day each was added.' +
        (failures.length > 0 ? `\nPerhaps one of them:\n${failures.join('\n')}` : '')
    );
  }
  if (payslipDocs.length === 0 && ownerUnknown.length === 0) {
    throw new Error(
      `No payslips found for employee ${employeeId}${await getUnknownIdNote(employeeId)}`
    );
  }
  if (payslipDocs.length === 0) {
    throw new Error(
      `No payslips found for employee ${employeeId}. ${ownerUnknown.length} document(s) in the ` +
        'payslip folders name no employee, so they were not saved: ' +
        ownerUnknown.map(d => d.id).join(', ') +
        (await getUnknownIdNote(employeeId))
    );
  }

  // Download each payslip - pass the document object to avoid re-fetching metadata
  const results: DownloadedDocument[] = [];
  const reasons = new Map<string, Document['id']>();
  for (const [index, doc] of payslipDocs.entries()) {
    if (callHasEnded()) {
      // Named, not thrown: files may have been saved already
      for (const left of payslipDocs.slice(index)) {
        failures.push(`document ${left.id}: not asked for, because the download was stopped`);
      }
      break;
    }
    try {
      const result = await downloadDocument(doc, outputDir);
      results.push(result);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      debug(`Failed to download payslip ${doc.id}`);
      // A long instruction is read once, however many documents it stops
      const first = reasons.get(reason);
      failures.push(
        `document ${doc.id}: ${first === undefined ? reason : `the same as document ${first}`}`
      );
      if (first === undefined) reasons.set(reason, doc.id);
      // The next ones would be refused as well, each after its own waits
      const refusal =
        error instanceof RateLimitError
          ? 'limit'
          : error instanceof LoginRequiredError ||
              error instanceof LoginNotRenewedError ||
              error instanceof OAuthTokenError ||
              error instanceof TokenRefusedError
            ? 'problem with the login'
            : error instanceof NetworkError
              ? 'problem with the connection'
              : undefined;
      if (refusal) {
        for (const left of payslipDocs.slice(index + 1)) {
          failures.push(`document ${left.id}: not asked for, because of the same ${refusal}`);
        }
        break;
      }
    }
  }

  // A partial download used to look identical to a complete one: failures went
  // to debug(), which is silent unless DEBUG is set, and the missing payslips
  // simply did not appear in the results.
  if (failures.length > 0 && results.length === 0) {
    throw new Error(`No payslip of employee ${employeeId} was saved:\n${failures.join('\n')}`);
  }

  if (failures.length > 0) {
    debug(`Partial payslip download for employee ${employeeId}`, { failures: failures.length });
  }

  return { downloaded: results, failures, found: ofPerson.length };
}

/**
 * Download any employee document by ID
 * @param documentId - The document ID
 * @param outputDir - Directory to save the file to
 * @returns Path to the downloaded file and metadata
 */
export async function downloadEmployeeDocument(
  documentId: Id,
  outputDir: string
): Promise<DownloadedDocument> {
  return downloadDocument(documentId, outputDir);
}
