/**
 * Training tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere } from '../already-there.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { NotFoundError } from '../errors.js';
import { ownEmployeeHint } from '../attendance/identity.js';
import { checkConfirmation } from './shared.js';
import { aboutTarget, whatItWas } from './targets.js';
import {
  asJson,
  textResponse,
  formatToolError,
  narrowedBy,
  otherStatusNote,
} from '../tool-utils.js';
import { createdResponse, noted, requireChange, requireStartAndEnd, updateNoted } from './saved.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  getUnknownRecordNote,
  listTrainings,
  getTraining,
  listTrainingSessions,
  listTrainingEnrollments,
  createTraining,
  updateTraining,
  deleteTraining,
  createTrainingSession,
  getTrainingSession,
  updateTrainingSession,
  deleteTrainingSession,
  enrollInTraining,
  unenrollFromTraining,
  getNames,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';
import { ENROLLMENT_STATUSES } from '../schemas/training.js';
import { withPeople } from './with-people.js';

const NO_ENROLMENT =
  'Nobody was enrolled. Factorial does not have the request that this server sends (404), so to ' +
  'try again, also with other IDs, does not help. Enroll the person in Factorial itself.';

export function registerTrainingTool(server: McpServer) {
  server.registerTool(
    'factorial_training',
    {
      title: 'FactorialHR Training',
      description:
        'Training programs, sessions, and enrollments. enroll does not work at present: Factorial has no such request, so it answers with an error.',
      inputSchema: {
        action: z
          .enum([
            'list',
            'get',
            'create',
            'update',
            'delete',
            'list_sessions',
            'create_session',
            'update_session',
            'delete_session',
            'list_enrollments',
            'enroll',
            'unenroll',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Training/session/enrollment ID'),
        training_id: idParam.optional().describe('Training ID'),
        employee_id: idParam.optional().describe('Employee ID. list_enrollments: only that person'),
        status: z
          .enum(ENROLLMENT_STATUSES)
          .optional()
          .describe('list_enrollments: only with this status'),
        name: z
          .string()
          .optional()
          .describe('Name of the training or session. create and create_session need one'),
        description: z.string().optional().describe('Description'),
        starts_on: z.string().optional().describe('Start date (YYYY-MM-DD), also with a time'),
        ends_on: z.string().optional().describe('End date (YYYY-MM-DD), also with a time'),
        location: z.string().optional().describe('Location'),
        max_attendees: z.number().optional().describe('Not saved: Factorial has no such field'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        confirm: z.boolean().optional().describe('Confirm delete'),
      },
    },
    oneAtATime('factorial_training', async args => {
      try {
        switch (args.action) {
          case 'list': {
            const result = await listTrainings({ page: args.page, limit: args.limit });
            const summary = result.data.map(t => ({
              id: t.id,
              name: t.name,
              // An active one needs no remark
              ...(t.status && t.status !== 'active' && { status: t.status }),
            }));
            return textResponse(
              `Found ${result.data.length} trainings (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['status'] })}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const training = await getTraining(args.id);
            return textResponse(`Training details:\n\n${asJson(training)}`);
          }

          case 'create': {
            if (!args.name) return textResponse('Error: name is required');
            const asked = { name: args.name, description: args.description };
            const note = await recordAlreadyThere('training', asked);
            const record = await noted(createTraining({ ...asked, name: args.name }), () => note);
            return createdResponse({ what: 'Training', record, asked, note });
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = { name: args.name, description: args.description };
            requireChange(asked);
            const id = args.id;
            return await updateNoted(
              { what: 'Training', asked },
              getTraining(id, { fresh: true }),
              () => updateTraining(id, asked)
            );
          }

          case 'delete': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_training', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_training', args.id, check.message));
            }
            const was = await whatItWas('delete_training', args.id);
            await deleteTraining(args.id);
            return textResponse(`Training ${args.id} deleted successfully. ${was}`);
          }

          case 'list_sessions': {
            const result = await listTrainingSessions(args.training_id, {
              page: args.page,
              limit: args.limit,
            });
            return textResponse(
              `Found ${result.data.length} sessions${narrowedBy({ training_id: args.training_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(result.data)}${result.data.length === 0 ? await getUnknownRecordNote({ training: args.training_id }) : ''}`
            );
          }

          case 'create_session': {
            if (!args.training_id) {
              return textResponse('Error: training_id is required');
            }
            if (!args.name?.trim()) {
              return textResponse(
                'Error: name is required: Factorial takes no session without one. Nothing was sent.'
              );
            }
            const asked = {
              name: args.name,
              description: args.description,
              starts_on: args.starts_on,
              ends_on: args.ends_on,
              location: args.location,
              max_attendees: args.max_attendees,
            };
            requireStartAndEnd(asked, true);
            const note = await recordAlreadyThere('session', {
              training_id: args.training_id,
              name: args.name,
              starts_at: args.starts_on,
            });
            const session = createTrainingSession({
              training_id: args.training_id,
              name: args.name,
              description: args.description,
              starts_at: args.starts_on,
              ends_at: args.ends_on,
              location: args.location,
              max_attendees: args.max_attendees,
            });
            const record = await noted(session, () => note);
            return createdResponse({
              what: 'Session',
              record,
              asked,
              note,
              recordField: { starts_on: 'starts_at', ends_on: 'ends_at' },
            });
          }

          case 'update_session': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = {
              name: args.name,
              description: args.description,
              starts_on: args.starts_on,
              ends_on: args.ends_on,
              location: args.location,
              max_attendees: args.max_attendees,
            };
            requireChange(asked);
            requireStartAndEnd(asked, true);
            const id = args.id;
            return await updateNoted(
              {
                what: 'Session',
                asked,
                recordField: { starts_on: 'starts_at', ends_on: 'ends_at' },
              },
              getTrainingSession(id),
              () =>
                updateTrainingSession(id, {
                  name: args.name,
                  description: args.description,
                  starts_at: args.starts_on,
                  ends_at: args.ends_on,
                  location: args.location,
                  max_attendees: args.max_attendees,
                })
            );
          }

          case 'delete_session': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_session', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_session', args.id, check.message));
            }
            const was = await whatItWas('delete_session', args.id);
            await deleteTrainingSession(args.id);
            return textResponse(`Session ${args.id} deleted successfully. ${was}`);
          }

          case 'list_enrollments': {
            const result = await listTrainingEnrollments(args.training_id, {
              employee_id: args.employee_id,
              status: args.status,
              page: args.page,
              limit: args.limit,
            });
            const [{ rows: people, marks, note }, trainings] = await Promise.all([
              withPeople(result.data),
              getNames(
                'training',
                result.data.map(one => one.training_id)
              ),
            ]);
            const rows = people.map(row => ({
              ...row,
              training_name: trainings.get(String(row.training_id)) ?? null,
            }));
            const unnamed = rows.some(row => row.training_name === null && row.training_id != null)
              ? '\n\nA training_name that is null could not be read; the training_id is right.'
              : '';
            const unknown =
              result.withoutStatus > 0
                ? `Left out because Factorial gives them no status: ${result.withoutStatus}.\n\n`
                : '';
            return textResponse(
              `${unknown}${otherStatusNote(result)}Found ${result.data.length} enrollments${narrowedBy({ training_id: args.training_id, employee_id: args.employee_id, status: args.status })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}${unnamed}${result.data.length === 0 ? await getUnknownRecordNote({ employee: args.employee_id, training: args.training_id }) : ''}`
            );
          }

          case 'enroll': {
            if (!args.training_id || !args.employee_id) {
              return textResponse(
                `Error: training_id and employee_id are required.${ownEmployeeHint(args.employee_id)}`
              );
            }
            const enrollment = await enrollInTraining({
              training_id: args.training_id,
              employee_id: args.employee_id,
            }).catch((error: unknown) => {
              // Not that a record is missing, which is what a 404 says elsewhere
              throw error instanceof NotFoundError ? new Error(NO_ENROLMENT) : error;
            });
            return textResponse(`Enrolled:\n\n${asJson(enrollment)}`);
          }

          case 'unenroll': {
            if (!args.id) return textResponse('Error: id (enrollment_id) is required');
            const check = checkConfirmation('remove_enrollment', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('remove_enrollment', args.id, check.message));
            }
            const was = await whatItWas('remove_enrollment', args.id);
            await unenrollFromTraining(args.id);
            return textResponse(`Enrollment ${args.id} removed. ${was}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
