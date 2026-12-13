// Production can use the poller's mail account without copying its credentials
// to the web app. Never enqueue local or preview messages for a live worker.
export function queueAlertMail() {
  return process.env.VERCEL_ENV === 'production' && !(process.env.SMTP_USER && process.env.SMTP_PASSWORD);
}

export function pendingAlertMail() {
  return { status: 'pending', attempts: 0, due: new Date() };
}
