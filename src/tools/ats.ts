/**
 * ATS (Recruiting) tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere } from '../already-there.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { checkConfirmation } from './shared.js';
import { aboutTarget, askAboutNew, whatItWas, whatItWasIfOther } from './targets.js';
import {
  asJson,
  textResponse,
  formatToolError,
  narrowedBy,
  otherStatusNote,
} from '../tool-utils.js';
import { exactValue } from '../utils.js';
import { createdResponse, noted, requireChange, updateNoted } from './saved.js';
import { formatPaginationInfo } from '../pagination.js';
import type { Application, Candidate } from '../schemas.js';
import {
  getUnknownRecordNote,
  listJobPostings,
  getJobPosting,
  listCandidates,
  getCandidate,
  listApplications,
  getApplication,
  getNames,
  listHiringStages,
  createJobPosting,
  updateJobPosting,
  deleteJobPosting,
  createCandidate,
  updateCandidate,
  deleteCandidate,
  createApplication,
  deleteApplication,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';

const NOT_MOVED =
  'the application was not changed, and nothing was sent. Factorial moves an application between the phases of its own job posting, not to a hiring stage, and this server cannot do that yet. Move it in Factorial.';

/** The applications, each with the name of its candidate and the title of its posting */
async function withNames<
  T extends Pick<
    Application,
    'ats_candidate_id' | 'ats_job_posting_id' | 'ats_application_phase_id'
  >,
>(applications: T[]) {
  const [candidates, postings, phases] = await Promise.all([
    getNames(
      'candidate',
      applications.map(a => a.ats_candidate_id)
    ),
    getNames(
      'job posting',
      applications.map(a => a.ats_job_posting_id)
    ),
    getNames(
      'application phase',
      applications.map(a => a.ats_application_phase_id)
    ),
  ]);
  const rows = applications.map(a => ({
    ...a,
    candidate_name: candidates.get(String(a.ats_candidate_id)) ?? null,
    job_posting_title: postings.get(String(a.ats_job_posting_id)) ?? null,
    phase_name: phases.get(String(a.ats_application_phase_id)) ?? null,
  }));
  const unnamed = rows.some(
    a =>
      (a.candidate_name === null && a.ats_candidate_id != null) ||
      (a.job_posting_title === null && a.ats_job_posting_id != null) ||
      (a.phase_name === null && a.ats_application_phase_id != null)
  );
  return {
    rows,
    note:
      (unnamed
        ? '\n\nA name or title that is null beside an ID could not be read; the ID is right.'
        : '') + (rows.some(a => a.ats_application_phase_id != null) ? PHASES : ''),
  };
}

/** Without it the ID of a phase could be taken for one of the stages */
const PHASES =
  '\n\nA phase is a step of its own job posting: ats_application_phase_id is not the ID of a hiring stage of list_stages.';

/** Half a name is another name, so the full one stands in when Factorial does not send a part */
function candidateName({ first_name, last_name, full_name }: Partial<Candidate>) {
  const parts = [first_name, last_name].filter(Boolean);
  return (parts.length < 2 && full_name) || parts.join(' ') || undefined;
}

