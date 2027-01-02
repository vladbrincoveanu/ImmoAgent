# Dashboard on the VPS

The site runs beside its database as two systemd slots, `immo-web@1` and
`immo-web@2`. Only one serves visitors. An update starts the other one, waits
until it answers and reads the database, then moves visitors over. The first
stops five minutes later, when its live listing streams have ended.

```text
visitor -> HAProxy :443 -- names immo-wien.xyz --> Caddy :8443 -> slot 1 or 2
GitHub jobs ------^      -- anything else -------> database route, client certificate required
```

`immo-db-tls` already owned port 443. It now reads the site name in the TLS
greeting and passes visitors on without opening their connection. Caddy gets
the certificate over port 443 and sets the visitor's address, which the rate
limits trust. Each slot is a temporary user without access to homes, private
networks or the files of other services. Its memory limit is 1.5 GB, and it is
stopped before the database when memory runs out.

GitHub builds each release without secrets. A timer on the VPS looks for the
newest successful build of `main` every five minutes, compares the download
with GitHub's digest and switches. A release that fails its check is not
tried again. Anyone who can push to `main` can change the site, as on Vercel.

On GitHub this replaces Vercel. The check **VPS release** on a pull request
builds the dashboard and installs it on a disposable machine. After the merge,
**Dashboard live on the VPS** records a `Production` deployment, which succeeds once
<https://immo-wien.xyz/revision.txt> shows the merged commit. It fails after 15
minutes, also while the domain does not point here yet. The VPS itself never runs
code from a pull request: the repository is public and the database lives there.

## Install

1. Wait for **Dashboard release for the VPS** to succeed on `main`.
2. As root, from a private directory. Never run a user-writable checkout as root.

   ```sh
   commit=<full SHA>
   cd "$(mktemp -d -p /root)"
   curl -fsSL "https://codeload.github.com/vladbrincoveanu/ImmoAgent/tar.gz/$commit" |
     tar -xz --strip-components=1 --wildcards '*/deploy/vps/web'
   python3 -IB deploy/vps/web/web.py install
   ```

   It asks for the name and address in the legal notice. The database
   connection comes from `/etc/immo-mongod`. Sharing port 443 restarts the
   database gateway once, which drops the connections of running GitHub jobs
   for about a second. If the database route does not come back, the old
   configuration returns by itself. Running the command again is safe.
3. At the domain's DNS provider, replace all records for `immo-wien.xyz` with one
   A record to `95.216.219.187`, and `www` with a CNAME to `immo-wien.xyz`.
   Within five minutes of that change the timer starts Caddy, which gets the
   certificate. Visitors whose network still remembers the old address follow
   when that record expires.
4. Open TCP 80 at the server provider, if its firewall blocks it. It only
   sends `http://` links to `https://`.

5. In Vercel, disconnect the project from GitHub under **Settings, Git**. This
   ends its failing status on pull requests and deployments of old `preview/` branches.

`cat /run/immo-web.status` shows the last step.

## Settings

Values live in `/etc/immo-web/env`, readable by root only. This asks for them
without showing them and restarts the site without downtime:

```sh
python3 -IB /opt/immo-web/web.py set GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET
```

Without a setting, its feature stays off. Vercel does not return values marked
sensitive, so they have to come from their source.

| Feature | Settings | Source |
|---|---|---|
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud console |
| Pro checkout | `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, `MCP_DELIVERY_SECRET`, `MCP_MAIL_QUEUE_KEY` | Stripe. The last two must equal the old values, or keys already sold and queued mail stop working |
| Administrator access | `ADMIN_PASSWORD` | Choose a new one |
| Optional analytics | `POSTHOG_PROJECT_TOKEN` | PostHog |
| Price emails for favourites | `FAVOURITE_MAIL` | The value `1`. Turn on the mail job first, as below |

Price emails for favourites need Google sign-in and a worker release that
includes them. The mail job already runs every minute and uses the existing
mailbox. Turn the job on first, so the site never offers an email that nobody
sends:

```sh
kubectl -n immo-coop create configmap settings --from-literal=FAVOURITE_MAIL=1
python3 -IB /opt/immo-web/web.py set FAVOURITE_MAIL
```

To stop, delete the ConfigMap. The next run of the job sends nothing.

## Operate

```sh
systemctl status 'immo-web@*' immo-caddy immo-db-tls --no-pager
journalctl -u 'immo-web@*' -n 50
python3 -IB /opt/immo-web/web.py rollback
python3 -IB /opt/immo-web/web.py uninstall
```

`rollback` returns to the previous release and waits for the next one on
`main`. `uninstall` gives port 443 back to the database alone. Updates do not
change these scripts, units or proxies. For that, run the install again.

Vercel Web Analytics works only on Vercel, so VPS builds leave it out.
