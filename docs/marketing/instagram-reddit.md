# Immo-Wien social posts

Sign in with an [admin profile](../mcp-launch.md#admin-access) and open **Admin tools → Social posts** at `/admin/social`. The report password alone cannot publish. Drafts are shared by admins of this installation.

1. Choose Instagram or Reddit. Use **Start blank** for new copy or load the [German example](../../dashboard/lib/social/example.json). The [photo](../../dashboard/public/social/vienna-de-2026-12-13.jpg) and text use the [13 December 2026 comparison](../mcp-launch.md#evidence-for-the-posts). Keep the date. The Favoriten listing has left Immo-Wien.
2. Save the draft and check the preview. For Instagram select one JPEG, PNG or WebP up to 4 MB and add alt text. The server removes metadata and prepares a JPEG. For r/ImmoWien write a title and text, disclose the affiliation and follow the [community rules](https://www.reddit.com/r/ImmoWien/). Review each channel separately.
3. Check the destination and account name. **Publish now** sends the saved version. **Schedule post** uses your device’s time zone. The history shows Vienna time. **Cancel schedule** returns a waiting post to drafts.
4. Open a published post and choose **Refresh engagement** to look up its link, comments and Instagram likes or Reddit score. A dash means the provider withheld a count. The history keeps the latest 25 published posts in view. For website visits use a distinct tag such as [instagram_bio](https://immo-wien.xyz/de/genossenschaftswohnungen?utm_source=instagram_bio) and check [Pro demand](../mcp-launch.md#search-conversions).

## Connect the accounts

Drafts work with the existing dashboard database and admin login. Register only the networks you intend to use. Put the following values in **server-only production settings** and redeploy. Keep provider app secrets, access tokens and account passwords out of Git, logs and chat. Preview deployments cannot connect or publish.

- Set `SOCIAL_TOKEN_KEY` to an independent 32-byte encryption key encoded in hex. Generate it with `openssl rand -hex 32`. Back it up. Rotating it requires reconnecting both accounts.
- For Instagram use a Business or Creator profile. In [Meta’s Instagram Login setup](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login) register `https://immo-wien.xyz/api/admin/social/instagram` exactly. Set `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` from the Instagram app settings. Authorize `instagram_business_basic` and `instagram_business_content_publish`. Complete any access review Meta requires.
- For Reddit obtain [approval for the intended use](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy) including commercial use where applicable. Owning the subreddit does not grant API permission. Register a confidential web app with callback `https://immo-wien.xyz/api/admin/social/reddit`. Set `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` and `REDDIT_USERNAME` (the approved posting account without `u/`). The [OAuth grant](https://github.com/reddit-archive/reddit/wiki/OAuth2) requests identity, submit and read with offline access. Posts go only to r/ImmoWien.

Choose **Connect Instagram** or **Connect Reddit** in the respective tab and authorize on the provider’s site. Consent grants the connected account to this installation’s admins. Immo-Wien stores the encrypted Instagram access token or Reddit refresh token in `social_accounts`. Disconnect removes the local grant. Revoke the app at the provider to withdraw its permissions there too. Cancel pending posts before disconnecting. A different account cannot inherit an approved post.

## Scheduling

For unattended publishing use a new random `SOCIAL_CRON_SECRET` of at least 32 characters on the dashboard and the scheduler. Use a separate value from `SOCIAL_TOKEN_KEY`. In GitHub Actions set the matching repository secret `SOCIAL_CRON_SECRET` and set the repository variable `SOCIAL_SCHEDULER` to `enabled`. Leave it unset to keep the [workflow](../../.github/workflows/social-posts.yml) off.

The workflow calls `POST https://immo-wien.xyz/api/social/due` with a bearer token about every ten minutes. GitHub may delay runs. Each call claims at most two due deliveries and renews a connected Instagram token near expiry. The scheduler has no permission to create or approve drafts. Without it, publish manually and reconnect Instagram if the grant expires.

## Delivery and recovery

- **Preparing image** means Meta is processing the [photo container](https://developers.facebook.com/documentation/instagram-platform/content-publishing). The server exposes a random, temporary download URL only during delivery. With no scheduler, use **Check and publish** after a minute.
- **Failed** means the service could not prepare the post or the provider rejected it. Correct the account or content, return the post to drafts and review before sending again.
- **Check channel** means the result is uncertain. Check the live account first. Timeouts after submission and interrupted sends are never automatically repeated. Disconnecting or cancelling cannot undo a public post.

Run `npm test -- --runInBand social` and `npx playwright test tests/social.spec.ts tests/social-delivery.spec.ts` from `dashboard/` against a local test MongoDB. The tests use simulated provider responses. They require no live credentials or public posts.