export function registerAtsTool(server: McpServer) {
  server.registerTool(
    'factorial_ats',
    {
      title: 'FactorialHR ATS (Recruiting)',
      description:
        'Applicant tracking: job postings, candidates, applications, hiring stages. update_application and advance_application do not work at present and answer with an error: an application moves between the phases of its posting, not to a hiring stage.',
      inputSchema: {
        action: z
          .enum([
            'list_postings',
            'get_posting',
            'create_posting',
            'update_posting',
            'delete_posting',
            'list_candidates',
            'get_candidate',
            'create_candidate',
            'update_candidate',
            'delete_candidate',
            'list_applications',
            'get_application',
            'create_application',
            'update_application',
            'delete_application',
            'advance_application',
            'list_stages',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Posting/candidate/application ID'),
        job_posting_id: idParam
          .optional()
          .describe(
            'Job posting ID. list_applications: only those to it; list_candidates: only who applied to it'
          ),
        candidate_id: idParam
          .optional()
          .describe('Candidate ID. list_applications: only those of that person'),
        hiring_stage_id: idParam.optional().describe('Hiring stage ID'),
        title: z.string().optional().describe('Job title'),
        description: z.string().optional().describe('Description'),
        status: z
          .enum(['archived', 'draft', 'published', 'unlisted', 'cancelled', 'closed'])
          .optional()
          .describe(
            'Posting status (a new one is draft when not given); list_postings: only that status. Factorial has no closed: use unlisted or archived'
          ),
        first_name: z.string().optional().describe('First name'),
        last_name: z.string().optional().describe('Last name'),
        email: z
          .string()
          .optional()
          .describe('Email. list_candidates: only with this whole address'),
        phone: z.string().optional().describe('Phone'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        confirm: z
          .boolean()
          .optional()
          .describe(
            'Confirm a delete, a new posting that is published or unlisted, or an update to unlisted'
          ),
      },
    },
    oneAtATime('factorial_ats', async args => {
      try {
        switch (args.action) {
          case 'list_postings': {
            const closed = args.status === 'closed';
            const note = closed
              ? 'status was not applied, so postings of every status are listed: the API has no closed. Ask for unlisted, archived or cancelled.\n\n'
              : '';
            const status = closed ? undefined : args.status;
            const result = await listJobPostings({
              status,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(p => ({
              id: p.id,
              title: p.title,
              status: p.status,
            }));
            return textResponse(
              `${note}${otherStatusNote(result)}Found ${result.data.length} job postings${narrowedBy({ status })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary)}`
            );
          }

          case 'get_posting': {
            if (!args.id) return textResponse('Error: id is required');
            const posting = await getJobPosting(args.id);
            return textResponse(`Job posting details:\n\n${asJson(posting)}`);
          }

          case 'create_posting': {
            if (!args.title) return textResponse('Error: title is required');
            const asked = { title: args.title, description: args.description, status: args.status };
            // Outside people can see it from that moment
            if (args.status === 'published' || args.status === 'unlisted') {
              const change = `Job posting to create, visible to people outside: ${exactValue(args.title)}, ${args.status}.${args.description !== undefined ? ` Description: ${exactValue(args.description)}.` : ''}`;
              const operation = 'create_public_job_posting';
              const check = checkConfirmation(operation, args.confirm, undefined, change);
              if (check.needsConfirmation) {
                return textResponse(askAboutNew(operation, check.message, change));
              }
            }
            const note = await recordAlreadyThere('job posting', { title: args.title });
            const record = await noted(
              createJobPosting({ ...asked, title: args.title }),
              () => note
            );
            return createdResponse({ what: 'Job posting', record, asked, note });
          }

          case 'update_posting': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = { title: args.title, description: args.description, status: args.status };
            requireChange(asked);
            const id = args.id;
            let which: Promise<string> | undefined;
            if (args.status === 'unlisted') {
              const change =
                'Asked: status unlisted, so that anybody with its link can see it.' +
                (args.title !== undefined ? ` New title: ${exactValue(args.title)}.` : '') +
                (args.description !== undefined
                  ? ` New description: ${exactValue(args.description)}.`
                  : '');
              const operation = 'create_public_job_posting';
              const check = checkConfirmation(operation, args.confirm, id, change);
              if (check.needsConfirmation) {
                return textResponse(await aboutTarget(operation, id, check.message, change));
              }
              which = whatItWasIfOther('create_public_job_posting', id, change);
            }
            return await updateNoted(
              { what: 'Job posting', asked },
              getJobPosting(id, { fresh: true }),
              () => updateJobPosting(id, asked),
              { which }
            );
          }

          case 'delete_posting': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_job_posting', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_job_posting', args.id, check.message));
            }
            const was = await whatItWas('delete_job_posting', args.id);
            await deleteJobPosting(args.id);
            return textResponse(`Job posting ${args.id} deleted successfully. ${was}`);
          }

          case 'list_candidates': {
            const email = args.email?.trim() || undefined;
            const note =
              args.email !== undefined && !email
                ? 'email was not applied, because it is empty.\n\n'
                : '';
            const result = await listCandidates({
              email,
              job_posting_id: args.job_posting_id,
              page: args.page,
              limit: args.limit,
            });
            const { unlisted, unnamed } = result;
            const missing =
              (unlisted.length > 0
                ? `Not the whole answer: applied, but not in the list of candidates that this server can read: candidate ${unlisted.join(', ')}.\n\n`
                : '') +
              (unnamed > 0
                ? `Not the whole answer: applications to this posting that do not say whose they are: ${unnamed}.\n\n`
                : '');
            const summary = result.data.map(c => ({
              id: c.id,
              name: candidateName(c),
              email: c.email,
              created_at: c.created_at,
              ...(c.inactive_since && { inactive_since: c.inactive_since }),
            }));
            return textResponse(
              `${note}${missing}Found ${result.data.length} candidates${narrowedBy({ email, job_posting_id: args.job_posting_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['inactive_since'] })}${result.data.length === 0 ? await getUnknownRecordNote({ 'job posting': args.job_posting_id }) : ''}`
            );
          }

          case 'get_candidate': {
            if (!args.id) return textResponse('Error: id is required');
            const candidate = await getCandidate(args.id);
            return textResponse(`Candidate details:\n\n${asJson(candidate)}`);
          }

          case 'create_candidate': {
            if (!args.first_name || !args.last_name || !args.email) {
              return textResponse('Error: first_name, last_name, and email are required');
            }
            const asked = {
              first_name: args.first_name,
              last_name: args.last_name,
              email: args.email,
              phone: args.phone,
            };
            const note = await recordAlreadyThere('candidate', asked);
            const record = await noted(
              createCandidate({
                ...asked,
                first_name: args.first_name,
                last_name: args.last_name,
              }),
              () => note
            );
            return createdResponse({
              what: 'Candidate',
              record,
              asked,
              note,
              recordField: { phone: 'phone_number' },
            });
          }

          case 'update_candidate': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = {
              first_name: args.first_name,
              last_name: args.last_name,
              email: args.email,
              phone: args.phone,
            };
            requireChange(asked);
            const id = args.id;
            return await updateNoted(
              { what: 'Candidate', asked, recordField: { phone: 'phone_number' } },
              getCandidate(id),
              () => updateCandidate(id, asked)
            );
          }

          case 'delete_candidate': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_candidate', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_candidate', args.id, check.message));
            }
            const was = await whatItWas('delete_candidate', args.id);
            await deleteCandidate(args.id);
            return textResponse(`Candidate ${args.id} deleted successfully. ${was}`);
          }

          case 'list_applications': {
            const result = await listApplications(args.job_posting_id, {
              candidate_id: args.candidate_id,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(a => ({
              id: a.id,
              ats_job_posting_id: a.ats_job_posting_id,
              ats_candidate_id: a.ats_candidate_id,
              ats_application_phase_id: a.ats_application_phase_id,
              created_at: a.created_at,
              ...(a.qualified === false && { qualified: false }),
              ...(a.ats_rejection_reason_id && {
                ats_rejection_reason_id: a.ats_rejection_reason_id,
              }),
            }));
            const { rows, note } = await withNames(summary);
            return textResponse(
              `Found ${result.data.length} applications${narrowedBy({ job_posting_id: args.job_posting_id, candidate_id: args.candidate_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, { of: result.data, fields: ['qualified', 'ats_rejection_reason_id'] })}${note}${result.data.length === 0 ? await getUnknownRecordNote({ 'job posting': args.job_posting_id, candidate: args.candidate_id }) : ''}`
            );
          }

          case 'get_application': {
            if (!args.id) return textResponse('Error: id is required');
            const application = await getApplication(args.id);
            const { rows, note } = await withNames([application]);
            return textResponse(`Application details:\n\n${asJson(rows[0])}${note}`);
          }

          case 'create_application': {
            if (!args.job_posting_id || !args.candidate_id) {
              return textResponse('Error: job_posting_id and candidate_id are required');
            }
            const asked = { job_posting_id: args.job_posting_id, candidate_id: args.candidate_id };
            const note = await recordAlreadyThere('application', {
              ats_job_posting_id: args.job_posting_id,
              ats_candidate_id: args.candidate_id,
            });
            const record = await noted(
              createApplication({
                job_posting_id: args.job_posting_id,
                candidate_id: args.candidate_id,
              }),
              () => note
            );
            return createdResponse({
              what: 'Application',
              record,
              asked,
              note,
              recordField: {
                job_posting_id: 'ats_job_posting_id',
                candidate_id: 'ats_candidate_id',
              },
            });
          }

          case 'update_application': {
            if (!args.id) return textResponse('Error: id is required');
            throw new Error(NOT_MOVED);
          }

          case 'delete_application': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_application', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_application', args.id, check.message));
            }
            const was = await whatItWas('delete_application', args.id);
            await deleteApplication(args.id);
            return textResponse(`Application ${args.id} deleted successfully. ${was}`);
          }

          case 'advance_application': {
            if (!args.id) return textResponse('Error: id is required');
            throw new Error(NOT_MOVED);
          }

          case 'list_stages': {
            const stages = await listHiringStages();
            return textResponse(`Found ${stages.length} hiring stages:\n\n${asJson(stages)}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
