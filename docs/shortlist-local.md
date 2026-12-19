# Vienna co-op shortlists in the dashboard

The local pilot lives in the existing Next.js app. For the demo profile open [Check my budget](http://127.0.0.1:3109/shortlist) directly or follow the link from [Co-op](http://127.0.0.1:3109/coop). The demo profile is tied to a browser cookie. For Google sign-in use the separate launch mode below.

## Try it

1. Leave the defaults at 1220, two rooms, €1,000 rent and €10,000 contribution. Select **Preview for free**. Open the first three distinct homes directly, including itemised costs and provider links. Copy them into any chat, or start with the local Claude connector below. No sign-in is needed.
2. To test a larger search, choose all Vienna, €3,000 rent and €50,000 contribution. With more than three matches, select **Review one-time purchase**, then **Continue with test profile**. After sign-in, save the search for free or review the purchase. Signing in never starts a payment.
3. **Continue to Stripe** rechecks the shortlist. The launcher accepts only the ImmoScouter sandbox. Check the Sandbox label and €4.99 total. Use [Stripe test data](https://docs.stripe.com/testing) only. **My shortlists** lets you resume or cancel an incomplete checkout.
4. After payment, reopen the saved comparison, follow provider links or copy it to a chat. A search containing only homes already unlocked opens the matching saved results at no charge. When you started in Claude, **Share with Claude** grants the original connector access for up to ten minutes, bounded by the preview lifetime. Stop sharing or sign out to block future reads. Anything already copied into a conversation remains there.

The preview expires after 30 minutes. The review lasts up to ten minutes. An active Pro membership unlocks the result at €0. The regular Pro subscription, alerts and authenticated MCP tools use their existing routes. With three or fewer confirmed homes, every match is free. A failed provider check or an unverified total move-in budget also disables checkout.

## Start the local app

Run commands from `dashboard/`. Use the dedicated single-node MongoDB replica set named `shortlist` on `127.0.0.1:27139`. The app uses transactions. The Stripe CLI must already be signed in to the ImmoScouter sandbox. The launcher verifies test mode, forwards signed Checkout events and holds the signing secret in memory.

For a new local database with MongoDB installed, start the server in a separate terminal.

```sh
mkdir -p ../scratchpad/shortlist/db
mongod --dbpath ../scratchpad/shortlist/db --port 27139 --bind_ip 127.0.0.1 --replSet shortlist --oplogSize 128
```

Initialize a new replica set once. Skip this command for the existing database.

```sh
node --input-type=module -e "import {MongoClient} from 'mongodb';const m=new MongoClient('mongodb://127.0.0.1:27139/?directConnection=true');await m.db('admin').command({replSetInitiate:{_id:'shortlist',members:[{_id:0,host:'127.0.0.1:27139'}]}});await m.close()"
```

### Refresh listings

Collect both sources from Immo-Wien’s `search_coops` with `min_rooms=2` and `limit=20`. Follow `next_offset` through the last page for `builder` and `private_transfer`. Save an array of the result pages or unique listing IDs outside version control.

```sh
node scripts/shortlist-load.mjs ../scratchpad/shortlist/ids.json
npm run shortlist:local
```

The loader reads public Immo-Wien detail pages for the supplied IDs. It refreshes the isolated database in a single transaction. A new search export is required to discover new ads. The app fetches supported providers again at preview and approval. It counts individual units with confirmed rent and contribution, excludes known reservations and leaves out unverifiable ads, including private transfers. The free preview covers the three lowest verified advertised rents. A single purchase adds all remaining homes from the same search. A check cannot guarantee availability or complete move-in costs.

### Use a real Google account

1. Use a separate **Web application** client in [Google Auth Platform](https://console.cloud.google.com/auth/clients). Register `http://localhost:3110/api/auth/google` as an authorized redirect URI. Keep the hostname and port exact.
2. Provide `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SITE_OPERATOR_NAME` and `SITE_OPERATOR_ADDRESS` as server environment variables or in the ignored `dashboard/.env.local`. Use the app's public operator details. Keep client secrets out of the repository and browser.
3. Run `npm run shortlist:google` from `dashboard/`. Open [the Google test on localhost](http://localhost:3110/shortlist). This mode disables the demo profile, uses the same isolated database and keeps Stripe in its sandbox.
4. Preview a search and choose **Save search**. Select **Continue with Google**. After you consent, verify the browser returns to the same preview. Save the search, sign out, sign in again and check **My shortlists**. No payment is needed.

The local account stores the verified email, display name, a hash derived from the Google subject and session digests. The app discards Google tokens after verification. Account deletion in this local test removes the local profile and its saved searches.

### Connect Claude locally

Register `node` with the absolute path to `dashboard/scripts/shortlist-connector.mjs` as a local stdio MCP server. For a single Claude Code session on this machine, run this from `dashboard/`.

```sh
connector=$(node -e 'console.log(JSON.stringify({mcpServers:{immo_wien:{command:process.execPath,args:[require("node:path").resolve("scripts/shortlist-connector.mjs")]}}}))')
claude --strict-mcp-config --mcp-config "$connector" --tools "" --allowedTools mcp__immo_wien__preview_shortlist mcp__immo_wien__read_shared_shortlist
```

Ask “Find co-ops in 1220 with two or more rooms, rent up to €1,000 and a contribution up to €10,000. Show the free provider links, give me the preview URL and flag other costs.” For a larger search, keep the same connector running through checkout. After explicit sharing, ask Claude to read the original shortlist. A new connector process has a different credential.

For Google sign-in, add `"--google"` as the second item in the connector's `args` array, after the script path. This keeps preview links on `localhost:3110`.

## Verification

Run `npm test -- --runInBand` for offline tests. With the local app running, `npm run shortlist:smoke` uses installed Claude Code, Playwright Chromium and Stripe CLI. Each run uses a new browser profile and exercises a declined sandbox card followed by one successful €4.99 test payment. It waits for webhook delivery before letting the browser return. It also checks for premature disclosure, repeat approval, consent and revocation, sign-out, saved searches and narrower searches. The live test needs at least four verified homes across Vienna with rent up to €3,000 and a contribution up to €50,000.

The feature defaults to off. The local launcher sets `SHORTLISTS=test` and restricts demo profiles to the dedicated loopback host and database. Vercel production disables the pilot. The automated smoke test uses the demo profile. Testing a real Google session requires the Google launch mode and user consent.
