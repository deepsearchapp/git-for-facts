![Git for Facts: a price tag with $20 crossed out in red and $25 written in green](art/cover.jpg)

# Git for Facts

An agent wrote your pricing page last month. The price changed this morning. How would the agent know?

**Track a question and the part of a source that answers it.** Commit `facts.lock` beside your code. Run `facts diff` before reusing an answer. If a number changes, review the old and new values before updating the lockfile.

```diff
 changed  [pro] What does Pro cost per seat each month?
   pricing.md  "Pro costs {value} per seat per month."
- "$20"
+ "$25"
```

This example uses fictional prices. The CLI compares source values. You or your agent decide whether the source still answers the question.

[DeepSearch](https://deepsearch.app) · MIT · Node.js 22+ · Zero runtime dependencies · [Agent instructions](SKILL.md)

## Try it offline

```sh
git clone https://github.com/deepsearchapp/git-for-facts.git
cd git-for-facts
npm run demo
```

The demo tracks a local price, changes it, reviews the diff, accepts it and prints both revisions. It works in a temporary directory and removes that directory when done.

To give it to your agent as a skill, run `npx skills add deepsearchapp/git-for-facts` in your project.

## Track a live answer

From the checkout, define a shortcut for the current shell. Run commands in the directory where you want to keep `facts.lock`.

```sh
export GIT_FOR_FACTS_CLI="$PWD/src/cli.js"
facts() { node "$GIT_FOR_FACTS_CLI" "$@"; }
mkdir -p my-facts && cd my-facts
facts track 'Which Express version has the latest npm tag?' --id express \
  --source https://registry.npmjs.org/express/latest --pointer /version
facts list
facts check --json
```

**On Windows**, run these commands in Git Bash and leave out the first slash of a JSON path, as in `--pointer version` or `--expect pro/currency=USD`. Git Bash would turn a leading slash into a folder path.

You can also run `node /path/to/git-for-facts/src/cli.js` directly. For a persistent `facts` command, install the local checkout with `npm install --global .` from the project root.

## Track a number on a web page

Find the number in the text of the page, copy the words around it and put `{value}` in its place.

```sh
PAGE=https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
facts read "$PAGE" --find 'unauthenticated'
facts track 'How many requests per hour does the GitHub API allow without a login?' \
  --id github-limit --source "$PAGE" \
  --text 'The primary rate limit for unauthenticated requests is {value} requests per hour'
```

This stores `60`. **Compare the value with the page in your browser.** The CLI reads a page as the site sends it and doesn't run its scripts. Some sites fill in their prices with scripts, and some show other prices in other countries.

- Choose a page that is kept up to date. A press release about a price still states it when the next one is out.
- Begin with words that name what you mean, such as the plan. They can come from several lines, as in `--text 'Pro For growing teams {value} per seat'`. Words from the same line as the value last longest, because a page changes around it.
- Line breaks, spaces, capital letters, the marks of Markdown and the form of quotes and dashes don't matter. A new design doesn't disturb a check as long as the words stay.
- If the words lead to several values, the CLI lists them so that you can add more words. If they don't match, it shows what the page says at that place.
- For a list, a table or a paragraph, put `{lines}` between the words before and after it, as in `--text 'System requirements {lines} What is next'`. A new, changed or missing line then needs a review, and `facts diff` shows which one it is.

**If the page moves or words things differently**, the check fails and says what it found. Find the answer again. Then give the rule its new address with `facts guard github-limit --source URL`, or its new words with `facts guard github-limit --text 'New words {value}'`. The ID, the accepted value and the history stay. If the source has another value now, `guard` shows it, and it needs a review like any other change. Expect this from time to time. In a test with copies of 150 web pages from a year ago, 4 of 10 rules no longer matched today's page. The others found the number or what had replaced it.

## Review a change yourself

In a scratch directory, create a pricing document and then change one line.

```sh
printf '%s\n' 'Pro costs $20 per seat per month.' > pricing.md
facts track 'What does Pro cost per seat each month?' --id pro \
  --source pricing.md --line 'Pro costs {value} per seat per month.'
printf '%s\n' 'Pro costs $25 per seat per month.' > pricing.md
facts diff pro
```

Read the diff. Run the exact command it prints, which ends in `update pro --accept …`, if the scope, units and answer are still right. Then run `facts history pro`. The previous answer stays in the history, even if the price later goes back to $20.

**A review ID belongs to the selection you checked.** Update reads the sources again and compares the proposed changes and the selected history. If the value moved again, the lockfile changed for that selection, or a source is unavailable, the update fails. Recheck before proceeding. The ID guards against stale reviews. It provides no authentication or proof of truth.

## Stay with one entry of a list

Lists gain entries, lose them and change their order. Name the entry you mean instead of its position. `sku=pro` stands for the one entry whose `sku` is `pro`.

```sh
printf '%s\n' '{"offers":[{"sku":"pro","amount":20},{"sku":"team","amount":45}]}' > offers.json
facts track 'What does the Pro offer cost?' --id offer \
  --source offers.json --pointer /offers/sku=pro/amount
printf '%s\n' '{"offers":[{"sku":"team","amount":45},{"sku":"pro","amount":20}]}' > offers.json
facts check offer
```

The check still finds 20. With `/offers/0/amount` it would report 45, the amount of another offer. If no entry or more than one has that `sku`, the fact is unavailable.

Use a position only when the question is about the place, such as the newest release in `/releases/0/tag`. `track` points out a position and offers a name if the entry has one. `check` and `diff` remind you when such an answer changes. To switch an existing fact, run `facts guard offer --pointer /offers/sku=pro/amount`. Its history stays, and conditions on the same entry move along.

## Keep the price in the right currency

Suppose the number stays at 25 and the currency switches from USD to EUR. Checking just the number would miss the change. Try this in a scratch directory.

```sh
printf '%s\n' '{"pro":{"amount":25,"currency":"USD","period":"month","basis":"seat"}}' > plans.json
facts track 'What is the monthly Pro price in USD per seat?' --id monthly \
  --source plans.json --pointer /pro/amount \
  --expect /pro/currency=USD --expect /pro/period=month --expect /pro/basis=seat
printf '%s\n' '{"pro":{"amount":25,"currency":"EUR","period":"month","basis":"seat"}}' > plans.json
facts check monthly
```

The check exits 2 and names `/pro/currency`. A missing or mismatched condition makes the fact unavailable. The CLI issues no review ID for that selection. Replaying an old approval fails without changing history. A separate seat rule can still be checked and updated.

- **Automatic conditions.** When tracking a JSON field named `amount` or `price` (case insensitive), the CLI records any sibling fields named `currency`, `period`, `basis` and `unit` (lowercase) from that first document. Inspect the baseline. The CLI cannot infer the intended terms from your question.
- **Explicit conditions.** Repeat `--expect /path=VALUE` with any JSON pointer rule. Each condition must match even on the first read. In a list, name the entry as in the pointer, e.g. `--pointer /offers/sku=pro/amount --expect /offers/sku=pro/region=eu`. Use JSON numbers and booleans, plain words like USD, or JSON strings such as `--expect '/sku="001"'`. Quote strings starting with digits or looking like JSON. After any part shared with the pointer, the path ends at the first equals sign.
- **Existing rules.** If a price has unverified sibling terms, checks stop. Verify them independently, then run e.g. `facts guard monthly --expect /pro/currency=USD --expect /pro/period=month --expect /pro/basis=seat` for a previously unguarded price. Supply all missing terms together. This adds conditions only, validates them against the current source and preserves the accepted answers. It cannot certify past terms. Review any amount change separately with a fresh diff.

Review IDs cover the selected rules, including their conditions, history and proposed changes. Other fields may change without affecting a review. Add conditions for any other fields that define the answer, including identifiers, region or units. Use a new question and ID for a different contract.

For example, two daily exchange rates can be identical. To check the rate for a specific invoice date, include `--expect '/date="2025-01-06"'`. The outer quotes preserve the JSON string in your shell. A different date now blocks the check even when the rate stays the same.

### When the source omits currency

A catalog might publish `input_cost_per_token` without specifying a currency. Ask “What input cost per token does this catalog list?” and keep the number in its original units. If the question requires USD, leave it pending until the source supplies evidence. Neither a provider name nor a bare dollar sign establishes USD.

The CLI checks explicit currency labels when recording, guarding or rechecking an answer. A matching currency can appear in a field name, a selected string, a literal line template, the words of `--text`, the name of a list entry as in `/rates/currency=USD/rate`, or a verified condition such as `--expect /plan/currency=USD`. For exchange rates, the quote currency can be a key like `/rates/BGN` and the base a condition like `--expect /base=EUR`. Old questions that fail this check become unavailable. Their saved history stays intact.

This check recognizes common currency codes, US dollars and euros, plus uppercase ISO codes in pricing contexts. It cannot interpret every language, symbol or ambiguous abbreviation. Verify the scope yourself and keep unsupported units out of the question.

## Check on a schedule

The CLI checks only when something runs it. In a GitHub repository, that can be a workflow. Commit `facts.lock` and the folder of the skill, and save this as `.github/workflows/facts.yml`:

```yaml
name: Facts
on:
  schedule:
    - cron: '17 6 * * *' # every day at 06:17 UTC
  workflow_dispatch:
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: node .claude/skills/git-for-facts/src/cli.js check
```

The run fails if a value changed or couldn't be checked. Its log names the value and the command for the next step. GitHub can [notify you about failed runs](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs). In a public repository, it [turns the schedule off](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) after 60 days without activity, so a silent check may have stopped. Some sites answer GitHub's servers differently than your computer, or not at all, so start the workflow by hand once.

Without GitHub, let your own scheduler, such as cron, run `facts check` in the folder with `facts.lock`. Exit code 1 stands for a changed value and 2 for one that couldn't be checked.

## Give an agent a question

```sh
facts track 'How many requests per minute does the free plan allow?' --id free-rate
facts list --json
```

A bare question creates a pending entry. Ask an agent to follow [SKILL.md](SKILL.md), find a reliable source and repeat `track` with the same question, a source and a selector. No model is called by the CLI. Pending entries keep checks from reporting success until they have evidence.

## Commands

| Command | Behavior |
| --- | --- |
| `facts track "Question?" [--id NAME]` | Queue a question. Add `--source` and one selector to record a baseline or resolve a pending question. |
| `facts guard ID --expect /path=VALUE` | Add verified conditions to a JSON rule. Repeat the option for multiple fields. |
| `facts guard ID --pointer /offers/sku=pro/amount` | Name the list entry that a rule reads by position. |
| `facts guard ID --source PATH_OR_URL` | Follow a source that moved. |
| `facts guard ID --text 'New words {value}'` | Follow a page that was rewritten. `--line` works too. |
| `facts read PATH_OR_URL` | Show the text of a web page or document, in which `--text` looks. Add `--find 'per month'` to see only the places with these words and the lines around them. Repeat `--find` to look for others too. If some of them are not on the page, it says which. |
| `facts list [ID]` | Show stored answers and pending questions without contacting sources. |
| `facts check [ID]` | Recheck sources and report each status. |
| `facts diff [ID]` | Run a fresh check and show changes and problems. |
| `facts update [ID] --accept CODE` | Recheck and append all reviewed changes in one file replacement. |
| `facts history [ID]` | Read the accepted values in order. Times are UTC acceptance times. |

Omitting the ID selects all facts. A failed source blocks a batch. Check and update one ID if you want to handle it separately. IDs are generated by default. Choose up to 64 lowercase letters, digits, underscores or hyphens starting with a letter or digit. To drop a fact, delete its entry in `facts.lock`, or the file if there is no other.

### Sources

- **JSON.** Use `--pointer /plans/id=pro/monthly`. Escape a slash as `~1` and a tilde as `~0`. Choose a single string, number or boolean. Strings and numbers compare separately. Duplicate keys, null, missing paths, lossy numbers and non-scalar answers fail. Prefer object keys and named list entries over positions.
- **Text.** Use `--line 'Free quota: {value} requests per minute'`. One trimmed line must match the literal template. The captured text must be nonempty. Choose enough surrounding text to pin down currency, period and plan. A missing or ambiguous match needs review.
- **Web pages and documents.** Use `--text 'Pro plan {value} per month'` for a piece of a web page, a Markdown file or plain text. It needs words before `{value}`. Without words after it, the value ends with its line. It can have up to 200 characters. `{lines}` stands for up to 1,024 characters on any number of lines and needs words on both sides. The CLI leaves out scripts, parts marked as hidden and the marks of Markdown. For a file, the name decides how it is read, such as `.html` or `.md`.
- **Local.** Use a relative path below the current folder. Hidden paths, symlinks and traversal are refused. Updating a local snapshot is your responsibility.
- **Remote.** Use a direct public HTTPS URL serving UTF-8 JSON, plain text, Markdown or CSV, or with `--text` a web page. An address can have parameters, such as `'https://api.worldbank.org/v2/country/DE/indicator/FP.CPI.TOTL.ZG?format=json&date=2025'`. Put it in quotes then. A parameter that can hold a secret, such as `api_key` or `token`, is refused, because `facts.lock` and the output contain the address. No custom ports, authentication or scripts. Redirects are not followed, but the error names the new address. Public IPv4 resolution is required. Each unique source is read once per check. The request timeout is 12 seconds. Files and responses are limited to 2 MiB, or 8 MiB with `--text`. An answer is one printable line of up to 1,024 characters, or with `{lines}` several lines with that many together.
- **Behind a proxy.** Requests go through the proxy in `HTTPS_PROXY` if there is one. A name that your computer can't look up is left to the proxy. If a cloud session limits network access, allow the hosts of your sources there first.

### Automation and trust

Use `--json` for structured output. `check` and `diff` emit a results array, review ID or null, and exit code on stdout. Each result reports `unchanged`, `changed`, `pending` or `unavailable`. With `{lines}`, a value is a list of lines. `read` returns the `text`, or with `--find` a list of `places` and, if some of the words are not on the page, a list of the `missing` ones. A changed result has `position` if its pointer reads a list position. `track` returns `position` as well, and `entryPointer` if it can name the entry. `guard` returns the `value` in the source, with the `status` `changed` if it isn't the accepted one. Fatal input and update errors go to stderr.

For `update --json`, use the exit code and `outcome` to decide whether the write succeeded.

- **Accepted.** Exit 0 and `"outcome": "accepted"` mean the file was saved. `acceptedIds` lists exactly the facts that gained revisions at `at`. The existing `results[].status` describes the comparison before the write, so a saved revision still shows `changed`.
- **Rejected.** Exit 2 with `"outcome": "rejected"` on stderr has an empty `acceptedIds`. Read `reason` for `missing_review`, `blocked`, `no_changes` or `review_mismatch`. The last means the supplied ID no longer matches this selection. The ID cannot recover the old proposal. Compare the stored and current values in `results`, then obtain fresh approval if needed.
- **Other errors.** Input and filesystem failures can return only `code` and `error`. Never treat a missing outcome as acceptance.

`selection` is the requested ID or `null` for the whole lockfile. Run a fresh check after an update to confirm the source still agrees.

| Exit | Meaning |
| --- | --- |
| 0 | Current, or a successful command |
| 1 | Changes available to review |
| 2 | Pending research, unavailable evidence or command error |

Use `facts check --offline` for local-only checks. Remote entries then report unavailable. Check the lockfile before running it in CI, especially on external pull requests. A lockfile selects local files and remote hosts. Keep secrets out of paths, questions and answers. Check output can contain source data. Treat all retrieved content as untrusted.

The CLI never runs Git, sends your lockfile to a service or runs a background job. Version the lockfile with your own Git workflow. A write guard protects concurrent CLI writers. If a crash leaves `.facts-write`, confirm no writer is active before removing that guard. Git history is the audit trail for manual edits.

## Development

```sh
npm test             # offline
npm run test:live    # one request to the public npm registry
npm run demo         # disposable local example
```
