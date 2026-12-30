import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { formatCategory, NOT_SAVED } from '../../tools/shared.js';

describe('formatCategory', () => {
  it('points a narrowed attendance call at the guide and the prompts', () => {
    const text = formatCategory('attendance');
    expect(text).toContain('factorial://guides/registro-horario');
    expect(text).toContain('attendance_audit');
    expect(text).toContain('attendance_reconcile');
  });

  it('renders a category with no guide or prompts unchanged', () => {
    const text = formatCategory('teams');
    expect(text).toContain('Available actions');
    expect(text).not.toContain('factorial://');
  });

  it('names the available categories when asked for one that does not exist', () => {
    expect(formatCategory('nonsense')).toMatch(/^Error: Unknown category/);
    expect(formatCategory('constructor')).toMatch(/^Error: Unknown category: "constructor"/);
  });

  it('takes the name of the tool, which its own list gives', () => {
    expect(formatCategory('factorial_teams')).toBe(formatCategory('teams'));
  });

  it('marks the places of a training session, which Factorial does not save', () => {
    const marked = formatCategory('training').match(/\(Factorial does not save max_attendees\)/g);
    expect(marked).toHaveLength(2);
    expect(readFileSync('src/tools/training.ts', 'utf-8')).toMatch(
      /max_attendees: z[^;]*?Not saved: Factorial has no such field/
    );
  });

  it('marks the parameters that Factorial may not save', () => {
    const says = (names: string, them: string) =>
      ` (Factorial does not document ${names} here, so it may not save ${them}: the answer says what it shows)`;
    expect(formatCategory('training')).toContain(
      ` (Factorial does not save max_attendees)${says('description', 'it')}`
    );
    expect(formatCategory('teams').split(says('employee_ids, lead_ids', 'them'))).toHaveLength(3);
    expect(formatCategory('locations')).not.toContain('may not save');
  });

  it('marks the parameters that Factorial does not save, as their descriptions do', () => {
    const line = (action: string) =>
      formatCategory('projects')
        .split('\n')
        .find(l => l.startsWith(`- ${action}:`));
    expect(line('create_time')).toMatch(
      / project_worker_id\* \(Factorial does not save date, description, minutes\)$/
    );
    expect(line('create')).not.toContain('does not save');
    const tool = readFileSync('src/tools/projects.ts', 'utf-8');
    for (const name of NOT_SAVED['factorial_projects create_time']) {
      expect(tool).toMatch(
        new RegExp(` ${name}: z[^;]*?(?:create_time does not save it|Not saved by create_time)`)
      );
    }
  });
});
