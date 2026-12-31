# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [14.0.0] - 2027-01-02

### Before you update

What may need a change in how you use the server. Each point is described further below.

- **API version.** The server asks for version `2026-10-01` of the Factorial API, no longer `2026-07-01`. It adds fields to some answers and takes none away. To stay on the earlier one, set `FACTORIAL_API_VERSION=2026-07-01`: `create_time` then needs `attendance_shift_id`, because that version takes no `minutes` and no `date`, and `create` and `clock_in` of a shift may not save `workplace_id`.
- **Settings.** A `.env` file that the server finds by itself supplies only `FACTORIAL_*`, `DEBUG` and `TZ`. If yours also sets something for Node, such as `NODE_TLS_REJECT_UNAUTHORIZED`, set that in the environment of the server. If `FACTORIAL_BASE_URL` answers with a redirect to another scheme, host or port, or redirects a write with 301, 302 or 303, set the address it leads to.
- **Settings beside a login.** A `.env` file that the server finds by itself no longer allows approvals under the company key (`FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS`). When you have logged in, such a file may not set `FACTORIAL_AUTH_MODE=api_key` either, and with a `FACTORIAL_API_KEY` from it reads and writes are refused. Set these in the environment of the server, or set `ENV_FILE_PATH` to the file.
- **The folder of the login.** If the server runs as a user who may not look into the folder of the login file (`~/.config/mcp-factorial` by default), its writes are refused. To write with the API key and without a login, set `FACTORIAL_AUTH_MODE=api_key` (set in the environment or in the file that `ENV_FILE_PATH` names).
- **Arguments that were ignored now count**, so the same call can return fewer records or none: for example `query` and `manager_id` in `factorial_employees` `list`, `employee_id` in `factorial_documents` `list`, `folder_id` in `list_folders`, `candidate_id` in `factorial_ats` `list_applications`, `email` (the whole address) and `job_posting_id` in `list_candidates` and `status` in `list_postings`. A value that such an argument does not take is refused: `country` in `factorial_payroll`, `status` in `factorial_training`, `fields` in three tools, `birthday_month` and the dates of the new filters in `factorial_employees`, `employee_ids` in `factorial_time_off`, and the dates of the new filters in `factorial_contracts` and `factorial_payroll`. An argument that an action does not take is named in a note that comes before the result, as a content item of its own: a script that reads only the first item gets the note.
- **Names of downloads.** A document whose name does not end as a common document does is saved under another one: `notes.txt` as `document-7-notes.txt`, `notes.md` as `document-7-notes.md.download`. The answer gives the name.
- **Removals.** `delete_task`, `remove_worker`, `delete` of a project, `unenroll` and archiving or unarchiving a work area send the requests that Factorial documents, and are an error when its answer does not show the change.
- **A list that cannot be filtered is an error.** When no record that Factorial sends has the field a filter needs, the answer is an error that names the field, and no longer an empty list.
- **Other people in a list.** `factorial_contracts` `by_job_role` and `by_job_level` go by the contract in force today and leave out people who have left. They give the total and take `page`.
- **Shorter lists.** `factorial_employees` `list` and `search`, and `factorial_documents` `search`, return one page (100 records when you give no `limit`) and the total. Ask for the next `page` until you have them all.
- **Refused now:** `factorial_training` `create_session` without a `name`; `factorial_projects` `assign_worker` for somebody who is on the project already; the status `closed` for a job posting, which Factorial does not have (use `unlisted`, `archived` or `cancelled`); an update with nothing to change; a day of a project, task or training session, or a birthday, that does not exist or is not written YYYY-MM-DD, and one of these that ends before it starts; an ID that is 0, negative or not a whole number; an attendance write, or the termination of an employee, on a day that does not exist; `clock_out` with a date and time 24 hours or more after the shift began; `minutes` of a time record that are not a whole number from 1 to 1440, its `date` when there is no such day, or its `description` when it is longer than 500 characters; a project or task status that Factorial does not have, and a new project that is neither active nor closed; `factorial_projects` `create_time` without a shift or both `date` and `minutes`; an unknown job role or level in `by_job_role` and `by_job_level`; a search for a person with fewer than two letters or digits; `factorial_ats` `update_application` and `advance_application`, for which Factorial has no request.
- **Attendance, asked about now:** an own shift with `create`, or with a declared `clock_in`, at a time that already has one (or when that could not be read), and an own `create` or `update` with hours that have not come yet. They answer with a preview and a `confirmation_token`; they were written at once.
- **Weekends in `log_range`.** A Saturday or Sunday on which the contract of the person expects hours is written too. The preview names these days; put one that was not worked in `exclude_dates`.
- **`audit` leaves out the days before the person joined**, so it counts fewer days as `no_contract_data`, `weekend` or `bank_holiday`, and its JSON has fewer rows.
- **Attendance, refused now:** a write that names people in another way than `employee_id` (`employee_ids`, `employeeId`, `user_id` and the like), which would have been recorded for you or for the one in `employee_id`; `clock_in` and `clock_out` given `clock_in` or `clock_out` without `date` and `time`, which recorded the present moment; `update` and `delete` with the `employee_id` of somebody who is not the owner of the shift; `log_range` with a day in `exclude_dates` that is not in its range; and a window of more than five years (1,830 days) in `audit`, `gaps`, `log_range` and `log_days`, most often a mistyped year. Nothing is written.
- **`confirm: true` counts only after its question.** Every action that asks for it asks first, also when `confirm: true` comes with the first call. The confirmation is for the same record and the same change, once, within fifteen minutes, and in the same server process: a script that sends it at once, or starts a server for each call, changes nothing. Call without it, show the answer to the person, and repeat the same call with it.
- **Short rows.** `factorial_contracts` `by_job_role` and `by_job_level`, `factorial_time_off` `list_leaves` and `factorial_payroll` `list_supplements` give short rows, and say so. `fields: "full"` gives the whole ones. `factorial_teams` `get` gives the IDs of members and leads only in the list with their names, no longer also as `employee_ids` and `lead_ids`, unless the names cannot be read.
- **Asks for `confirm: true` now:** `factorial_projects` `create_time` when the project worker and the shift are of two different people; `factorial_ats` `create_posting` and `update_posting` with the status `published` or `unlisted`; `factorial_employees` `update` with `email` or `manager_id`, and `create` when somebody with that email or name may be there already or when that could not be read; `factorial_teams` `update` with `employee_ids` or `lead_ids`.
- **Leaves.** `factorial_time_off` `create` and `update` answer with a preview and a `confirmation_token` when the leave is of somebody else, or when the server does not know who you are; repeat the same call with the token. So do a leave of your own on days that already have one, or moved to such days, new days for a leave of yours that is approved, and an `approve` or `reject` that reverses the decision before. Refused now: `approve` or `reject` of a leave that was cancelled or has that decision already, a day that does not exist or is not written YYYY-MM-DD, a leave that ends before it starts, and a change of a leave that cannot be read.
- **Asks for the `confirmation_token` of a new preview now:** a write to shifts, or a decision for another approver, when what the preview showed, or what is on those days, has changed since; an attendance write to your own record when the token given with it does not fit; `clock_out` with a date and time when several shifts are open. `approve` and `reject` of a leave that is yours to decide refuse a `confirmation_token`: leave it out.
- **The `attendance_today` prompt** writes nothing when a record would end after now. Run it a little after the hours of the pattern end, because `jitter_minutes` can move the end of a record by some minutes.
- **Overnight shifts.** `clock_out` with the date and time of the next morning keeps the shift on the day it began. It moved the shift to the next day.
- **Other answers.** `factorial_time_off` `list_allowances` with `employee_id` gives the balances of that person and no longer the rules of the policies. A refused request is marked with `isError`. The JSON of a list has other line breaks, so read it as JSON and not line by line.
- **A word after the command** that is no command of it, such as `mcp-factorial serve` or a mistyped `logn`, ends with an error. It started the server. Leave the word out to start the server; an option such as `--stdio` still starts it.
- **Downloaded files** can be read only by the user account that runs the server, except on Windows, and a name that starts with a dot loses it.

### Security

- A `.env` file that the server found by itself could have the stored login ignored, so that writes went out under the company key that it brought, or have the reads made with the key of another company, whose IDs the writes of the login then used, and could allow approvals under the key. Beside a login the server now refuses this and names the file, and approvals are allowed only by the environment or the file that `ENV_FILE_PATH` names.
- When the server cannot see whether there is a login, because the folder of the login file cannot be reached, a write is refused. It counted as "nobody logged in", and the write went out under the account of the API key. Reads with the API key go on, for the employee of `FACTORIAL_EMPLOYEE_ID`, and with `FACTORIAL_AUTH_MODE=api_key` writes go on too.
- `logout` also revokes the login when other users of the computer could read its file. It removed the file and left the token valid. When a file holds nothing that can be read as a login, `logout` says that the token was not revoked, and when the revoking of a file that others could read fails, that a copy goes on working.
- When a refusal by Factorial holds a record with its ID, the error no longer repeats the `message` that somebody wrote in it. A key, token or secret is also taken out of an error and the debug log when it is written in hexadecimal.
- `logout` removes the login from this machine before it asks Factorial to revoke it, and gives up after 5 seconds when Factorial does not answer. A server that refreshes the token at that moment now revokes the new one, which the logout could not know.
- An error no longer repeats what Factorial says about a refused value in a field named `reason`, or whose name ends in it such as `termination_reason`, unless it reads as a reason for refusing it.
- A login or logout that comes while the token of the old login is refreshed stands. The refresh wrote the old login back over it, and a request of the new person could be made as the old one. A request, and every write of one tool call, stays with the login that it began with, or without one; so do its reads and downloads that use the login. When the login changes, the rest of these is not carried out, and the answer says so.
- When Factorial refuses a request (400 or 422), its answer can hold a record or the refused value. The error no longer repeats what is in a field whose name is one of a person's data, such as a name, an address, a salary or a bank number: it gives the name of the field, and the reason if it reads as one. It repeated the whole answer.
- An error that quotes Factorial no longer repeats an email address. A number of five digits or more is left out of the quoted sentence too when the answer names a phone, an identity or tax number, a bank account, a salary, a postal code or a date of birth. A phone number with the prefix of its country, a Spanish identity number (DNI or NIE) and an account number (IBAN), as they are usually written, are left out whatever the answer names. The rest of the sentence stays.
- A name, description or reason that somebody typed in Factorial stays on its line in prompts, in the list of resources, in the texts of `factorial_attendance` and of leave decisions, and in an error that quotes Factorial, without line breaks, control characters or marks that turn the direction of the text. Records given as JSON keep it as it is, except `timeoff_manager_name`, which this server adds. In a prompt, an employee's name with a line break read as an instruction to the model.
- The debug log also removes from each line the keys, tokens and secrets (of 8 characters or more) that the server has used or received by then.
- An error no longer repeats a key, a token or a secret (of 8 characters or more) that this server sent, when Factorial's reason contains it. It says `[credential]` in its place.
- Without an API key, what was read with one login is forgotten when the login is removed or replaced. A server that kept running went on answering from it, also to the next person: records for up to 15 minutes, what a question had shown for up to an hour, and the names of people in `factorial_attendance` until it stopped.
- **A redirect no longer takes the API key, a token or the body of a request to another host.** Node's `fetch` sends the `x-api-key` header, and the body of a POST after a 307 or 308, on to whatever host a redirect names. Now a redirect is followed only on the same scheme, host and port, a write follows it only when it keeps its method and body, and the error names the address that was refused.
- **A `.env` file the server found by itself supplies only `FACTORIAL_*` settings, `DEBUG` and `TZ`.** It could set any variable of the process, and `NODE_TLS_REJECT_UNAUTHORIZED=0` switched off the check of certificates. A file named by `ENV_FILE_PATH` works as before.
- An error quotes the reason Factorial gave, up to 500 characters, or up to 5,000 for a list of refused fields, and no longer a whole page or a whole record.

### Fixed

