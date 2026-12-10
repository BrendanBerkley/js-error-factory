// CI send check: send one sample error to $SENTRY_DSN with the app's SDK and
// verify the server answered. 2xx passes; 429 also passes, because a
// rate-limited reply still proves the DSN and transport work. Anything else,
// or no answer at all (DNS/TLS/network error, timeout), fails the job.
// The Angular packages are partially compiled; outside an Angular build they
// need the JIT compiler loaded before @sentry/angular imports them.
import "@angular/compiler";
import * as Sentry from "@sentry/angular";

const TIMEOUT_MS = 15000;

if (!process.env.SENTRY_DSN) {
  console.error("send-check: SENTRY_DSN is not set");
  process.exit(1);
}

const statuses = [];
const failures = [];

function makeCheckedTransport(options) {
  return Sentry.createTransport(options, async (request) => {
    try {
      const response = await fetch(options.url, {
        method: "POST",
        body: request.body,
        headers: options.headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      statuses.push(response.status);
      return {
        statusCode: response.status,
        headers: {
          "x-sentry-rate-limits": response.headers.get("X-Sentry-Rate-Limits"),
          "retry-after": response.headers.get("Retry-After"),
        },
      };
    } catch (error) {
      // The URL embeds the DSN key, so log only the error class and message.
      failures.push(
        `${error.name}: ${error.message}${error.cause?.code ? ` (${error.cause.code})` : ""}`
      );
      throw error;
    }
  });
}

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: "ci",
  release: process.env.CI_COMMIT_SHORT_SHA || "dev",
  transport: makeCheckedTransport,
  // Browser integrations expect a DOM; this script runs in Node.
  defaultIntegrations: false,
});

Sentry.captureException(new Error("js-angular-error-factory CI send check"));
await Sentry.flush(TIMEOUT_MS + 5000);

const ok = (s) => (s >= 200 && s < 300) || s === 429;
if (failures.length) {
  console.error(`send-check: FAIL, request error: ${failures.join("; ")}`);
  process.exit(1);
}
if (!statuses.length) {
  console.error("send-check: FAIL, no response from the server (timeout?)");
  process.exit(1);
}
console.log(`send-check: HTTP status ${statuses.join(", ")}`);
if (!statuses.every(ok)) {
  console.error("send-check: FAIL, expected 2xx or 429");
  process.exit(1);
}
console.log("send-check: OK");
