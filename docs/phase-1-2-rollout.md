# AI Study Companion | Phase 1 and 2 rollout

The source changes and migration are a matched release. The application depends on new server-only RPCs. The migration removes direct question access and profile role writes. Deploy during a maintenance window because older routes will fail with the new permissions.

## Before production

1. Compare migration history in the target environment with the checkout. Apply missing migrations in order to an isolated staging database first. Run scripts/learning-preflight.sql as a trusted operator. Review every admin assignment against your authorized list and investigate mismatched owners, empty attempts and unlinked questions. The report estimates historical mastery from surviving scores. It does not certify those scores or rewrite records.
2. Back up the database, Auth and material objects separately. Keep an encrypted daily off-site copy with seven daily and four weekly restore points. Use the Supabase CLI database dump for roles, schema and data with the project's private connection configuration. Include auth.users and auth.identities in the protected data export and verify they are present. Copy the private materials bucket separately using authenticated storage tooling. A SQL dump alone cannot restore files. Keep secrets and backups outside this repository and out of Actions logs. Test restoration to an isolated project, compare row counts, sign in as a test learner, download a fixture and verify its checksum. No backup job is installed by this change.
3. Run npm ci --prefix tests/postgres and node tests/postgres/check.mjs from the repository root. This uses disposable PostgreSQL with pgvector and small Auth and Storage schema fixtures. It never opens a hosted database. Also run npm test, npm run type-check and npm run build -- --webpack. Validate the default deployment builder in staging.
4. Pause new submissions, finish outstanding workers, apply supabase/migrations/20261223000100_protect_learning.sql and release the matching app together. Refresh the PostgREST schema cache if needed. Configure the exact /callback URL for each environment in Supabase Auth. Keep the service key server-side. Confirm Inngest has production signing and event keys, sync the endpoint and verify both scheduled jobs are registered. Keep the existing private health monitor unchanged.

## Acceptance checks

- Two test learners and an admin should see only permitted data. Test profile display edits, denials of role changes, question keys and direct grading writes, signed uploads, email confirmation, expired links and recovery.
- Open two browser sessions on the last question. Simultaneous submissions must result in one success and one conflict. Verify one mastery increment, correct score, one mistake per incorrect answer and one completion event. Repeat the event. Neither mastery nor mistakes should change.
- Use four completed attempts and an unfinished one. Verify the last three completed scores in tutor context. Try a stale material link and a conversation from a different project. Verify the chosen subject in each quiz and the newest ten messages in long conversations.
- Check recommendation history after a repeated mistake and after a later improvement. Inspect followup_pending on assessments after worker retries. It clears after dispatch of follow-up events. Monitor the downstream jobs separately for errors.
- Delete a test space with a document while storage is unavailable. Database deletion should commit and queue the path. Verify a later cleanup run removes only unreferenced objects and sets removed_at. Retired paths cannot be reused. Review failed paths rather than manually deleting unverified objects.
- Confirm no unexpected billable usage. The two Inngest schedules run every 15 minutes and consume plan capacity. Initial per-user limits per database clock hour are 60 tutor calls including greetings, 12 quiz generations, 100 answers, 20 signed upload requests and 12 growth summaries. Quiz requests accept 1–10 questions and answers up to 8,000 characters. These defaults are adjustable in the migration and route validation.

## Recovery

Keep maintenance mode active on a failed rollout. Stop workers and preserve new writes before attempting recovery. Prefer a forward correction. If restoration is necessary, recover the paired database and object snapshots in isolation, verify permissions and data, and switch the app and workers together. Do not restore the old broad grants on a publicly reachable instance. Historical duplicate mastery, old chunk duplicates, prior admin grants and orphaned files need operator review before any data repair.

