# Runbook

## Test with a real GitHub App

GitHub needs a public address to send webhooks to. [smee.io](https://smee.io) provides one and passes
the webhooks to this PC. GitHub's documentation suggests it for development.

1. Open <https://smee.io/new> once and keep the address it gives you. It does not change.
2. Set it as the webhook URL in the GitHub App's settings.
3. Start ReviewPilot with `pnpm dev`.
4. In another terminal, start the forwarder:

   ```sh
   pnpm dlx smee-client@5.0.0 --url <your smee.io address> --target http://127.0.0.1:3001/webhooks/github
   ```

Two things to know:

- **Anyone with the address can read the webhooks.** Use it only with public test repositories, never
  commit it, and never use it in production.
- **smee.io always answers GitHub with 200.** The real result is in the API's logs, not on GitHub's page.

### Settings for a new App

| Setting        | Value                                                          |
| -------------- | -------------------------------------------------------------- |
| Webhook secret | `GITHUB_WEBHOOK_SECRET` from `.env`                            |
| Permissions    | Contents: read. Pull requests: read and write. Metadata: read. |
| Events         | None in Phase 1. Installation events are always sent.          |
| Installable on | Only this account                                              |

## A webhook failed

In the App's settings, open **Advanced** and then **Recent Deliveries**. When testing through smee.io, look
at the API's logs instead.

| Response    | Meaning                                                  | What to do                                            |
| ----------- | -------------------------------------------------------- | ----------------------------------------------------- |
| 200         | Already processed                                        | Nothing                                               |
| 202         | Processed. `unknown_installation` means nothing changed. | If unexpected, reinstall the App                      |
| 204         | An event ReviewPilot does not use                        | Nothing                                               |
| 400         | Content ReviewPilot did not expect                       | Find the delivery ID in the logs; fix, then redeliver |
| 401         | Wrong signature                                          | Compare the secret in `.env` and in the App           |
| 413         | Larger than 5 MB                                         | Raise the limit in `routes/webhooks.ts`               |
| 503         | The database failed and nothing was saved                | Check `/ready`, then redeliver                        |
| No response | The API was down                                         | Start it, then redeliver                              |

**GitHub does not retry by itself.** Use **Redeliver** within 3 days. It is always safe: a delivery that
already succeeded is recognised and changes nothing.

## Change the webhook secret

1. Generate one: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. Put it in `.env` and in the App's settings, then restart the API.
3. Redeliver anything that failed with 401 in between.

Do this at once if the secret was ever shared, for example in a chat or a screenshot.

## Docker Desktop does not start on Windows

If Docker's error mentions `docker-secrets-engine\engine.sock`, a socket file was left behind when Docker
stopped suddenly. **Do not choose "Reset to factory defaults"**: it deletes the data of every project.
Quit Docker Desktop, rename the folder `%LOCALAPPDATA%\docker-secrets-engine`, and start Docker again. It
creates a new folder.