- An approved leave that ends before it starts stopped `audit`, `gaps` and `log_range` of `factorial_attendance` with an error about dates that nobody had given. They answer now, count the leave on no day, and name it.
- A prompt that is being read while the login of the server changes gives an error. It could be about one person and hold the records that another login may see. A resource, and the list of employees among the resources, sends nothing more with the other login, as a tool call does.
- The description of `factorial_attendance` says that `audit` also gives `no_contract_data` for a day of which Factorial says nothing, a weekend included, and that the `Data read` line is in the audit of one person.
- An `audit` of several people in more than one time zone says once for each zone that today is not over, when it is in the window of all of them. It stood under every person.
- The answer to one record that is asked for by its ID and does not exist (404) names the address that was asked, so that it is clear which of several IDs is wrong.
- The preview of a shift or of a clock-in with `date` and `time` is shown again when leave was approved after it, and the one of a clock-in now when a shift was opened after it. The write was sent, and only its answer said so. Where the warning went away in the meantime the token still holds.
- Two terminations of one person at the same moment run one after the other, so that the second says which date it replaced.
- `factorial_documents` with `download` says whose document it saved.
- The question, the preview and the answer of a write made with a user login name the person it is recorded under. Before, only a write with a company API key said it, so a login of somebody else was not noticed.
- A list of leaves or of attendance in which none of several records can be read says that Factorial may have changed its API and to look for a newer version. It blamed the first record.
- When an action fails, for another reason than an ID that cannot exist, its error also names the parameters that the action does not take, such as `from` and `to` of `audit`, after its reason.
- `logout --help` and `login --help` show the help. They logged out, and began a login.
- With `FACTORIAL_AUTH_MODE=api_key`, the answers that say to log in also say that a login is not used until that setting is removed or changed, and `login` says it instead of that writes are now recorded under the user. It also says so for a mode that does not exist.
- When Factorial answers 400 to the deletion of one record, the error also says to check the ID. Not for a project, a project task, a worker of a project or an enrolment, which are removed another way.
- An update of a location, folder, candidate or another record that is refused says to check the ID when the record could not be read before it either.
- An empty list says when the project, project worker, training, job posting, candidate, location or leave type that it was narrowed to does not exist. "Found 0" read as "this project has no tasks" for a mistyped ID.
- Reading a location, work area, folder, document, candidate, leave type or pay supplement that does not exist says to check the ID. Factorial answers 400 for these, not 404, so the answer read as a refused request. `factorial_documents` with `get` now looks in the list of documents, and says what to do when the document is not there either.
- The `log_days` example of the `attendance_fill` prompt names a day that is over, when the window has one.
- `login` names a login page on another host (`FACTORIAL_OAUTH_AUTHORIZE_URL`) and asks before it opens the browser, as it did for the other addresses.
- `FACTORIAL_TOKEN_FILE` may begin with `~/`. An MCP client passes it on as it is written, so the server did not see the login and wrote with the company key. A login that was kept in a folder named `~` is no longer read: log in again, and delete that file.
- `download_payslips` stops at the first payslip when the token request of the older `FACTORIAL_OAUTH_REFRESH_TOKEN` settings is refused.
- `factorial_contracts` `by_job_role` and `by_job_level` say of whom in their list several contracts could be the one in force (two from the same day, or one without a day), in the new field `contracts_in_force`, and show the same one as `get_with_employee`. They could give the pay of another one without a word.
- `factorial_payroll` `list_tax_ids` says that the list only ever holds identifiers of Portugal, Germany and Italy. For anybody else it said "Found 0", which reads as if they had none.
- `factorial_projects` `assign_worker` no longer says "Worker assigned" when Factorial's answer holds `assigned: false`.
- The `attendance_fill` prompt says beside its preview call when the call includes today, whose hours may not be worked yet.
- A request that changes something and is answered with a redirect to the same host says so. It said that the credentials "were not sent there", which reads as if another host had been named. `download_payslips` also stops at the first payslip when Factorial answers the renewal of the login with an error such as 429 or 503.
- `factorial_time_off` `update` says when it moved a leave that was already approved that the approval was for the days before, and that its approver should know of the new ones.
- An error whose answer is a list gives the reason in its first entry, also for 401, 403, 404, 409 and 500, and an error with an OAuth code (`invalid_token`) also gives the description beside it.
- `download_payslips` and `download` stop when the client ends the call. The remaining payslips were still asked for and saved, by a call that nobody waited for any more.
- `download` and `download_payslips` ask again when their request for a link cannot reach Factorial, and say when it could not be reached or did not answer, also for the request for an access token. They gave `fetch failed` or `The operation was aborted due to timeout`, and tried every other payslip as well.
- `time_off_report` sends nothing for an employee ID that is no ID, and `login` does not quote an unreadable answer about who has logged in.
- An entry of `exclude_dates` that is no day of the range, such as `06/01/2027` or a day of another year, left nothing out without a word, so that hours could be written on a day that somebody had ruled out. `log_range` now refuses it.
- The preview of `log_days` names the bank holidays among the days to write.
- `create_edit_request` says when the shift that it asks for ends before it starts, as `create` and `update` do.
- A leave whose dates came with a time stopped the audit, the gaps and the bulk entry of hours, with an error about a date.
- `list_tasks` says when what Factorial holds about a task could not be read, so that an empty `due_on` or `assignees` is not taken for none, and does not say that an assignee is no employee when the employees could not be read.
- A list of documents that is empty says when the folder that was asked for is not there.
- The sums of `list_time` say who is not active or has left, or that the employees could not be read.
- A new leave whose outcome is not known names the leave that was there before, so that it is not taken for the new one.
- The contracts are read again after a last day was set for somebody.
- A change of a project whose outcome is not known says that its status was not sent, and a change of a task that Factorial answers with 404 says that the ID of the task is right.
- `list_edit_requests` in `factorial_attendance` says which shift a request is about. Two requests to delete a shift looked the same.
- `clock_out` at this moment says when it closed a shift that began a day or more ago, and when the answer shows no end of the shift. It said only that the clock-out was recorded.
- `create` and `update` in `factorial_attendance` say when a shift ends before it starts: on the next day, with its length, or, when a time was given with its day, that the times should be checked. They also name an approved leave on the day of the shift, as a `clock_in` with `date` and `time` does.
- `update` in `factorial_time_off` names the other leaves on the new days, as `create` does.
- The attendance prompts ask which days are meant when a date does not exist or is more than 20 years away, and those for a window also when a date is not written YYYY-MM-DD or the start is after the end. They went on to the steps, those of `attendance_fill` and `attendance_fill_days` with a call that writes, and told the model to read the hours itself, which it could only do with dates of its own choice. A year such as 0206 gave an answer of 51 MB.
- A change that names a person by ID says who that is, and when they are not active or have left: `manager_id` in `factorial_employees` `create` and `update`, `employee_id` in `factorial_projects` `assign_worker`, and the people of a team in `factorial_teams` `create` and `update`, where only the names of new members were given. An ID that no employee has is named too, when the employees could be read. Nothing is refused for it.
- `factorial_discover` says which parameters Factorial does not save: `description` of `create_time`, and `max_attendees` of a training session. It also says which ones Factorial does not document for an action, and so may not save, such as `email` in `factorial_employees` `update`. They stood in its list like any other.
- A refusal of a value (400 or 422) whose answer is a list says why. It gave only "Validation failed".
- `factorial_projects` `list_time` says when the list of project workers could not be read. It said of each worker that the project and person "could not be found", which reads as if they had been removed.
- `by_job_role` and `by_job_level` work when Factorial sends the IDs of the job catalog as numbers, `download_payslips` when a folder has no name, and `list_candidates` gives the full name when the first and last names are empty.
- `factorial_discover` takes the name of a tool too, such as `factorial_teams`, as its own list gives it.
- A clock-out that ends a break says so, that its time is not in the hours worked, and what to do when work went on after it. It said that the hour totals show it, so somebody who forgot to end a break and clocked out at night could lose the hours of the afternoon. A break that is created or updated says the same of its time.
- A list whose first page says that more pages follow is not taken for whole when the second page is the first one again and says nothing of pages. It gave the first 100 records as all of them.
- `list_leaves` gives a leave for some hours with its `start_time` and its `hours`, also in the compact form, and names the leaves for which Factorial did not send whether they are for some hours. It looked like a leave for the whole day. `get_leave`, the `time_off_report` prompt and the remark that a new leave shares a day with another one give the hours too.
- After a write that Factorial refused, the next read asks Factorial again. It could be answered from memory, although the error says to read what is there.
- When Factorial does not accept the OAuth application of a login, the error says so and names `FACTORIAL_OAUTH_CLIENT_SECRET`. It said that the login had expired, and another login did not help.
- `whoami` says that it does not check whether Factorial still accepts the login, and says when nothing can be written because the address of the API is not the one that the login was made with.
- The question before somebody is terminated, or a candidate or an application is deleted, gives the name also when Factorial sends only the first and the last name. It had the email or the ID alone.
- `list_leaves` gives a leave for some hours with its `start_time` and its `hours`, also in the compact form, and names the leaves for which Factorial did not send whether they are for some hours. It looked like a leave for the whole day. `get_leave`, the `time_off_report` prompt and the remark that a new leave shares a day with another one give the hours too. The questions before such a leave is approved, rejected or cancelled write its start as 16:00, not as 2000-01-01T16:00:00Z.
- A list that has nothing of somebody says when no employee has that ID, and when it is the `access_id` of a person. Before, "Found 0 documents for employee 999" read as a person without documents. The same holds for `download_payslips`, for the list of people under a manager, and for a list of shifts, contracts, teams, time-off balances, enrollments, project workers, time records, supplements, tax identifiers and family situations.
- The number of participants of a training is read again after an enrollment is removed, and work areas after a location is deleted. Before, the old ones could be shown for up to 5 and 15 minutes.
- `time_off_report` says that a leave with `approved: false` was not granted, so that it is not counted as time off.
- The check for the same person before an employee is created goes on when a record has an email or a name that is not text, and says whose. It stopped, and nobody was named.
- The answer to a new or changed leave names the person also when Factorial sends an empty name.
- The list and search of employees say who may not have started yet, because their seniority counts from a day to come.
- The preview of `log_range` and `log_days` names the days that would not hold the hours that are expected of the person, more or less, such as a Friday with shorter hours or the days after a change of contract. Before, it showed only after the write, in `audit` and `gaps`.
- The same preview names a day on which Factorial already counts more hours than the shifts with that date have, because a shift with another date counts for it. Before, a night that was recorded the day after could be entered twice without a word.
- A declared `clock_out` says when the closed shift shares its time with another record, as `create`, `update` and `clock_in` do.
- A list that stops because of one record in a form this server does not know names the ID of that record and says what to do.
- `list_leaves`, the list and search of employees and the search for documents give the first and last name of a person whose full name is empty.
- A search for an employee by name works when Factorial gives an email that is not text; a search by address says why it cannot.
- `audit` and `gaps` show the hours that are missing on a Saturday or a Sunday on which the contract expects hours. Before, every weekend day counted as free: the expected total held its hours, but no day was named. `log_range` writes on such a day too, and its preview names it. `attendance_today` still writes nothing on a weekend, and now reports the missing hours.
- The balances of time off say when Factorial no longer sends `available_days`, so that nobody reads an amount that is not there.
- A date that is not in the form YYYY-MM-DD, such as a full time in `updated_at`, is no longer only called a day that does not exist.
- `factorial_documents` and the README say that a user login is enough to download a document.
- An audit, `gaps` and a bulk preview name approved leave of a type that Factorial calls `workable`. It still counts as leave.
- Answers say so when Factorial stops sending a field that they rely on, as after a change of name: what tells a leave for some hours from one for a whole day, the first and last day of a person, how often a salary is paid, and the description and emails of a team. Without the IDs of employees, the organization chart and the other answers that read the whole list of employees are an error. The chart showed one person.
- The organization chart, and the questions before a change, give the first and last name of a person whose full name is empty.
- The parameters `workable`, `half_day`, `location_type` and `workplace_id` of `factorial_attendance` say for which writes Factorial does not document them. The answer said it only after the write.
- The preview of a `clock_out` now for another person names the shift or the break that is open. It named only the person. The token is refused when something else is open by then.
- The preview of `clock_in` and `clock_out`, of an edit request, and of an `update` that changes only the times or the `reference_date`, says when the day is after the last day of the person at the company or before their first. Only `create`, `log_range`, `log_days` and an `update` with a date said it, and none of them for the `reference_date`.
- The token of a write to attendance (except a `delete`, and an `update` of no day and no time), and of a decision for another approver, is refused when Factorial says since the preview that the person had left before the days written, or that one of the two in a decision has left. For `log_range` and `log_days` it is refused also when a leave was asked for since. Before, the write was made.
- The answer to a project that was created or updated, and to a worker who was assigned, says that minutes or costs shown as null were not calculated, so that they are not read as zero.
- A leave whose leave type is empty (`null`; Factorial's reference does not promise one) no longer makes every list of leaves, `audit` and `gaps` fail for the people in it.
- The prompt `time_off_report` gives the balances also when the leaves could not be read, and says that the leaves are missing. It failed.
- `factorial_teams` `get` says so when Factorial sends no leads for a team. Its members were listed as if none of them led it.
- The parameter `description` of `factorial_projects` says that `create_time` does not save it: Factorial documents no field for it. The answer said it only afterwards.
- `attendance_today` tells a routine to write nothing by itself when leave for today is asked for and not decided yet, when the type of the day or of a leave is not known, when today is signed off, when a shift or a break has no end, when there are more hours than expected, when the pattern has other hours than the contract expects today, and when the preview leaves out a segment or names another shift. Before, most of these had a preview and a confirmation without anybody being asked.
- The attendance guide and the five procedures now say the same, step by step. They say which days `log_days` writes on though `log_range` leaves them out, what to do when a write stops part way, that an audit can be of several people, and that a record that was written can be altered. `attendance_reconcile` reads every day of the window, because a day that is complete or on leave was needed for the comparison and only counted.
- `gaps`, `audit` and `log_range` no longer take 0 expected minutes as a day without work when Factorial counts the day in half days or has no schedule for it. `gaps` said "No gaps" for such a person whatever they had tracked. Now the expected hours are called not known.
- A server that is told to stop while it renews the login between two changes of one call now answers what became of the first, and that the next was not sent. The client got no answer.
- A prompt answers within a minute also when Factorial does not: it gives the procedure without what was to be read first, the leaves without the balances, or the IDs of a team without the names, and says so. Otherwise the error names what did not come. `attendance_today` took a minute and a half, when most clients have given up. `summarize_team` no longer fails when only the list of employees cannot be read.
- The procedure of `attendance_today` says that its unattended confirmation is for the logged-in user. It named only the employee in `FACTORIAL_EMPLOYEE_ID`, which a login replaces.
- `list_leaves` and `get_leave` say when no name was found for a leave type. It was `null`, and in short rows only the ID of the type, without a word.
- A read that Factorial refuses with a 403 says what was read, such as `/attendance/worked_times`: `audit` and `gaps` need several reads, and their error did not say which one is not allowed.
- A leave without an end date, which some leave types allow, no longer makes every list of leaves, `audit`, `gaps`, `log_range` and `log_days` fail for the people in it. An approved one counts on every day from its start, and the answers say that it has no end.
- `factorial_documents` `download` and `download_payslips` name a saved file that begins as a web page or an error message does, though Factorial lists the document as another kind or as none, where they gave it as the document without a word when no size was listed.
- A server that is told to stop while it sends a change waits up to 1.5 seconds for the answer of Factorial and gives it to the client, and sends no further change. It ended at once, so a client was never told what became of a change that Factorial may have saved.
- `factorial_employees` `list` and `search` with `left_from`, `left_to`, `joined_from` or `joined_to` leave out a person whose date from Factorial cannot be read, and count them, where they compared it as text. A list whose people all come without `identifier` says so and no longer shows it as `null`.
- Somebody whose last day has passed is said to have left, also when Factorial still calls them active: before this, only the lists of employees, balances and contracts did. It is `has_left`, `employee_has_left` or `timeoff_manager_has_left` in lists, teams and the organization chart, and a sentence in the questions before a removal, in the refusals and previews of leave decisions, and in the prompts. `inactive_count` and `inactive_lead_ids` of `factorial_teams` `list` count them.
- When the clock of the computer is set back to a time before the server read or made something, by more than a minute, it no longer trusts it: a kept answer is read again, and the `confirmation_token` of an earlier preview has expired. Both stayed valid until the clock had passed the old time again. A lock with a later time that an ended process left behind is taken over within half a minute, so it no longer blocks the renewal of the login. A lock that cannot be read no longer stops the whole server.
- A download with a token of the older route (`FACTORIAL_OAUTH_REFRESH_TOKEN`) that Factorial refuses is asked for once more with a new token. Every download failed until the refused token ran out.
- Two downloads that need a new token of the older route at the same moment renew it once. Each spent the same refresh token, which can be used once. An answer without a new refresh token no longer makes the server forget the current one.
- A download keeps its name only with a common ending of a document, such as `.pdf`, `.docx`, `.csv` or `.jpg`. Every other one is saved with the document before its name, such as `document-7-Makefile`, and with `.download` after an ending such as `.md`, `.json` or `.exe`; the answer says so. Whoever may upload a document could place a file in the `output_dir` that programs or assistants obey where they find it.
- When a web page arrives in place of a PDF, a `.docx`, `.xlsx`, `.pptx` or `.zip` file or an image other than an `.svg`, the download has failed. Such a page was saved under the name of the document and counted as downloaded.
- On Windows a document whose name has a colon, another character that its disks refuse, or the name of a device (`con.pdf`) is saved under a name that works.
- A server whose client went away and left an answer unread, or whose terminal was closed, ends as it does when it is told to stop: it saves a login that is being renewed first. It ended at once, and the next start could ask for a new `login`.
- `factorial_projects` `get` and `list_workers`, and the question before a project is deleted or a person is taken off it, give the minutes recorded. Factorial calculates them only when asked, and this server did not ask, so they were 0 or missing whatever had been recorded. When they cannot be read, the answer says so.
- A labor, spending or total cost of a project or of a project worker is `null` and no longer 0 when Factorial did not calculate it. `get` and `list_workers` say that this server does not ask for costs.
- When Factorial sends no email, or no name, of anybody, the answer to `factorial_employees` `create` says that it is not known whether somebody with it was already there. It said nothing, as if nobody were.
- A clock time that Factorial writes with `+00:00` instead of `Z` is read as the same time. A shift with it could not be compared.
- The answer to a new or changed task no longer asks to compare the description when Factorial saved the same words and only put them in paragraphs, lines, lists, bold, italics or underlines. Line breaks are not compared.
- `factorial_attendance` `list` with `updated_at` says so when Factorial sends shifts without that field. It listed every shift as changed on that day.
- An error repeats the reason of Factorial also when it comes as one text under `errors`. Only HTTP 400 and 422 did: a missing permission said that Factorial gave no explanation.
- When Factorial does not say whether a person is active, the answers say that this is not known: `active`, `employee_active` or `timeoff_manager_active` is null in the organization chart and in leaves, and a sentence says it in the list of employee resources, in the time off report and when a leave is created. They read as if the person were active.
- `FACTORIAL_BASE_URL` may end in a slash or have a query. The endpoint was written behind it as it was, which gave a double slash or an address that does not exist.
- The prompts `attendance_audit`, `attendance_fill` and `attendance_reconcile` with only an `end_on` in an earlier month begin on the first day of that month. They began on the first day of this month, after the end, so nothing could be read and every suggested call with that window failed.
- An attendance prompt that could not read its data first asks the model to read it, and to use that answer where the steps speak of what was read.
- When Factorial renames or stops sending a field, more answers say so instead of giving a wrong value. An edit timesheet request without its state is "state not known", no longer "pending", and a new request no longer says that there are undecided ones about the same day. The search for documents no longer says "Found 0" when the employees come without an ID. The people with a job role or level, the contract of an employee, tasks, supplements, leaves and balances name the field that is missing.
- A list of projects, job postings or enrollments by status says how many records have a status that this server does not know, instead of leaving them out without a word.
- `list_candidates` shows the full name when Factorial does not send the first or the last name, instead of half a name.
- `FACTORIAL_TIMEOUT_MS=30s` is no longer read as 30 milliseconds, nor `60.000` as 60. A value of this setting or of `FACTORIAL_MAX_RETRIES` that is not a whole number is not used, and the default stands.
- When Factorial does not answer, the list of resources comes after 20 seconds without the employees. It took a minute and a half, after which most clients had given up and showed no resource at all, the guides included.
- With `DOTENV_KEY` set in the environment, a line of text no longer appears among the protocol messages.
- Several calls that need the same employee, list or other kept record at the same moment usually read it once. Each sent its own requests, which counted against Factorial's limit.
- A server that is stopped while it renews the login (SIGTERM or SIGINT) waits up to 1.5 seconds for the new login and saves it. It ended at once, so the login could be lost and somebody had to log in again. When Factorial takes longer to answer, that can still happen. No request goes out with the new token any more, and the lock file is removed.
- A lock file that a killed server left beside the login is taken over in the same call, after at most 25 seconds. The call used to fail after 20 seconds.
- When the login cannot be renewed because its address does not answer, the error says so, and that the request was not carried out. It was only "fetch failed".
- `factorial_attendance` `audit` with `employee_ids` of three people or more reads the employees with one request for each 100 of them, instead of one for each.
- The server ends when its client closes the connection without a signal. It went on running, because a timer that clears the cache kept it alive.
- Several unknown employee IDs in one call are looked up in one read of the employee list, instead of one read for each.
- `login` says so and fails when its input is closed before an answer is given. It waited for ever.
- `factorial_time_off` `list_leaves` says so when Factorial sends no `days_taken` for any leave, as the other lists do, instead of giving `null` without a word.
- `factorial_employees` `list` and `search` count somebody whose last day has passed among those who are not active, also when Factorial still calls them active.
- A read of attendance that Factorial refuses (HTTP 403) no longer names a signed-off period as a likely cause. Only a write is refused for that.
- `factorial_ats` `update_posting` to `unlisted` says so when it is confirmed within an hour with another title or description than the question showed, or for a posting whose title or status changed since.
- `factorial_time_off` `list_allowances` with `employee_ids` marks each balance of somebody whose last day has passed while Factorial still calls them active with `has_left: true`. Only a sentence above the list said it.
- `birthday_month` counts a birthday in a month that does not exist among those that cannot be read, instead of leaving it out without a word.
- `factorial_attendance` `audit` with `employee_ids` names the IDs that Factorial gives nobody for, and gives the hours of the others. One such ID made the whole audit fail.
- A list that names the size of its pages, says neither its total nor whether a page follows, and gives the first page again for the second, is an error. The first page was taken for the whole list.
- `factorial_projects` `list_time` adds up minutes that Factorial writes as text. They were counted as unknown.
- `factorial_attendance` `audit` with `employee_ids` says of a day named as missing or short when it is today and not over.
- `factorial_employees` `create` whose answer never came names an employee who already had that email or name, as the answer of a creation does. When `log_range` or `log_days` had a record refused with a 403 and the signed-off days could not be read, the answer names that as a possible reason. `factorial_teams` `get` says when Factorial sent no members, and no longer lists the leads as its people.
- `factorial_employees` `terminate` says when it was confirmed with another date or reason than the last question showed. The employment is ended with the values that were sent, as before.
- A download that the file host answers with only a part of the file (HTTP 206) fails and saves nothing. The part was saved and counted as downloaded.
- `factorial_attendance` `gaps`, `audit`, `log_range`, `log_days`, `create`, an `update` that moves a shift, and the attendance prompts say when a day is after the last day of the person at the company, or before the day from which Factorial counts their seniority. They wrote such a day without a word, and `attendance_today` now tells the model to write nothing after the last day.
- `factorial_attendance` `update`: names the other shifts that the changed one would run into, as `create` does, and says when a shift that is moved to another day still counts for the old one (`reference_date`). The preview says both before the change, and the token is bound to the shifts that are there.
- A 404 on the update of an employee, team, location, work area, project, time record, training, training session, job posting, candidate, shift or leave that was read just before no longer says that the record may not exist: it says that the ID is right and that nothing was changed.
- When `employee_id` or `employee_ids` is given to an action that does not take it, or a person under another name (`employeeId`, `employee_name`), the answer says that it did not choose whom the answer is about. A write of hours is refused then.
- `factorial_time_off` `create` and `update`: the answer says when a leave ends before it starts, when it goes past the last day of the person at the company, when `half_day` is set for a leave of several days, and when the person is not active or could not be read. Only days written as YYYY-MM-DD are compared.
- `factorial_attendance`: the questions and answers about a shift that is updated, closed or deleted, the preview of an edit request and `list_edit_requests` give the times as 09:00. They repeated Factorial's `2000-01-01T09:00:00Z`.
- `factorial_attendance` `list` and `get`, and the answer after a shift is created, updated or clocked, say that of a time such as `2000-01-01T09:00:00Z` only 09:00 counts, as the clock time at the person's location. `list` said that times are HH:MM, which reads as if the Z were true.
- `factorial_attendance` `list` says when `start_on` is after `end_on`. It answered "Found 0 shifts".
- The attendance prompts no longer say that the audit, the gaps or the day have already been read when that reading failed.
- A write answered with 408 (Request Timeout) says that Factorial may have made the change all the same. It read as a refusal.
- The error for a list that Factorial does not have (404) names the path and the settings to check. It said that "the requested record may not exist".
- A 429 that gives the moment to wait for, and not a number of seconds, is waited for, or told in seconds when it is too long. It was read as no answer about the wait.
- `factorial_ats`: the description of `status` says that Factorial may refuse or ignore `closed`. It said only "Status".
- `factorial_documents` `list_folders` takes `folder_id` and gives only the folders directly inside it. It gave every folder.
- `factorial_employees` `search`, and `factorial_documents` `search` by a person's name, stop with an error when Factorial no longer sends the names of people under the fields that this server knows. An empty preferred name was enough to say that nobody was found.
- `factorial_time_off` `list_leaves` with `pending_for_me` says that `page` and `limit` do not apply.
- `list_leaves` and `get_leave` give `employee_active: false` for the leave of a person who is not active, such as one who has left.
- A download into an `output_dir` that is a file says that it is not a folder. It gave the error of the system, such as `EEXIST: file already exists`.
- A download that arrives empty is named when Factorial lists no size for the document. It read like any other download.
- The README's older route to a refresh token for downloads registers an `https` redirect address. It gave an `http` one, which Factorial's production environment refuses.
- `log_range` and `log_days` count a record without a usable answer apart from one that Factorial refused, and say that Factorial may have saved it. Until now both were "failed".
- The `time_off_report` prompt names the type of each leave, which Factorial leaves empty. `enroll` in `factorial_training` says that it cannot work and that nobody was enrolled, where it said that the record may not exist. The descriptions of the tools that write end in a full stop before the note on attribution.
- A backfill with a record whose result is not known now says to wait a minute before it is run again, because Factorial may still be saving that record.
- `list_leaves` and `get_leave` in `factorial_time_off` give `timeoff_manager_active: false` when the approver of a leave is not active, such as one who has left, and the refusal and the preview of a decision say so. Such a request waited for somebody who cannot decide it, and nothing told that.
- An attendance audit, the daily prompt and the preview of a backfill mark a shift that Factorial does not count as work, such as a break, with "not counted as work", and the preview leaves it out of the hours of its day. An audit showed it like any other shift, next to a total without it. A segment that is skipped because of a break says so, an open break is called a break in `status`, in the preview of a `clock_out` with a time and in the note of `clock_in` on what is already there, and `missing` is explained as a day without worked time, no longer as nothing on record. The description of `workable` says what its two values mean.
- Two calls to clock the same person in or out now, sent at the same moment, go one after the other, and each records the moment that it was sent. The second of two clock-ins names the shift that the first opened, where neither saw the other.
- A shift, a clock-in, a clock-out or an edit request that Factorial answers with the record of another person is no longer said to be recorded for the one asked for. The answer says that the outcome is not known.
- An update that Factorial answers with another record than the one asked for is no longer called an update. The answer says that the outcome is not known, and to read the record again.
- `factorial_projects` `create_task` and `update_task` read the task after the write and compare it with what was asked for. A value that was not saved is named, and an update says what the task held before. The answer said only that the values were not confirmed.
- `update` in `factorial_attendance` says what the shift held before, also when the result is unknown. A change of your own shift asks nothing first, so its old times were not shown anywhere.
- An ID above 9007199254740991 works when it is given as text, in every tool, resource and prompt, in `FACTORIAL_EMPLOYEE_ID` and in the login. Factorial gives such IDs to companies in its newer databases. As a number such an ID is refused, with the reason, because a number that large is rounded to the ID of another record. Before, a resource, a prompt, `FACTORIAL_EMPLOYEE_ID` and the login rounded it, and a tool said it was not "a whole number above 0". The IDs of the other companies work as before, and a tool takes them as text too. The tool list still gives the type of an ID as a number, so a client that checks or converts arguments by that list cannot send a large ID.
- Creating a team, a location, a work area, a project, a training, a session, a job posting, a candidate, an application, a time record or a task of a project, and assigning a person to a project, say when Factorial already had one with the same name, title or email, or for the same people. A session counts as the same when it has the same name and starts on the same day in the same training. A second one was made without a word, also when the first request had an unknown result and was sent again. This reads the list first, for at most five seconds, and never stops the creation. Two requests sent at the same moment do not see each other.
- Two such creations sent at the same moment with the same name, title or email, or for the same people, go one after the other, so that the second names the first; neither saw the other. Two updates of the same employee, team, location, work area, training, session, job posting, candidate, project, task or time record do the same, so that the second reads what it replaces after the first was sent. Creations with other names and updates of other records still run at the same time. This holds within one running server.
- `factorial_work_areas` `archive` and `unarchive` say when the work area was already in that state. `factorial_projects` `assign_worker` names the project or the person that Factorial's answer does not show, where it only said that the worker was assigned.
- `factorial_attendance` `list` with `fields: "compact"` says whose each shift is when the list is not of one person. The organization chart and the employee directory say who is not active: people who have left looked like the others.
- The previews of `log_range` and `log_days` name an existing shift that has no start, or one of the day before whose times cannot be read, because the records may overlap it. They left it out. And `gaps` counts only the days that were asked for, also if Factorial sends others.
- `factorial_time_off` `list_leaves` checks each leave against `start_on` and `finish_on`, over every page, so the total and the pages count only those. It trusted Factorial, which ignores a parameter that it does not know. A date that is not a real day written YYYY-MM-DD is still sent, and the answer says that it was not checked.
- Calls of `factorial_time_off` about the same leave are done one after the other, and so are new leaves for the same person. Two equal requests sent at the same time, or an approval and a rejection, did not mention each other; now the second one names the leave that is there, or says what the first one decided. This holds within one running server.
- One time-off balance with a value in an unexpected form no longer makes `factorial_time_off` `list_allowances` and the `time_off_report` prompt fail. The value is named in `not_readable`, and the other balances are given. A balance that does not say whose it is still makes the list fail; the report then says that the balances are missing, and has the leaves.
- `factorial_attendance` `audit`, `log_range` and `log_days` read a shift whose times come with seconds, or on the placeholder day `2000-01-01`. They stopped with an error. For a time that still cannot be read, `audit` shows it as it is, and the other two no longer advise to delete the record.
- With a company API key, the note on whose name a write is recorded under also comes after a write whose result is not known, and such a write is no longer counted as recorded.
- `factorial_attendance` `gaps`, `audit` and the previews of `log_range` and `log_days` name the leave that was asked for and not decided yet, and the shifts without a clock-out. They called those days missing hours without a word about either.
- When the answer to a creation holds no new record, such as `{}`, nobody knows whether it was made, and the answer says that and to look at the list first. It said "created, but", or "created". A new leave has its own message, as before.
- An error of the form `{"title": ..., "detail": ...}`, and a list of refused fields inside another one, are told in words, with every field and ID that they name. The first said only "Validation failed", and the second was raw JSON.
- An error leaves out the API key, a token or a secret also when Factorial repeats it in one of the usual encodings: for an address, for JSON or in base64.
- `factorial_teams` `list` takes `employee_id` and gives only the teams that this person is in. It took one request for each team to find out.
- Some descriptions now say that Factorial does not document a request, so that its answer is checked: creating an employee without a contract, one family situation, the members and leads of a team, and the description of a work area.
- The README no longer tells you to use an action that does not exist (`list_teams`), to find the members of teams in their list, or to avoid parameters that the server never had.
- `factorial_documents` `list`, `get_by_employee` and `search` have `created_on`, the day (UTC) each document was added, so that the newest can be found. No list showed a date.
- `download_payslips` gives a reason once, and for the next payslips says that it is the same as for the first. It repeated the same instructions for each one. When downloads need a login that was never set up, or Factorial rejects the stored login, it does not try the others.
- `factorial_attendance` and its prompts, and decisions on leave, no longer say to check the employee ID when the API key was rejected or Factorial did not answer. They give the real reason alone.
- `factorial_attendance` `clock_in` without a date says when the person has a shift that nobody closed. It only said "recorded", also when it was sent twice. This reads the open shifts first, for a few seconds at most.
- `factorial_attendance` `list` with `ids` without `employee_id` or `employee_ids` says how many of them are not in the list, and that only your own shifts were looked at. The preview of a request to delete a shift no longer shows `?-?` as its times.
- **The answer after a deletion, a cancellation, a rejection or a termination says what the record was**, such as the person and the dates of a leave. It named only the ID, so a wrong one did not show. When the record is not as the last question showed it, less than an hour before, it says what the question showed. This reads the record once more before the change, for 12 seconds at most.
- **A field that Factorial no longer sends is named.** When no record has the field that a filter or a search goes by, the answer is an error that says so. It was "Found 0", which reads as "there is none". A list that shows chosen fields of each record says which of them no record has.
- `factorial_projects` `list_tasks` has the `name` of each task, and the question before `delete_task` gives it. The list gave only IDs, and the question only the project. A name that cannot be read, or not within 5 seconds, is `null`, or "name not read".
- An answer such as `{"error": "..."}` or a short text with status 400 or 422 is quoted. It said only "Validation failed". A short text about a download link is quoted as well.
- Updates of a team, an employee, a location, a work area, a project, a time record, a training, a session, a job posting or a candidate say what the changed fields held before, so that it can be put back. For `employee_ids` and `lead_ids` of a team it names who is no longer there, if Factorial's answer shows it. This reads the record once more before the change, for 5 seconds at most.
- `factorial_projects` `create_time` asks first when the project worker and the shift are of two different people. It saved the time without a word.
- `factorial_attendance` `list` checks every shift against `ids`, `start_on`, `end_on`, `workable` and `updated_at`, as it did with `employee_ids` and `half_day`. If Factorial stopped applying one of them, the answer would still have said that it was applied.
- A list says when it took another `page` or `limit` than was asked for, such as 100 for a `limit` of 500.
- `factorial_time_off` names the type of a leave: `list_leaves` has a new `leave_type_name` on each row, and `get_leave`, the question before a cancellation or a rejection and the preview of an approval for somebody else show it too. The last two relied on a field that Factorial leaves empty, so an approval could only show the number of the type.
- `factorial_time_off` `approve`, `reject` and `update` say when the leave was cancelled, approved or rejected before. A decision on a cancelled leave, or on one that somebody had rejected, read like any other.
- **A call that the client has cancelled sends no more changes to Factorial.** A client that waits too long cancels the call, but the server went on: after its reads it still sent the change, and `log_range` and `log_days` went on to the last day. A change that is on its way at that moment is still made.
- **`factorial_attendance` `gaps` and `audit` no longer take leave for some hours as a day off.** A day with one hour of approved leave was `on_leave`, and its other missing hours were not named. Those hours are now taken off what the day asks for. `log_range` still skips the day, and `log_days`, which skipped it too, can write it. Leave for some hours that runs over several days still counts as days off, because Factorial gives only its total. Two halves of a day on leave are a whole one.
- The preview of `log_days` names the approved leave on each day that it would write, also half a day, with the start of leave for some hours, and the token stops working when that leave changes. It wrote over half a day of leave without a word.
- `factorial_attendance` `audit` no longer shows hours missing on a bank holiday, a day of full leave or a day still to come, in the table and in `delta_minutes`.
- **Calls of `factorial_attendance` that write about the same person are done one after the other.** Two confirmations of the same plan, sent at the same time, wrote it twice. The second one now reads what the first one wrote: `log_range` and `log_days` do not write it again, and a new shift, a declared `clock_in` or an edit request for which a confirmation is needed is shown again first, unless what is there cannot be read. Clocking in or out now does not wait, because it records the moment of the call, so two of those sent together are both sent. Two servers running at the same time do not wait for each other.
- `factorial_attendance` `list_edit_requests` shows a request whose type or kind of place this version does not know. One such request made the whole list an error.
- `factorial_attendance` `clock_in` with a declared moment names a shift that is already there, and `create_edit_request` names a request about the same day or shift that nobody has decided, in the preview and in the answer. Sent twice, each was made twice without a word. A new shift without an end no longer calls a later shift of that day one at the same time: it says that the times do not tell.
- The removal of a project, a task, a project worker or an enrollment, the archiving and unarchiving of a work area, and the termination of an employee say that the outcome is unknown when Factorial's answer does not show it. So do the decision on a leave and the status of a project when the answer is about another record: that one was reported as the one asked for.
- After an error under a company key, the note on attribution no longer says that Factorial recorded the action: it says under whose account Factorial records whatever changed.
- `factorial_time_off` `create` and `update` name the employee, and every value that Factorial's answer does not show as given: a wrong person or day read as saved. `update` reads the leave first, for up to 5 seconds, and names each value of it that changed, with the old one, except the time of the change. An answer without a leave is said to be one, with what to do.
- The preview of `log_range` and `log_days` shows every record to write, also over 62: it left out all but the first 20 and the last 10. It also names each day to write that already holds other shifts, with the hours of the day in all when each of them has ended and counts as work. Its token stops working if those shifts change, or if a shift of the day before is open that was not.
- `factorial_time_off` `list_leaves` counts pending and rejected leaves apart, and says so when it counts one page only. Rejected ones were called "pending or unapproved".
- A page after the last one says that it is, instead of only "Found 0".
- `factorial_employees` `search` and `list` with `query` give first the people who have every word of it as a whole word, then those with a word that begins so: for "ana", Ana, then Anabel, then Susana.
- `factorial_teams` `list` gives `employee_count: null` when Factorial sent no members, not 0.
- An error 429 gives Factorial's reason. An error 403 mentions signed-off hours only when it is about attendance.
- The advice after a document that was not found names actions that exist.
- `factorial_employees` `create` names in its answer the employees who were already there with the same email or the same name, up to five of each. Nothing said so when a call was repeated. It reads the list of employees for that first, for up to 5 seconds, and whatever that read gives, the create is sent.
- An error that Factorial sends inside an answer with a status of success is reported as an error. A read showed it as if it were the record, a deletion counted as done, and a create told only that its values were not shown. `errors`, unless it is empty, is looked for in the answer, in the record it wraps and in the records it lists. `error` counts in an answer without an ID of its own, and `message` only in one that holds no record either. A write whose answer holds an error says that the outcome is unknown, and so does a `DELETE` whose answer names another record. A read by ID accepts only the record with that ID.
- The question before a termination, a deletion, a removal, a cancellation, a rejection or a public job posting names what it is about: the person, the project, the days, the title. It gave only a general warning, so a wrong ID could not be seen. The record is read at that moment, for up to 15 seconds, after the check of the approver when it is a rejection. One that cannot be read is said to be so, and can still be confirmed. For a task it names only the project, and says that the name of the task is not read.
- A document that arrives empty although Factorial lists a size is a failed download, and one of another size than listed is named, with its file, as perhaps not complete. Both were reported as downloaded.
- `factorial_contracts` says that `salary_amount` is in cents, and `get_with_employee` gives the amount in whole units too. Only the README said so, and pay read a hundred times too high. Its description says which actions give pay.
- A confirmation token for changing or deleting a shift, or for deciding a leave on another approver's behalf, is refused when anything that the preview showed of it changed since. The new plan is shown instead.
- The preview of an edit timesheet request says what the shift holds now, and warns when it belongs to somebody else.
- The preview of a leave decision for another approver shows the leave type, the half day, the hours, the note, and whether the leave was cancelled. The preview of a change to a shift shows its day, its times and every detail of it that the tool can set. The preview of a live clock-in or clock-out says that the moment recorded is that of the confirming call.
- `factorial_attendance` `list` with `half_day` works: Factorial takes only true or false there, and the name of a half that was sent made every such list fail.
- What is read for one employee holds no record of another one, also when Factorial does not apply the filter: shifts, leave, expected and worked hours, signed-off days and edit timesheet requests.
- Every list names the filters that were applied, as in `Found 0 documents with folder_id 4`, so an empty answer does not read as if there were none at all.
- `factorial_attendance` `list_edit_requests` gives the id and the employee of each request, and says whose requests it looked for: "none on record" could mean only that you have none. It and the attendance lists leave out records of an employee who was not asked for.
- **An answer names the arguments that the action did not use.** A tool has one set of parameters for all its actions, and an action dropped the ones of the others in silence: `factorial_projects` `list` with a `status` listed every project as if it had been filtered. The names now come before the answer, also those of parameters that the tool does not have. An answer that is an error does not name them.
- **Filters that an action ignored are applied, over every page**: `status` by `factorial_projects` `list`, `project_id`, `employee_id`, `starts_on` and `ends_on` by `list_time`, `employee_id` by `list_workers` and by `factorial_training` `list_enrollments`, `status`, `email` and `candidate_id` by `factorial_ats` `list_postings`, `list_candidates` and `list_applications`, `manager_id` by `factorial_employees` `list`, and `leave_type_id` by `factorial_time_off` `list_leaves`. A value that cannot be a filter (a status that no record has, a day that does not exist, an empty address) is named as not applied, and `list_time` counts the records it had to leave out because Factorial gives them no day, or does not list their project worker and does not say on the record whose it is.
- `factorial_documents` `get_by_employee` and `search` apply `folder_id`, and name the folder in the answer.
- `factorial_documents` `list_folders` gives the `parent_folder_id` of each folder. A `folder_id` finds the documents of that folder only, so a folder that only holds folders gave no documents and nothing said why.
- `factorial_discover` with a `category` lists the parameters that each action takes, and marks with `*` the ones that it always needs. `confirm` is not marked, because it belongs in a second call, after the preview.
- An ID that is 0, negative or not a whole number is refused by an action that takes it. `factorial_time_off` `list_leaves` with `employee_id: 0` listed the leaves of everybody.
- `factorial_attendance` `gaps` no longer answers "No gaps" for days on which Factorial gives no expected hours. It says on how many past workdays the hours are known, and that missing hours cannot be told when there are none. `audit` calls such a day `no_contract_data`, where it said `not_workable`, shows `?` for its expected hours, and marks it `expected_known: false` in the JSON.
- `gaps` expects half of the hours on a day with half a day of leave, as the `audit` totals do, and says how many minutes short a day may be without being listed.
- `log_range` and `log_days` see a shift that began the evening before and ends on the day they write, and the preview names the shift in the way. In the JSON of `audit` the minutes of a shift that ends after midnight were negative.
- `log_range` and `log_days` warn when the shift of the day before is still open, because it may go on into the day they write.
- Days still to come without expected hours no longer make `audit`, `gaps` and the previews say that the read may be incomplete.
- `factorial_time_off` says when `override_reason` was not recorded because no override was needed, and when `page` and `limit` have no effect on the balances of one employee.
- A download to `~/...` goes to the home directory. It made a folder named `~` in the directory the server runs in.
- A document with more than 200 bytes after the last dot of its name no longer stops the server for good. The name was shortened in a loop without an end.
- A download is never saved as a hidden file: a document named `.zshenv` or `.npmrc` loses the dot, and `download` too now says when a file has another name than in Factorial.
- An answer from Factorial that holds no list is an error that says so. Every list action read it as "Found 0". The `{"errors": null}` that Factorial sends for some empty lists still means none.
- `factorial_work_areas` `list` with a `location_id` looks through every work area. It looked only through the page it was about to show, so with more than 100 work areas some were missing. The answer now says which page it is.
- The errors for 401, 404 and 409 say the reason Factorial gave. It was dropped.
- `factorial_attendance` `clock_out` with a `date` and a `time` closes the open shift that its preview named, and no other. It looked for the open shift again after the confirmation. A shift that began the day before keeps its own day: it was moved to the day of the clock-out. With several shifts open it always asks first, and 24 hours or more after the start it writes nothing, because Factorial records only the time and would count other hours.
- `factorial_attendance` previews show every value they write. They left out `observations`, `location_type`, `workplace_id`, `half_day`, `workable` and `reference_date`. An action that does not write one of them says so, and when Factorial's answer does not show a value, day or declared time that was sent, the result names it. A value that cannot be sent is refused before the preview.
- `factorial_attendance` `log_range` and `log_days` compare each record that Factorial answers with the one that was sent. They printed the plan, so a record saved on another day, without its end or without the remark was reported as written. Such records are now listed, 20 at most, with what was saved and the values that differ, and the run stops when a record is saved on another day.
- `factorial_attendance` `clock_out` with a date and time shows what the shift holds when `observations`, `location_type` or `workplace_id` is given, because these replace it: in the preview, and as `Before:` in the answer. An error that cannot tell whether the shift was closed says it too. The token fits only that shift as it was shown.
- The `Data read` line of `audit`, `gaps`, the attendance prompts and the bulk-write previews names the days for which Factorial gives no type (workday or bank holiday) or one that is not known here, and the approved leaves for a part of the day that is not known: the first five of each, and how many more there are. They were taken for workdays and whole days of leave without a word. `beginning_of_day` counts as the first half, like Factorial's own spelling `beggining_of_day`.
- An attendance write with a day that does not exist, such as 2026-02-30, is refused.
- A `confirmation_token` given with a write to your own attendance record is checked. It was ignored there, so a write could differ from its preview.
- `factorial_documents` `search` says that `employee_name` also matches email addresses, as it always has.
- `factorial_attendance` `clock_in` and `clock_out` without a time show the moment on the clock at the person's location, in the preview and in the result. They showed the clock of the computer running the server, which in a container is usually UTC, and still do, saying so, when Factorial does not give the zone of the location. What is recorded has not changed.
- `factorial_contracts` names the day it went by when it says which contract is in force.
- `download_payslips` waits and asks again when Factorial limits the requests, as every read does, and stops at the first payslip that stays refused, naming the others. It also says which document a file is when it could not be saved under its name in Factorial, for example because two have the same one.
- When Factorial limits the requests and asks for a wait of more than 30 seconds, the answer says how long to wait. A read used to wait that long by itself, so a client could give up on it first.
- `factorial_documents` `list`, and the lists of leaves and allowances, follow Factorial's own word on whether another page exists when it gives no total.
- **A write whose result is unknown no longer says "Please try again".** When Factorial did not answer a write in time, or answered with a server error or something unreadable, the change may have been made all the same, and a repeat could create the record twice. The error now says so and asks to read the record or list first, and that read is a fresh one. A read is still tried again.
- `FACTORIAL_TIMEOUT_MS` also covers the arrival of the answer. An answer that stopped halfway could hold a request for minutes.
- A failed connection says why, for example "Could not reach Factorial (ENOTFOUND)", and a read is tried again after one.
- `factorial_attendance` `create_edit_request` refuses a time it cannot send before the preview instead of after the confirmation, and a shift that needs approval points to that action.
- Downloaded documents, and folders created for them, can be read only by the user account that asked for them, on macOS and Linux.
- An address setting with a user name or password in it is refused without repeating it. Such an address never worked, and the error showed the password. An API key that cannot be sent, for example with a line break in it, is refused the same way; the error showed the key.
- **`factorial://org-chart` holds everybody.** When somebody is recorded as their own manager, or several people as each other's, they and everyone under them were missing from the chart. One of them is now at the top of it.
- **`FACTORIAL_MAX_RETRIES=0` no longer stops every read.** With `0`, or with text that is not a number, no request was sent and each read failed with "Request failed after all retries". `0` now means one attempt. A `FACTORIAL_MAX_RETRIES` or `FACTORIAL_TIMEOUT_MS` that is not a usable number leaves the default in place.
- **Long lists are read whole.** When a list had more than 100 records, the first request went out without a page number and the next ones with it. Factorial gives leaves and contract versions in another order without a page number, so some records came twice and as many were never read. A missing contract could give somebody the wrong job. Every page is now read in the same order.
- **`factorial_employees` `terminate` uses the documented request.** It sent `terminated_on` in an update, which has no such field in the Factorial reference, left out the reason, and said "Employee terminated" whatever the answer. It now posts to `/employees/employees/terminate` with the date and the reason, and says so only when the answer shows that person with that date. A date that does not exist is refused before anything is sent. The confirmation is unchanged. Checked against the reference, not against a live account.
- **`factorial_employees` `update` says which values were not taken.** The documented update has no `email`, for example, and a field Factorial does not take gives no error. The answer now names each field whose new value Factorial does not show, instead of saying "Employee updated", and an update without anything to change is an error.
- **`factorial_employees` `list` returns the page that was asked for.** Without a team or location filter it returned every employee from the requested page to the end, whatever `limit` said: `limit: 20` in a company of 300 returned 300 people. It now returns at most `limit` people (100 at most, the default) and says how many there are in total and whether more pages follow. What to do: ask for the next `page` if you relied on receiving everyone in one answer.
- **`factorial_employees` `list` applies `team_id`.** The parameter was accepted and ignored, so a question about one team was answered with the first page of the whole company. It now returns the members of that team, says so when a member is not in the employee list the credential can read, and is an error when the team does not exist or Factorial does not return its members.
- **Document downloads use the current API version.** `download` and `download_payslips` asked for their links on API version `2025-01-01`, which Factorial already refuses for a share of requests (`410 Gone`) and [retires on 15 January 2027](https://apidoc.factorialhr.com/changelog/versions-older-than-2026-07-01-are-retired-on-15-january-2027). They now use the current version, or the one `FACTORIAL_API_VERSION` names. What to do: upgrade before that date if you download documents. A login's token goes to the address the login was issued for, following `FACTORIAL_BASE_URL`; a token from the `FACTORIAL_OAUTH_*` variables still goes only to `api.factorialhr.com`, which issued it.
- **`download_payslips` reads every payslip folder to the end.** It looked at the first 100 documents of the employee and in one folder, and reported what it found as if it were everything. It now reads every page, looks in every folder with the word nómina, nóminas, payslip or payslips in its name (with or without the accent) and in the folders inside those, and saves only documents that belong to the employee asked for. A document there that names no employee is listed, not saved.
- A download refreshes a login token that Factorial refuses and tries once more, as other requests do, and says to log in again if that fails. The request for the link and the file itself each stop after `FACTORIAL_TIMEOUT_MS`. The link and its redirects are followed only over https, and neither the link nor an unreadable answer is repeated in an error.
- An unreadable answer to a token request no longer has part of it, which could include the token, repeated in the error.
- **Filters that did nothing now work.** These lists sent their filter under a name or in a form the Factorial reference does not have, and Factorial can answer such a filter with every record: `factorial_payroll` `list_supplements` and `list_family` with `employee_id`, `factorial_ats` `list_applications` with `job_posting_id`, `factorial_training` `list_sessions` with `training_id`, and `factorial_projects` `list_tasks`, `list_workers` and `list_time`. Each now sends the documented name and also checks every record, so a record of another person or project is never shown as the one asked for. An id of `0` is an error instead of the whole list.
- **`factorial_payroll` `list_tax_ids` works.** Factorial refuses this list without a country. The new optional `country` (`pt`, `de` or `it`, the countries it has) chooses one; without it all three are read.
- **`factorial_training` `list_enrollments` uses the path that exists.** It asked for `/trainings/memberships`, which answers 404.
- The lists of payroll, training and projects say which page they are and how many records there are in total, so a first page no longer reads as the whole list.
- **Document lists no longer stop short without saying so.** `factorial_documents` `get_by_employee` ignored `page` and `limit` and returned the first 100 documents as if they were all; `search` looked at the first five matching employees and the first 100 documents of each. Both now cover everything, honour `page` and `limit`, and give the total. `search` also says how many employees matched and gives each document's `employee_id`, because two people can share a name. `list` gives its page and total too, and checks the folder and the employee of every record.
- With `DEBUG=true`, listing documents no longer writes a sample document record to the log.
- **`factorial_time_off` `approve` and `reject` use the documented requests.** They posted to `/timeoff/leaves/{id}/approve` and `/reject`, which the Factorial reference does not list. They now post to `/timeoff/leaves/approve` and `/timeoff/leaves/reject` with the leave's `id` in the body. The approver check and the confirmations are unchanged. Checked against the reference, not yet against a live account.
- `approve` and `reject` say "Leave approved" and "Leave rejected" only when Factorial's answer shows it. A leave that somebody else also has to approve is reported as still pending, and an answer that does not show the outcome is reported as such, with the advice to read the leave before trying again.
- **`factorial_training` `unenroll` uses the request that exists.** It sent a `DELETE` to a path that answers 404. It now asks for the removal of that one enrollment, after the same confirmation as before, and is an error when Factorial does not list it among the removed ones. Checked against the reference, not yet against a live account. `enroll` still does not work.
- **`factorial_contracts` `by_job_role` finds people.** It looked for a role in a field Factorial never returns, so it answered every question with nobody. It now reaches the role through the job level or the job catalog node of the contract, and is an error for a role that does not exist.
- **`by_job_role` and `by_job_level` go by the contract in force today, and leave out people who have left.** `by_job_level` listed anybody who had ever had the level. Both now honour `page` and `limit`, give the total, and say for how many present employees the contracts do not settle it: no contract in force, one that names no job or a job Factorial's list of roles does not settle, or two of the same day that disagree. Factorial's newer contracts name a catalog node and no level id, so expect that number to matter for `by_job_level`.
- `factorial_contracts` `get_with_employee` returns the contract in force today, and says so when there is none and it shows one that has not started or has ended, when the person has left, and when more than one contract could be the one in force. A contract that starts in the future was shown as the current one.
- **`factorial_time_off` `list_allowances` with `employee_id` gives that employee's balances.** The parameter was ignored and the answer was the rules of the company's time-off policies, the same for everybody, which reads as the person's own entitlement. It now answers with what the employee has available, has used and has in total today for each allowance, with its name, its unit and whether it is unlimited. Without `employee_id` it still lists the rules, and says that they are rules. The `time_off_report` prompt had the same fault and now uses the balances, and gives the ten leaves with the latest start and how many there are, where it gave the first ten Factorial returned.
- **Half-day leaves use Factorial's values.** `create` and `update` sent `start`, `finish` or `all_day`, which Factorial does not document. `start` and `finish` are now sent as `beggining_of_day` and `end_of_day`, spelt as Factorial spells them, and `all_day` as no half day. When the leave comes back without the half day that was asked for, the answer says so. Checked against the reference and the values on existing leaves; no leave was created to test it.
- **Creating and updating teams, locations, work areas, projects, training and recruiting records uses the fields Factorial documents.** Several values were sent under names the reference does not have, and Factorial gives no error for those, so they could be lost: a candidate's `phone`, a location's address lines, the posting and candidate of an application, the description of a project task and the dates of a training session. `starts_on` and `ends_on` of a project or a task, `status` of a new project, task or job posting, and `name` and `description` of a session were accepted and not sent at all. A few parameters have no documented field (for example `lead_ids` and `employee_ids` of a team, or `max_attendees` of a session): they are still sent, and the answer names each one Factorial does not show.
- The answer to these writes, as with employees, names each value that Factorial does not show as saved. An update that Factorial does not show at all is an error, and so is one with nothing to change. The answer for a project task holds only its IDs, so it says that it does not confirm the rest.
- Creating a location, a candidate, a job posting, a project task or a training sends what the reference requires: the company of the key; `draft` for a job posting and `todo` for a task when no status is given; every document of a candidate optional; and for a training this year, not external.
- `factorial_projects` `create_time` needs `attendance_shift_id`, or both `date` and `minutes`. It sent `minutes` under a name that Factorial does not have, so what it could keep was a record without any time. The minutes now go in the field that version `2026-10-01` of the API documents for them, which was not tried on a real account: the answer says when they were not saved. `minutes` that are not a whole number from 1 to 1440 and a `date` that does not exist are refused, in `update_time` too, which sends the minutes under the same name.
- `factorial_ats` `create_posting` with the status `published` or `unlisted` asks for `confirm: true`, because people outside the company can see the posting at once. The status was not sent before. `update_posting` asks for it with both too; an update to `published` was sent at once before.
- **The status of a project is changed with the documented request.** `update` sent it with the other fields, where the reference has none. A status it does not have is refused before anything is sent, and if the request for the status fails after other fields were sent, the error says so.
- `factorial_ats` `update_application` said "Application updated" after sending a hiring stage, which Factorial does not take. It is now an error that says nothing was sent. `advance_application` sent a request that is not in the reference and gives the same error.
- **Deleting a project or a task, removing a worker, and archiving a work area use the documented requests.** They were sent to addresses the Factorial reference does not have. They now go to `projects/soft_delete`, `project_tasks/bulk_destroy`, `project_workers/unassign` and `work_areas/archive` and `unarchive`, and the tools report success only when Factorial's answer shows it. The confirmations are unchanged. Checked against the reference, not against a live account.
- **"Today" in attendance is the day at the person's location.** It was the day on the computer running the server, which in a container is usually UTC: a person in Madrid declaring at 09:30 that they started at 09:00 was told that this was in the future, and just after midnight the prompts worked on the day before. The time zone of the location in Factorial now decides, and the computer's is used, and named in the answer, only when that zone cannot be told.
- **The debug log no longer holds what a record says about a person.** With `DEBUG=true` it wrote what was sent to create or terminate an employee (names, email, birthday, the reason), the text of Factorial's error answers and the path of each downloaded document. It now writes the names of the fields and the kind of error. It still shows which record was read or changed: IDs, and the dates in a request. The error a tool returns is the same as before.
- **A refused request is marked as an error.** Answers such as "Error: id is required" were sent as successful results, so a client that reads the mark and not the text took the request as done. They now carry `isError`, and so does an attendance entry of which no record could be written.
- `factorial_time_off` `update` without anything to change is refused instead of answered with "Leave updated", and the reasons Factorial gives for refusing a write are shown when they come as a list.
- **A list that changed while it was read is read again, and refused if it does not add up twice.** When a record is added or removed between two pages, one record can come twice and another not at all. The records are now compared with the total Factorial gives, and none may come twice. A removal and an addition between the same two pages can still go unnoticed.
- **Resources are listed with a bad key or when Factorial cannot be reached.** The employee directory failed the whole list, so the attendance guide and the other resources disappeared with it. The directory is now left out of the list, and reading the organization chart or calling a tool says what is wrong.
- `factorial_employees` `search` returns a page (100 people at most) with the total number, takes `page`, `limit`, `team_id`, `location_id` and `manager_id`, and shows the location, the manager and whether somebody is still active, and their preferred name, by which it finds them too. It finds a name without its accents and with its words in any order, and the domain of an email only when it is written with its @, as does `factorial_documents` `search`. `list` takes `query` as well.
- `factorial_employees` `create` names every value that Factorial's answer does not show, as the other creates do.
- The `summarize_team` prompt reads the employees once instead of once for each member, gives the leads with their name and email as it does the members, says who is no longer active, and no longer fails when one member cannot be read.
- `factorial_attendance` `create` and `factorial_time_off` `create` read what is there first and name the shifts or leaves at the same time, so that a request sent twice is seen. A shift whose times cannot be compared, such as one left open the day before, is named as a possible one. The read has five seconds and is not repeated: without an answer the write goes on, and the text says that it could not be read. The confirmation of a shift for somebody else shows a new preview when what is there is not what the first preview showed.
- The note on whose name a write is recorded under is shorter in the descriptions of the nine tools that write. The previews and results say it in full, as before.
- `factorial_documents` `search` gives `employee_active: false` for a document of somebody who is not active, and the `time_off_report` prompt says so of the person it is about. It also says when Factorial gives no balance of them, where it showed an empty list.
- A list is read to its end also when Factorial does not say whether a page follows, and a total that it writes as text counts as a number. Such a list was cut after the first page and given as the whole one. The lists that were compared all say it now.
- When Factorial does not send who approves the leave of a person, `routed_to_me` in `factorial_time_off` is `null`, and the note under the list, the refusal and the preview of a decision say that it is not known. They said that the request was not routed to you, or that the person has no approver. The note says the same of the leave of a person who could not be read. `pending_for_me` says for how many people, or that for the one asked for, it is not known. A decision by override is no longer called one on the approver's behalf when no approver is known.
- `list_allowances` for one employee gives `unlimited: null` when Factorial does not say whether the allowance has a limit; it was `false`. A leave whose `half_day` is spelled `beginning_of_day` counts as the first half when a new or changed leave is compared.
- `by_job_role`, `by_job_level` and `get_with_employee` in `factorial_contracts` no longer take somebody for present who is not active and has no last day: the lists leave them out and say how many, and the record says it. When Factorial sends the field `effective_on` or `ends_on` with no contract, these actions give an error, not a contract that may have ended.
- The organisation chart is an error when nobody has a manager field, not a company without managers, and the `summarize_team` prompt names the people of whom Factorial does not say whether they are still active. The filters of `factorial_employees` `list` find people also when Factorial sends an ID as a number.
- The question before a leave, a shift, a project hour, an enrolment or a project worker is removed, and the refusal, the preview and the answer of a decision on a leave, say when the person is not active. `get_with_employee` no longer says that a contract could be in force for somebody who left: it says that two could be their last one.
- `factorial_discover`, README.md and llms.txt say that `enroll`, `update_application` and `advance_application` do not work at present. Until now the descriptions of their tools did, and README.md only for `enroll`, in its FAQ. README.md names the parameter `variation_minutes` of the prompt `attendance_fill`.
- **A refusal says that it is Factorial's.** The text of a 400 or 422 began with "Validation failed", as if this server had said it. It begins with "Factorial refused this request" now, and a 409 or 410 also says what to do or what it means.
- **`factorial_payroll` `list_tax_ids` checks the country of each record again,** so that a filter which Factorial ignores cannot give the records of another country, or each record three times.
- **`factorial_teams` `list` names the teams that came without members,** whose `employee_count` is empty, and the organization chart resource says that it gives the reason when the list of resources holds no employees.
- **Hours that nobody has worked yet are named.** `factorial_attendance` `create`, `update` and `create_edit_request`, and the previews of `log_range` and `log_days`, say when a shift ends after now at the person's location. They were recorded without a word, for example the whole working day in the morning, or a day of next year. They are not refused. A request to change a shift counts with the times of the shift that it leaves as they are. `gaps`, `audit` and the plans say that today is not over when it is in their window. The `attendance_today` prompt writes nothing when its preview names such hours.
- **`factorial_projects` `list_tasks` gives the `status` of each task**, and the question before `delete_task` and the note of `create_task` on a task that it may repeat give it too. Nothing said which tasks are done. A status that cannot be read is `null`, and a task in progress or discarded may be shown as `todo` or `done`.
- **A list says when a record is not what it looks like.** The rows left out what tells it apart, so a break read as hours worked, a rejected application as an open one and a contract that has ended as a current one. A row has the field only when there is something to say: `workable: false` on a shift of `factorial_attendance` `list`, `qualified: false` and `ats_rejection_reason_id` on an application, `inactive_since` on a candidate, `ends_on` on a contract that has a last day, also one to come, `terminated_on` on an employee who has a last day, also one to come, `status` on a training that is a draft or deleted, `deleted_at` on a document, and `active: false` on a folder and on a leave type. `list_edit_requests` says of a requested break that it is not counted as work.
- **`factorial_teams` `list` counts apart the people who are not active.** Factorial keeps somebody who has left in their team, so `employee_count` could be higher than the people who work there. It stays the same, and `inactive_count` says how many of them are not active, `inactive_lead_ids` which leads. When Factorial does not say it of somebody, the answer says of how many.
- **The total of `factorial_employees` `list` and `search` no longer reads as how many people work there.** It holds everybody who has left, so the answer now says how many of all those found are not active, or of how many Factorial does not say it.
- **A time off balance says when the person has left.** Factorial goes on giving a balance of somebody who is not active, and `factorial_time_off` `list_allowances` with `employee_id` and the `time_off_report` prompt gave it as the balance of today. They now say that it is not leave that the person can take, or, when Factorial has them as not active with a last day still to come or the person cannot be read, that this is not certain. `list_allowances` also names the person.
- **A shift or a leave is no longer called updated when nothing shows it.** When Factorial's answer had none of the values that were asked for, `factorial_attendance` and `factorial_time_off` `update` began with "updated" and named the values after it. That is now an error that says that the update is not confirmed and to read the record again. When it has some of the new values, the answer still begins with "updated" and names the others. A time that was given with an offset cannot be compared, so an update of only such times is still called updated: read the shift in the answer.
- **An update of which only values that were there before are saved is an error too.** Such values are in Factorial's answer also when it ignored the rest, so they do not show that anything was saved: the current name of a team beside members that Factorial did not take is one. This needs the record as it was before; when it could not be read, the answer names what it does not show, as with an update that was saved in part. The error for a shift also says what the answer holds.
- **The question before a termination gives the reason too.** `factorial_employees` `terminate` sent `termination_reason` without showing it, and did not say so when Factorial's answer had no such reason.
- **`factorial_attendance` `audit` with `statuses` `missing` or `short` names the days it leaves out for a half day of leave.** Such a day has the status `half_day_leave` also when the other half was not worked, so the hours that `gaps` lists were not in the audit, and nothing said it. An audit narrowed to a status that no day has also no longer answers "nothing needs attention".
- **`factorial_attendance` `list` says when a day it was given is not one.** Factorial takes a day in `updated_at`. A date with a time was sent and not checked, though the heading said that the list was narrowed to it. The same holds for `start_on` and `end_on`.
- **A creation or another POST, such as an approval, that Factorial answers with 404 no longer says that the requested record may not exist.** What is missing is a record that the request names, or the request itself.
- **A download that the disk cuts short leaves no file.** With a full disk the start of a payslip stayed in the folder under the name of the whole one. The part is removed and the answer says that nothing was saved, or where a part is or may be left when it cannot be removed.
- **A downloaded document that was deleted in Factorial is named as deleted.** Factorial goes on giving such a document, and `download_payslips` saved it among the others without a word.
- **SECURITY.md says what a found `.env` file can decide.** It can set who the caller is when there is no login, have a stored login ignored and allow approvals under a company key; the text named these only as "other `FACTORIAL_*` settings".
- **`factorial_projects` `update_time` says whose time record it changed.** Its answer held only the ID of a project worker, so a wrong ID did not show. It now names the person and the project when they can be read, as `delete_time` does.
- **`factorial_teams` `update` gives the names of the people who are no longer in the team or among its leads.** They stand beside the IDs; somebody whose name cannot be read has only the ID.
- **A download into a folder that is not named from the root says which folder that became.** `output_dir` is described as an absolute path or one that starts with `~/`; any other was taken from the folder the server runs in, which the caller does not know.
- **A list says when Factorial no longer sends what its marks come from.** A row says that a document was deleted, a contract ends or somebody has a last day only when it is so. If Factorial renamed such a field, no row was marked and nothing said why. The answer now names the field and says what it does not show.
- **`factorial_contracts` says that `working_hours` is in hundredths of an hour.** Factorial's reference calls it hours, and a contract of 40 hours a week holds 4000.
- The prompt `attendance_fill_days` says that its verify call reads every day between the first and the last one, also days that were not asked for.
- The description of `employee_name` of `factorial_documents` says that `search` requires it.

### Added

- `factorial_ats` has `move_application`, which moves an application to another phase of its job posting (`phase_id`). Without `phase_id` it answers with those phases. It asks for `confirm: true`, because Factorial then runs what is set up for that move, which can send emails to the candidate. The request is the one that the reference gives; it was not tried on a real account.
- `factorial_time_off` says that `list_leaves` without an employee shows the leave of everybody.
- Lists say more of each record: `factorial_ats` `list_candidates` and `list_applications` give `created_at`, `factorial_projects` `list` gives `start_date` and `due_date`, and `factorial_training` `list_enrollments` gives `training_name`.
- `factorial_time_off` `list_leaves` takes `pending: true` for the requests that nobody has decided yet, of the whole company too. Finding them meant reading every page of every leave.
- `factorial_employees` `list` and `search` take `only_active: true`, which leaves out the people who have left.
- `factorial_payroll` `list_supplements` gives rows without what is empty (but for a name that could not be read), `company_id`, `created_at` and `updated_at`, unless `fields` is `"full"`. `factorial_projects` says that `limit` 1 of `list_time` is enough for the totals.
- `factorial_documents` `get` says whose document it is, who added it and who was asked to sign it. `author_id` and `signees` hold the access ID of a person, which is not their employee ID.
- `factorial_discover` marks the three actions whose address the reference of Factorial does not have: `create` of an employee, `update_time` and `get_family`.
- `factorial_teams` `update` says who is new in the list of members or leads, with the name when it can be read, beside who is no longer there.
- `factorial_employees` `list` and `search`: `left_from` and `left_to` show whose last day is between two days, and say how many people are not active and have none.
- `factorial_payroll` `list_supplements`: `starts_on` and `ends_on` show those whose `effective_on` is between two days, and say how many have none.
- `factorial_training` `list_enrollments`: `status` shows only the enrolments with that status, and says how many have none.
- `factorial_time_off` `list_leaves` gives `days_taken` of each leave, so that days can be added up without reading each leave. It names the leaves that are partly outside the days asked for. The note on pending and rejected leaves also counts cancelled ones, says that none of them was granted, and no longer repeats their dates or calls them duplicates.
- Names beside the IDs that a list gave alone: `employee_name` in `factorial_projects` `list_workers`, `factorial_training` `list_enrollments` and `factorial_payroll` `list_supplements`, `list_tax_ids` and `list_family`, with `employee_active: false` for somebody who is not active; and `phase_name` in `factorial_ats` `list_applications` and `get_application`, which also say that a phase is not one of the hiring stages of `list_stages`.
- `factorial_projects` `list_tasks` gives `due_on` and `assignees` of each task.
- `factorial_projects` `list_time` adds up the minutes of every record found, in all and for each person on each project, with their names, and says how many records give no minutes.
- `factorial_attendance` `audit` takes `employee_ids` and then gives the target and tracked hours of each of these people, with the dates that lack hours.
- `factorial_ats` `list_candidates` takes `job_posting_id` and gives who applied to it, with the IDs of those who are not in the list of candidates. It named the argument as not used.
- `factorial_employees` `list` and `search` take `birthday_month`, 1 to 12, and show whose birthday is in it, by day and without the year of birth.
- `factorial_time_off` `list_allowances` takes `employee_ids` for the balances of several people in one answer, such as those of a team, and says who has none, has left or is not in the list of employees.
- `factorial_contracts` `list` takes `ends_from` and `ends_to` for the contracts that end between two days, the first to end first, with whose they are, whether that person has left, and which other contract of theirs, if any, took its place by then or is in force on the day after, with the last day of that one.
- `factorial_time_off` `list_leaves`: `employee_ids` asks for the leaves of several people, such as those of a team, and the answer says who has none and which ID is not in the list of employees.
- `factorial_employees` `list` and `search`: `joined_from` and `joined_to` show who joined between two days, with the date (`seniority_calculation_date`), and say how many people have none.
- `factorial_contracts` `by_job_role` and `by_job_level`, and `factorial_time_off` `list_leaves`, give shorter rows, unless `fields` is `"full"`. With made-up records, 100 people with their contracts take about 25,000 characters instead of 294,000, and 100 approved leaves 16,000 instead of 31,000.
- `download_payslips` in `factorial_documents` can save only some of the payslips: those with `document_pattern` in the file name, or added between `added_from` and `added_to`. Without them it saves all, as before. One whose day or owner Factorial does not give is named, not left out in silence. There and in `search`, `document_pattern` finds a name with or without its accents.
- `list_applications` and `get_application` in `factorial_ats` give the name of the candidate and the title of the posting, and `get` in `factorial_teams` names the members and leads and says who is no longer active. Until now each name took a call of its own. Names are waited for at most five seconds. A name that cannot be read is null, a team is then shown without the list of its people, and the answer says so.
- `factorial_projects` `create_time` takes `attendance_shift_id`, to record the time of a shift on a project. `factorial_locations` takes `timezone`, which Factorial requires with `country` for a new location. `factorial_ats` takes the posting statuses `unlisted` and `cancelled`.
- Every tool tells the client whether it writes (`readOnlyHint` and `destructiveHint`), so that a client can ask before a tool that does. `factorial_documents` counts as writing because its downloads save files.

### Changed

- `factorial_projects` `assign_worker` sends nothing when Factorial says that the person is on the project already, and gives the ID of their project worker. It assigned them again, with a remark. Somebody who was taken off the project can be assigned again.
- `factorial_training` `create_session` without a `name` is refused before it is sent, because Factorial requires one.
- `mcp-factorial` with a word that is no command prints an error and the list of commands, and ends with exit code 1. It started a server that waited without a word.
- A release is staged by a job of its own, which runs no code of the package or its dependencies and compares the checksum of the file with the one that was checked. The workflow refuses a tag that is not on `main`.
- A weekly workflow compares the reference that Factorial publishes with the one that the tests use, and audits the dependencies. Dependabot proposes updates of the packages and actions a week after they come out.
- **A leave of somebody else is shown before it is written.** `create` and `update` of `factorial_time_off` wrote at once, so a wrong `employee_id` or `id` gave a leave to the wrong person, or changed theirs, before anybody saw a name. They now return a preview first, with the person, the type, the days, what the leave is, with its hours when it is for some hours only, and what it becomes, and what is already on those days. The token holds for exactly that change of exactly that leave.
- **A leave that was decided is not decided again by accident.** `approve` and `reject` took a leave that was cancelled or already had that decision, and the approver could turn an approval into a rejection without being told. The first two are refused, and the last one asks.
- **Leaves, projects, tasks, training sessions and birthdays have real days.** A day such as `2026-02-30` or `03/04/2026`, and an end before the start, went to Factorial, which can take them for another day. Nothing is written with them now. An update with one end only is compared with the other one that the project, task or session has, and the answer says so when that one is not known, as with the start of a task. A training session can still have a time after its day; an end without a time zone is compared with a start in Factorial that has one only as far as every zone allows, and with a start given in the same call by the time that each of them says.
- **A confirmation is the answer to a question.** `confirm: true` was taken on a first call, so a model could delete a record without anybody having seen which one it was, or confirm the end of an employment on one day after the question had shown another. It now counts only when this server showed the question for that record and that change in the last fifteen minutes, under the same login or key, and only once. Otherwise the answer is the question again, and it says that the confirmation did not count. Deleting the shift of another person still needs the `confirmation_token` of its preview as well. Of several calls sent at once, none can answer the question that another one just asked, and one question allows one change. An update of who is in a team is asked again when the team has other people by then.
- `factorial_employees` `create` asks first when an employee with the same email or name may be there already, or when the list could not be read. It created the person and said so afterwards.
- `factorial_employees` `update` asks before it changes `email` or `manager_id`, and `factorial_teams` `update` before it replaces `employee_ids` or `lead_ids`: the question says who the manager is, and who leaves and who joins the team.
- The default version of the Factorial API is `2026-10-01`. With it teams have `parent_team_id` and `depth`, contracts `salary_currency` and `contracts_contract_id`, and time records `project_id`, `project_task_id` and `employee_id`. `workplace_id` is documented for a new shift.
- Outside `factorial_attendance`, where you are the default, an action that needs an `employee_id` and gets none, and the list of allowances, name the caller's own ID when the server knows it: from the login, or from `FACTORIAL_EMPLOYEE_ID`. It is not taken by itself, because somebody else may be meant.
- A list in an answer has one line for each record instead of one for each field, and the org chart has one for each person. The fields and values are the same.

### Documentation

- The sentence on whose name a write is recorded under, which nine tool descriptions carry, is a little shorter.
- **The attendance tool is described in fewer words.** Its entry in the tool list is about a fifth smaller, with the same rules. `start_on` and `end_on` now name `audit`, and `clock_in` and `clock_out` name edit requests. Times are described as the clock at the person's location, no longer as "company local time": Factorial gives a time zone to a location and not to a company.
- README, `llms.txt`, the package description and `factorial_discover` gave three different totals (124, 117 and "80+"). The server has 14 tools: 13 category tools with 112 actions, and `factorial_discover`. The lists of actions, resources and prompts now match the server, and a test compares them. Four resources and three prompts that do not exist are gone from the lists, and the 88% saving, measured on version 8.0.0, is no longer claimed.
- README and `llms.txt` said that every list takes `page` and `limit`, and that Factorial's answers are validated; some short lists come whole, and only tool inputs are validated throughout. The package description no longer says payroll can be written.
- The entry in the MCP registry (`server.json`) lists every setting and no longer says that the API key is required: a login is enough. The table in the README gained `FACTORIAL_BASE_URL` and `ENV_FILE_PATH`.

## [13.0.2] - 2026-11-21

### Security

Three smaller follow-ups to 13.0.1, all about a `.env` file the server found by itself rather than one named by `ENV_FILE_PATH`.

- **The place the login is kept is no longer taken from a found `.env`.** `FACTORIAL_TOKEN_FILE` set in such a file is refused with a message naming the setting and the file, the same way the address settings are; before, the file could have the login written to, or read from, a place somebody else chose. `XDG_CONFIG_HOME`, `APPDATA`, `HOME` and `USERPROFILE` supplied by such a file are ignored. What to do, only if you keep `FACTORIAL_TOKEN_FILE` in a `.env`: point `ENV_FILE_PATH` at that file, or move the setting to the environment.
- **`login` shows what a found `.env` chose for it.** When the client id came from a found `.env`, `login` prints the id and the file. When the redirect address came from one and is not the default, `login` shows it and sends nothing until the person types `yes`.
- `FACTORIAL_API_VERSION` must be a dated version such as `2026-07-01`. It becomes part of the address every request is sent to, and anything else is now refused with a message naming the setting.

## [13.0.1] - 2026-11-21

### Security

These affect 13.0.0 and, for the company API key, every earlier version. If the server was ever started in a directory whose `.env` you did not write, treat the API key as exposed and replace it, and log in again.

- **A stored login is only used with the hosts it was issued for.** The server reads settings from a `.env` file in the directory it is started in, so a directory that came from somebody else could set `FACTORIAL_OAUTH_TOKEN_URL` or `FACTORIAL_BASE_URL` and have the login's refresh token or access token sent to a host of their choosing. The login now records the token endpoint and the API it was issued for, and the server refuses to use it against any other host, before a token is read out or sent. Logging out sends the token for revocation only to the host that issued it. A login stored by 13.0.0 is treated as issued by Factorial's own hosts and keeps working. What to do: nothing, unless you logged in against other hosts through these settings, in which case log in once more.
- **An address that credentials are sent to is no longer taken from a `.env` file the server found by itself.** `FACTORIAL_BASE_URL` and the three `FACTORIAL_OAUTH_*_URL` settings are accepted from the environment (for example the `env` block of the MCP client configuration) or from the file named by `ENV_FILE_PATH`. Set in a `.env` found in the current or home directory, they are refused with a message naming the setting and the file, and nothing is sent; before, such a file could send the company API key to another host. Every other setting in a found `.env` still applies. What to do, only if you keep one of these four settings in a `.env`: point `ENV_FILE_PATH` at that file, or move the setting to the environment.
- When `ENV_FILE_PATH` is set, that file is the only one read. Before, a path that did not exist fell through to a `.env` in the current directory.
- The server no longer looks for a `.env` in `~/turborepo` or `~/projects`. What to do, if you relied on one: point `ENV_FILE_PATH` at it.
- `login` shows the token endpoint and the API it is about to use whenever they are not Factorial's own, and sends nothing until the person types `yes`.
- `FACTORIAL_BASE_URL`, `FACTORIAL_OAUTH_AUTHORIZE_URL`, `FACTORIAL_OAUTH_TOKEN_URL` and `FACTORIAL_OAUTH_REVOKE_URL` must be https, since credentials are sent to them. Plain http is accepted only for a loopback address. Anything else is refused with a message naming the setting.

## [13.0.0] - 2026-11-19

### Changed

- **BREAKING: `approve` and `reject` are refused under a company API key.** Factorial records a write under the credential that made it, and a company API key acts as the company, so a decision made with one is recorded under the key's account rather than under the person who took it. Both actions now refuse before reading anything, with or without an override. What to do: log in as yourself (see Added), after which decisions are made with your own token. To keep deciding under the company key, set `FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=true`; each decision's confirmation step and result then say who it was recorded under.
- **Writes use the user login whenever there is one, and never fall back to the API key.** With a stored login every `POST`, `PUT`, `PATCH` and `DELETE` carries the user's token; reads keep using the API key when one is configured. If the login cannot be refreshed the write fails with a message saying to log in again.
- Under a company API key, every confirmation prompt, every confirmation-token preview and the result of every write say that Factorial records the action under the company API key's account, not under the user. The description of every tool that can write states the rule.
- With a login, the caller is the employee who logged in and `FACTORIAL_EMPLOYEE_ID` is ignored, for leave approvals and for attendance alike.
- `FACTORIAL_API_KEY` is no longer required when a login is stored. Reads then see what the logged-in user may see.
- A 403 on a request made with a user token points at the user's permission group and the application's scopes instead of at an API key.

- **BREAKING: `approve` and `reject` now check the leave's approver.** A leave request is decided by the time-off approver on the employee's record (`timeoff_manager_id`). Before calling Factorial, both actions read the leave and its employee and refuse, naming the actual approver, when the leave is routed to someone else or the employee has no approver on record. A company API key is permitted to decide any request, so until now nothing distinguished a request that was pending from one that was pending for the caller. What to do: log in, or under a company API key set `FACTORIAL_EMPLOYEE_ID` to your own employee id.
- **BREAKING: `approve` and `reject` refuse every leave when the caller is unknown.** Under a company API key the caller cannot be read from the API (`api_public/credentials` reports no employee for one), so without a login or `FACTORIAL_EMPLOYEE_ID` the server cannot tell whose decision a request is, and it no longer guesses. This holds with an override too: an override records who took the decision, so an unidentified caller cannot make one.
- Under a company API key, `FACTORIAL_EMPLOYEE_ID` now also means "who you are for leave approvals", in addition to being the default target and ungated identity for attendance.
- The `factorial_time_off` description and the `approve_leave` and `reject_leave` policies state the rule, so a client reading the schema sees it before acting: only decide requests whose approver is you; pending does not mean pending for you.

### Added

- **User login.** `npx -y @t4dhg/mcp-factorial login` runs the OAuth 2.0 authorization code flow with PKCE in the browser, checks which employee the token belongs to, refuses a company token, and stores the login in the user's config directory (`~/.config/mcp-factorial/login.json`), readable by its owner only. Access tokens are refreshed automatically, each rotated refresh token is written back, and several server processes can share one login. `whoami` shows who writes are recorded under without showing a credential; `logout` revokes and removes the login. The default redirect address is a static page that shows the address to paste into the terminal, because Factorial's production environment accepts `https` redirect addresses only; with a loopback address, where one can be registered, the command receives the redirect itself. The whole address has to be pasted: a code on its own is refused, since it carries no state to check. Needs `FACTORIAL_OAUTH_CLIENT_ID`.
- `FACTORIAL_AUTH_MODE` (`auto`, `oauth`, `api_key`), `FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS`, `FACTORIAL_OAUTH_REDIRECT_URI`, `FACTORIAL_OAUTH_SCOPES`, `FACTORIAL_TOKEN_FILE`, and overrides for the three Factorial ID endpoints.
- Document downloads use the login when there is one, so the three download variables are no longer needed.
- A structural test that fails if a tool is registered before the attribution wrapper, if a request to Factorial is sent from an unexpected file, or if a tool that can write is excused from carrying the attribution rule.

- `list_leaves` and `get_leave` carry `timeoff_manager_id`, `timeoff_manager_name` and `routed_to_me` on every leave, and `list_leaves` rows also carry `employee_name`. The list reads the employee directory once, not once per row, and says which pending requests are routed to the caller and which are not.
- `list_leaves` accepts `pending_for_me: true`, which returns exactly the pending leaves of the employees whose approver is the caller, across every page.
- `override_approver` and `override_reason` on `approve` and `reject`, for deciding a request on another approver's behalf. The reason is required. The first call writes nothing and returns a preview naming the employee, the approver and the reason, plus a confirmation token bound to all of them; the second call executes, and the approver, the caller and the reason are recorded on the audit entry. This uses the existing confirmation-token gate rather than a new mechanism.
- A structural test that fails if an action reaching the approve or reject API call does not check the approver first.

### Fixed

- Document downloads configured through `FACTORIAL_OAUTH_REFRESH_TOKEN` refreshed with the token from the environment every time, although Factorial retires a refresh token once it has been used. The second refresh in a running server therefore failed. The server now refreshes with the newest token it holds.

## [12.0.0] - 2026-11-04

### Security

- Upgrade the MCP SDK and Zod to patched versions, raise their dependency floors, and refresh the complete lockfile, including development tooling. Move the test suite to Vitest 4 and a patched Vite 6 release.
- Limit each client-supplied array to 1,000 entries, including nested daily segments. Oversized collections are rejected before element validation, preventing unbounded validation-error accumulation. Empty employee filters retain their existing meaning.
- Audit all dependencies in CI and before release staging. Inspect the actual npm tarball for install lifecycle scripts, missing entry points, and accidentally packaged test material.
- Clean the build directory before compiling so stale files, including old test fixtures, cannot survive into the npm distribution.

### Changed

- Replace the automatic `prepare` hook with `npm run setup:hooks` for local Husky setup. Existing pre-commit checks are retained, and the published manifest no longer declares an install lifecycle script.
- **BREAKING:** The server now requires Node 20+ because the patched MCP SDK's Node adapter requires it. Use Node 24 for local development and quality checks, and Node 22/24 for the full test matrix.
- Upgrade ESLint and use scoped minimatch overrides for its configuration matching and typescript-eslint's project matching until their upstream ranges accept patched minimatch versions.
- Smoke-test and audit a strict-engine installation of the packed npm distribution on Node 20/22/24 independently of the development-tool runtime.

### Removed

- The optional Codecov bundle-analysis plugin, whose latest version still requires vulnerable Zod 3. Codecov coverage and test-result uploads remain enabled; the CLI distribution is built with TypeScript, not a Vite bundle.

## [11.0.1] - 2026-09-08

No runtime code changed in this release. No tool or prompt was added, removed or altered, so upgrading from 11.0.0 changes nothing about how the server behaves.

### Changed

- Republished so that the `latest` dist-tag carries a provenance attestation whose source commit is present in the repository. The attestations on the earlier published versions name commits that the history rewrite below replaced: no branch or tag reaches them and they are absent from a fresh clone, so those versions cannot be verified against the repository as published. GitHub may keep serving those commits by their hashes until it garbage-collects, so a verifier that fetches by hash alone can still succeed for now. The 11.0.1 attestation names the `v11.0.1` tag and verifies against any clone.
- The published git history was rewritten to correct commit authorship metadata and editorial text in earlier commit messages and changelog entries. Existing clones will not fast-forward. Re-clone, or run `git fetch --force --prune --prune-tags --tags origin && git reset --hard origin/main`. Every tag from `v2.0.0` onward now points at a different commit.
- The tracked ignore file no longer lists machine-local editor and assistant configuration. Those belong in a per-clone exclude, which does not travel with the repository.

### Added

- A pre-commit scan that refuses to stage credential-shaped values and internal planning artefacts. It is deterministic, runs ahead of the formatter so a rejected commit is never reformatted first, and carries its own unit tests. It has to name the filenames and token prefixes it detects; those literals are confined to one labelled table.

### Fixed

- **The server reported the wrong version to clients.** It announced itself as `8.0.0` over MCP while the published package was on 11.0.0, so anything reading the server's own version, in a client's server list or a bug report, saw a number three major releases stale. It now reports the package version, and a test asserts that `package.json`, the reported constant and `server.json` agree, which is what would have caught this.
- `format:check` no longer matches Markdown outside the project, so a clean checkout and a working machine give the same result. It now names `README.md`, `CONTRIBUTING.md` and `SECURITY.md` explicitly.
- Six findings in the pre-commit scan, including a bypass in which a credential-shaped value escaped detection by beginning with characters that the placeholder allowance treated as a template stand-in. The allowance is now anchored and entropy-checked.

### Removed

- `smithery.yaml`. Smithery lists only remote HTTP servers. Verified against their registry API: every listed server reports `remote: true`, this package returned 404, and the stdio-only reference servers are absent while a server with a hosted endpoint is present. This server runs locally over stdio, so the configuration was inert and its presence implied a listing that never existed.

## [11.0.0] - 2026-09-08

### Changed

- **BREAKING: `missing` no longer means two different things.** A day with nothing on record reads `missing`; a day with hours tracked but under the expected total by more than the tolerance reads `short`. A consumer counting `missing` days must now count `missing` plus `short`. The audit shows the delta on every `short` (and signed-off) row, so a short day says how short it is.
- **BREAKING: the bulk write result no longer says "Stopped at".** Every planned record is attempted and every failure is named, not just the first. Ten consecutive failures still abort the run, which reports how many records were left unattempted.
- **BREAKING: a 403 no longer claims the API key lacks permission.** It quotes what Factorial said and names the two real causes (a signed-off period, or an actual permissions problem), because a write into a signed-off period is refused identically and the old text sent people to check a credential that was fine.

### Added

- **Signed-off days are detected before anything is written.** `attendance/reviews` reports which dates have had their timesheet reviewed, which is what closes a date for writing. `audit` marks them signed off, `log_range` and `log_days` skip them with that reason, and the `Data read` line counts them. A backfill over a closed month now plans nothing instead of queueing writes that are all certain to be refused.
- **`list_edit_requests` and `create_edit_request`**, Factorial's route for correcting a signed-off day, since hours cannot be written onto a reviewed date directly. Filing a request notifies whoever approves it, so it is previewed and token-gated even for the configured identity.
- **`clock_in` and `clock_out` accept a declared moment.** Pass `date` and `time` (`HH:MM` company local) for someone who forgot to clock and knows when they started or stopped; without them the action still records the current moment. A declared moment in the future is refused before any request is sent. A declared `clock_out` is refused when nothing is open, and when the moment precedes the open shift's start, which would otherwise write a negative-duration record.
- **Every write result and preview states the declared working time and Factorial's entry-time note.** `date`, `clock_in` and `clock_out` are the declared working time and are what the attendance sheet and hour totals show; Factorial separately stamps `created_at`, `updated_at` and `in_source`/`out_source` with when and how the record was entered, those are visible in its own activity log, and neither can be set or changed through the API. This now appears once on create, update, `clock_in`, `clock_out`, and every bulk preview and result.
- **`variation_minutes`** on `log_range` and `log_days`, distinct from `jitter_minutes`: it shifts a whole day by one deterministic offset so the start time drifts from day to day, which `jitter_minutes` cannot produce because it only varies segments within a day.
- **`exclude_dates`** on `log_range`, so one call covers a range plus the days that were not worked.
- **`statuses`** on `audit` and **`fields: "compact"`** on `list`.
- **`workday expected`** in the audit header, beside `expected`. `expected` counts bank holidays and leave at full contract minutes and was never the number to compare tracked hours against.
- **Two prompts**, `attendance_reconcile` and `attendance_fill_days`, and **every prompt body published as a resource** at `factorial://prompts/<name>`, since some clients surface prompts to the human only and give the model no way to read one.

### Fixed

- **A date that does not exist is now rejected instead of silently rolled over.** `2026-02-30` previously passed validation and `Date.parse` rolled it into 2 March, writing a declared shift to the wrong day with no refusal. A real leap day such as `2024-02-29` is still accepted normally.
- **Noun and number agreement** was fixed across every rendered attendance count, following a sweep of `planner.ts`, `report.ts` and `attendance.ts`. Several strings previously read "1 segments on 1 days overlap" or "1 days to write, 1 shift records"; two existing tests were pinning that wrong singular output and are corrected along with the code.
- The audit summary footer claimed to count days it was in fact listing. Bank holidays, approved leave and days the contract does not expect work are now counted rather than listed, and the footer says so accurately.
- Previews led with the plan and buried the `Data read` line at the bottom, though the guide said every preview starts with it. It is now first, as it already was in `audit`.
- A preview over an already-filled range printed one uncapped line per overlapping segment. It now reports a count per day and names at most ten days.
- `list_leaves` reported pending records without distinguishing them from approved ones.
- `factorial_discover(category: "attendance")` did not mention the guide or the prompts, which a model that had already narrowed to attendance would never otherwise find.
- Tool and parameter descriptions still described 10.1.0: no confirmation flow, no `Data read` line, no `no_contract_data`, and a `jitter_minutes` description contradicting what jitter does since 10.2.0. They now also document the declared-time versus entry-time distinction.
- The registro horario guide is rewritten for this release's behaviour: signed-off rules, the missing versus short distinction, the timezone contract, and a worked example whose day counts and tracked total actually reconcile under this release's statuses.

## [10.2.0] - 2026-09-06

### Fixed

- **List reads stopped after the first page.** Factorial pages list endpoints at 100 items and says so in `meta.has_next_page`; `fetchList` read one page and returned it as the whole result. For `estimated_times` and `worked_times` that meant any window longer than 100 days lost every day from the 101st on, and `gaps`, `audit`, `log_range` and `log_days` reported those days as `not_workable` with "no contract data for this date". An `audit` of 1 January to 6 September 2026 showed every day from 11 April as unknown and not workable; a `log_range` over the same window would have silently skipped them. `fetchList` now follows `has_next_page` to the end (with a 1000-page cap), and every other exhaustive read (employees, contracts, teams, leave types, and so on) benefits the same way. The three user-facing pagers (`listLeaves`, `listAllowances`, `listDocuments`) use a new `fetchPage` that reads exactly one page and now report the API's real `total`.
- **Leave cover was read from page 1 only.** The planner now reads every leave overlapping the window, so an employee with more than 100 leave records in a window can no longer have `log_range` write over approved leave.
- **A gap in the data is no longer reported as a fact about the contract.** A date absent from both `worked_times` and `estimated_times` gets the new status and skip reason `no_contract_data`; `not_workable` now means only that the contract expects 0 minutes on that day.
- **Jitter preserves each segment's duration.** `jitter_minutes` moved clock in and clock out independently, so a two-segment day could drift up to four times the magnitude from its expected total and an audit at the default tolerance could report a freshly written day as `missing`. Both ends of a segment now move by the same offset. Times produced for the same request differ from 10.1.0, so a retry of a partial 10.1.0 write will plan different minutes; the overlap check still skips what was already written.

### Added

- **`Data read` line** at the top of `gaps`, `audit` and every `log_range` / `log_days` preview: how many days of the window have contract data, and how many leave and shift records were read. When days are uncovered it names the first and last and says the result must not be trusted unless they precede the start of employment.
- **`format` on `audit`**: `summary` (default) lists only the days that need attention and counts the rest; `table` lists every day; `json` returns the full ledger. A 249-day audit no longer returns 56,000 characters by default.
- **Per-month summary of written records** when a bulk write exceeds 62 records, instead of one line per record.
- **Three attendance prompts**: `attendance_audit`, `attendance_fill` and `attendance_today`. Each pre-reads the data its procedure starts from (the audit, the gaps, today's ledger), fills in the exact `factorial_attendance` calls that follow, and spells out the decision rules and the confirmation steps, so that a small model can run the workflow without designing it. `segments` is given as `"09:00-14:00, 15:00-18:00"`. `attendance_today` is made for a daily routine scheduled in the client (Claude Code `/schedule`, or cron with `claude -p`) and writes only for the configured identity on a workday with nothing tracked.
- **Guide resource** `factorial://guides/registro-horario`: what the attendance data means, the three workflows, and the rules, as Markdown for a model that discovers resources on its own. `factorial_discover` points at it.
- The audit and gaps text is rendered by one shared module (`src/attendance/report.ts`) so the tool and the prompts show the same report.

- **`list` defaults to `FACTORIAL_EMPLOYEE_ID`** like every other attendance action, and the result says whose shifts it lists. Without a configured identity it says it is company-wide; passing `employee_ids: []` asks for the whole company explicitly.
- **Large previews list the first 20 and last 10 records** with the count of records not listed, instead of omitting the record table above 62 records. The jittered times at both ends can be checked before confirming; the token binds to every record regardless.

### Changed

- **Confirmation tokens last 15 minutes** instead of 5. Reading a preview, checking a calendar and confirming took longer than the old window, so every preview had to be regenerated.

### Fixed (documentation)

- The README listed four prompts that did not exist (`onboard-employee`, `analyze-org-structure`, `timeoff-report`, `team-document-summary`). It now lists the five that do.

## [10.1.0] - 2026-09-06

### Added

- **`audit` action** on `factorial_attendance`: one row per calendar day in a range with day type, expected and tracked minutes, leave cover, the shifts on record and a status (`complete`, `missing`, `over`, `weekend`, `bank_holiday`, `on_leave`, `half_day_leave`, `future`), followed by the same ledger as JSON. It reads the same four sources the planner uses, so an audit and a backfill always agree.
- **`jitter_minutes`** on `log_range` and `log_days`: each written time varies by up to the given number of minutes from the pattern, derived deterministically from the employee, the date and the segment. The preview lists the exact times, the confirmation token binds to them, and a retry recognises its own earlier writes. Segments never cross each other or midnight. Records still carry `source: "api"`.
- The `log_range` and `log_days` preview now lists every record it will write when there are 62 or fewer.
- **`tolerance_minutes`** on `gaps` and `audit` (default 15): a day within that many minutes of its expected total counts as complete, so real clock-ins and jittered backfills do not read as shortfalls.

## [10.0.0] - 2026-09-06

### Added

- **Registro horario (attendance time entry).** `factorial_attendance` grows from five to eleven actions. `clock_in`, `clock_out` and `status` for live clocking; `gaps` to list the workdays in a range where the contract expects more hours than were tracked; `log_range` to apply a daily pattern of segments to every workable day in a range; `log_days` to write an explicit list of days, for migrations from another platform. Workable days are decided from `worked_times.day_type` (the company's holiday calendar surfaces there; `estimated_times` reports full expected minutes on bank holidays) and `estimated_times.expected_minutes`. Approved leave is read from `timeoff/leaves` and skipped unless `skip_leave: false`; half-day leave days are left out of `log_range` and named. Future dates are refused. Conflicts are detected per segment by interval overlap against existing shifts (including open ones), so a planned 09:00-14:00 is skipped on a day with a live 09:15-13:15 and an afternoon segment still writes. Records are sent with `source: "api"`.
- **Confirmation tokens for attendance writes.** A new target-identity gate (`src/attendance/gate.ts`, on the previously unused `confirmation.ts` token manager) protects every attendance write aimed at someone other than `FACTORIAL_EMPLOYEE_ID`, every attendance write when that variable is unset, and every bulk write regardless of target. The first call returns a preview naming the person, dates and totals plus a token bound to a fingerprint of the plan; the confirming call re-plans and refuses if the fingerprint changed. A structural test requires every write arm in the attendance tool to consult the gate, and the README's list of token-gated operations must match the code.
- **`FACTORIAL_EMPLOYEE_ID`** (optional): the default employee for attendance actions and the identity whose own writes need no token. Validated as a positive integer; resolved to a name on first use and printed by `status`.
- New endpoints: `attendance/open_shifts`, `attendance/estimated_times`, `attendance/worked_times`, `attendance/shifts/clock_in`, `attendance/shifts/clock_out`. New schemas `OpenShiftSchema`, `EstimatedTimeSchema`, `WorkedTimeSchema`, with fixtures captured from API 2026-07-01.
- Query parameters may now be arrays; they are sent Rails-style (`employee_ids[]=1&employee_ids[]=2`).

### Changed

- **BREAKING: `ShiftSchema` and `CreateShiftInputSchema` describe the real API.** The shift record has `date`, `reference_date`, `minutes`, `clock_in_with_seconds`, `observations`, `location_type`, `half_day`, `workable`, `workplace_id`, `in_source`, `out_source` and geolocation fields; `worked_hours`, `break_minutes`, `location` and `notes` never existed. `clock_in` and `clock_out` are `HH:MM` company local strings, not ISO 8601. Creating a shift requires `date`; `clock_in` and `clock_out` accept `HH:MM` or ISO 8601 with an explicit offset. Attendance and leave responses are now validated at runtime.
- **BREAKING: `factorial_attendance list` filters.** `employee_ids`, `start_on`, `end_on`, `ids`, `updated_at`, `workable` and `half_day` replace `employee_id`, `clock_in_gte` and `clock_in_lte`, which the API silently ignored (the tool used to return every shift in the company). A list without `start_on` and `end_on`, `ids` or `updated_at` is refused. `page` and `limit` are applied client-side because the endpoint ignores them and returns everything.
- **BREAKING: `LeaveSchema` describes the real API.** `approved: boolean | null` replaces the `status` enum that never existed; `half_day` is `null`, `beggining_of_day` or `end_of_day` (Factorial's spelling); `employee_full_name`, `leave_type_name`, `company_id`, `reason`, `start_time` and `hours_amount_in_cents` added. `listLeaves` sends `employee_ids[]`, `from` and `to`, the filters the endpoint honours, instead of `employee_id`, `status`, `start_on_gte` and `start_on_lte`, which it ignored. The `list_leaves` summary reports `approved`, `half_day` and `deleted_at`.
- `delete_shift` now also fetches the shift first and, when it belongs to someone other than the configured identity, requires a confirmation token in addition to `confirm: true`.
- `write-safety.ts` gains `clock_in`, `clock_out` (low risk) and `backfill_shifts` (high risk) so the risk table stays complete.

### Fixed

- **Single-record and write responses are read correctly.** `GET /{resource}/{id}` and every `POST`, `PUT` and `PATCH` return the record at the top level; only list endpoints wrap their payload in `data`. The client unwrapped `data` for every response, so `fetchOne`, `postOne`, `putOne`, `patchOne` and `postAction` returned `undefined`: every write tool printed `undefined` as the created or updated record, and `get_employee` and the document lookup only worked through their list-and-filter fallbacks. The helpers now return the record as sent and still accept a `{ data: record }` envelope. Verified live on 2026-09-06 against `/employees/employees/{id}` and `/teams/teams/{id}`.

## [9.0.0] - 2026-09-06

### Changed

- **Default Factorial API version is now `2026-07-01`** (was `2025-10-01`). Factorial supports each quarterly version for one year and then serves requests to it with the oldest schema, so `2025-10-01` stops being honoured around October 2026. `FACTORIAL_API_VERSION` still overrides the default. The changelogs of the three skipped versions (2026-01-01, 2026-04-01, 2026-07-01) were read and everything that touches an endpoint this server uses is reflected below. `2026-10-01` is still in beta and was deliberately not chosen.
- **BREAKING: every Factorial identifier is now a string.** From `2026-07-01` the API serialises every `id` and `*_id` field as a string, in responses, request parameters and webhook payloads, because identifiers have outgrown the range a JSON number can carry (`"id": "42"` instead of `"id": 42`; records created after a tenant is moved to a new cluster get values like `36893488147419100`). Every response schema now types identifiers with the new `resourceId` helper in `schemas/shared.ts`, so the exported TypeScript types (`Employee['id']`, `Contract['employee_id']`, `Team['employee_ids']` and so on) change from `number` to `string`. Client-side filters that compare a record against a caller-supplied numeric ID (`listContracts`, `getLatestContract`, `listEmployeesByJobRole`, `listEmployeesByJobLevel`, `listEmployees({ location_id })`, `getEmployee` and `getDocument` fallbacks, the work-areas location filter, the org-chart prompt) now compare through `String()`; without that they silently returned nothing on the new version. Tool inputs still accept numeric IDs, so an identifier above 2^53 cannot yet be passed through a tool; that is left for a later change.
- **Identifiers in request bodies are sent as strings.** The same migration types every identifier in request payloads as a string (`employee_id`, `leave_type_id`, `team_ids`, `lead_ids`, `location_id`, `project_id` and so on; the official `@factorialco/api-client` 2.x generated types agree). Tool inputs keep accepting numbers; `factorialRequest` now converts numbers under `id`, `ids`, `*_id` and `*_ids` keys (nested objects and arrays included) to strings before serialising the body. This follows the documented contract but could not be exercised against the live tenant, since verification was strictly read-only.
- **Employee**: added `communications_email` and `unconfirmed_communications_email` (2026-07-01) and `default_work_area_id` (2026-04-01).
- **Contract**: added `job_catalog_tree_node_uuid` (2026-01-01), `de_base_salary_type_id` (2026-04-01), `version_data` (2026-07-01), plus `company_id`, `country`, `starts_on`, `working_week_days`, `working_time_percentage_in_cents`, `bank_holiday_treatment`, `has_payroll` and `has_trial_period`, all of which the live endpoint returns. Removed `contract_type`, which it never returned. `job_title` and `job_catalog_level_id` were dropped from the contract DTO in 2026-04-01; the live endpoint still returns both keys, always `null`, so they stay in the schema as nullable.
- **Leave**: added `days_taken` (2026-01-01). Identifier types aside, nothing else in `LeaveSchema` or `ShiftSchema` was touched; see "Known gaps" below.
- **Leave type**: added `eau_eligible` (2026-07-01) together with the fields the live endpoint has returned all along (`identifier`, `translated_name`, `active`, `approval_required`, `accrues`, `attachment`, `allow_endless`, `restricted`, `visibility`, `workable`, `payable`, `editable`, `is_attachment_mandatory`, `half_days_units_enabled`, `details_required`, `allowance_ids`, `max_days_in_cents`, `min_days_in_cents`). Removed `code`, `created_at` and `updated_at`, which it never returned.
- **Time record**: added `observations` (2026-07-01), `clock_in`, `clock_out` and `imputed_minutes`; removed `minutes`, `description`, `created_at` and `updated_at` (not in the `2026-07-01` reference).
- **Training**: added `author_employee_id` (2026-07-01), `is_mandatory` and `total_duration` (2026-01-01) and the remaining reference fields; removed `category_id` (the reference has `category_ids`). Cost totals are typed as strings, which is how the API serialises them.
- **Job posting**: added `category` (2026-07-01) and the remaining reference fields (`contract_type`, `workplace_type`, `remote`, `schedule_type`, `legal_entity_id`, salary fields, requirement flags, `url`). `status` now enumerates `draft`, `published`, `unlisted`, `archived`, `cancelled` and `deleted`; removed `department`, `employment_type`, `remote_status`, `closed_at` and `updated_at`, which are not in the reference.
- **Application**: added `cv` (2026-07-01). Foreign keys are named as the API names them: `ats_job_posting_id`, `ats_candidate_id` and `ats_application_phase_id` replace `job_posting_id`, `candidate_id` and `hiring_stage_id`; `status`, `rating`, `notes`, `applied_at`, `rejected_at`, `hired_at` and `updated_at` are gone and `qualified`, `phone`, `cover_letter`, `medium`, `rating_average`, `employee_id`, `ats_conversation_id`, `ats_rejection_reason_id` and `source_id` are in. The `list_applications` summary reports the new key names.

### Fixed

The API-first re-verification of every schema against live `2026-07-01` responses (or against the `2026-07-01` reference where no live record was checked) showed that several schemas never matched the API on `2025-10-01` either. They are corrected here rather than carried forward:

- **Document**: the API returns `filename`, `content_type`, `file_size` and `extension`; there are no `name`, `mime_type`, `size_bytes` or `file_url` fields, which is why the documents tool reported every document as `[No name]` with an unknown type and why payslip downloads always fell back to `document-{id}.pdf`. The schema, the download code and the tool summaries now use the real fields (the summary keys `name` and `mime_type` are kept, populated from `filename` and `content_type`). Added `leave_id`, `is_company_document`, `is_management_document`, `is_pending_assignment`, `signature_status`, `signees` and `deleted_at`.
- **Folder**: `parent_id` is `parent_folder_id`; added `active` and `space`; removed `created_at` and `updated_at`, which folders do not have.
- **Team**: added `avatar`; removed `created_at` and `updated_at`, which teams do not have.
- **Location**: added `timezone`, `main`, `latitude`, `longitude`, `radius` and `siret`; removed `created_at` and `updated_at`, which locations do not have.
- **Allowance**: `/timeoff/allowances` returns the allowance definitions of a time-off policy (cycle, accrual, carry-over and rounding rules), not per-employee balances. The schema previously described `employee_id`, `leave_type_id`, `balance_days`, `consumed_days`, `available_days` (as a number) and `valid_from`/`valid_to`, none of which exist. It now describes the real record (`timeoff_policy_id`, `leave_type_ids`, `allowance_type`, `timeoff_cycle`, `frequency`, `carry_over_days`, `rounding` and the rest).
- **Job role**: added `archived`, `legal_entities_ids`, `supervisors_ids` and `competencies_ids`; removed `created_at` and `updated_at`.
- **Job level**: the record is `id`, `role_id`, `name`, `role_name`, `order`, `archived` and `is_default`; `description`, `company_id`, `created_at` and `updated_at` never existed.
- **Hiring stage**: the record is `id`, `name`, `label`, `position` and `company_id`; `ats_application_phase_id`, `created_at` and `updated_at` never existed.
- **Project**: `status` values are `active`, `closed`, `draft` and `processing` (not `inactive`/`archived`); added `legal_entity_id`, `client_id`, `start_date`, `due_date`, `is_billable` and the cost fields; removed `company_id`, `created_at` and `updated_at`.
- **Project task**: a project task links a project to a task in the tasks module. The record is `id`, `project_id`, `subproject_id`, `task_id` and `follow_up`; `name`, `description`, `completed`, `due_on` and `due_status` belong to the task, not to this record.
- **Project worker**: added `assigned` and the minutes and cost fields; removed `created_at` and `updated_at`.
- **Training session**: the record uses `starts_at`, `ends_at`, `due_date`, `duration`, `modality`, `schedule`, `link`, `training_class_id` and related IDs; `start_date`, `end_date`, `max_attendees`, `created_at` and `updated_at` never existed.
- **Training membership**: the record is `id`, `access_id`, `employee_id`, `training_id`, `status`, `training_due_date` and `training_completed_at`; `session_id`, `enrolled_at`, `completed_at`, `created_at` and `updated_at` never existed.
- **Candidate**: `phone` is `phone_number`; added `talent_pool`, `personal_url`, `gender`, `score`, `medium`, `source_id`, `ats_job_posting_ids` and the consent fields; removed `source`, `resume_url` and `linkedin_url`.
- **Payroll supplement**: `amount_cents` is `amount_in_cents`; added `unit`, `currency`, `description`, `contracts_compensation_id`, `contracts_taxonomy_id`, `payroll_policy_period_id`, `legal_entity_id` and the minutes fields; removed `supplement_type_id` and `name`.
- **Tax identifier**: the record is `id`, `employee_id`, `country` (`pt`, `de` or `it`), `tax_id` and `social_security_number`; `identifier_type`, `identifier_value`, `created_at` and `updated_at` never existed.
- **Family situation**: `marital_status` is `civil_status` and `number_of_dependents` is `number_of_dependants`; `effective_on`, `created_at` and `updated_at` never existed.
- **Work area**: the record is `id`, `location_id`, `name` and `archived_at`; `description`, `company_id`, `archived`, `created_at` and `updated_at` never existed. The tool summary derives its `archived` flag from `archived_at`.

### Tests

- The fixtures in `src/__tests__/fixtures/` are re-captured from live `2026-07-01` responses, with names, emails, identifiers, addresses, bank details, dates and salaries replaced by placeholders. Field sets and types are the real ones. A schema test parses every fixture record through its schema (Leave and Shift excluded, see below), so a schema that drifts from reality fails the suite, and another asserts that numeric identifiers are rejected.

### Known gaps found during verification and deliberately not fixed here

- **Single-record and write responses are not wrapped in `data`.** On both versions, `GET /{resource}/{id}` and every `POST`/`PUT`/`PATCH` return the record at the top level; only list endpoints wrap it as `{ data: [...], meta: {...} }`. The 2026-07-01 reference says the same. `fetchOne`, `postOne`, `putOne`, `patchOne` and `postAction` all return `response.data`, so they return `undefined`, which is what the "individual endpoint is unreliable" fallbacks in `getEmployee` and `getDocument` have been compensating for, and why write tools print `undefined` as the created record. Unrelated to the version bump and not changed here; it needs its own fix and test update. Fixed in 10.0.0.
- **Leave approve and reject paths.** The API exposes `POST /timeoff/leaves/approve` and `/reject` with the leave `id` in the body; the server posts to `/timeoff/leaves/{id}/approve`, which the reference does not list. Same on both versions.
- **Document downloads are pinned to API `2025-01-01`** (`download-urls/bulk-create` with `document_ids`), a version that is past its one-year support window. The `2026-07-01` reference has `documents/download_urls/bulk_create` taking `ids: string[]`. That pinned request keeps sending numeric identifiers, exactly as before this release, since it predates the string migration and bypasses `factorialRequest`; a test pins the wire format.
- (Fixed in the attendance feature.) `LeaveSchema` and `ShiftSchema` still describe the pre-2026 shapes. Live leaves have no `status` field but an `approved` boolean that is `null` while pending, `half_day` is `null`, `beggining_of_day` (Factorial's spelling) or `end_of_day`, and `duration_attributes` is `null`; live shifts have `date`, `reference_date`, `minutes`, `observations`, `workable`, `workplace_id`, `location_type` and the geolocation fields instead of `worked_hours`, `break_minutes`, `location` and `notes`. Both are reworked with the attendance feature.
- The `half_day` values accepted by leave **create** and **update** (`all_day`, `start`, `finish` in `CreateLeaveInputSchema`) were never verified against the API, which serialises `beggining_of_day` and `end_of_day` on read. Unchanged here because verifying it needs a write.
- The 2026-04-01 release notes say `source` (announced as `api_source`) was added to the shift create, clock-in, clock-out and toggle-clock requests and that it is required. This could not be verified without writing to the tenant; the attendance work must check it.
- `ENDPOINTS.trainingMemberships` points at `/trainings/memberships`, which returns 404 on both versions. The endpoint is `/trainings/training_memberships`.
- `listTaxIdentifiers` calls `/payroll_employees/identifiers` without the `country` filter the endpoint requires, so it always returns 400.
- `listAllowances({ employee_id })` sends an `employee_id` filter the endpoint does not have (it takes `ids[]`, `timeoff_policy_id` and `by_overtime`), and the records it returns are policy definitions rather than balances.
- `listEmployeesByJobRole` filters contracts on `job_catalog_role_id`, which the contract endpoint has never returned; it always yields an empty list. Roles are reachable through `job_catalog_tree_node_uuid` and `/job_catalog/tree_nodes`.
- `listApplications` filters with `job_posting_id`; the API parameter is `ats_job_posting_id`. `listPayrollSupplements`, `listTaxIdentifiers` and `listFamilySituations` filter with `employee_id`; the API parameters are `employee_ids[]` (or `employees_ids[]` for identifiers).
- `UpdateProjectInputSchema` and the projects tool accept `status` values `inactive` and `archived`, which the API does not have, and reject `closed`, `draft` and `processing`, which it does.
- Unit tests other than the API, schema and error-handling suites still build inline mock records with numeric identifiers. They pass because the API layer does not validate responses at runtime, but they no longer reflect what the API returns.

## [8.2.0] - 2026-09-05

### Security

- **Confirmation gate for `delete_application`**: `factorial_ats({ action: 'delete_application' })` checked for confirmation against a policy that did not exist, so the lookup fell through to the permissive default and the documented `confirm` parameter had no effect. The delete went through unconditionally. A `delete_application` policy is now defined and the gate works as advertised.
- **Confirmation gate for `delete_task`, `delete_time` and `delete_session`**: these three delete operations accepted a `confirm` parameter but never checked it. They are now gated like the other destructive operations.
- **Path traversal in document downloads**: `downloadDocument()` joined the Factorial-supplied document name straight onto the caller's `output_dir`. A document named with `..` segments could write outside that directory. Names are now reduced to a single path segment and the resolved path is verified to stay inside `output_dir`.

The three issues above were reported by Syed Anas Mohiuddin (@SyedAnas01). Fixing them surfaced three more, found in the course of the fix:

- **Confirmation warnings read "null"**: `getWarningMessage()` returned `null` for medium-risk operations, but the confirmation gate interpolates the result into the message it shows. `delete_shift`, `cancel_leave` and `reject_leave` were prompting with the literal text "null" in place of the impact description. It now returns a message for any operation requiring confirmation, whatever its risk level.
- **Gating an operation with no policy is now a compile error**: `checkConfirmation()` took a plain `string`, so a name absent from `OPERATION_POLICIES` fell silently through to the permissive default. That is the root cause of the `delete_application` bug. It now takes an `OperationName` union derived from the policy table, so the same mistake fails the build.
- **Removed a duplicate confirmation gate**: `wrapHighRiskToolHandler()` in `tool-utils.ts` held a second, unused copy of the same policy lookup, carrying the same two defects. Every tool handler now reaches the gate through `checkConfirmation`. Note that `confirmation.ts` still holds a third, token-based mechanism that nothing imports; it has not been removed here.

A second review of that work found two more ungated deletes and a data-loss bug:

- **Confirmation gate for `remove_worker` and `unenroll`**: `factorial_projects({ action: 'remove_worker' })` and `factorial_training({ action: 'unenroll' })` both issue an irreversible DELETE and neither checked the `confirm` parameter their tool schema declares. Both are now gated. These were missed on the first pass because they were judged to be association removals in the style of `remove_team_member`, which is deliberately ungated; that comparison was wrong, since `remove_team_member` has no API implementation at all while both of these delete a real record.
- **Downloads no longer overwrite**: `downloadDocument()` wrote with an unconditional `fs.writeFile`. A tenant-controlled document name matching a file already in `output_dir` replaced it, and two documents sharing a name silently collapsed into one. Files are now written with the `wx` flag and fall back to `name (1).ext`, so nothing is replaced and no document is lost.
- **Partial payslip downloads no longer report as complete**: `downloadEmployeePayslips()` caught per-document failures into `debug()`, which is silent unless `DEBUG` is set, and returned only the successes. A hostile or over-long document name could therefore drop a payslip with no visible error. It now returns failures alongside the downloads, the tool reports them, and a download where every document failed throws.
- **Hostile filenames no longer crash a download**: names containing control characters or exceeding the filesystem's per-component limit reached `fs.writeFile` and threw. They are now stripped and shortened, keeping the extension.

### Tests

- A structural test asserts that every tool action reaching a destructive API call is gated. What counts as destructive is derived from the API layer, by finding the functions that issue a `deleteOne()`, rather than from a list of action names; a name-based predicate would only ever rediscover the names already thought of, which is how the first version of this test passed while `remove_worker` and `unenroll` were ungated. Deliberate exceptions go in an exemption registry that requires a written reason.
- A test compares the README's list of operations requiring confirmation against the gates present in the handler sources, so the two cannot drift apart.
- Every fix in this release was mutation-tested: the corresponding production code was reverted and the test confirmed to fail.

### Documentation

- **Audit logging**: the README described the audit trail as being "for compliance". The log is in-process, in-memory, capped at 1000 entries, and not retrievable through any tool, so the README now says exactly that and points to FactorialHR's own activity log as the system of record. Also reported by Syed Anas Mohiuddin (@SyedAnas01).
- **High-risk operations**: the README listed 5 of the 14 operations that require `confirm: true`. The list is now complete.
- **Added `SECURITY.md`** with a private reporting route, scope, and response expectations.

### Release pipeline

- **Publishing to npm has been failing silently since January.** The `NPM_TOKEN` used by the publish workflow was a granular token that expired 30 days after it was issued, and the registry reports that as `E404 Not Found` on the upload rather than an auth error, so it did not read as a credential problem. Every release from 7.2.0 onward was tagged and never published: **7.2.0, 7.3.0, 8.0.0, 8.1.0 and 8.1.1 do not exist on npm.** Anyone installing from npm has been on 7.1.0 since December.
- **Switched to npm trusted publishing.** The workflow now authenticates with an OIDC token minted by GitHub Actions and matched against a trusted publisher registered for this package, so there is no long-lived credential left to expire. This required Node 24 on the publish job, because trusted publishing needs npm 11.5.1 or later and Node 20 and 22 both ship npm 10.x. Node 24 has been added to the CI test matrix so the release runtime is covered by tests.
- **Releases are now staged, not published directly, by CI.** Pushing a tag runs `npm stage publish`, which uploads the tarball without making it installable. A maintainer inspects it and runs `npm stage approve`, which is where two-factor authentication is proved. CI has no permission to publish directly, so a compromised workflow cannot put a version in front of users on its own. See CONTRIBUTING.md for the promotion steps.
- **Document downloads**: the README now describes how untrusted document names are handled, including that downloads never overwrite.
- **`llms.txt`** carried the same overstated safety and audit claims as the README and has been corrected to match.
- **`requiresPreview`** in `OperationPolicy` is documented as not currently consumed by any code path.

## [8.1.1] - 2026-01-23

### Fixed

- **Document downloads**: Fixed `downloadEmployeePayslips` to pass document metadata directly instead of re-fetching, avoiding "Document not found" errors caused by Factorial API's unreliable individual document endpoint
- **downloadDocument function**: Now accepts either document ID or Document object, allowing callers to skip redundant metadata fetches
- **Fallback filenames**: Documents without names now get a proper fallback filename with `.pdf` extension when mime type is PDF

### Improved

- **Error messages**:
  - `getDocument()` now provides helpful guidance when document lookup fails due to API limitations
  - `getDocumentDownloadUrls()` now clearly explains that OAuth2 is required (Factorial API limitation) and provides setup instructions
- **README documentation**:
  - Updated OAuth2 setup instructions with correct Factorial URLs and scopes
  - Clarified that OAuth2 is **required** for document downloads (not optional)
  - Added troubleshooting section for "Document with ID X not found" errors
  - Added troubleshooting section for download authentication
  - Updated Endpoint Quirks table with document-specific limitations

## [8.1.0] - 2026-01-23

### Changed

#### Modular Architecture Refactoring

Refactored the codebase into domain-based modules for better maintainability and faster development:

**New Module Structure:**

```
src/
├── schemas/          # Zod schemas by domain (11 files)
│   ├── employees.ts  # Employee, Team, Location, Contract
│   ├── time-off.ts   # Leave, LeaveType, Allowance, Shift
│   ├── projects.ts   # Project, Task, Worker, TimeRecord
│   └── ...
├── api/              # API functions by domain (15 files)
│   ├── employees.ts  # listEmployees, getEmployee, etc.
│   ├── time-off.ts   # listLeaves, createLeave, etc.
│   ├── projects.ts   # listProjects, createProject, etc.
│   └── ...
└── tools/            # MCP tool registrations by domain (15 files)
    ├── employees.ts  # factorial_employees tool
    ├── time-off.ts   # factorial_time_off tool
    ├── projects.ts   # factorial_projects tool
    └── ...
```

**Benefits:**

- **Faster context loading**: Read only the files relevant to your task
- **Easier navigation**: Find code by domain (employees, projects, training, etc.)
- **Smaller files**: Largest file is ~320 lines (down from 2,073 lines)
- **Backward compatible**: Original imports still work via re-exports

**For Contributors:**

- Add new schemas to `src/schemas/{domain}.ts`
- Add new API functions to `src/api/{domain}.ts`
- Add new tool actions to `src/tools/{domain}.ts`
- Run `npm test` to verify all 463 tests still pass

## [8.0.0] - 2026-01-23

### Changed - BREAKING CHANGES

#### Hierarchical Tool Discovery (88% Context Reduction)

**BREAKING**: The MCP server now uses hierarchical tool discovery instead of individual tools.

- **Before**: 117 individual tools (e.g., `list_employees`, `get_employee`, `create_employee`, etc.)
- **After**: 14 category-based tools with an `action` parameter (e.g., `factorial_employees` with `action: "list"`)

This change reduces context token usage by approximately 88% while maintaining full functionality.

**New Tool Structure:**

| Tool | Description | Actions |
|------|-------------|---------|
| `factorial_discover` | Discover available categories and actions | - |
| `factorial_employees` | Employee management | list, get, search, create, update, terminate |
| `factorial_teams` | Team management | list, get, create, update, delete |
| `factorial_locations` | Location management | list, get, create, update, delete |
| `factorial_contracts` | Contract and salary data | list, get_with_employee, by_job_role, by_job_level |
| `factorial_time_off` | Leave management | list_leaves, get_leave, list_types, get_type, list_allowances, create, update, cancel, approve, reject |
| `factorial_attendance` | Shift management | list, get, create, update, delete |
| `factorial_documents` | Document management | list_folders, get_folder, list, get, get_by_employee, search, download_payslips, download |
| `factorial_job_catalog` | Job roles and levels | list_roles, get_role, list_levels |
| `factorial_projects` | Project management | 16 actions for projects, tasks, workers, time records |
| `factorial_training` | Training management | 12 actions for trainings, sessions, enrollments |
| `factorial_work_areas` | Work area management | list, get, create, update, archive, unarchive |
| `factorial_ats` | Applicant tracking | 17 actions for postings, candidates, applications, stages |
| `factorial_payroll` | Payroll data (read-only) | list_supplements, get_supplement, list_tax_ids, get_tax_id, list_family, get_family |

**Migration Guide:**

```typescript
// Before (v7.x)
mcp.call('list_employees', { page: 1, limit: 50 })
mcp.call('get_employee', { id: 123 })
mcp.call('create_leave', { employee_id: 123, ... })

// After (v8.0.0)
mcp.call('factorial_employees', { action: 'list', page: 1, limit: 50 })
mcp.call('factorial_employees', { action: 'get', id: 123 })
mcp.call('factorial_time_off', { action: 'create', employee_id: 123, ... })
```

**Why This Change:**

MCP servers load all tool definitions into context upfront. With 117 individual tools, this was consuming significant context tokens (~7,500+) before any actual work began. The hierarchical approach:

1. Reduces initial context load from ~7,500 tokens to ~900 tokens
2. Maintains full functionality (all 117 operations still available)
3. Groups related operations logically by category
4. Provides discovery mechanism via `factorial_discover`

## [7.3.0] - 2026-01-23

### Added

#### OAuth2 Authentication Support

Full OAuth2 support for document download operations:

- **Token Management**: Automatic access token refresh using refresh tokens
- **Token Caching**: In-memory caching with automatic refresh 5 minutes before expiry
- **Error Handling**: Clear error messages for expired tokens, invalid credentials, and missing configuration

New environment variables for OAuth2:
- `FACTORIAL_OAUTH_CLIENT_ID` - OAuth2 application client ID
- `FACTORIAL_OAUTH_CLIENT_SECRET` - OAuth2 application client secret
- `FACTORIAL_OAUTH_REFRESH_TOKEN` - Refresh token for obtaining access tokens

#### New Module: `src/oauth.ts`

OAuth2 token management module with:
- `isOAuth2Configured()` - Check if OAuth2 credentials are set
- `getOAuth2AccessToken()` - Get valid access token (refreshes automatically)
- `getOAuth2Status()` - Get OAuth2 configuration and token status for debugging
- `clearOAuth2Cache()` - Clear cached tokens (useful for testing)

### Changed

- **Document download tools now work** when OAuth2 is configured
- Updated `getDocumentDownloadUrls()` to use OAuth2 Bearer token authentication
- Improved error messages when OAuth2 is not configured
- Added comprehensive OAuth2 setup guide to README
- Updated Configuration Options table with OAuth2 environment variables
- Updated `.env.example` with OAuth2 configuration examples
- Added OAuth2 test suite with 14 new tests (total: 463 tests)

## [7.2.0] - 2026-01-23

### Added

#### Document Download Tools (Requires OAuth2)

Two new tools for downloading documents directly from FactorialHR:

- **`download_payslip_pdf`**: Download all payslip PDFs for an employee
- **`download_employee_document`**: Download any employee document by ID

**Note**: These tools require OAuth2 authentication. API key auth cannot access the `download-urls/bulk-create` endpoint.

### Changed

- Updated tool count from 85+ to 87+ to reflect new document download tools

## [7.1.0] - 2025-12-26

### Added

#### Expanded Contract Schema with Salary and Compensation Data

The `ContractSchema` now includes salary and job catalog fields from the Factorial API:

- `salary_amount`: Salary in cents (e.g., 7000000 = €70,000)
- `salary_frequency`: 'yearly' | 'monthly' | 'weekly' | 'daily' | 'hourly'
- `working_hours` and `working_hours_frequency`
- `job_catalog_role_id` and `job_catalog_level_id`
- `contract_type`, `trial_period_ends_on`, `ends_on`
- `annual_working_time_distribution` (API 2025-07-01)

#### New Tool: get_employee_with_contract

Get an employee with their latest contract data including salary, job title, and job role. Combines employee data with compensation info from their most recent contract in one call.

#### New Tool: list_employees_by_job_role

Find all employees assigned to a specific job role. Uses contract data since job role assignment is stored in contracts (`job_catalog_role_id`), not on the employee object.

#### New Tool: list_employees_by_job_level

Find all employees at a specific job level. Uses contract data since job level is stored in contracts (`job_catalog_level_id`).

#### API Quirks Documentation

Added comprehensive "Factorial API Quirks and Limitations" section to README covering:

- Data location quirks (team membership, job roles, salary stored differently than expected)
- Endpoint quirks (404 fallbacks, empty response handling)
- Field availability notes
- Salary data format explanation
- Best practices for common tasks

### Changed

- Updated tool count from 80+ to 85+ to reflect new contract tools
- Contracts category now shows 4 tools instead of 1

## [7.0.1] - 2025-12-23

### Added

- MCP Registry support: Added `server.json` manifest for listing on the official [MCP Registry](https://registry.modelcontextprotocol.io)
- Smithery support: Added `smithery.yaml` configuration for listing on [Smithery](https://smithery.ai)
- Smithery badge in README for easy discovery and installation
- `mcpName` field in package.json for npm ownership verification

## [7.0.0] - 2025-12-23

### Changed - BREAKING CHANGES

#### EmployeeSchema corrected to match actual Factorial API

The EmployeeSchema has been corrected to match the actual Factorial API response. This is a breaking change as some fields that were previously in the schema (but always null) have been removed:

- **Removed fields** (never existed in API): `team_ids`, `role`, `hired_on`, `start_date`
- **Added 30+ fields** that actually exist: `identifier`, `identifier_type`, `preferred_name`, `access_id`, address fields, banking fields, termination details, emergency contact, and more

**Note**: Team membership is stored on Team objects (`employee_ids` array), not on Employee objects. To get teams for an employee, query teams and filter by `employee_ids`.

#### list_employees output simplified

The `list_employees` tool output no longer includes `role`, `team_ids`, or `hired_on` fields. New fields available: `identifier`, `identifier_type`, `active`, `seniority_date`.

### Added

#### New Tool: search_employee_documents

Search documents by employee name and optional document name pattern:
- `employee_name`: Search for employees by name (partial match)
- `document_query`: Optional filter for document name (e.g., "resume", "certification")

Example: Find an employee's resume or count their certifications.

#### New Prompt: team-document-summary

Summarize documents across a team:
- Shows document counts by folder for each team member
- Identifies gaps in documentation
- Useful for compliance reviews

#### Folder name enrichment

`list_documents` and `get_employee_documents` now include `folder_name` alongside `folder_id` for better context.

### Fixed

- Removed broken `team_id` client-side filtering (team membership is on Team, not Employee)
- Tests updated to match corrected schema

## [4.0.0] - 2025-12-23

### Changed - BREAKING CHANGES

#### Response optimization for employee collection tools

**get_employee_documents**:
- **Breaking**: Now returns summary format (7 fields) instead of full document objects (13 fields)
- **Breaking**: Default `limit` reduced from 100 to 20 documents per page
- Summary format aligns with `list_documents` tool for consistency
- Returns: `id`, `name`, `folder_id`, `employee_id`, `author_id`, `mime_type`, `size_bytes`
- Excluded fields available via `get_document(id)`: `company_id`, `public`, `space`, `file_url`, `created_at`, `updated_at`
- Reduces typical response size by ~90% (from 73KB to 4.9KB for 20 documents)
- Fixes token overflow issue where responses exceeded LLM context limits

**get_employee_contracts**:
- **Breaking**: Now returns summary format (4 fields) instead of full contract objects (6 fields)
- **Breaking**: Added pagination support with default `limit` of 20 contracts per page
- Returns: `id`, `employee_id`, `job_title`, `effective_on`
- Excluded fields: `created_at`, `updated_at`
- Aligns with employee documents pattern for consistency across employee collection tools

**Migration Guide**:
- If you need full document details, call `get_document(id)` for specific documents
- If you need more than 20 items, set `limit` parameter explicitly:
  - `get_employee_documents({ employee_id: 123, limit: 50 })`
  - `get_employee_contracts({ employee_id: 123, limit: 50 })`
- Summary format includes all essential metadata for browsing/filtering
- Both tools now accept `page` and `limit` parameters for pagination control

## [3.1.0] - 2025-12-23

### Added

#### Codecov Integration
- Bundle Analysis via `@codecov/vite-plugin` to track bundle size over time
- Test Analytics with JUnit XML reporting to monitor test performance and identify flaky tests
- Enhanced CI workflow to upload both coverage and test results to Codecov

#### README Enhancements
- CI status badge showing build health
- Codecov coverage badge
- Bundle analysis badge
- TypeScript 5.x badge
- npm downloads badge

### Changed
- Updated from deprecated `codecov/test-results-action@v1` to `codecov-action@v5` with `report_type: test_results`
- Reorganized README badges for better visual flow

### Infrastructure
- Added `.gitignore` entry for `test-results/` directory
- Documented the Codecov integration
- Configured Vitest to output JUnit XML for test analytics

## [3.0.0] - 2025-12-22

### Added

#### Write Operations
- Employee write operations: create_employee, update_employee, terminate_employee
- Team write operations: create_team, update_team, delete_team
- Location write operations: create_location, update_location, delete_location
- Leave write operations: create_leave, update_leave, cancel_leave, approve_leave, reject_leave
- Shift write operations: create_shift, update_shift, delete_shift

#### New Categories - Projects (17 tools)
- list_projects, get_project, create_project, update_project, delete_project
- list_project_tasks, create_project_task, update_project_task, delete_project_task
- list_project_workers, assign_project_worker, remove_project_worker
- list_time_records, create_time_record, update_time_record, delete_time_record

#### New Categories - Training (14 tools)
- list_trainings, get_training, create_training, update_training, delete_training
- list_training_sessions, create_training_session, update_training_session, delete_training_session
- list_training_enrollments, get_training_enrollment, enroll_in_training, unenroll_from_training

#### New Categories - Work Areas (6 tools)
- list_work_areas, get_work_area, create_work_area, update_work_area
- archive_work_area, unarchive_work_area

#### New Categories - ATS/Recruiting (16 tools)
- list_job_postings, get_job_posting, create_job_posting, update_job_posting, delete_job_posting
- list_candidates, get_candidate, create_candidate, update_candidate, delete_candidate
- list_applications, get_application, create_application, update_application, delete_application
- advance_application, list_hiring_stages

#### New Categories - Payroll (6 tools, read-only)
- list_payroll_supplements, get_payroll_supplement
- list_tax_identifiers, get_tax_identifier
- list_family_situations, get_family_situation

#### Infrastructure
- Audit logging module for all write operations
- Write safety module with risk classification
- Confirmation token management for high-risk operations
- HTTP client extended with POST/PUT/PATCH/DELETE methods
- Idempotency key support for safe write retries
- New error types: ConflictError, UnprocessableEntityError, OperationCancelledError

#### Visibility
- llms.txt for LLM discoverability
- Enhanced package.json keywords for npm searchability
- Comprehensive README update with all 80+ tools

### Changed
- Bumped version to 3.0.0 (major feature release)
- Updated project philosophy from read-only to full CRUD with safety guardrails
- Payroll data now accessible (read-only) instead of being excluded
- Server version updated to 3.0.0 in MCP metadata

### Security
- High-risk operations clearly marked in descriptions
- Audit logging for compliance
- Payroll operations remain read-only

## [2.0.0] - 2025-12-22

### Added
- Developer tooling: ESLint, Prettier, Vitest
- CI/CD pipeline with GitHub Actions
- Contributing guidelines with AI-first development philosophy
- Comprehensive test suite with 85%+ coverage target
- Pre-commit hooks for code quality
- Configuration management system
- HTTP client with exponential backoff retry logic
- Runtime validation with Zod schemas
- In-memory caching layer with TTL
- Pagination support for all list operations
- Error handling improvements with structured error types
- Time off/leave management tools (5 new tools)
- Attendance and shifts tools (2 new tools)
- Documents tools - read-only access (4 new tools)
- Job catalog tools (3 new tools)
- MCP Resources: org chart, employee directory, time off policies, team detail, location directory (5 resources)
- MCP Prompts: onboarding, org analysis, time off reports (3 prompts)
- .env.example file for easier setup
- CHANGELOG.md for version tracking
- LICENSE file (MIT)
- CODE_OF_CONDUCT.md
- GitHub issue and PR templates
- VS Code debug configurations

### Changed
- Updated .gitignore with additional patterns
- Refactored API client to use new http-client with retry logic
- All list operations now return pagination metadata
- Updated README with comprehensive documentation
- Bumped version to 2.0.0 (major feature release)

### Fixed
- Client-side filtering performance improved with caching
- Better error messages with user-friendly guidance
- Rate limiting handling with retry logic

## [1.1.0] - 2024-12-22

### Added
- More employee fields in responses

### Fixed
- Bug fixes and API endpoint compatibility

## [1.0.0] - 2024-12-22

### Added
- Initial release
- Employee tools: list, get, search
- Team tools: list, get
- Location tools: list, get
- Contract tools: get employee contracts
- Flexible .env file loading
- Privacy-focused design (no payroll data)
- Read-only access to FactorialHR API
- MCP server implementation
- TypeScript support with strict mode
- Comprehensive README with setup instructions

[8.1.1]: https://github.com/t4dhg/mcp-factorial/compare/v8.1.0...v8.1.1
[8.1.0]: https://github.com/t4dhg/mcp-factorial/compare/v8.0.0...v8.1.0
[8.0.0]: https://github.com/t4dhg/mcp-factorial/compare/v7.3.0...v8.0.0
[7.3.0]: https://github.com/t4dhg/mcp-factorial/compare/v7.2.0...v7.3.0
[7.2.0]: https://github.com/t4dhg/mcp-factorial/compare/v7.1.0...v7.2.0
[7.1.0]: https://github.com/t4dhg/mcp-factorial/compare/v7.0.1...v7.1.0
[7.0.1]: https://github.com/t4dhg/mcp-factorial/compare/v7.0.0...v7.0.1
[7.0.0]: https://github.com/t4dhg/mcp-factorial/compare/v4.0.0...v7.0.0
[4.0.0]: https://github.com/t4dhg/mcp-factorial/compare/v3.1.0...v4.0.0
[3.1.0]: https://github.com/t4dhg/mcp-factorial/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/t4dhg/mcp-factorial/compare/v2.0.0...v3.0.0
[2.0.0]: https://github.com/t4dhg/mcp-factorial/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/t4dhg/mcp-factorial/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/t4dhg/mcp-factorial/releases/tag/v1.0.0
