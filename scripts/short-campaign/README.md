# Check short video connections

After updating a channel's credentials, verify the destination before approving posts. The connection check reads provider information and saves the result for each channel in Admin. It leaves the posting switch, approvals and delivery queue unchanged.

## Run a check

1. Open [Short video campaigns](https://github.com/killjoy00/mtg-ev-analyzer/actions/workflows/short-campaigns.yml) in GitHub Actions.
2. Select **Run workflow** on `main`. Leave **Process approved due deliveries and collect results** unchecked.
3. Start the run and wait for the **process** job to finish.

A push to `main` that changes this directory or the [workflow file](../../.github/workflows/short-campaigns.yml) also runs the connection check. For a new check, start a fresh run. The job skips reruns of earlier attempts.

## Verify the result

In **Admin → Publishing → Comedy shorts**, choose a specific **Channel** and select **Refresh**. Check the timestamp as well as the status. Refresh reads the latest saved results.

- **Connection checked** means the channel passed its latest connection check. Publishing and delivery confirmation are separate steps.
- **Connection needs attention** means the channel failed its check. Verify its credentials and intended destination privately before checking again.
- If the timestamp has not advanced, check whether the workflow ran on the current `main` commit and whether the job finished.

A successful workflow can record a failed channel check. For Facebook, the check matches the Page identity returned by the Page token to the configured Page ID. Instagram has a separate check for a linked professional account.

Keep credentials, account identifiers and private results out of issues, pull requests and logs.

## Automatic scheduling

Use the dedicated Neon schedule `pack1-short-dispatch` on `pack1growth` at `/internal/short-dispatch` every five minutes (`*/5 * * * *` UTC). Enable it separately after the protected backend release. Leave the Daily triggers unchanged.

The scheduler checks the private queue for work. For an enabled campaign with approved future posts it also requests a connection check at startup and every six hours. The publisher accepts each reservation once, for its original mode, on the current main revision. A check cannot deliver a post. The owner can stop a campaign in Admin and resume only future posts. Disabled imports cannot be started this way.

Leave the scheduler timestamp empty on manual runs. The legacy manual and GitHub cron delivery paths still require an explicit repository opt-in. The dedicated schedule uses its own server reservation. An explicit repository stop blocks that path too.

A scheduler check-in confirms contact with the publisher. Review connection status and actual publication receipts separately. To suspend all scheduled processing, disable the dedicated trigger and leave the legacy delivery paths off.
