# Migrating Supabase data into Convex

Prerequisites: every Supabase user has signed up in Clerk with the same email
(dev instance for the dev deployment, prod instance for prod). The Convex
deployment has SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set.
Both modes check these settings before fetching data. A
`MigrationConfigurationError` lists the missing or blank variable names.

Set up the dev deployment:

    bunx convex env set SUPABASE_URL ...
    bunx convex env set SUPABASE_SERVICE_ROLE_KEY ...
    bunx convex dev --once

Dry run (reads everything, writes nothing, prints counts and unmatched users):

    bunx convex run migration:run '{"apply": false, "skipUnmatched": false}'

Apply:

    bunx convex run migration:run '{"apply": true, "skipUnmatched": false}'

Production:

    bunx convex env set SUPABASE_URL ... --prod
    bunx convex env set SUPABASE_SERVICE_ROLE_KEY ... --prod
    bunx convex run migration:run '{"apply": true, "skipUnmatched": false}' --prod

The summary reports `read`/`written` for `users` (as `read`/`linked`, plus
`unmatched` emails), `recipes`, `groups`, `groupMembers`, `mealPlans`,
`templates`, `issueMembers`, `shoppingItems`, `groceryItems`,
`checkedIngredients` and `issueReports`, plus `images` as `copied`/`failed`.
Both modes log progress after every 25 eligible recipes.

- `mealPlans.skipped` counts duplicates in Convex or earlier in the source.
  The duplicate key is the user, date, meal type and recipe. Position and the
  leftover flag do not change the key.
- `templates.droppedEntries` counts references to missing recipes, including
  repeated references. The template still imports when all its slots become
  empty. Legacy string slots become one entry and retain their leftover flag.
- `shoppingItems` and `groceryItems` report `skippedBlank` for missing, non-string
  and whitespace-only text. `truncated` counts trimmed text shortened to fit the
  500 UTF-16 code unit limit. Truncation preserves complete Unicode code points
  but can split a multi-code-point grapheme cluster, such as a combined emoji.
  Both modes count corrections for linked users, including reruns when the
  user already has list rows. `read` includes all source rows.

If `images.failed` contains errors, fix the cause and re-run. Images are retried
for recipes that have no stored file. In dry run, `images.copied` counts images
that would be copied. Apply counts an image after the recipe references it.
If the recipe upsert throws, the action tries to delete the newly uploaded file
if no recipe references it. The original error still stops the run, and any
cleanup error is logged separately.

Re-running is safe. Recipes, groups, templates and issue reports are upserted
by legacy ID. Group memberships, meal plans and issue memberships use their
Convex references to detect duplicates. Shopping
items, grocery items and checked ingredients have no such key, so they are
imported per user, all at once: the first run imports a user's rows and later
runs see rows already there and leave them alone. Their `written` count is
therefore the number of rows inserted in apply mode (0 on a re-run) and the
number of eligible rows in a dry run. For shopping and grocery rows, dry run
counts eligible rows after text cleanup. A user whose list rows need re-importing
must have that table emptied for them first.

User display names come from the Supabase `profiles` table and overwrite the
name Clerk supplied.

Afterwards remove the two Supabase env vars from the deployment:

    bunx convex env remove SUPABASE_URL
    bunx convex env remove SUPABASE_SERVICE_ROLE_KEY
